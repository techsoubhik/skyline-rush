/**
 * Shared Firebase initialization + Google Sign-In module for Skyline Rush.
 * Owns the single FirebaseApp, Auth, and Realtime Database instances used by
 * profile.ts, friends.ts, and network.ts.
 */

import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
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
  /** Timeout for initial auth state resolution / popup fallback checks. */
  authTimeoutMs: 12_000,
  /** Popup error codes that should fall back to redirect sign-in on mobile/WebView. */
  redirectFallbackCodes: [
    'auth/popup-blocked',
    'auth/operation-not-supported-in-this-environment',
    'auth/web-storage-unsupported',
  ],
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
let googleProvider: GoogleAuthProvider | null = null;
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
  const { code, message } = getFirebaseErrorDetails(err, 'Google sign-in failed');
  console.error('[Firebase Auth]', { code, message, err });
  if (code === 'auth/popup-blocked') {
    return 'Popup was blocked by your browser. Switching to redirect sign-in…';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Sign-in window was closed. Tap Sign in with Google to try again.';
  }
  if (code === 'auth/unauthorized-domain') {
    return `Domain "${typeof window !== 'undefined' ? window.location.hostname : ''}" is not authorized in Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
    return 'Google Sign-In is not enabled. Turn it on in Firebase Console → Authentication → Sign-in method → Google.';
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

export function getGoogleProvider(): GoogleAuthProvider {
  if (!googleProvider) {
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });
  }
  return googleProvider;
}

async function ensurePersistence(auth: Auth): Promise<void> {
  if (persistenceReady) return;
  persistenceReady = true;
  try {
    await setPersistence(auth, browserLocalPersistence);
  } catch (err) {
    // Some strict private-browsing modes reject local persistence; continue with default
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

export interface AuthServiceCallbacks {
  onSignedIn: (user: User) => void;
  onSignedOut: () => void;
  onError?: (msg: string) => void;
}

export class AuthService {
  private services: FirebaseServices | null = null;
  private unsub: (() => void) | null = null;
  private cb: AuthServiceCallbacks;
  public currentUser: User | null = null;
  public readonly isConfigured: boolean;

  constructor(cb: AuthServiceCallbacks) {
    this.cb = cb;
    this.isConfigured = readFirebaseConfig() !== null;
  }

  public async init(): Promise<void> {
    try {
      this.services = getFirebaseServices();
    } catch (err) {
      this.cb.onError?.(formatAuthError(err));
      this.cb.onSignedOut();
      return;
    }

    const { auth } = this.services;
    await ensurePersistence(auth);

    // Check redirect result if returning from mobile Google sign-in redirect
    try {
      const res = await getRedirectResult(auth);
      if (res?.user) {
        this.currentUser = res.user;
      }
    } catch (err) {
      this.cb.onError?.(formatAuthError(err));
    }

    if (this.unsub) this.unsub();
    this.unsub = onAuthStateChanged(auth, (user) => {
      this.currentUser = user;
      if (user) {
        this.cb.onSignedIn(user);
      } else {
        this.cb.onSignedOut();
      }
    });
  }

  public async signInWithGoogle(preferRedirect = false): Promise<'signed_in' | 'redirecting'> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('You appear to be offline. Reconnect to the internet and try again.');
    }
    if (!this.services) {
      this.services = getFirebaseServices();
    }
    const { auth } = this.services;
    await ensurePersistence(auth);
    const provider = getGoogleProvider();

    if (preferRedirect) {
      await signInWithRedirect(auth, provider);
      return 'redirecting';
    }

    try {
      const cred = await signInWithPopup(auth, provider);
      this.currentUser = cred.user;
      return 'signed_in';
    } catch (err) {
      const { code } = getFirebaseErrorDetails(err, 'Google sign-in failed');
      if ((AUTH_CONFIG.redirectFallbackCodes as readonly string[]).includes(code)) {
        try {
          await signInWithRedirect(auth, provider);
          return 'redirecting';
        } catch (redirErr) {
          throw new Error(formatAuthError(redirErr));
        }
      }
      throw new Error(formatAuthError(err));
    }
  }

  public async signOut(): Promise<void> {
    if (!this.services) return;
    await signOut(this.services.auth);
    this.currentUser = null;
  }

  public dispose(): void {
    this.unsub?.();
    this.unsub = null;
  }
}

/**
 * Full-screen Google Sign-In overlay shown on game open before entering the menu.
 */
export class AuthScreenUI {
  private el: HTMLElement;
  private statusEl: HTMLElement;
  private errorEl: HTMLElement;
  private googleBtn: HTMLButtonElement;
  private redirectBtn: HTMLButtonElement;
  private busy = false;
  private onSignIn: (preferRedirect: boolean) => Promise<void>;

  constructor(parent: HTMLElement, onSignIn: (preferRedirect: boolean) => Promise<void>) {
    this.onSignIn = onSignIn;

    this.el = document.createElement('section');
    this.el.className = 'overlay overlay-center is-visible';
    this.el.id = 'auth-overlay';
    this.el.setAttribute('aria-label', 'Sign in to Skyline Rush');
    this.el.innerHTML = `
      <div class="modal-card auth-card">
        <div class="brand-lockup auth-brand">
          <span class="brand-kicker">Horizon Physics Edition</span>
          <h1 class="brand-title">SKYLINE <span class="accent">RUSH</span></h1>
        </div>
        <p class="auth-copy">Sign in to save your profile, garage, stats, and race friends online.</p>
        <div class="auth-status" id="auth-status" hidden>Checking saved session…</div>
        <div class="mp-error" id="auth-error" role="alert" hidden></div>
        <div class="modal-actions">
          <button type="button" class="cta-btn auth-google-btn" id="btn-google-signin">
            <span class="auth-google-inner">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.3 14.7 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z"/>
              </svg>
              SIGN IN WITH GOOGLE
            </span>
          </button>
          <button type="button" class="secondary-btn small-btn" id="btn-google-redirect" hidden>
            <span>POPUP BLOCKED? USE REDIRECT</span>
          </button>
        </div>
      </div>
    `;
    parent.appendChild(this.el);

    this.statusEl = this.el.querySelector('#auth-status')!;
    this.errorEl = this.el.querySelector('#auth-error')!;
    this.googleBtn = this.el.querySelector('#btn-google-signin')!;
    this.redirectBtn = this.el.querySelector('#btn-google-redirect')!;

    this.googleBtn.addEventListener('click', () => {
      if (this.busy) return;
      void this.trigger(false);
    });
    this.redirectBtn.addEventListener('click', () => {
      if (this.busy) return;
      void this.trigger(true);
    });
  }

  private async trigger(preferRedirect: boolean): Promise<void> {
    this.busy = true;
    this.googleBtn.disabled = true;
    this.redirectBtn.disabled = true;
    this.setError('');
    this.setStatus(preferRedirect ? 'Redirecting to Google…' : 'Opening Google sign-in…');
    try {
      await this.onSignIn(preferRedirect);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed. Please try again.';
      this.setStatus('');
      this.setError(msg);
      this.redirectBtn.hidden = false;
    } finally {
      this.busy = false;
      this.googleBtn.disabled = false;
      this.redirectBtn.disabled = false;
    }
  }

  public setChecking(checking: boolean): void {
    this.googleBtn.disabled = checking;
    this.setStatus(checking ? 'Checking saved session…' : '');
  }

  public setStatus(msg: string): void {
    this.statusEl.textContent = msg;
    this.statusEl.hidden = !msg;
  }

  public setError(msg: string): void {
    this.errorEl.textContent = msg;
    this.errorEl.hidden = !msg;
  }

  public show(): void {
    this.el.classList.add('is-visible');
  }

  public hide(): void {
    this.el.classList.remove('is-visible');
  }
}
