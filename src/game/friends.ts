/**
 * Friends, Requests, Presence, and Race Invite system for Skyline Rush.
 *
 * Database paths:
 * - `friends/{uid}/{friendUid}`                — boolean friendship edge
 * - `friendRequests/{targetUid}/{senderUid}`   — incoming requests (pending/accepted/declined)
 * - `invites/{targetUid}/{inviteId}`           — live room invites
 * - `publicProfiles/{uid}`                     — public card + online presence + active room
 */

import {
  get,
  onDisconnect,
  onValue,
  push,
  ref,
  serverTimestamp,
  set,
  update,
  type Database,
  type Unsubscribe,
} from 'firebase/database';
import { formatRtdbError, getFirebaseServices, withTimeout } from './auth';
import type { PublicProfile, UserProfile } from './profile';
import { SOCIAL_CONFIG, renderAvatarHtml, sanitizeFriendCode } from './socialConfig';

const OP_TIMEOUT_MS = 10_000;

export interface FriendRequest {
  fromUid: string;
  fromName: string;
  fromAvatarId: string;
  status: 'pending' | 'accepted' | 'declined';
  createdAt: number;
}

export interface RaceInvite {
  id: string;
  fromUid: string;
  fromName: string;
  fromAvatarId: string;
  roomCode: string;
  trackId: string;
  createdAt: number;
  status: 'pending' | 'joined' | 'declined';
}

export interface FriendsState {
  friends: PublicProfile[];
  pendingRequests: FriendRequest[];
  activeInvite: RaceInvite | null;
}

export interface FriendsCallbacks {
  onStateChange: (state: FriendsState) => void;
  onJoinInvite: (roomCode: string) => Promise<void>;
  onJoinFriendRoom: (roomCode: string) => Promise<void>;
  onError?: (msg: string) => void;
}

export function isProfileOnline(p: Pick<PublicProfile, 'online' | 'lastSeen'>, nowMs = Date.now()): boolean {
  if (!p.online) return false;
  if (!p.lastSeen) return true;
  return nowMs - p.lastSeen < SOCIAL_CONFIG.offlineStaleMs;
}

export class FriendsService {
  private db: Database | null = null;
  private profile: UserProfile | null = null;
  private cb: FriendsCallbacks;

  private friendProfiles = new Map<string, PublicProfile>();
  private friendUnsubs = new Map<string, Unsubscribe>();
  private coreUnsubs: Unsubscribe[] = [];
  private pendingRequests: FriendRequest[] = [];
  private activeInvite: RaceInvite | null = null;
  private dismissedInviteIds = new Set<string>();
  private heartbeatTimer: number | null = null;
  private activeRoomCode = '';
  private activeRoomStatus = '';
  private serverOffsetMs = 0;

  constructor(cb: FriendsCallbacks) {
    this.cb = cb;
  }

  private getDb(): Database {
    if (!this.db) this.db = getFirebaseServices().db;
    return this.db;
  }

  public start(profile: UserProfile): void {
    this.stop();
    this.profile = profile;
    const db = this.getDb();
    const uid = profile.uid;

    // Track server clock offset for invite TTL accuracy
    this.coreUnsubs.push(
      onValue(ref(db, '.info/serverTimeOffset'), (snap) => {
        const val = snap.val();
        if (typeof val === 'number' && Number.isFinite(val)) this.serverOffsetMs = val;
      })
    );

    // Presence using .info/connected + onDisconnect
    this.coreUnsubs.push(
      onValue(ref(db, '.info/connected'), (snap) => {
        if (snap.val() !== true || !this.profile) return;
        const pubRef = ref(db, `publicProfiles/${uid}`);
        void onDisconnect(pubRef).update({
          online: false,
          lastSeen: serverTimestamp(),
          roomCode: '',
          roomStatus: '',
        });
        void update(pubRef, {
          online: true,
          lastSeen: serverTimestamp(),
          roomCode: this.activeRoomCode,
          roomStatus: this.activeRoomStatus,
        });
      })
    );

    this.heartbeatTimer = window.setInterval(() => {
      if (!this.profile) return;
      void update(ref(db, `publicProfiles/${uid}`), {
        online: true,
        lastSeen: serverTimestamp(),
      });
    }, SOCIAL_CONFIG.presenceHeartbeatMs);

    // Watch friendship edges & subscribe to each friend's public profile card
    this.coreUnsubs.push(
      onValue(
        ref(db, `friends/${uid}`),
        (snap) => {
          const data = (snap.val() ?? {}) as Record<string, boolean>;
          const activeIds = new Set(Object.keys(data).filter((k) => Boolean(data[k])));

          // Remove stale friend subscriptions
          for (const [fid, unsub] of Array.from(this.friendUnsubs.entries())) {
            if (!activeIds.has(fid)) {
              unsub();
              this.friendUnsubs.delete(fid);
              this.friendProfiles.delete(fid);
            }
          }

          // Subscribe to new friends
          for (const fid of activeIds) {
            if (this.friendUnsubs.has(fid)) continue;
            const unsub = onValue(
              ref(db, `publicProfiles/${fid}`),
              (fSnap) => {
                if (!fSnap.exists()) {
                  this.friendProfiles.delete(fid);
                } else {
                  const r = fSnap.val() as Partial<PublicProfile>;
                  this.friendProfiles.set(fid, {
                    uid: fid,
                    name: r.name || 'Racer',
                    nameLower: (r.nameLower || r.name || 'racer').toLowerCase(),
                    avatarId: r.avatarId || SOCIAL_CONFIG.defaultAvatarId,
                    bannerId: r.bannerId || SOCIAL_CONFIG.defaultBannerId,
                    selectedCarId: r.selectedCarId || SOCIAL_CONFIG.defaultCarId,
                    friendCode: r.friendCode || '',
                    online: Boolean(r.online),
                    lastSeen: Number(r.lastSeen ?? 0),
                    roomCode: r.roomCode || '',
                    roomStatus: r.roomStatus || '',
                  });
                }
                this.emit();
              },
              (err) => console.warn('[Friends] Profile watch error:', err)
            );
            this.friendUnsubs.set(fid, unsub);
          }
          this.emit();
        },
        (err) => this.cb.onError?.(formatRtdbError(err, 'Could not load friends'))
      )
    );

    // Watch incoming friend requests
    this.coreUnsubs.push(
      onValue(
        ref(db, `friendRequests/${uid}`),
        (snap) => {
          const data = (snap.val() ?? {}) as Record<string, Partial<FriendRequest>>;
          const list: FriendRequest[] = [];
          for (const [fromUid, r] of Object.entries(data)) {
            if (r.status !== 'pending') continue;
            list.push({
              fromUid,
              fromName: r.fromName || 'Racer',
              fromAvatarId: r.fromAvatarId || SOCIAL_CONFIG.defaultAvatarId,
              status: 'pending',
              createdAt: Number(r.createdAt ?? 0),
            });
          }
          list.sort((a, b) => b.createdAt - a.createdAt);
          this.pendingRequests = list;
          this.emit();
        },
        (err) => this.cb.onError?.(formatRtdbError(err, 'Could not load friend requests'))
      )
    );

    // Watch incoming race invites
    this.coreUnsubs.push(
      onValue(
        ref(db, `invites/${uid}`),
        (snap) => {
          const data = (snap.val() ?? {}) as Record<string, Partial<RaceInvite>>;
          const nowServer = Date.now() + this.serverOffsetMs;
          let newest: RaceInvite | null = null;
          for (const [id, r] of Object.entries(data)) {
            if (r.status !== 'pending' || this.dismissedInviteIds.has(id)) continue;
            const created = Number(r.createdAt ?? 0);
            if (created > 0 && nowServer - created > SOCIAL_CONFIG.inviteTtlMs) continue;
            if (!r.roomCode) continue;
            if (!newest || created > newest.createdAt) {
              newest = {
                id,
                fromUid: r.fromUid || '',
                fromName: r.fromName || 'A friend',
                fromAvatarId: r.fromAvatarId || SOCIAL_CONFIG.defaultAvatarId,
                roomCode: r.roomCode,
                trackId: r.trackId || 'skyline_sprint',
                createdAt: created,
                status: 'pending',
              };
            }
          }
          this.activeInvite = newest;
          this.emit();
        },
        (err) => console.warn('[Invites] Listener error:', err)
      )
    );
  }

  public updateLocalProfileRef(profile: UserProfile): void {
    this.profile = profile;
  }

  public setActiveRoom(roomCode: string, roomStatus: string): void {
    this.activeRoomCode = roomCode;
    this.activeRoomStatus = roomStatus;
    if (!this.profile) return;
    const db = this.getDb();
    void update(ref(db, `publicProfiles/${this.profile.uid}`), {
      roomCode,
      roomStatus,
      online: true,
      lastSeen: serverTimestamp(),
    }).catch(() => undefined);
  }

  public async goOffline(): Promise<void> {
    if (!this.profile) return;
    const db = this.getDb();
    const uid = this.profile.uid;
    try {
      await withTimeout(
        update(ref(db, `publicProfiles/${uid}`), {
          online: false,
          lastSeen: serverTimestamp(),
          roomCode: '',
          roomStatus: '',
        }),
        3000,
        'Going offline'
      );
    } catch {
      // best effort
    }
  }

  public getState(): FriendsState {
    const now = Date.now() + this.serverOffsetMs;
    const friends = Array.from(this.friendProfiles.values()).sort((a, b) => {
      const aOn = isProfileOnline(a, now) ? 1 : 0;
      const bOn = isProfileOnline(b, now) ? 1 : 0;
      if (aOn !== bOn) return bOn - aOn;
      return a.name.localeCompare(b.name);
    });
    return {
      friends,
      pendingRequests: this.pendingRequests.slice(),
      activeInvite: this.activeInvite,
    };
  }

  private emit(): void {
    this.cb.onStateChange(this.getState());
  }

  public async sendFriendRequest(query: string): Promise<string> {
    if (!this.profile) throw new Error('Sign in first.');
    const trimmed = query.trim();
    if (!trimmed) throw new Error('Enter a friend code or profile name.');

    const db = this.getDb();
    let targetUid: string | null = null;

    // 1) Try friend code lookup first if exact length
    const maybeCode = sanitizeFriendCode(trimmed);
    if (maybeCode.length === SOCIAL_CONFIG.friendCodeLength && maybeCode === trimmed.toUpperCase()) {
      try {
        const snap = await withTimeout(get(ref(db, `friendCodes/${maybeCode}`)), OP_TIMEOUT_MS, 'Looking up friend code');
        if (snap.exists()) targetUid = String(snap.val());
      } catch (err) {
        throw new Error(formatRtdbError(err, 'Could not search friend code'));
      }
    }

    // 2) Fall back to profile name lookup
    if (!targetUid) {
      const lower = trimmed.toLowerCase();
      try {
        const snap = await withTimeout(get(ref(db, `usernames/${lower}`)), OP_TIMEOUT_MS, 'Searching profile name');
        if (snap.exists()) targetUid = String(snap.val());
      } catch (err) {
        throw new Error(formatRtdbError(err, 'Could not search profile name'));
      }
    }

    if (!targetUid) throw new Error(`No player found for "${trimmed}".`);
    if (targetUid === this.profile.uid) throw new Error("You can't add yourself.");
    if (this.friendProfiles.has(targetUid)) throw new Error('Already in your friends list.');

    try {
      const reqRef = ref(db, `friendRequests/${targetUid}/${this.profile.uid}`);
      await withTimeout(
        set(reqRef, {
          fromUid: this.profile.uid,
          fromName: this.profile.name,
          fromAvatarId: this.profile.avatarId,
          status: 'pending',
          createdAt: serverTimestamp(),
        }),
        OP_TIMEOUT_MS,
        'Sending friend request'
      );
    } catch (err) {
      throw new Error(formatRtdbError(err, 'Could not send friend request'));
    }

    const pubSnap = await get(ref(db, `publicProfiles/${targetUid}`)).catch(() => null);
    const targetName = pubSnap?.exists() ? (pubSnap.val() as Partial<PublicProfile>).name || 'player' : 'player';
    return `Friend request sent to ${targetName}!`;
  }

  public async acceptRequest(fromUid: string): Promise<void> {
    if (!this.profile) return;
    const db = this.getDb();
    const myUid = this.profile.uid;
    try {
      await withTimeout(
        update(ref(db), {
          [`friendRequests/${myUid}/${fromUid}/status`]: 'accepted',
          [`friends/${myUid}/${fromUid}`]: true,
          [`friends/${fromUid}/${myUid}`]: true,
        }),
        OP_TIMEOUT_MS,
        'Accepting friend request'
      );
    } catch (err) {
      throw new Error(formatRtdbError(err, 'Could not accept friend request'));
    }
  }

  public async declineRequest(fromUid: string): Promise<void> {
    if (!this.profile) return;
    const db = this.getDb();
    try {
      await withTimeout(
        update(ref(db, `friendRequests/${this.profile.uid}/${fromUid}`), { status: 'declined' }),
        OP_TIMEOUT_MS,
        'Declining friend request'
      );
    } catch (err) {
      throw new Error(formatRtdbError(err, 'Could not decline friend request'));
    }
  }

  public async removeFriend(friendUid: string): Promise<void> {
    if (!this.profile) return;
    const db = this.getDb();
    const myUid = this.profile.uid;
    try {
      await withTimeout(
        update(ref(db), {
          [`friends/${myUid}/${friendUid}`]: null,
          [`friends/${friendUid}/${myUid}`]: null,
        }),
        OP_TIMEOUT_MS,
        'Removing friend'
      );
    } catch (err) {
      throw new Error(formatRtdbError(err, 'Could not remove friend'));
    }
  }

  public async sendRaceInvite(friendUid: string, roomCode: string, trackId: string): Promise<void> {
    if (!this.profile) throw new Error('Sign in first.');
    const db = this.getDb();
    try {
      const newRef = push(ref(db, `invites/${friendUid}`));
      await withTimeout(
        set(newRef, {
          fromUid: this.profile.uid,
          fromName: this.profile.name,
          fromAvatarId: this.profile.avatarId,
          roomCode,
          trackId,
          createdAt: serverTimestamp(),
          status: 'pending',
        }),
        OP_TIMEOUT_MS,
        'Sending race invite'
      );
    } catch (err) {
      throw new Error(formatRtdbError(err, 'Could not send invite'));
    }
  }

  public async respondInvite(inviteId: string, decision: 'joined' | 'declined'): Promise<void> {
    if (!this.profile) return;
    this.dismissedInviteIds.add(inviteId);
    if (this.activeInvite?.id === inviteId) {
      this.activeInvite = null;
      this.emit();
    }
    const db = this.getDb();
    try {
      await withTimeout(
        update(ref(db, `invites/${this.profile.uid}/${inviteId}`), { status: decision }),
        OP_TIMEOUT_MS,
        'Responding to invite'
      );
    } catch {
      // non-fatal
    }
  }

  public stop(): void {
    while (this.coreUnsubs.length > 0) {
      this.coreUnsubs.pop()?.();
    }
    for (const unsub of this.friendUnsubs.values()) unsub();
    this.friendUnsubs.clear();
    this.friendProfiles.clear();
    this.pendingRequests = [];
    this.activeInvite = null;
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}

export interface FriendsUICallbacks {
  onSendRequest: (query: string) => Promise<string>;
  onAcceptRequest: (fromUid: string) => Promise<void>;
  onDeclineRequest: (fromUid: string) => Promise<void>;
  onRemoveFriend: (friendUid: string) => Promise<void>;
  onJoinFriendRoom: (roomCode: string) => Promise<void>;
  onInviteFriend: (friendUid: string) => Promise<void>;
  onAcceptInvite: (invite: RaceInvite) => Promise<void>;
  onDeclineInvite: (invite: RaceInvite) => Promise<void>;
  onClose: () => void;
}

export class FriendsUI {
  private screenEl: HTMLElement;
  private inviteModalEl: HTMLElement;
  private toastEl: HTMLElement;
  private cb: FriendsUICallbacks;

  private myCodeEl: HTMLElement;
  private copyBtn: HTMLButtonElement;
  private addInput: HTMLInputElement;
  private addBtn: HTMLButtonElement;
  private errorEl: HTMLElement;
  private successEl: HTMLElement;
  private requestsListEl: HTMLElement;
  private requestsCountEl: HTMLElement;
  private friendsListEl: HTMLElement;
  private inviteListEl: HTMLElement;
  private inviteStatusEl: HTMLElement;
  private toastTextEl: HTMLElement;
  private toastAvatarEl: HTMLElement;
  private toastJoinBtn: HTMLButtonElement;
  private toastDeclineBtn: HTMLButtonElement;

  private myFriendCode = '';
  private currentInvite: RaceInvite | null = null;
  private currentState: FriendsState = { friends: [], pendingRequests: [], activeInvite: null };

  constructor(parent: HTMLElement, cb: FriendsUICallbacks) {
    this.cb = cb;

    const wrap = document.createElement('div');
    wrap.className = 'sr-friends-root';
    wrap.innerHTML = `
      <section class="overlay overlay-center" id="friends-overlay" aria-label="Friends">
        <div class="modal-card sr-wide-card">
          <div class="modal-header sr-header-row">
            <div>
              <span class="modal-kicker">Crew &amp; Online</span>
              <h2 class="modal-title">FRIENDS</h2>
            </div>
            <button type="button" class="secondary-btn small-btn" id="btn-friends-close"><span>CLOSE</span></button>
          </div>

          <div class="sr-code-bar">
            <span>My Friend Code: <strong id="friends-my-code">------</strong></span>
            <button type="button" class="sr-mini-btn" id="btn-friends-copy">COPY</button>
          </div>

          <div class="sr-add-row">
            <input id="friends-add-input" class="mp-input" type="text" maxlength="20" placeholder="Friend code or profile name" autocomplete="off" />
            <button type="button" class="cta-btn small-btn" id="btn-friends-add"><span>ADD</span></button>
          </div>

          <div class="mp-error" id="friends-error" role="alert" hidden></div>
          <div class="sr-success" id="friends-success" role="status" hidden></div>

          <div class="mp-field">
            <div class="setting-heading">Pending Requests <span class="sr-badge" id="friends-req-badge" hidden>0</span></div>
            <div class="mp-player-list" id="friends-req-list"></div>
          </div>

          <div class="mp-field">
            <div class="setting-heading">Friends List</div>
            <div class="mp-player-list" id="friends-list"></div>
          </div>
        </div>
      </section>

      <section class="overlay overlay-center" id="invite-friends-overlay" aria-label="Invite Friends">
        <div class="modal-card mp-card">
          <div class="modal-header sr-header-row">
            <div>
              <span class="modal-kicker">Lobby Invite</span>
              <h2 class="modal-title">INVITE CREW</h2>
            </div>
            <button type="button" class="secondary-btn small-btn" id="btn-invite-close"><span>DONE</span></button>
          </div>
          <div class="sr-success" id="invite-status" role="status" hidden></div>
          <div class="mp-player-list" id="invite-friends-list"></div>
        </div>
      </section>

      <div class="sr-invite-popup" id="invite-popup" role="alertdialog" aria-label="Race Invitation" hidden>
        <div id="invite-popup-avatar"></div>
        <div class="sr-invite-popup-body">
          <strong id="invite-popup-text">Friend invited you to a race</strong>
          <div class="sr-invite-popup-actions">
            <button type="button" class="cta-btn small-btn" id="btn-invite-accept"><span>JOIN</span></button>
            <button type="button" class="secondary-btn small-btn" id="btn-invite-decline"><span>DECLINE</span></button>
          </div>
        </div>
      </div>
    `;
    parent.appendChild(wrap);

    this.screenEl = wrap.querySelector('#friends-overlay')!;
    this.inviteModalEl = wrap.querySelector('#invite-friends-overlay')!;
    this.toastEl = wrap.querySelector('#invite-popup')!;
    this.myCodeEl = wrap.querySelector('#friends-my-code')!;
    this.copyBtn = wrap.querySelector('#btn-friends-copy')!;
    this.addInput = wrap.querySelector('#friends-add-input')!;
    this.addBtn = wrap.querySelector('#btn-friends-add')!;
    this.errorEl = wrap.querySelector('#friends-error')!;
    this.successEl = wrap.querySelector('#friends-success')!;
    this.requestsListEl = wrap.querySelector('#friends-req-list')!;
    this.requestsCountEl = wrap.querySelector('#friends-req-badge')!;
    this.friendsListEl = wrap.querySelector('#friends-list')!;
    this.inviteListEl = wrap.querySelector('#invite-friends-list')!;
    this.inviteStatusEl = wrap.querySelector('#invite-status')!;
    this.toastTextEl = wrap.querySelector('#invite-popup-text')!;
    this.toastAvatarEl = wrap.querySelector('#invite-popup-avatar')!;
    this.toastJoinBtn = wrap.querySelector('#btn-invite-accept')!;
    this.toastDeclineBtn = wrap.querySelector('#btn-invite-decline')!;

    this.bindEvents();
  }

  private bindEvents(): void {
    this.screenEl.querySelector('#btn-friends-close')!.addEventListener('click', () => {
      this.hide();
      this.cb.onClose();
    });
    this.inviteModalEl.querySelector('#btn-invite-close')!.addEventListener('click', () => {
      this.inviteModalEl.classList.remove('is-visible');
    });

    this.copyBtn.addEventListener('click', () => {
      if (!this.myFriendCode) return;
      void navigator.clipboard?.writeText(this.myFriendCode).catch(() => undefined);
      this.copyBtn.textContent = 'COPIED';
      window.setTimeout(() => {
        this.copyBtn.textContent = 'COPY';
      }, 1400);
    });

    this.addBtn.addEventListener('click', () => void this.handleAdd());
    this.addInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.handleAdd();
    });

    this.requestsListEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-action]') as HTMLButtonElement | null;
      if (!btn) return;
      const uid = btn.dataset.uid || '';
      if (!uid) return;
      btn.disabled = true;
      if (btn.dataset.action === 'accept') {
        void this.cb.onAcceptRequest(uid).catch((err) => this.showError(err));
      } else if (btn.dataset.action === 'decline') {
        void this.cb.onDeclineRequest(uid).catch((err) => this.showError(err));
      }
    });

    this.friendsListEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-action]') as HTMLButtonElement | null;
      if (!btn) return;
      if (btn.dataset.action === 'join' && btn.dataset.room) {
        btn.disabled = true;
        void this.cb.onJoinFriendRoom(btn.dataset.room).catch((err) => {
          this.showError(err);
          btn.disabled = false;
        });
      } else if (btn.dataset.action === 'remove' && btn.dataset.uid) {
        btn.disabled = true;
        void this.cb.onRemoveFriend(btn.dataset.uid).catch((err) => this.showError(err));
      }
    });

    this.inviteListEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-invite-uid]') as HTMLButtonElement | null;
      if (!btn) return;
      const uid = btn.dataset.inviteUid || '';
      const name = btn.dataset.inviteName || 'Friend';
      if (!uid) return;
      btn.disabled = true;
      void this.cb
        .onInviteFriend(uid)
        .then(() => {
          const span = btn.querySelector('span');
          if (span) span.textContent = 'SENT!';
          this.inviteStatusEl.textContent = `Invite sent to ${name}!`;
          this.inviteStatusEl.hidden = false;
        })
        .catch((err) => {
          btn.disabled = false;
          this.inviteStatusEl.textContent = err instanceof Error ? err.message : 'Failed to invite.';
          this.inviteStatusEl.hidden = false;
        });
    });

    this.toastJoinBtn.addEventListener('click', () => {
      const inv = this.currentInvite;
      if (!inv) return;
      this.toastJoinBtn.disabled = true;
      void this.cb
        .onAcceptInvite(inv)
        .catch((err) => {
          this.showError(err);
        })
        .finally(() => {
          this.toastJoinBtn.disabled = false;
        });
    });

    this.toastDeclineBtn.addEventListener('click', () => {
      const inv = this.currentInvite;
      if (!inv) return;
      void this.cb.onDeclineInvite(inv);
    });
  }

  private async handleAdd(): Promise<void> {
    this.addBtn.disabled = true;
    this.errorEl.hidden = true;
    this.successEl.hidden = true;
    try {
      const msg = await this.cb.onSendRequest(this.addInput.value);
      this.addInput.value = '';
      this.successEl.textContent = msg;
      this.successEl.hidden = false;
    } catch (err) {
      this.showError(err);
    } finally {
      this.addBtn.disabled = false;
    }
  }

  private showError(err: unknown): void {
    this.errorEl.textContent = err instanceof Error ? err.message : 'Action failed.';
    this.errorEl.hidden = false;
  }

  public setMyFriendCode(code: string): void {
    this.myFriendCode = code;
    this.myCodeEl.textContent = code || '------';
  }

  public render(state: FriendsState): void {
    this.currentState = state;
    const reqCount = state.pendingRequests.length;
    this.requestsCountEl.textContent = String(reqCount);
    this.requestsCountEl.hidden = reqCount === 0;

    if (reqCount === 0) {
      this.requestsListEl.innerHTML = `<div class="sr-empty">No pending requests.</div>`;
    } else {
      this.requestsListEl.innerHTML = state.pendingRequests
        .map(
          (r) => `
          <div class="mp-player-row sr-friend-row">
            ${renderAvatarHtml(r.fromAvatarId, 34)}
            <span class="mp-player-name">${this.escapeHtml(r.fromName)}</span>
            <span class="mp-tags">
              <button type="button" class="sr-mini-btn is-accept" data-action="accept" data-uid="${r.fromUid}">ACCEPT</button>
              <button type="button" class="sr-mini-btn is-decline" data-action="decline" data-uid="${r.fromUid}">DECLINE</button>
            </span>
          </div>`
        )
        .join('');
    }

    if (state.friends.length === 0) {
      this.friendsListEl.innerHTML = `<div class="sr-empty">No friends yet. Share your code above to add crew!</div>`;
    } else {
      const now = Date.now();
      this.friendsListEl.innerHTML = state.friends
        .map((f) => {
          const online = isProfileOnline(f, now);
          const inOpenRoom = Boolean(f.roomCode && f.roomStatus === 'lobby');
          const joinBtn = inOpenRoom
            ? `<button type="button" class="sr-mini-btn is-accept" data-action="join" data-room="${f.roomCode}">JOIN</button>`
            : '';
          return `
            <div class="mp-player-row sr-friend-row">
              <span class="sr-presence-wrap">
                ${renderAvatarHtml(f.avatarId, 36)}
                <i class="sr-dot${online ? ' is-online' : ''}" title="${online ? 'Online' : 'Offline'}"></i>
              </span>
              <span class="sr-friend-meta">
                <span class="mp-player-name">${this.escapeHtml(f.name)}</span>
                <small class="sr-friend-status">${inOpenRoom ? `In Lobby · ${f.roomCode}` : online ? 'Online' : 'Offline'}</small>
              </span>
              <span class="mp-tags">
                ${joinBtn}
                <button type="button" class="sr-mini-btn is-decline" data-action="remove" data-uid="${f.uid}">REMOVE</button>
              </span>
            </div>`;
        })
        .join('');
    }

    // Refresh lobby invite list if open
    if (this.inviteModalEl.classList.contains('is-visible')) {
      this.renderInviteList();
    }

    // Incoming invite popup
    this.currentInvite = state.activeInvite;
    if (state.activeInvite) {
      this.toastAvatarEl.innerHTML = renderAvatarHtml(state.activeInvite.fromAvatarId, 42);
      this.toastTextEl.textContent = `${state.activeInvite.fromName} invited you to a race`;
      this.toastEl.hidden = false;
    } else {
      this.toastEl.hidden = true;
    }
  }

  private renderInviteList(): void {
    const friends = this.currentState.friends;
    if (friends.length === 0) {
      this.inviteListEl.innerHTML = `<div class="sr-empty">Add friends first from the main menu to invite them here.</div>`;
      return;
    }
    const now = Date.now();
    this.inviteListEl.innerHTML = friends
      .map((f) => {
        const online = isProfileOnline(f, now);
        return `
          <div class="mp-player-row sr-friend-row">
            <span class="sr-presence-wrap">
              ${renderAvatarHtml(f.avatarId, 34)}
              <i class="sr-dot${online ? ' is-online' : ''}"></i>
            </span>
            <span class="sr-friend-meta">
              <span class="mp-player-name">${this.escapeHtml(f.name)}</span>
              <small class="sr-friend-status">${online ? 'Online' : 'Offline'}</small>
            </span>
            <button type="button" class="secondary-btn small-btn" data-invite-uid="${f.uid}" data-invite-name="${this.escapeHtml(f.name)}">
              <span>INVITE</span>
            </button>
          </div>`;
      })
      .join('');
  }

  public show(): void {
    this.errorEl.hidden = true;
    this.successEl.hidden = true;
    this.render(this.currentState);
    this.screenEl.classList.add('is-visible');
  }

  public showInviteModal(): void {
    this.inviteStatusEl.hidden = true;
    this.renderInviteList();
    this.inviteModalEl.classList.add('is-visible');
  }

  public hide(): void {
    this.screenEl.classList.remove('is-visible');
    this.inviteModalEl.classList.remove('is-visible');
  }

  private escapeHtml(str: string): string {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
}
