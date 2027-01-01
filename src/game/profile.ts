/**
 * Profile data service + First-Time Setup & Profile Page UI.
 *
 * Works with Firebase Anonymous Auth and caches the profile in localStorage
 * so name, avatar, banner, stats, and selected car survive reloads seamlessly.
 *
 * Database paths:
 * - `users/{uid}`          — canonical profile & race stats (owner read/write only)
 * - `publicProfiles/{uid}` — public card (name, avatar, banner, selectedCarId)
 * - `usernames/{nameLower}`— uniqueness index mapping lowercase name -> uid
 */

import { get, ref, runTransaction, serverTimestamp, update, type Database } from 'firebase/database';
import { formatRtdbError, getFirebaseServices, withTimeout } from './auth';
import {
  PROFILE_BANNERS,
  RACING_AVATARS,
  SOCIAL_CONFIG,
  getBannerById,
  renderAvatarHtml,
  validateProfileName,
} from './socialConfig';

const OP_TIMEOUT_MS = 10_000;
export const PROFILE_CACHE_KEY = 'skyline_rush_profile_v1';

export interface ProfileStats {
  totalRaces: number;
  wins: number;
  /** Best lap / finish time in seconds (0 = none recorded yet). */
  bestLapSec: number;
}

export interface UserProfile {
  uid: string;
  name: string;
  nameLower: string;
  avatarId: string;
  bannerId: string;
  selectedCarId: string;
  stats: ProfileStats;
  createdAt: number;
  updatedAt: number;
}

export interface PublicProfile {
  uid: string;
  name: string;
  nameLower: string;
  avatarId: string;
  bannerId: string;
  selectedCarId: string;
}

export function formatLapTime(sec: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '--:--.--';
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  const whole = Math.floor(rem);
  const hundredths = Math.floor((rem - whole) * 100);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

function readCachedProfile(): UserProfile | null {
  try {
    const raw = localStorage.getItem(PROFILE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserProfile> & { stats?: Partial<ProfileStats> };
    if (!parsed.name) return null;
    return {
      uid: String(parsed.uid ?? ''),
      name: String(parsed.name),
      nameLower: String(parsed.nameLower || parsed.name.toLowerCase()),
      avatarId: String(parsed.avatarId || SOCIAL_CONFIG.defaultAvatarId),
      bannerId: String(parsed.bannerId || SOCIAL_CONFIG.defaultBannerId),
      selectedCarId: String(parsed.selectedCarId || SOCIAL_CONFIG.defaultCarId),
      stats: {
        totalRaces: Number(parsed.stats?.totalRaces ?? 0),
        wins: Number(parsed.stats?.wins ?? 0),
        bestLapSec: Number(parsed.stats?.bestLapSec ?? 0),
      },
      createdAt: Number(parsed.createdAt ?? 0),
      updatedAt: Number(parsed.updatedAt ?? 0),
    };
  } catch {
    return null;
  }
}

function writeCachedProfile(profile: UserProfile | null): void {
  try {
    if (!profile) {
      localStorage.removeItem(PROFILE_CACHE_KEY);
    } else {
      localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile));
    }
  } catch {
    // ignore storage quota / private mode errors
  }
}

export class ProfileService {
  private db: Database | null = null;
  public current: UserProfile | null = readCachedProfile();

  private getDb(): Database {
    if (!this.db) this.db = getFirebaseServices().db;
    return this.db;
  }

  public getCached(): UserProfile | null {
    return this.current;
  }

  public async loadProfile(uid: string): Promise<UserProfile | null> {
    const db = this.getDb();
    let snap;
    try {
      snap = await withTimeout(get(ref(db, `users/${uid}`)), OP_TIMEOUT_MS, 'Loading profile');
    } catch (err) {
      console.warn('[Profile] Remote load failed, using cached profile if available:', err);
      if (this.current) {
        this.current = { ...this.current, uid };
        writeCachedProfile(this.current);
      }
      return this.current;
    }

    if (!snap.exists()) {
      // If we have a cached local profile (e.g. from before reload/migration), sync it up to RTDB
      if (this.current?.name) {
        const migrated: UserProfile = { ...this.current, uid, updatedAt: Date.now() };
        this.current = migrated;
        writeCachedProfile(migrated);
        await this.syncProfileToDb(migrated).catch(() => undefined);
        return migrated;
      }
      return null;
    }

    const raw = snap.val() as Partial<UserProfile> & { stats?: Partial<ProfileStats> };
    if (!raw.name) {
      return this.current;
    }

    const cached = this.current;
    const remoteStats: ProfileStats = {
      totalRaces: Number(raw.stats?.totalRaces ?? 0),
      wins: Number(raw.stats?.wins ?? 0),
      bestLapSec: Number(raw.stats?.bestLapSec ?? 0),
    };
    const mergedBest = (() => {
      const a = remoteStats.bestLapSec;
      const b = cached?.stats.bestLapSec ?? 0;
      if (a > 0 && b > 0) return Math.min(a, b);
      return a > 0 ? a : b;
    })();

    const profile: UserProfile = {
      uid,
      name: raw.name,
      nameLower: raw.nameLower || raw.name.toLowerCase(),
      avatarId: raw.avatarId || SOCIAL_CONFIG.defaultAvatarId,
      bannerId: raw.bannerId || SOCIAL_CONFIG.defaultBannerId,
      selectedCarId: raw.selectedCarId || cached?.selectedCarId || SOCIAL_CONFIG.defaultCarId,
      stats: {
        totalRaces: Math.max(remoteStats.totalRaces, cached?.stats.totalRaces ?? 0),
        wins: Math.max(remoteStats.wins, cached?.stats.wins ?? 0),
        bestLapSec: mergedBest,
      },
      createdAt: Number(raw.createdAt ?? 0),
      updatedAt: Number(raw.updatedAt ?? 0),
    };
    this.current = profile;
    writeCachedProfile(profile);
    return profile;
  }

  private async syncProfileToDb(profile: UserProfile): Promise<void> {
    const db = this.getDb();
    const uid = profile.uid;
    const publicCard: PublicProfile = {
      uid,
      name: profile.name,
      nameLower: profile.nameLower,
      avatarId: profile.avatarId,
      bannerId: profile.bannerId,
      selectedCarId: profile.selectedCarId,
    };
    await withTimeout(
      update(ref(db), {
        [`users/${uid}`]: { ...profile, createdAt: profile.createdAt || serverTimestamp(), updatedAt: serverTimestamp() },
        [`publicProfiles/${uid}`]: publicCard,
        [`usernames/${profile.nameLower}`]: uid,
      }),
      OP_TIMEOUT_MS,
      'Syncing profile'
    );
  }

  public async isUsernameAvailable(
    rawName: string,
    currentUid?: string
  ): Promise<{ ok: boolean; clean: string; error?: string }> {
    const check = validateProfileName(rawName);
    if (!check.ok) return check;
    const db = this.getDb();
    const lower = check.clean.toLowerCase();
    try {
      const snap = await withTimeout(get(ref(db, `usernames/${lower}`)), OP_TIMEOUT_MS, 'Checking username');
      if (snap.exists() && snap.val() !== currentUid) {
        return { ok: false, clean: check.clean, error: `"${check.clean}" is already taken. Try another name.` };
      }
      return { ok: true, clean: check.clean };
    } catch (err) {
      return { ok: false, clean: check.clean, error: formatRtdbError(err, 'Could not check username availability') };
    }
  }

  public async createProfile(
    uid: string,
    rawName: string,
    avatarId: string,
    bannerId: string
  ): Promise<UserProfile> {
    const check = validateProfileName(rawName);
    if (!check.ok) throw new Error(check.error || 'Invalid profile name.');

    const nameLower = check.clean.toLowerCase();
    const now = Date.now();
    const selectedCarId = this.current?.selectedCarId || SOCIAL_CONFIG.defaultCarId;
    const stats: ProfileStats = this.current?.stats ?? { totalRaces: 0, wins: 0, bestLapSec: 0 };

    // When online with an anonymous UID, check uniqueness and save atomically in RTDB
    if (uid) {
      const avail = await this.isUsernameAvailable(rawName, uid);
      if (!avail.ok) throw new Error(avail.error || 'Invalid profile name.');
      const db = this.getDb();
      const profile: UserProfile = {
        uid,
        name: avail.clean,
        nameLower,
        avatarId,
        bannerId,
        selectedCarId,
        stats,
        createdAt: now,
        updatedAt: now,
      };
      const publicCard: PublicProfile = {
        uid,
        name: avail.clean,
        nameLower,
        avatarId,
        bannerId,
        selectedCarId,
      };
      try {
        await withTimeout(
          update(ref(db), {
            [`users/${uid}`]: { ...profile, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
            [`publicProfiles/${uid}`]: publicCard,
            [`usernames/${nameLower}`]: uid,
          }),
          OP_TIMEOUT_MS,
          'Creating profile'
        );
      } catch (err) {
        throw new Error(formatRtdbError(err, 'Could not save profile'));
      }
      this.current = profile;
      writeCachedProfile(profile);
      return profile;
    }

    // Offline fallback: persist locally in localStorage so player can keep racing
    const localProfile: UserProfile = {
      uid: '',
      name: check.clean,
      nameLower,
      avatarId,
      bannerId,
      selectedCarId,
      stats,
      createdAt: now,
      updatedAt: now,
    };
    this.current = localProfile;
    writeCachedProfile(localProfile);
    return localProfile;
  }

  public async updateProfile(
    rawName: string,
    avatarId: string,
    bannerId: string
  ): Promise<UserProfile> {
    if (!this.current) throw new Error('No active profile loaded.');
    const uid = this.current.uid;
    const oldLower = this.current.nameLower;

    const check = validateProfileName(rawName);
    if (!check.ok) throw new Error(check.error || 'Invalid profile name.');

    const newLower = check.clean.toLowerCase();

    if (uid) {
      const avail = await this.isUsernameAvailable(rawName, uid);
      if (!avail.ok) throw new Error(avail.error || 'Invalid profile name.');

      const db = this.getDb();
      const patch: Record<string, unknown> = {
        [`users/${uid}/name`]: avail.clean,
        [`users/${uid}/nameLower`]: newLower,
        [`users/${uid}/avatarId`]: avatarId,
        [`users/${uid}/bannerId`]: bannerId,
        [`users/${uid}/updatedAt`]: serverTimestamp(),
        [`publicProfiles/${uid}/name`]: avail.clean,
        [`publicProfiles/${uid}/nameLower`]: newLower,
        [`publicProfiles/${uid}/avatarId`]: avatarId,
        [`publicProfiles/${uid}/bannerId`]: bannerId,
      };
      if (newLower !== oldLower) {
        patch[`usernames/${newLower}`] = uid;
        patch[`usernames/${oldLower}`] = null;
      }
      try {
        await withTimeout(update(ref(db), patch), OP_TIMEOUT_MS, 'Updating profile');
      } catch (err) {
        throw new Error(formatRtdbError(err, 'Could not update profile'));
      }
    }

    this.current = {
      ...this.current,
      name: check.clean,
      nameLower: newLower,
      avatarId,
      bannerId,
      updatedAt: Date.now(),
    };
    writeCachedProfile(this.current);
    return this.current;
  }

  public async setSelectedCar(carId: string): Promise<void> {
    if (!this.current) return;
    const uid = this.current.uid;
    this.current = { ...this.current, selectedCarId: carId, updatedAt: Date.now() };
    writeCachedProfile(this.current);
    if (!uid) return;
    const db = this.getDb();
    try {
      await withTimeout(
        update(ref(db), {
          [`users/${uid}/selectedCarId`]: carId,
          [`users/${uid}/updatedAt`]: serverTimestamp(),
          [`publicProfiles/${uid}/selectedCarId`]: carId,
        }),
        OP_TIMEOUT_MS,
        'Saving selected car'
      );
    } catch (err) {
      console.warn('[Profile] Could not persist selected car remotely:', formatRtdbError(err, 'save failed'));
    }
  }

  public async recordRaceResult(result: { won: boolean; lapSec: number }): Promise<ProfileStats | null> {
    const cleanLap = Number.isFinite(result.lapSec) && result.lapSec > 5 ? Number(result.lapSec.toFixed(3)) : 0;

    // Always update local cache immediately so offline races are counted
    if (this.current) {
      const s = this.current.stats;
      const nextLocal: ProfileStats = {
        totalRaces: s.totalRaces + 1,
        wins: s.wins + (result.won ? 1 : 0),
        bestLapSec: cleanLap > 0 && (s.bestLapSec <= 0 || cleanLap < s.bestLapSec) ? cleanLap : s.bestLapSec,
      };
      this.current = { ...this.current, stats: nextLocal, updatedAt: Date.now() };
      writeCachedProfile(this.current);
    }

    if (!this.current?.uid) return this.current?.stats ?? null;

    const uid = this.current.uid;
    const db = this.getDb();
    try {
      const tx = await withTimeout(
        runTransaction(ref(db, `users/${uid}/stats`), (prev: Partial<ProfileStats> | null) => {
          const totalRaces = Number(prev?.totalRaces ?? 0) + 1;
          const wins = Number(prev?.wins ?? 0) + (result.won ? 1 : 0);
          const prevBest = Number(prev?.bestLapSec ?? 0);
          const bestLapSec = cleanLap > 0 && (prevBest <= 0 || cleanLap < prevBest) ? cleanLap : prevBest;
          return { totalRaces, wins, bestLapSec };
        }),
        OP_TIMEOUT_MS,
        'Updating race stats'
      );
      const updated = tx.snapshot.val() as ProfileStats;
      if (this.current) {
        this.current = { ...this.current, stats: updated };
        writeCachedProfile(this.current);
      }
      return updated;
    } catch (err) {
      console.warn('[Profile] Could not update race stats remotely:', formatRtdbError(err, 'stats update failed'));
      return this.current?.stats ?? null;
    }
  }
}

export interface ProfileUICallbacks {
  onCompleteSetup: (name: string, avatarId: string, bannerId: string) => Promise<void>;
  onSaveProfile: (name: string, avatarId: string, bannerId: string) => Promise<void>;
  onClose: () => void;
}

export class ProfileUI {
  private setupEl: HTMLElement;
  private pageEl: HTMLElement;
  private cb: ProfileUICallbacks;

  private setupNameInput: HTMLInputElement;
  private setupErrorEl: HTMLElement;
  private setupSubmitBtn: HTMLButtonElement;
  private setupAvatarGrid: HTMLElement;
  private setupBannerGrid: HTMLElement;
  private setupPreviewBanner: HTMLElement;
  private setupPreviewAvatar: HTMLElement;
  private setupPreviewName: HTMLElement;

  private pageBanner: HTMLElement;
  private pageAvatar: HTMLElement;
  private pageNameDisplay: HTMLElement;
  private pageRacesEl: HTMLElement;
  private pageWinsEl: HTMLElement;
  private pageBestEl: HTMLElement;
  private pageNameInput: HTMLInputElement;
  private pageAvatarGrid: HTMLElement;
  private pageBannerGrid: HTMLElement;
  private pageErrorEl: HTMLElement;
  private pageSuccessEl: HTMLElement;
  private pageSaveBtn: HTMLButtonElement;

  private selectedAvatarId: string = SOCIAL_CONFIG.defaultAvatarId;
  private selectedBannerId: string = SOCIAL_CONFIG.defaultBannerId;
  private busy = false;

  constructor(parent: HTMLElement, cb: ProfileUICallbacks) {
    this.cb = cb;

    const avatarHtml = RACING_AVATARS.map(
      (a) =>
        `<button type="button" class="sr-avatar-opt" data-avatar="${a.id}" title="${a.label}" aria-label="${a.label}">
          ${renderAvatarHtml(a.id, 42)}
        </button>`
    ).join('');

    const bannerHtml = PROFILE_BANNERS.map(
      (b) =>
        `<button type="button" class="sr-banner-opt" data-banner="${b.id}" title="${b.label}" aria-label="${b.label}" style="background:${b.css}"></button>`
    ).join('');

    const wrap = document.createElement('div');
    wrap.className = 'sr-profile-root';
    wrap.innerHTML = `
      <section class="overlay overlay-center" id="profile-setup-overlay" aria-label="First-Time Profile Setup">
        <div class="modal-card sr-wide-card">
          <div class="modal-header">
            <span class="modal-kicker">Welcome Driver</span>
            <h2 class="modal-title">CREATE PROFILE</h2>
          </div>

          <div class="sr-profile-hero" id="setup-preview-banner">
            <div id="setup-preview-avatar"></div>
            <div class="sr-hero-text">
              <strong id="setup-preview-name">DRIVER</strong>
              <span>New Skyline Rush Racer</span>
            </div>
          </div>

          <div class="mp-field">
            <label class="setting-heading" for="setup-name-input">Profile Name (3–16 chars, A–Z, 0–9, _)</label>
            <input id="setup-name-input" class="mp-input" type="text" maxlength="16" autocomplete="nickname" placeholder="Apex_Racer" />
          </div>

          <div class="mp-field">
            <div class="setting-heading">Choose Avatar (16)</div>
            <div class="sr-avatar-grid" id="setup-avatar-grid">${avatarHtml}</div>
          </div>

          <div class="mp-field">
            <div class="setting-heading">Choose Banner (8)</div>
            <div class="sr-banner-grid" id="setup-banner-grid">${bannerHtml}</div>
          </div>

          <div class="mp-error" id="setup-error" role="alert" hidden></div>

          <div class="modal-actions">
            <button type="button" class="cta-btn" id="btn-setup-submit"><span>START RACING</span></button>
          </div>
        </div>
      </section>

      <section class="overlay overlay-center" id="profile-page-overlay" aria-label="Driver Profile">
        <div class="modal-card sr-wide-card">
          <div class="modal-header sr-header-row">
            <div>
              <span class="modal-kicker">Driver Card</span>
              <h2 class="modal-title">PROFILE</h2>
            </div>
            <button type="button" class="secondary-btn small-btn" id="btn-profile-close"><span>CLOSE</span></button>
          </div>

          <div class="sr-profile-hero" id="profile-hero-banner">
            <div id="profile-hero-avatar"></div>
            <div class="sr-hero-text">
              <strong id="profile-hero-name">DRIVER</strong>
              <span>Skyline Rush Driver</span>
            </div>
          </div>

          <div class="stat-strip sr-stats-3">
            <div class="stat-tile"><div><div class="stat-label">Races</div><div class="stat-value" id="profile-stat-races">0</div></div></div>
            <div class="stat-tile"><div><div class="stat-label">Wins</div><div class="stat-value is-orange" id="profile-stat-wins">0</div></div></div>
            <div class="stat-tile"><div><div class="stat-label">Best Time</div><div class="stat-value is-cyan" id="profile-stat-best">--:--.--</div></div></div>
          </div>

          <div class="mp-field">
            <label class="setting-heading" for="profile-name-input">Rename (unique, free anytime)</label>
            <input id="profile-name-input" class="mp-input" type="text" maxlength="16" autocomplete="off" />
          </div>

          <div class="mp-field">
            <div class="setting-heading">Avatar</div>
            <div class="sr-avatar-grid" id="profile-avatar-grid">${avatarHtml}</div>
          </div>

          <div class="mp-field">
            <div class="setting-heading">Banner</div>
            <div class="sr-banner-grid" id="profile-banner-grid">${bannerHtml}</div>
          </div>

          <div class="mp-error" id="profile-error" role="alert" hidden></div>
          <div class="sr-success" id="profile-success" role="status" hidden></div>

          <div class="modal-actions">
            <button type="button" class="cta-btn" id="btn-profile-save"><span>SAVE CHANGES</span></button>
          </div>
        </div>
      </section>
    `;
    parent.appendChild(wrap);

    this.setupEl = wrap.querySelector('#profile-setup-overlay')!;
    this.pageEl = wrap.querySelector('#profile-page-overlay')!;

    this.setupNameInput = wrap.querySelector('#setup-name-input')!;
    this.setupErrorEl = wrap.querySelector('#setup-error')!;
    this.setupSubmitBtn = wrap.querySelector('#btn-setup-submit')!;
    this.setupAvatarGrid = wrap.querySelector('#setup-avatar-grid')!;
    this.setupBannerGrid = wrap.querySelector('#setup-banner-grid')!;
    this.setupPreviewBanner = wrap.querySelector('#setup-preview-banner')!;
    this.setupPreviewAvatar = wrap.querySelector('#setup-preview-avatar')!;
    this.setupPreviewName = wrap.querySelector('#setup-preview-name')!;

    this.pageBanner = wrap.querySelector('#profile-hero-banner')!;
    this.pageAvatar = wrap.querySelector('#profile-hero-avatar')!;
    this.pageNameDisplay = wrap.querySelector('#profile-hero-name')!;
    this.pageRacesEl = wrap.querySelector('#profile-stat-races')!;
    this.pageWinsEl = wrap.querySelector('#profile-stat-wins')!;
    this.pageBestEl = wrap.querySelector('#profile-stat-best')!;
    this.pageNameInput = wrap.querySelector('#profile-name-input')!;
    this.pageAvatarGrid = wrap.querySelector('#profile-avatar-grid')!;
    this.pageBannerGrid = wrap.querySelector('#profile-banner-grid')!;
    this.pageErrorEl = wrap.querySelector('#profile-error')!;
    this.pageSuccessEl = wrap.querySelector('#profile-success')!;
    this.pageSaveBtn = wrap.querySelector('#btn-profile-save')!;

    this.bindEvents();
    this.syncSelectors();
  }

  private bindEvents(): void {
    const bindGrid = (grid: HTMLElement, attr: 'avatar' | 'banner') => {
      grid.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest(`[data-${attr}]`) as HTMLElement | null;
        if (!btn) return;
        const id = btn.dataset[attr];
        if (!id) return;
        if (attr === 'avatar') this.selectedAvatarId = id;
        else this.selectedBannerId = id;
        this.syncSelectors();
      });
    };

    bindGrid(this.setupAvatarGrid, 'avatar');
    bindGrid(this.setupBannerGrid, 'banner');
    bindGrid(this.pageAvatarGrid, 'avatar');
    bindGrid(this.pageBannerGrid, 'banner');

    this.setupNameInput.addEventListener('input', () => {
      this.setupPreviewName.textContent = this.setupNameInput.value.trim() || 'DRIVER';
    });
    this.pageNameInput.addEventListener('input', () => {
      this.pageNameDisplay.textContent = this.pageNameInput.value.trim() || 'DRIVER';
      this.pageSuccessEl.hidden = true;
    });

    this.setupSubmitBtn.addEventListener('click', () => void this.handleSetup());
    this.pageSaveBtn.addEventListener('click', () => void this.handleSave());
    this.pageEl.querySelector('#btn-profile-close')!.addEventListener('click', () => {
      this.hideAll();
      this.cb.onClose();
    });
  }

  private async handleSetup(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.setupSubmitBtn.disabled = true;
    this.setBtnLabel(this.setupSubmitBtn, 'CREATING...');
    this.setupErrorEl.hidden = true;
    try {
      await this.cb.onCompleteSetup(this.setupNameInput.value, this.selectedAvatarId, this.selectedBannerId);
    } catch (err) {
      this.setupErrorEl.textContent = err instanceof Error ? err.message : 'Could not create profile.';
      this.setupErrorEl.hidden = false;
    } finally {
      this.busy = false;
      this.setupSubmitBtn.disabled = false;
      this.setBtnLabel(this.setupSubmitBtn, 'START RACING');
    }
  }

  private async handleSave(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.pageSaveBtn.disabled = true;
    this.setBtnLabel(this.pageSaveBtn, 'SAVING...');
    this.pageErrorEl.hidden = true;
    this.pageSuccessEl.hidden = true;
    try {
      await this.cb.onSaveProfile(this.pageNameInput.value, this.selectedAvatarId, this.selectedBannerId);
      this.pageSuccessEl.textContent = 'Profile saved!';
      this.pageSuccessEl.hidden = false;
    } catch (err) {
      this.pageErrorEl.textContent = err instanceof Error ? err.message : 'Could not save profile.';
      this.pageErrorEl.hidden = false;
    } finally {
      this.busy = false;
      this.pageSaveBtn.disabled = false;
      this.setBtnLabel(this.pageSaveBtn, 'SAVE CHANGES');
    }
  }

  private setBtnLabel(btn: HTMLButtonElement, label: string): void {
    const span = btn.querySelector('span');
    if (span) span.textContent = label;
  }

  private syncSelectors(): void {
    const banner = getBannerById(this.selectedBannerId);
    const avHtml = renderAvatarHtml(this.selectedAvatarId, 58, 'sr-avatar-hero');

    this.setupPreviewBanner.style.background = banner.css;
    this.setupPreviewAvatar.innerHTML = avHtml;
    this.pageBanner.style.background = banner.css;
    this.pageAvatar.innerHTML = avHtml;

    const mark = (grid: HTMLElement, attr: string, active: string) => {
      grid.querySelectorAll(`[data-${attr}]`).forEach((el) => {
        el.classList.toggle('is-active', (el as HTMLElement).dataset[attr] === active);
      });
    };
    mark(this.setupAvatarGrid, 'avatar', this.selectedAvatarId);
    mark(this.pageAvatarGrid, 'avatar', this.selectedAvatarId);
    mark(this.setupBannerGrid, 'banner', this.selectedBannerId);
    mark(this.pageBannerGrid, 'banner', this.selectedBannerId);
  }

  public showSetup(suggestedName = ''): void {
    this.setupErrorEl.hidden = true;
    this.selectedAvatarId = SOCIAL_CONFIG.defaultAvatarId;
    this.selectedBannerId = SOCIAL_CONFIG.defaultBannerId;
    const cleaned = suggestedName.replace(/[^A-Za-z0-9_]/g, '').slice(0, SOCIAL_CONFIG.usernameMaxLen);
    this.setupNameInput.value = cleaned.length >= 3 ? cleaned : '';
    this.setupPreviewName.textContent = this.setupNameInput.value || 'DRIVER';
    this.syncSelectors();
    this.pageEl.classList.remove('is-visible');
    this.setupEl.classList.add('is-visible');
  }

  public showProfile(profile: UserProfile): void {
    this.selectedAvatarId = profile.avatarId;
    this.selectedBannerId = profile.bannerId;
    this.pageNameInput.value = profile.name;
    this.pageNameDisplay.textContent = profile.name;
    this.pageRacesEl.textContent = String(profile.stats.totalRaces);
    this.pageWinsEl.textContent = String(profile.stats.wins);
    this.pageBestEl.textContent = formatLapTime(profile.stats.bestLapSec);
    this.pageErrorEl.hidden = true;
    this.pageSuccessEl.hidden = true;
    this.syncSelectors();
    this.setupEl.classList.remove('is-visible');
    this.pageEl.classList.add('is-visible');
  }

  public hideAll(): void {
    this.setupEl.classList.remove('is-visible');
    this.pageEl.classList.remove('is-visible');
  }
}
