/**
 * Multiplayer networking module for Skyline Rush (Firebase Auth Anonymous + Realtime Database).
 *
 * Free-plan optimized design:
 * - Each client writes ONLY to its own node (`rooms/{code}/players/{uid}/state`) at 10 Hz.
 * - Compact numeric payload (`x, y, z, h, spd, str, drf, brk, t`).
 * - Host writes ONLY to `rooms/{code}/meta` (countdown timestamp, status, rematch token).
 * - Remote cars are rendered via a 100 ms buffered interpolation + gentle extrapolation loop
 *   with zero heap allocations per frame.
 * - All tuning values live in `NETWORK_CONFIG` below.
 */

import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInAnonymously, type Auth, type User } from 'firebase/auth';
import {
  get,
  getDatabase,
  onDisconnect,
  onValue,
  ref,
  remove,
  serverTimestamp,
  set,
  update,
  type Database,
  type Unsubscribe,
} from 'firebase/database';

export const NETWORK_CONFIG = {
  /** State packets sent per second per player (10 Hz keeps Firebase Spark plan light). */
  sendRateHz: 10,
  /** Render delay behind server time (ms) for silky interpolation across jittery mobile links. */
  interpolationDelayMs: 100,
  /** Maximum extrapolation past the newest packet (ms) when a packet arrives late. */
  maxExtrapolationMs: 180,
  /** Time of silence (ms) before a remote player is marked disconnected. */
  disconnectTimeoutMs: 5000,
  /** Heartbeat interval (ms) to keep `lastSeen` fresh while in lobby or stationary. */
  heartbeatIntervalMs: 2500,
  /** Maximum time (ms) to wait for Firebase Auth state or anonymous sign-in before failing loudly. */
  authTimeoutMs: 10000,
  /** Maximum time (ms) to wait for Realtime Database room create/join reads & writes. */
  roomOpTimeoutMs: 10000,
  /** Maximum time (ms) to wait for best-effort cleanup when leaving a previous room. */
  leaveCleanupTimeoutMs: 3500,
  /** Lead time (ms) before server-synchronized countdown finishes (shows 3, 2, 1, GO!). */
  countdownLeadMs: 4200,
  /** Short shareable room code format (excludes confusing 0, O, 1, I). */
  roomCodeLength: 5,
  roomCodeAlphabet: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
  /** Minimum ready players required before host can start the race. */
  minReadyToStart: 2,
  /** Maximum buffered state snapshots per remote car for interpolation. */
  maxSnapshotBuffer: 12,
  /** Maximum audible distance (m) for remote car engine/tyre sound falloff. */
  maxRemoteAudioDistance: 120,
  /**
   * Version 1 keeps car-to-car collisions OFF in multiplayer to prevent desync.
   * Toggle to true once server-authoritative or soft-impulse sync is desired.
   */
  enableCollisions: false,
} as const;

export const PLAYER_NAME_KEY = 'skyline_rush_mp_name_v1';
export const PLAYER_COLOR_KEY = 'skyline_rush_mp_color_v1';

export interface MultiplayerTrackDef {
  id: string;
  label: string;
  laps: number;
  detail: string;
}

export const MULTIPLAYER_TRACKS: readonly MultiplayerTrackDef[] = [
  { id: 'skyline_sprint', label: 'Skyline Sprint', laps: 1, detail: '2.6 km · Point-to-point' },
  { id: 'skyline_circuit_2', label: 'Skyline 2-Lap', laps: 2, detail: '5.2 km · 2 Laps' },
  { id: 'skyline_endurance_3', label: 'Skyline 3-Lap', laps: 3, detail: '7.8 km · 3 Laps' },
];

export const MULTIPLAYER_COLORS: readonly { name: string; hex: string; num: number }[] = [
  { name: 'Tangerine', hex: '#de4b24', num: 0xde4b24 },
  { name: 'Cyan', hex: '#24f0ff', num: 0x24f0ff },
  { name: 'Solar', hex: '#f2c21a', num: 0xf2c21a },
  { name: 'Cobalt', hex: '#1e60d6', num: 0x1e60d6 },
  { name: 'Pearl', hex: '#ecf0f5', num: 0xecf0f5 },
  { name: 'Crimson', hex: '#e52b3b', num: 0xe52b3b },
  { name: 'Mint', hex: '#34e886', num: 0x34e886 },
  { name: 'Violet', hex: '#9b59ff', num: 0x9b59ff },
];

export type RoomStatus = 'lobby' | 'countdown' | 'racing' | 'finished';

export type NetworkErrorCode =
  | 'not_configured'
  | 'auth_failed'
  | 'invalid_code'
  | 'room_not_found'
  | 'room_full'
  | 'race_started'
  | 'network_error';

export class NetworkError extends Error {
  public readonly code: NetworkErrorCode;
  constructor(code: NetworkErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface RoomMeta {
  hostId: string;
  maxPlayers: number;
  trackId: string;
  totalLaps: number;
  status: RoomStatus;
  startAt: number;
  createdAt: number;
  rematchToken: number;
}

export interface CarStateWire {
  x: number;
  y: number;
  z: number;
  /** Heading in radians (matches Three.js Y-up `-Z` forward convention). */
  h: number;
  /** Speed in m/s. */
  spd: number;
  /** Front wheel steer angle in radians. */
  str: number;
  /** Drifting flag (0 or 1). */
  drf: number;
  /** Braking flag (0 or 1). */
  brk: number;
  /** Server-adjusted timestamp (ms). */
  t: number;
}

export interface PlayerProgress {
  lap: number;
  cp: number;
  s: number;
  finished: boolean;
  finishTimeMs: number;
}

export interface RoomPlayer {
  uid: string;
  name: string;
  color: string;
  colorHex: number;
  ready: boolean;
  joinedAt: number;
  lastSeen: number;
  slot: number;
  progress: PlayerProgress;
  disconnected: boolean;
  isHost: boolean;
}

export interface RoomSnapshot {
  code: string;
  meta: RoomMeta;
  players: RoomPlayer[];
  localUid: string;
  isHost: boolean;
  connected: boolean;
}

export interface SampledRemoteState {
  x: number;
  y: number;
  z: number;
  h: number;
  speedMs: number;
  steerRad: number;
  drifting: boolean;
  braking: boolean;
  disconnected: boolean;
  valid: boolean;
}

export interface NetworkCallbacks {
  onRoomUpdate: (snap: RoomSnapshot) => void;
  onConnectionChange: (connected: boolean) => void;
  onRematch: () => void;
  onRoomClosed: () => void;
  onRoomError?: (message: string) => void;
}

interface BufferedState {
  x: number;
  y: number;
  z: number;
  h: number;
  spd: number;
  str: number;
  drf: number;
  brk: number;
  t: number;
}

interface RemoteCarBuffer {
  ring: BufferedState[];
  count: number;
  writeIdx: number;
  lastRecvLocalMs: number;
  lastWireTime: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function hexStringToNum(hex: string): number {
  const clean = hex.replace('#', '');
  const parsed = parseInt(clean, 16);
  return Number.isFinite(parsed) ? parsed : 0x24f0ff;
}

export function generateRoomCode(): string {
  const alpha = NETWORK_CONFIG.roomCodeAlphabet;
  let out = '';
  for (let i = 0; i < NETWORK_CONFIG.roomCodeLength; i++) {
    out += alpha[Math.floor(Math.random() * alpha.length)];
  }
  return out;
}

export function sanitizePlayerName(name: string): string {
  const cleaned = name.replace(/[^\w\s-]/g, '').trim().slice(0, 14);
  return cleaned || `Racer${Math.floor(10 + Math.random() * 89)}`;
}

export function sanitizeRoomCode(code: string): string {
  return code.toUpperCase().replace(/[^ABCDEFGHJKLMNPQRSTUVWXYZ23456789]/g, '').slice(0, NETWORK_CONFIG.roomCodeLength);
}

export function loadSavedPlayerName(): string {
  try {
    const saved = localStorage.getItem(PLAYER_NAME_KEY);
    if (saved) return sanitizePlayerName(saved);
  } catch {
    // ignore storage errors
  }
  return `Racer${Math.floor(100 + Math.random() * 899)}`;
}

export function savePlayerName(name: string): string {
  const clean = sanitizePlayerName(name);
  try {
    localStorage.setItem(PLAYER_NAME_KEY, clean);
  } catch {
    // ignore storage errors
  }
  return clean;
}

export function loadSavedPlayerColor(): string {
  try {
    const saved = localStorage.getItem(PLAYER_COLOR_KEY);
    if (saved && /^#[0-9a-fA-F]{6}$/.test(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return MULTIPLAYER_COLORS[0].hex;
}

export function savePlayerColor(hex: string): void {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
  try {
    localStorage.setItem(PLAYER_COLOR_KEY, hex);
  } catch {
    // ignore storage errors
  }
}

/**
 * Public Firebase web client config fallback for `skyline-rush-game`.
 * Environment variables (`VITE_FIREBASE_*`) always override these values when set.
 */
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyCmfIfEv4TOy2NV72bGVF-BWc55htun-0o',
  authDomain: 'skyline-rush-game.firebaseapp.com',
  databaseURL: 'https://skyline-rush-game-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'skyline-rush-game',
  storageBucket: 'skyline-rush-game.firebasestorage.app',
  messagingSenderId: '338310301956',
  appId: '1:338310301956:web:f9b5b1d2d532c524526851',
  measurementId: 'G-8MZ9SL8D3V',
} as const;

let warnedDatabaseUrlAlias = false;
let warnedConfigFallbacks = false;
let warnedHostTypos = false;

function getRawFirebaseEnv() {
  const rawApiKey = (import.meta.env.VITE_FIREBASE_API_KEY ?? '').trim();
  const rawAuthDomain = (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? '').trim();
  const primaryDbUrl = (import.meta.env.VITE_FIREBASE_DATABASE_URL ?? '').trim();
  const aliasDbUrl = (import.meta.env.VITE_DATABASE_URL ?? '').trim();
  const rawProjectId = (import.meta.env.VITE_FIREBASE_PROJECT_ID ?? '').trim();
  const rawStorageBucket = (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ?? '').trim();
  const rawMessagingSenderId = (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID ?? '').trim();
  const rawAppId = (import.meta.env.VITE_FIREBASE_APP_ID ?? '').trim();
  const rawMeasurementId = (import.meta.env.VITE_FIREBASE_MEASUREMENT_ID ?? '').trim();

  if (!primaryDbUrl && aliasDbUrl && !warnedDatabaseUrlAlias) {
    warnedDatabaseUrlAlias = true;
    console.warn(
      '[Firebase] Using VITE_DATABASE_URL fallback. Rename it to VITE_FIREBASE_DATABASE_URL in .env.local / Vercel for consistency.'
    );
  }

  let authDomain = rawAuthDomain;
  let databaseURL = (primaryDbUrl || aliasDbUrl).replace(/\/+$/, '');

  // Catch and repair exact host typos observed in Vercel env vars so clients do not hang on DNS lookup
  const typoNotes: string[] = [];
  if (authDomain.includes('skyine-rush-game.')) {
    authDomain = authDomain.replace('skyine-rush-game.', 'skyline-rush-game.');
    typoNotes.push('VITE_FIREBASE_AUTH_DOMAIN ("skyine" → "skyline")');
  }
  if (databaseURL.includes('.asiasoutheast1.')) {
    databaseURL = databaseURL.replace('.asiasoutheast1.', '.asia-southeast1.');
    typoNotes.push('VITE_FIREBASE_DATABASE_URL ("asiasoutheast1" → "asia-southeast1")');
  }
  if (typoNotes.length > 0 && !warnedHostTypos) {
    warnedHostTypos = true;
    console.warn(
      `[Firebase] Auto-corrected typo(s) in env vars: ${typoNotes.join(', ')}. Please update them in Vercel → Settings → Environment Variables.`
    );
  }

  const fallbackUsed: string[] = [];
  const pick = (val: string, fallback: string, key: string): string => {
    if (val) return val;
    fallbackUsed.push(key);
    return fallback;
  };

  const resolved = {
    apiKey: pick(rawApiKey, DEFAULT_FIREBASE_CONFIG.apiKey, 'VITE_FIREBASE_API_KEY'),
    authDomain: pick(
      authDomain || (rawProjectId ? `${rawProjectId}.firebaseapp.com` : ''),
      DEFAULT_FIREBASE_CONFIG.authDomain,
      'VITE_FIREBASE_AUTH_DOMAIN'
    ),
    databaseURL: pick(databaseURL, DEFAULT_FIREBASE_CONFIG.databaseURL, 'VITE_FIREBASE_DATABASE_URL'),
    projectId: pick(rawProjectId, DEFAULT_FIREBASE_CONFIG.projectId, 'VITE_FIREBASE_PROJECT_ID'),
    storageBucket: pick(rawStorageBucket, DEFAULT_FIREBASE_CONFIG.storageBucket, 'VITE_FIREBASE_STORAGE_BUCKET'),
    messagingSenderId: pick(
      rawMessagingSenderId,
      DEFAULT_FIREBASE_CONFIG.messagingSenderId,
      'VITE_FIREBASE_MESSAGING_SENDER_ID'
    ),
    appId: pick(rawAppId, DEFAULT_FIREBASE_CONFIG.appId, 'VITE_FIREBASE_APP_ID'),
    measurementId: rawMeasurementId || DEFAULT_FIREBASE_CONFIG.measurementId,
  };

  if (fallbackUsed.length > 0 && !warnedConfigFallbacks) {
    warnedConfigFallbacks = true;
    console.warn(`[Firebase] Using built-in config fallback for missing env var(s): ${fallbackUsed.join(', ')}.`);
  }

  return resolved;
}

/** Returns exact list of missing or malformed required Firebase Vite env vars. */
export function getMissingFirebaseEnvKeys(): string[] {
  const raw = getRawFirebaseEnv();
  const missing: string[] = [];
  if (!raw.apiKey) missing.push('VITE_FIREBASE_API_KEY');
  if (!raw.databaseURL) {
    missing.push('VITE_FIREBASE_DATABASE_URL');
  } else if (!/^https:\/\/.+/.test(raw.databaseURL)) {
    missing.push('VITE_FIREBASE_DATABASE_URL (must start with https://)');
  }
  if (!raw.projectId) missing.push('VITE_FIREBASE_PROJECT_ID');
  if (!raw.appId) missing.push('VITE_FIREBASE_APP_ID');
  return missing;
}

function readFirebaseConfig() {
  const missing = getMissingFirebaseEnvKeys();
  if (missing.length > 0) return null;
  const raw = getRawFirebaseEnv();
  return {
    apiKey: raw.apiKey,
    authDomain: raw.authDomain || `${raw.projectId}.firebaseapp.com`,
    databaseURL: raw.databaseURL,
    projectId: raw.projectId,
    storageBucket: raw.storageBucket,
    messagingSenderId: raw.messagingSenderId,
    appId: raw.appId,
    measurementId: raw.measurementId,
  };
}

function getFirebaseErrorDetails(err: unknown, fallback: string): { code: string; message: string } {
  const rawCode =
    typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
  const message = err instanceof Error ? err.message : fallback;
  return { code: rawCode || 'unknown', message };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(
        `${label} timed out after ${Math.round(timeoutMs / 1000)}s. Check your internet connection, Firebase Realtime Database URL, and that the database is created & rules are published.`
      ) as Error & { code?: string };
      err.code = 'timeout';
      reject(err);
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function waitForAuthState(auth: Auth, timeoutMs: number): Promise<User | null> {
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise<User | null>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsub();
      const err = new Error(
        `Firebase Auth state check timed out after ${Math.round(timeoutMs / 1000)}s. Check your network and VITE_FIREBASE_AUTH_DOMAIN.`
      ) as Error & { code?: string };
      err.code = 'auth/timeout';
      reject(err);
    }, timeoutMs);

    const unsub = onAuthStateChanged(
      auth,
      (user) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsub();
        resolve(user);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsub();
        reject(err);
      }
    );
  });
}

function formatAuthError(err: unknown): string {
  const { code, message } = getFirebaseErrorDetails(err, 'Anonymous sign-in failed');
  console.error('[Firebase Auth]', { code, message, err });
  if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation' || /operation-not-allowed|admin-restricted/i.test(message)) {
    return 'Anonymous Sign-In is disabled (auth/operation-not-allowed). Enable it in Firebase Console → Authentication → Sign-in method.';
  }
  if (code === 'auth/invalid-api-key' || /invalid-api-key/i.test(message)) {
    return 'Invalid Firebase API key (auth/invalid-api-key). Check VITE_FIREBASE_API_KEY in Vercel and redeploy.';
  }
  if (code === 'auth/network-request-failed' || code === 'auth/timeout') {
    return `Could not reach Firebase Auth (${code}). Check your connection and VITE_FIREBASE_AUTH_DOMAIN.`;
  }
  return `Sign-in failed (${code}): ${message}`;
}

function formatRtdbError(err: unknown, fallback: string): string {
  const { code, message } = getFirebaseErrorDetails(err, fallback);
  console.error('[Firebase RTDB]', { code, message, err });
  if (code === 'PERMISSION_DENIED' || /PERMISSION_DENIED/i.test(message)) {
    return 'Database permission denied (PERMISSION_DENIED). Publish database.rules.json in Firebase Console → Realtime Database → Rules.';
  }
  if (code === 'timeout') {
    return message;
  }
  return code !== 'unknown' ? `${fallback} (${code}): ${message}` : message;
}

/**
 * Pure interpolation helper (also directly unit-testable in Node!).
 * Samples a ring buffer at `renderServerMs` with gentle extrapolation past the newest packet.
 */
export function interpolateBufferedCar(
  buf: RemoteCarBuffer,
  renderServerMs: number,
  nowLocalMs: number,
  out: SampledRemoteState
): SampledRemoteState {
  if (buf.count === 0) {
    out.valid = false;
    out.disconnected = true;
    return out;
  }

  const silentMs = nowLocalMs - buf.lastRecvLocalMs;
  out.disconnected = silentMs > NETWORK_CONFIG.disconnectTimeoutMs;
  out.valid = true;

  const cap = buf.ring.length;
  const newestIdx = (buf.writeIdx - 1 + cap) % cap;
  const newest = buf.ring[newestIdx];

  if (buf.count === 1 || renderServerMs >= newest.t) {
    // Extrapolate slightly when packets are delayed
    const dtMs = clamp(renderServerMs - newest.t, 0, NETWORK_CONFIG.maxExtrapolationMs);
    const dtSec = out.disconnected ? 0 : dtMs * 0.001;
    const sinH = Math.sin(newest.h);
    const cosH = Math.cos(newest.h);
    out.x = newest.x - sinH * newest.spd * dtSec;
    out.y = newest.y;
    out.z = newest.z - cosH * newest.spd * dtSec;
    out.h = newest.h;
    out.speedMs = out.disconnected ? 0 : newest.spd;
    out.steerRad = newest.str;
    out.drifting = !out.disconnected && newest.drf > 0.5;
    out.braking = !out.disconnected && newest.brk > 0.5;
    return out;
  }

  // Search backwards for bracketing snapshots a.t <= renderServerMs <= b.t
  let a = newest;
  let b = newest;
  for (let i = 0; i < buf.count - 1; i++) {
    const idxB = (buf.writeIdx - 1 - i + cap) % cap;
    const idxA = (buf.writeIdx - 2 - i + cap) % cap;
    const candA = buf.ring[idxA];
    const candB = buf.ring[idxB];
    b = candB;
    a = candA;
    if (candA.t <= renderServerMs) break;
  }

  const span = Math.max(1, b.t - a.t);
  const alpha = clamp((renderServerMs - a.t) / span, 0, 1);
  out.x = a.x + (b.x - a.x) * alpha;
  out.y = a.y + (b.y - a.y) * alpha;
  out.z = a.z + (b.z - a.z) * alpha;
  out.h = a.h + wrapAngle(b.h - a.h) * alpha;
  out.speedMs = a.spd + (b.spd - a.spd) * alpha;
  out.steerRad = a.str + (b.str - a.str) * alpha;
  out.drifting = b.drf > 0.5;
  out.braking = b.brk > 0.5;
  return out;
}

export class NetworkManager {
  private app: FirebaseApp | null = null;
  private auth: Auth | null = null;
  private db: Database | null = null;

  public uid = '';
  public roomCode = '';
  public connected = true;
  private serverTimeOffsetMs = 0;

  private roomMeta: RoomMeta | null = null;
  private roomPlayers = new Map<string, RoomPlayer>();
  private lastRematchToken = 0;
  private remoteBuffers = new Map<string, RemoteCarBuffer>();
  private lastPlayerRecvLocalMs = new Map<string, number>();

  private unsubs: Unsubscribe[] = [];
  private globalUnsubs: Unsubscribe[] = [];
  private heartbeatTimer: number | null = null;
  private disconnectWatchTimer: number | null = null;
  private lastSendMs = 0;
  private callbacks: NetworkCallbacks;

  public readonly isConfigured: boolean;

  constructor(callbacks: NetworkCallbacks) {
    this.callbacks = callbacks;
    this.isConfigured = readFirebaseConfig() !== null;
  }

  public getServerNow(): number {
    return Date.now() + this.serverTimeOffsetMs;
  }

  public getCurrentSnapshot(): RoomSnapshot | null {
    if (!this.roomCode || !this.roomMeta) return null;
    const players = Array.from(this.roomPlayers.values()).sort((a, b) => a.slot - b.slot || a.joinedAt - b.joinedAt);
    return {
      code: this.roomCode,
      meta: { ...this.roomMeta },
      players,
      localUid: this.uid,
      isHost: this.roomMeta.hostId === this.uid,
      connected: this.connected,
    };
  }

  private async ensureAuth(): Promise<void> {
    const missing = getMissingFirebaseEnvKeys();
    const cfg = readFirebaseConfig();
    if (!cfg || missing.length > 0) {
      const message = `Firebase config missing or invalid: ${missing.join(', ')}. Add them in .env.local or Vercel Environment Variables (Production & Preview) and redeploy.`;
      console.error('[Firebase Config]', { missing, hasConfig: Boolean(cfg) });
      throw new NetworkError('not_configured', message);
    }

    if (!this.app || !this.auth || !this.db) {
      try {
        const app = initializeApp(cfg);
        const auth = getAuth(app);
        const db = getDatabase(app, cfg.databaseURL);
        this.app = app;
        this.auth = auth;
        this.db = db;
      } catch (err) {
        const { code, message } = getFirebaseErrorDetails(err, 'Firebase initialization failed');
        console.error('[Firebase Init]', { code, message, databaseURL: cfg.databaseURL, err });
        this.app = null;
        this.auth = null;
        this.db = null;
        throw new NetworkError(
          'not_configured',
          `Firebase initialization failed (${code}): ${message}. Verify VITE_FIREBASE_DATABASE_URL and Firebase keys.`
        );
      }

      // Server clock offset & connection state listeners (attached once)
      this.globalUnsubs.push(
        onValue(ref(this.db, '.info/serverTimeOffset'), (snap) => {
          const val = snap.val();
          if (typeof val === 'number' && Number.isFinite(val)) {
            this.serverTimeOffsetMs = val;
          }
        })
      );
      this.globalUnsubs.push(
        onValue(ref(this.db, '.info/connected'), (snap) => {
          const isConn = snap.val() === true;
          this.connected = isConn;
          // Re-arm onDisconnect presence automatically after transient cellular reconnects
          if (isConn && this.db && this.roomCode && this.uid) {
            void onDisconnect(ref(this.db, `rooms/${this.roomCode}/players/${this.uid}`)).remove();
          }
          this.callbacks.onConnectionChange(isConn);
          if (this.roomCode && this.roomMeta) {
            this.emitRoomSnapshot();
          }
        })
      );
    }

    // Wait for Firebase Auth to restore any persisted session before signing in anonymously
    const existingUser = await waitForAuthState(this.auth, NETWORK_CONFIG.authTimeoutMs).catch((err) => {
      throw new NetworkError('auth_failed', formatAuthError(err));
    });
    if (existingUser?.uid) {
      this.uid = existingUser.uid;
      return;
    }

    if (this.uid && this.auth.currentUser?.uid === this.uid) return;

    try {
      const cred = await withTimeout(
        signInAnonymously(this.auth),
        NETWORK_CONFIG.authTimeoutMs,
        'Anonymous sign-in'
      );
      if (!cred.user?.uid) {
        throw new Error('Anonymous sign-in returned no user UID.');
      }
      this.uid = cred.user.uid;
    } catch (err) {
      throw new NetworkError('auth_failed', formatAuthError(err));
    }
  }

  public async createRoom(
    maxPlayers: 2 | 3 | 4,
    trackId: string,
    playerName: string,
    carColor: string
  ): Promise<RoomSnapshot> {
    await this.ensureAuth();
    await this.leaveRoom();

    const db = this.db!;
    const cleanName = savePlayerName(playerName);
    savePlayerColor(carColor);
    const trackDef = MULTIPLAYER_TRACKS.find((t) => t.id === trackId) ?? MULTIPLAYER_TRACKS[0];

    // Pick an unused 5-char room code (bail immediately on timeout or permission error)
    let code = generateRoomCode();
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        const existing = await withTimeout(
          get(ref(db, `rooms/${code}/meta`)),
          NETWORK_CONFIG.roomOpTimeoutMs,
          'Checking room code availability'
        );
        if (!existing.exists()) break;
        code = generateRoomCode();
      }
    } catch (err) {
      throw new NetworkError('network_error', formatRtdbError(err, 'Could not check room availability'));
    }

    const now = this.getServerNow();
    const meta: RoomMeta = {
      hostId: this.uid,
      maxPlayers: clamp(maxPlayers, 2, 4),
      trackId: trackDef.id,
      totalLaps: trackDef.laps,
      status: 'lobby',
      startAt: 0,
      createdAt: now,
      rematchToken: 0,
    };

    const playerNode = {
      name: cleanName,
      color: carColor,
      ready: true,
      joinedAt: now,
      lastSeen: now,
      slot: 0,
      progress: {
        lap: 1,
        cp: 0,
        s: 0,
        finished: false,
        finishTimeMs: 0,
      },
    };

    try {
      await withTimeout(
        set(ref(db, `rooms/${code}`), {
          meta,
          players: {
            [this.uid]: playerNode,
          },
        }),
        NETWORK_CONFIG.roomOpTimeoutMs,
        'Creating room in Realtime Database'
      );
    } catch (err) {
      throw new NetworkError('network_error', formatRtdbError(err, 'Could not create room'));
    }

    this.roomCode = code;
    this.roomMeta = meta;
    this.roomPlayers.set(this.uid, {
      uid: this.uid,
      name: cleanName,
      color: carColor,
      colorHex: hexStringToNum(carColor),
      ready: true,
      joinedAt: now,
      lastSeen: now,
      slot: 0,
      progress: { ...playerNode.progress },
      disconnected: false,
      isHost: true,
    });
    this.lastPlayerRecvLocalMs.set(this.uid, performance.now());
    this.lastRematchToken = 0;
    this.attachRoomListeners(code);
    this.setupPresence(code);
    return this.getCurrentSnapshot()!;
  }

  public async joinRoom(rawCode: string, playerName: string, carColor: string): Promise<RoomSnapshot> {
    await this.ensureAuth();
    const code = sanitizeRoomCode(rawCode);
    if (code.length !== NETWORK_CONFIG.roomCodeLength) {
      throw new NetworkError('invalid_code', 'Enter a 5-character room code.');
    }

    await this.leaveRoom();
    const db = this.db!;

    let roomSnap;
    try {
      roomSnap = await withTimeout(
        get(ref(db, `rooms/${code}`)),
        NETWORK_CONFIG.roomOpTimeoutMs,
        'Looking up room'
      );
    } catch (err) {
      throw new NetworkError('network_error', formatRtdbError(err, 'Could not read room'));
    }
    if (!roomSnap.exists()) {
      throw new NetworkError('room_not_found', `Room "${code}" was not found.`);
    }

    const roomData = roomSnap.val() as { meta?: RoomMeta; players?: Record<string, { slot?: number }> };
    const meta = roomData.meta;
    if (!meta) {
      throw new NetworkError('room_not_found', `Room "${code}" is invalid or closed.`);
    }
    if (meta.status !== 'lobby') {
      throw new NetworkError('race_started', 'That race has already started.');
    }

    const existingPlayers = roomData.players ?? {};
    const playerCount = Object.keys(existingPlayers).length;
    if (playerCount >= meta.maxPlayers && !existingPlayers[this.uid]) {
      throw new NetworkError('room_full', `Room "${code}" is full (${playerCount}/${meta.maxPlayers}).`);
    }

    // Assign first open starting grid slot (0..3)
    const usedSlots = new Set<number>();
    for (const p of Object.values(existingPlayers)) {
      if (typeof p.slot === 'number') usedSlots.add(p.slot);
    }
    let slot = 0;
    while (usedSlots.has(slot) && slot < 3) slot++;

    const cleanName = savePlayerName(playerName);
    savePlayerColor(carColor);
    const now = this.getServerNow();
    const progress = {
      lap: 1,
      cp: 0,
      s: 0,
      finished: false,
      finishTimeMs: 0,
    };

    try {
      await withTimeout(
        set(ref(db, `rooms/${code}/players/${this.uid}`), {
          name: cleanName,
          color: carColor,
          ready: false,
          joinedAt: now,
          lastSeen: now,
          slot,
          progress,
        }),
        NETWORK_CONFIG.roomOpTimeoutMs,
        'Joining room'
      );
    } catch (err) {
      throw new NetworkError('network_error', formatRtdbError(err, 'Could not join room'));
    }

    this.roomCode = code;
    this.roomMeta = meta;
    this.roomPlayers.set(this.uid, {
      uid: this.uid,
      name: cleanName,
      color: carColor,
      colorHex: hexStringToNum(carColor),
      ready: false,
      joinedAt: now,
      lastSeen: now,
      slot,
      progress: { ...progress },
      disconnected: false,
      isHost: meta.hostId === this.uid,
    });
    this.lastPlayerRecvLocalMs.set(this.uid, performance.now());
    this.lastRematchToken = meta.rematchToken ?? 0;
    this.attachRoomListeners(code);
    this.setupPresence(code);
    return this.getCurrentSnapshot()!;
  }

  private setupPresence(code: string): void {
    if (!this.db || !this.uid) return;
    const myRef = ref(this.db, `rooms/${code}/players/${this.uid}`);
    void onDisconnect(myRef).remove();

    this.stopTimers();
    this.heartbeatTimer = window.setInterval(() => {
      if (!this.db || !this.roomCode || !this.uid) return;
      void update(ref(this.db, `rooms/${this.roomCode}/players/${this.uid}`), {
        lastSeen: serverTimestamp(),
      });
    }, NETWORK_CONFIG.heartbeatIntervalMs);

    this.disconnectWatchTimer = window.setInterval(() => {
      this.evaluateDisconnectsAndHost();
    }, 1000);
  }

  private attachRoomListeners(code: string): void {
    if (!this.db) return;
    this.cleanupRoomListeners();

    const metaRef = ref(this.db, `rooms/${code}/meta`);
    const playersRef = ref(this.db, `rooms/${code}/players`);

    this.unsubs.push(
      onValue(metaRef, (snap) => {
        if (!snap.exists()) {
          if (this.roomCode) {
            this.roomCode = '';
            this.roomMeta = null;
            this.roomPlayers.clear();
            this.remoteBuffers.clear();
            this.cleanupRoomListeners();
            this.stopTimers();
            this.callbacks.onRoomClosed();
          }
          return;
        }
        const nextMeta = snap.val() as RoomMeta;
        const nextToken = nextMeta.rematchToken || 0;
        const rematchChanged = nextToken > 0 && nextToken !== this.lastRematchToken;
        this.lastRematchToken = nextToken;
        this.roomMeta = nextMeta;

        if (rematchChanged) {
          // Each client resets its own player node so security rules remain strict
          void this.resetLocalPlayerForRematch();
          this.callbacks.onRematch();
        }
        this.emitRoomSnapshot();
      },
      (err) => {
        this.callbacks.onRoomError?.(formatRtdbError(err, 'Room listener error'));
      })
    );

    this.unsubs.push(
      onValue(playersRef, (snap) => {
        const nowLocal = performance.now();
        const data = (snap.val() ?? {}) as Record<
          string,
          {
            name?: string;
            color?: string;
            ready?: boolean;
            joinedAt?: number;
            lastSeen?: number;
            slot?: number;
            state?: CarStateWire;
            progress?: Partial<PlayerProgress>;
          }
        >;

        const seenUids = new Set<string>();
        const hostId = this.roomMeta?.hostId ?? '';

        for (const [uid, raw] of Object.entries(data)) {
          seenUids.add(uid);
          const color = raw.color && /^#[0-9a-fA-F]{6}$/.test(raw.color) ? raw.color : '#24f0ff';
          const prevRecv = this.lastPlayerRecvLocalMs.get(uid) ?? nowLocal;
          const prevPlayer = this.roomPlayers.get(uid);
          const lastSeenChanged = !prevPlayer || prevPlayer.lastSeen !== (raw.lastSeen ?? 0);
          const stateT = raw.state?.t ?? 0;

          let recvLocal = prevRecv;
          if (uid === this.uid || lastSeenChanged) {
            recvLocal = nowLocal;
          }

          if (uid !== this.uid && raw.state && typeof raw.state.x === 'number') {
            let buf = this.remoteBuffers.get(uid);
            if (!buf) {
              buf = {
                ring: Array.from({ length: NETWORK_CONFIG.maxSnapshotBuffer }, () => ({
                  x: 0,
                  y: 0,
                  z: 0,
                  h: 0,
                  spd: 0,
                  str: 0,
                  drf: 0,
                  brk: 0,
                  t: 0,
                })),
                count: 0,
                writeIdx: 0,
                lastRecvLocalMs: nowLocal,
                lastWireTime: -1,
              };
              this.remoteBuffers.set(uid, buf);
            }
            if (stateT !== buf.lastWireTime) {
              const slot = buf.ring[buf.writeIdx];
              slot.x = raw.state.x;
              slot.y = raw.state.y;
              slot.z = raw.state.z;
              slot.h = raw.state.h;
              slot.spd = raw.state.spd;
              slot.str = raw.state.str;
              slot.drf = raw.state.drf;
              slot.brk = raw.state.brk;
              slot.t = stateT;
              buf.writeIdx = (buf.writeIdx + 1) % buf.ring.length;
              if (buf.count < buf.ring.length) buf.count++;
              buf.lastWireTime = stateT;
              buf.lastRecvLocalMs = nowLocal;
              recvLocal = nowLocal;
            }
          }

          this.lastPlayerRecvLocalMs.set(uid, recvLocal);
          const silentMs = nowLocal - recvLocal;
          const disconnected = uid !== this.uid && silentMs > NETWORK_CONFIG.disconnectTimeoutMs;

          this.roomPlayers.set(uid, {
            uid,
            name: raw.name ?? 'Racer',
            color,
            colorHex: hexStringToNum(color),
            ready: Boolean(raw.ready),
            joinedAt: raw.joinedAt ?? 0,
            lastSeen: raw.lastSeen ?? 0,
            slot: raw.slot ?? 0,
            progress: {
              lap: raw.progress?.lap ?? 1,
              cp: raw.progress?.cp ?? 0,
              s: raw.progress?.s ?? 0,
              finished: Boolean(raw.progress?.finished),
              finishTimeMs: raw.progress?.finishTimeMs ?? 0,
            },
            disconnected,
            isHost: uid === hostId,
          });
        }

        // Remove players who left
        for (const uid of Array.from(this.roomPlayers.keys())) {
          if (!seenUids.has(uid)) {
            this.roomPlayers.delete(uid);
            this.remoteBuffers.delete(uid);
            this.lastPlayerRecvLocalMs.delete(uid);
          }
        }

        this.evaluateDisconnectsAndHost();
        this.emitRoomSnapshot();
      },
      (err) => {
        this.callbacks.onRoomError?.(formatRtdbError(err, 'Player sync error'));
      })
    );
  }

  private evaluateDisconnectsAndHost(): void {
    if (!this.db || !this.roomCode || !this.roomMeta) return;
    const nowLocal = performance.now();
    let changed = false;

    for (const p of this.roomPlayers.values()) {
      if (p.uid === this.uid) continue;
      const last = this.lastPlayerRecvLocalMs.get(p.uid) ?? nowLocal;
      const dc = nowLocal - last > NETWORK_CONFIG.disconnectTimeoutMs;
      if (p.disconnected !== dc) {
        p.disconnected = dc;
        changed = true;
      }
      p.isHost = p.uid === this.roomMeta.hostId;
    }

    // Automatic host promotion if previous host left / disconnected & was removed by onDisconnect
    if (this.roomMeta.hostId && !this.roomPlayers.has(this.roomMeta.hostId)) {
      const sorted = Array.from(this.roomPlayers.values()).sort(
        (a, b) => a.joinedAt - b.joinedAt || a.slot - b.slot
      );
      if (sorted.length > 0 && sorted[0].uid === this.uid) {
        void update(ref(this.db, `rooms/${this.roomCode}/meta`), { hostId: this.uid });
      }
    }

    if (changed) {
      this.emitRoomSnapshot();
    }
  }

  private emitRoomSnapshot(): void {
    const snap = this.getCurrentSnapshot();
    if (snap) this.callbacks.onRoomUpdate(snap);
  }

  public async setReady(ready: boolean): Promise<void> {
    if (!this.db || !this.roomCode || !this.uid) return;
    await update(ref(this.db, `rooms/${this.roomCode}/players/${this.uid}`), {
      ready,
      lastSeen: serverTimestamp(),
    });
  }

  public async startRace(): Promise<void> {
    if (!this.db || !this.roomCode || !this.roomMeta) return;
    if (this.roomMeta.hostId !== this.uid) return;

    const readyCount = Array.from(this.roomPlayers.values()).filter((p) => p.ready && !p.disconnected).length;
    if (readyCount < NETWORK_CONFIG.minReadyToStart) return;

    const startAt = this.getServerNow() + NETWORK_CONFIG.countdownLeadMs;
    await update(ref(this.db, `rooms/${this.roomCode}/meta`), {
      status: 'countdown',
      startAt,
    });
  }

  public async markRacingStatus(): Promise<void> {
    if (!this.db || !this.roomCode || !this.roomMeta) return;
    if (this.roomMeta.hostId !== this.uid || this.roomMeta.status !== 'countdown') return;
    await update(ref(this.db, `rooms/${this.roomCode}/meta`), {
      status: 'racing',
    });
  }

  public async triggerRematch(): Promise<void> {
    if (!this.db || !this.roomCode || !this.roomMeta) return;
    if (this.roomMeta.hostId !== this.uid) return;
    await update(ref(this.db, `rooms/${this.roomCode}/meta`), {
      status: 'lobby',
      startAt: 0,
      rematchToken: serverTimestamp(),
    });
  }

  private async resetLocalPlayerForRematch(): Promise<void> {
    if (!this.db || !this.roomCode || !this.uid) return;
    await update(ref(this.db, `rooms/${this.roomCode}/players/${this.uid}`), {
      ready: this.roomMeta?.hostId === this.uid,
      lastSeen: serverTimestamp(),
      progress: {
        lap: 1,
        cp: 0,
        s: 0,
        finished: false,
        finishTimeMs: 0,
      },
    });
    this.remoteBuffers.clear();
  }

  /**
   * Throttled state send (~10 Hz). Writes ONLY to `rooms/{code}/players/{uid}/state`.
   */
  public sendCarState(
    x: number,
    y: number,
    z: number,
    h: number,
    speedMs: number,
    steerRad: number,
    drifting: boolean,
    braking: boolean,
    nowMs: number
  ): void {
    if (!this.db || !this.roomCode || !this.uid) return;
    const intervalMs = 1000 / NETWORK_CONFIG.sendRateHz;
    if (nowMs - this.lastSendMs < intervalMs) return;
    this.lastSendMs = nowMs;

    const payload: CarStateWire = {
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      z: Math.round(z * 100) / 100,
      h: Math.round(h * 1000) / 1000,
      spd: Math.round(speedMs * 10) / 10,
      str: Math.round(steerRad * 100) / 100,
      drf: drifting ? 1 : 0,
      brk: braking ? 1 : 0,
      t: Math.round(this.getServerNow()),
    };
    void set(ref(this.db, `rooms/${this.roomCode}/players/${this.uid}/state`), payload);
  }

  public sendProgress(lap: number, cp: number, s: number, finished: boolean, finishTimeMs: number): void {
    if (!this.db || !this.roomCode || !this.uid) return;
    void set(ref(this.db, `rooms/${this.roomCode}/players/${this.uid}/progress`), {
      lap,
      cp,
      s: Math.round(s * 10) / 10,
      finished,
      finishTimeMs: Math.round(finishTimeMs),
    });
  }

  /**
   * Sample a remote car's interpolated state (zero allocations).
   */
  public sampleRemoteCar(uid: string, out: SampledRemoteState): SampledRemoteState {
    const buf = this.remoteBuffers.get(uid);
    if (!buf) {
      out.valid = false;
      out.disconnected = true;
      return out;
    }
    const renderServerMs = this.getServerNow() - NETWORK_CONFIG.interpolationDelayMs;
    return interpolateBufferedCar(buf, renderServerMs, performance.now(), out);
  }

  public async leaveRoom(): Promise<void> {
    const code = this.roomCode;
    const db = this.db;
    const myUid = this.uid;
    const wasHost = this.roomMeta?.hostId === myUid;
    const others = Array.from(this.roomPlayers.values())
      .filter((p) => p.uid !== myUid)
      .sort((a, b) => a.joinedAt - b.joinedAt || a.slot - b.slot);

    this.roomCode = '';
    this.roomMeta = null;
    this.roomPlayers.clear();
    this.remoteBuffers.clear();
    this.lastPlayerRecvLocalMs.clear();
    this.cleanupRoomListeners();
    this.stopTimers();

    if (!db || !code || !myUid) return;

    try {
      const myRef = ref(db, `rooms/${code}/players/${myUid}`);
      void onDisconnect(myRef).cancel();

      if (others.length === 0) {
        // Delete empty room completely to keep free database tidy!
        const op = wasHost ? remove(ref(db, `rooms/${code}`)) : remove(myRef);
        await withTimeout(op, NETWORK_CONFIG.leaveCleanupTimeoutMs, 'Leaving room');
      } else {
        if (wasHost) {
          await withTimeout(
            update(ref(db, `rooms/${code}/meta`), { hostId: others[0].uid }),
            NETWORK_CONFIG.leaveCleanupTimeoutMs,
            'Transferring room host'
          );
        }
        await withTimeout(remove(myRef), NETWORK_CONFIG.leaveCleanupTimeoutMs, 'Removing player from room');
      }
    } catch {
      // Best-effort cleanup when offline
    }
  }

  private cleanupRoomListeners(): void {
    while (this.unsubs.length > 0) {
      const u = this.unsubs.pop();
      u?.();
    }
  }

  private stopTimers(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.disconnectWatchTimer !== null) {
      clearInterval(this.disconnectWatchTimer);
      this.disconnectWatchTimer = null;
    }
  }

  public dispose(): void {
    void this.leaveRoom();
    while (this.globalUnsubs.length > 0) {
      const u = this.globalUnsubs.pop();
      u?.();
    }
  }
}
