/**
 * Shared Firebase initialization + Anonymous Auth module for Skyline Rush.
 * Owns the single FirebaseApp, Auth, and Realtime Database instances used by
 * profile.ts and network.ts. Opens directly into the game with no login screen.
 */

import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  onAuthStateChanged,
  setPersistence,
  signInAnonymously,
  type Auth,
  type User,
} from 'firebase/auth';
import { getDatabase, type Database } from 'firebase/database';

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

export const AUTH_CONFIG = {
  /** Timeout for initial auth state resolution and anonymous sign-in. */
  authTimeoutMs: 12_000,
} as const;

let warnedDatabaseUrlAlias = false;
let warnedConfigFallbacks = false;
let warnedHostTypos = false;

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  db: Database;
  databaseURL: string;
}

let cachedServices: FirebaseServices | null = null;
let persistenceReady = false;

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

export function readFirebaseConfig() {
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

export function getFirebaseErrorDetails(err: unknown, fallback: string): { code: string; message: string } {
  const rawCode =
    typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
  const message = err instanceof Error ? err.message : fallback;
  return { code: rawCode || 'unknown', message };
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(
        `${label} timed out after ${Math.round(timeoutMs / 1000)}s. Check your internet connection, Firebase Realtime Database URL, and rules.`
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

export function formatAuthError(err: unknown): string {
  const { code, message } = getFirebaseErrorDetails(err, 'Anonymous sign-in failed');
  console.error('[Firebase Auth]', { code, message, err });
  if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
    return 'Anonymous Sign-In is disabled. Enable it in Firebase Console → Authentication → Sign-in method → Anonymous.';
  }
  if (code === 'auth/invalid-api-key') {
    return 'Invalid Firebase API key. Check VITE_FIREBASE_API_KEY and redeploy.';
  }
  if (code === 'auth/network-request-failed' || code === 'auth/timeout' || code === 'timeout') {
    return 'Network error: check your internet connection and try again.';
  }
  return `Sign-in failed (${code}): ${message}`;
}

export function formatRtdbError(err: unknown, fallback: string): string {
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

export function getFirebaseServices(): FirebaseServices {
  if (cachedServices) return cachedServices;
  const missing = getMissingFirebaseEnvKeys();
  const cfg = readFirebaseConfig();
  if (!cfg || missing.length > 0) {
    const msg = `Firebase config missing or invalid: ${missing.join(', ')}.`;
    console.error('[Firebase Config]', { missing });
    throw new Error(msg);
  }
  const app = getApps().length > 0 ? getApps()[0] : initializeApp(cfg);
  const auth = getAuth(app);
  const db = getDatabase(app, cfg.databaseURL);
  cachedServices = { app, auth, db, databaseURL: cfg.databaseURL };
  return cachedServices;
}

async function ensurePersistence(auth: Auth): Promise<void> {
  if (persistenceReady) return;
  persistenceReady = true;
  try {
    await setPersistence(auth, browserLocalPersistence);
  } catch (err) {
    console.warn('[Firebase Auth] Local persistence unavailable:', err);
  }
}

export function waitForAuthState(auth: Auth, timeoutMs: number = AUTH_CONFIG.authTimeoutMs): Promise<User | null> {
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise<User | null>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsub();
      const err = new Error(`Firebase Auth state check timed out after ${Math.round(timeoutMs / 1000)}s.`) as Error & {
        code?: string;
      };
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

/**
 * Ensures there is a persisted Firebase anonymous user (restoring any cached session first).
 */
export async function ensureAnonymousUser(timeoutMs: number = AUTH_CONFIG.authTimeoutMs): Promise<User> {
  const { auth } = getFirebaseServices();
  await ensurePersistence(auth);

  const existing = await waitForAuthState(auth, timeoutMs).catch(() => null);
  if (existing?.uid) return existing;

  const cred = await withTimeout(signInAnonymously(auth), timeoutMs, 'Anonymous sign-in');
  if (!cred.user?.uid) {
    throw new Error('Anonymous sign-in returned no user UID.');
  }
  return cred.user;
}
