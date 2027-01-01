/**
 * Decoupled Multiplayer Lobby UI module.
 * Owns only DOM state for Create Room, Join Room, Lobby, player name/color, and error banners.
 * Contains ZERO Three.js rendering logic.
 */

import {
  MULTIPLAYER_COLORS,
  MULTIPLAYER_TRACKS,
  NETWORK_CONFIG,
  NetworkError,
  getMissingFirebaseEnvKeys,
  loadSavedPlayerColor,
  loadSavedPlayerName,
  sanitizeRoomCode,
  savePlayerColor,
  savePlayerName,
  type RoomSnapshot,
} from './network';
import { getCarById, renderAvatarHtml } from './socialConfig';

export type LobbyScreen = 'hidden' | 'home' | 'create' | 'join' | 'room';

export interface LobbyCallbacks {
  onBackToMenu: () => void;
  onCreateRoom: (maxPlayers: 2 | 3 | 4, trackId: string, name: string, color: string) => Promise<void>;
  onJoinRoom: (code: string, name: string, color: string) => Promise<void>;
  onToggleReady: (ready: boolean) => Promise<void>;
  onStartRace: () => Promise<void>;
  onLeaveRoom: () => Promise<void>;
  onOpenGarage?: () => void;
  onOpenInviteFriends?: () => void;
}

export class LobbyUI {
  private container: HTMLElement;
  private cb: LobbyCallbacks;

  private homeEl: HTMLElement;
  private createEl: HTMLElement;
  private joinEl: HTMLElement;
  private roomEl: HTMLElement;

  private nameInput: HTMLInputElement;
  private colorBtns: HTMLButtonElement[] = [];
  private maxPlayerBtns: HTMLButtonElement[] = [];
  private trackBtns: HTMLButtonElement[] = [];
  private codeInput: HTMLInputElement;
  private errorHomeEl: HTMLElement;
  private errorCreateEl: HTMLElement;
  private errorJoinEl: HTMLElement;
  private errorRoomEl: HTMLElement;
  private connBannerEl: HTMLElement;

  private roomCodeEl: HTMLElement;
  private roomMetaEl: HTMLElement;
  private playerListEl: HTMLElement;
  private readyBtn: HTMLButtonElement;
  private startBtn: HTMLButtonElement;
  private copyBtn: HTMLButtonElement;
  private createConfirmBtn: HTMLButtonElement;
  private joinConfirmBtn: HTMLButtonElement;

  private selectedName = loadSavedPlayerName();
  private selectedColor = loadSavedPlayerColor();
  private selectedMaxPlayers: 2 | 3 | 4 = 4;
  private selectedTrackId = MULTIPLAYER_TRACKS[0].id;
  private currentSnap: RoomSnapshot | null = null;
  private busy = false;
  private currentScreen: LobbyScreen = 'hidden';

  constructor(parent: HTMLElement, isFirebaseConfigured: boolean, cb: LobbyCallbacks) {
    this.cb = cb;

    const colorSwatchesHtml = MULTIPLAYER_COLORS.map(
      (c) =>
        `<button type="button" class="mp-swatch" data-color="${c.hex}" title="${c.name}" aria-label="Car colour ${c.name}" style="background:${c.hex}"></button>`
    ).join('');

    const trackButtonsHtml = MULTIPLAYER_TRACKS.map(
      (t, idx) =>
        `<button type="button" class="mp-track-card${idx === 0 ? ' is-active' : ''}" data-track="${t.id}">
          <span class="mp-track-name">${t.label}</span>
          <span class="mp-track-detail">${t.detail}</span>
        </button>`
    ).join('');

    this.container = document.createElement('div');
    this.container.className = 'mp-root';
    this.container.innerHTML = `
      <section class="overlay overlay-center" id="mp-home" aria-label="Multiplayer Menu">
        <div class="modal-card mp-card">
          <div class="modal-header">
            <span class="modal-kicker">Online Racing</span>
            <h2 class="modal-title">MULTIPLAYER</h2>
          </div>

          <div class="mp-field">
            <label class="setting-heading" for="mp-name-input">Driver Name</label>
            <input id="mp-name-input" class="mp-input" type="text" maxlength="14" autocomplete="nickname" placeholder="Your racer name" />
          </div>

          <div class="mp-field">
            <div class="setting-heading">Car Colour</div>
            <div class="mp-swatches">${colorSwatchesHtml}</div>
          </div>

          <div class="mp-error" id="mp-home-error" role="alert" hidden></div>
          ${
            isFirebaseConfigured
              ? ''
              : (() => {
                  const missing = getMissingFirebaseEnvKeys().map((k) => `<code>${k}</code>`).join(', ');
                  return `<div class="mp-notice">
                    <strong>Firebase setup required (free Spark plan):</strong><br/>
                    Missing/invalid: ${missing || '<code>VITE_FIREBASE_*</code>'}<br/>
                    1. Enable <em>Authentication → Sign-in method → Anonymous</em>.<br/>
                    2. Create a <em>Realtime Database</em> &amp; publish <code>database.rules.json</code>.<br/>
                    3. Add the exact <code>VITE_FIREBASE_*</code> keys in Vercel Environment Variables (Production &amp; Preview) and redeploy.
                  </div>`;
                })()
          }

          <div class="modal-actions">
            <button type="button" class="cta-btn" id="mp-btn-open-create"><span>CREATE ROOM</span></button>
            <button type="button" class="secondary-btn" id="mp-btn-open-join"><span>JOIN ROOM</span></button>
            <button type="button" class="secondary-btn" id="mp-btn-home-back"><span>BACK</span></button>
          </div>
        </div>
      </section>

      <section class="overlay overlay-center" id="mp-create" aria-label="Create Room">
        <div class="modal-card mp-card">
          <div class="modal-header">
            <span class="modal-kicker">Host Race</span>
            <h2 class="modal-title">CREATE ROOM</h2>
          </div>

          <div class="mp-field">
            <div class="setting-heading">Max Players</div>
            <div class="pill-row">
              <button type="button" class="opt-pill" data-max="2"><span>2</span></button>
              <button type="button" class="opt-pill" data-max="3"><span>3</span></button>
              <button type="button" class="opt-pill is-active" data-max="4"><span>4</span></button>
            </div>
          </div>

          <div class="mp-field">
            <div class="setting-heading">Track &amp; Laps</div>
            <div class="mp-track-list">${trackButtonsHtml}</div>
          </div>

          <div class="mp-error" id="mp-create-error" role="alert" hidden></div>

          <div class="modal-actions">
            <button type="button" class="cta-btn" id="mp-btn-create-confirm"><span>CREATE</span></button>
            <button type="button" class="secondary-btn" id="mp-btn-create-back"><span>BACK</span></button>
          </div>
        </div>
      </section>

      <section class="overlay overlay-center" id="mp-join" aria-label="Join Room">
        <div class="modal-card mp-card">
          <div class="modal-header">
            <span class="modal-kicker">Enter Code</span>
            <h2 class="modal-title">JOIN ROOM</h2>
          </div>

          <div class="mp-field">
            <label class="setting-heading" for="mp-code-input">5-Character Room Code</label>
            <input id="mp-code-input" class="mp-input mp-code-input" type="text" maxlength="5" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="A7K9P" />
          </div>

          <div class="mp-error" id="mp-join-error" role="alert" hidden></div>

          <div class="modal-actions">
            <button type="button" class="cta-btn" id="mp-btn-join-confirm"><span>JOIN</span></button>
            <button type="button" class="secondary-btn" id="mp-btn-join-back"><span>BACK</span></button>
          </div>
        </div>
      </section>

      <section class="overlay overlay-center" id="mp-room" aria-label="Race Lobby">
        <div class="modal-card mp-card mp-lobby-card">
          <div class="modal-header">
            <span class="modal-kicker" id="mp-room-meta">SKYLINE SPRINT · 0 / 4</span>
            <div class="mp-code-banner">
              <span class="mp-code-label">CODE</span>
              <strong class="mp-code-value" id="mp-room-code">-----</strong>
            </div>
          </div>

          <div class="mp-share-row">
            <button type="button" class="secondary-btn small-btn" id="mp-btn-copy"><span>COPY CODE</span></button>
            <button type="button" class="secondary-btn small-btn" id="mp-btn-share"><span>SHARE</span></button>
            <button type="button" class="secondary-btn small-btn" id="mp-btn-invite"><span>INVITE</span></button>
            <button type="button" class="secondary-btn small-btn" id="mp-btn-garage"><span>GARAGE</span></button>
          </div>

          <div class="mp-conn-banner" id="mp-conn-banner" hidden>Reconnecting to server…</div>
          <div class="mp-error" id="mp-room-error" role="alert" hidden></div>

          <div class="mp-player-list" id="mp-player-list"></div>

          <div class="modal-actions">
            <button type="button" class="secondary-btn" id="mp-btn-ready"><span>READY</span></button>
            <button type="button" class="cta-btn" id="mp-btn-start-race" hidden><span>START RACE</span></button>
            <button type="button" class="secondary-btn" id="mp-btn-leave"><span>LEAVE ROOM</span></button>
          </div>
        </div>
      </section>
    `;

    parent.appendChild(this.container);

    this.homeEl = this.container.querySelector('#mp-home')!;
    this.createEl = this.container.querySelector('#mp-create')!;
    this.joinEl = this.container.querySelector('#mp-join')!;
    this.roomEl = this.container.querySelector('#mp-room')!;

    this.nameInput = this.container.querySelector('#mp-name-input')!;
    this.colorBtns = Array.from(this.container.querySelectorAll('.mp-swatch'));
    this.maxPlayerBtns = Array.from(this.container.querySelectorAll('[data-max]'));
    this.trackBtns = Array.from(this.container.querySelectorAll('[data-track]'));
    this.codeInput = this.container.querySelector('#mp-code-input')!;
    this.errorHomeEl = this.container.querySelector('#mp-home-error')!;
    this.errorCreateEl = this.container.querySelector('#mp-create-error')!;
    this.errorJoinEl = this.container.querySelector('#mp-join-error')!;
    this.errorRoomEl = this.container.querySelector('#mp-room-error')!;
    this.connBannerEl = this.container.querySelector('#mp-conn-banner')!;

    this.roomCodeEl = this.container.querySelector('#mp-room-code')!;
    this.roomMetaEl = this.container.querySelector('#mp-room-meta')!;
    this.playerListEl = this.container.querySelector('#mp-player-list')!;
    this.readyBtn = this.container.querySelector('#mp-btn-ready')!;
    this.startBtn = this.container.querySelector('#mp-btn-start-race')!;
    this.copyBtn = this.container.querySelector('#mp-btn-copy')!;
    this.createConfirmBtn = this.container.querySelector('#mp-btn-create-confirm')!;
    this.joinConfirmBtn = this.container.querySelector('#mp-btn-join-confirm')!;

    this.nameInput.value = this.selectedName;
    this.syncColorSelection();
    this.bindEvents();
  }

  private bindEvents(): void {
    this.nameInput.addEventListener('input', () => {
      this.selectedName = this.nameInput.value;
    });
    this.nameInput.addEventListener('change', () => {
      this.selectedName = savePlayerName(this.nameInput.value);
      this.nameInput.value = this.selectedName;
    });

    this.colorBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const hex = btn.dataset.color;
        if (!hex) return;
        this.selectedColor = hex;
        savePlayerColor(hex);
        this.syncColorSelection();
      });
    });

    this.maxPlayerBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.max);
        if (val === 2 || val === 3 || val === 4) {
          this.selectedMaxPlayers = val;
          this.maxPlayerBtns.forEach((b) => b.classList.toggle('is-active', Number(b.dataset.max) === val));
        }
      });
    });

    this.trackBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.dataset.track;
        if (!tid) return;
        this.selectedTrackId = tid;
        this.trackBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.track === tid));
      });
    });

    this.codeInput.addEventListener('input', () => {
      const clean = sanitizeRoomCode(this.codeInput.value);
      if (this.codeInput.value !== clean) this.codeInput.value = clean;
      this.hideError(this.errorJoinEl);
    });

    this.container.querySelector('#mp-btn-open-create')!.addEventListener('click', () => {
      this.selectedName = savePlayerName(this.nameInput.value);
      this.nameInput.value = this.selectedName;
      this.hideError(this.errorHomeEl);
      this.hideError(this.errorCreateEl);
      this.showScreen('create');
    });

    this.container.querySelector('#mp-btn-open-join')!.addEventListener('click', () => {
      this.selectedName = savePlayerName(this.nameInput.value);
      this.nameInput.value = this.selectedName;
      this.hideError(this.errorHomeEl);
      this.hideError(this.errorJoinEl);
      this.showScreen('join');
      this.codeInput.focus();
    });

    this.container.querySelector('#mp-btn-home-back')!.addEventListener('click', () => {
      this.showScreen('hidden');
      this.cb.onBackToMenu();
    });
    this.container.querySelector('#mp-btn-create-back')!.addEventListener('click', () => {
      this.hideError(this.errorCreateEl);
      this.showScreen('home');
    });
    this.container.querySelector('#mp-btn-join-back')!.addEventListener('click', () => {
      this.hideError(this.errorJoinEl);
      this.showScreen('home');
    });

    this.createConfirmBtn.addEventListener('click', () => {
      if (this.busy) return;
      void this.handleCreate();
    });

    this.joinConfirmBtn.addEventListener('click', () => {
      if (this.busy) return;
      void this.handleJoin();
    });

    this.copyBtn.addEventListener('click', () => {
      if (!this.currentSnap) return;
      void this.copyText(this.currentSnap.code, this.copyBtn, 'COPIED!', 'COPY CODE');
    });

    this.container.querySelector('#mp-btn-share')!.addEventListener('click', () => {
      if (!this.currentSnap) return;
      const text = `Join my Skyline Rush race! Room code: ${this.currentSnap.code}`;
      const url = `${window.location.origin}${window.location.pathname}?room=${this.currentSnap.code}`;
      if (navigator.share) {
        void navigator.share({ title: 'Skyline Rush', text, url }).catch(() => {
          void this.copyText(`${text} ${url}`, this.copyBtn, 'COPIED!', 'COPY CODE');
        });
      } else {
        void this.copyText(`${text} ${url}`, this.copyBtn, 'COPIED!', 'COPY CODE');
      }
    });

    this.container.querySelector('#mp-btn-invite')!.addEventListener('click', () => {
      this.cb.onOpenInviteFriends?.();
    });
    this.container.querySelector('#mp-btn-garage')!.addEventListener('click', () => {
      this.cb.onOpenGarage?.();
    });

    this.readyBtn.addEventListener('click', () => {
      if (!this.currentSnap || this.busy) return;
      const me = this.currentSnap.players.find((p) => p.uid === this.currentSnap!.localUid);
      void this.cb.onToggleReady(!(me?.ready ?? false));
    });

    this.startBtn.addEventListener('click', () => {
      if (!this.currentSnap || this.busy) return;
      void this.cb.onStartRace();
    });

    this.container.querySelector('#mp-btn-leave')!.addEventListener('click', () => {
      void this.cb.onLeaveRoom();
    });
  }

  private setButtonLabel(btn: HTMLButtonElement, label: string): void {
    const span = btn.querySelector('span');
    if (span) span.textContent = label;
    else btn.textContent = label;
  }

  private async handleCreate(): Promise<void> {
    this.busy = true;
    this.createConfirmBtn.disabled = true;
    this.setButtonLabel(this.createConfirmBtn, 'CREATING...');
    this.hideError(this.errorHomeEl);
    this.hideError(this.errorCreateEl);
    try {
      await this.cb.onCreateRoom(this.selectedMaxPlayers, this.selectedTrackId, this.selectedName, this.selectedColor);
    } catch (err) {
      const message = this.formatError(err);
      console.error('[Lobby] Create room failed:', err);
      this.showScreen('create');
      this.showError(this.errorCreateEl, message);
    } finally {
      this.busy = false;
      this.createConfirmBtn.disabled = false;
      this.setButtonLabel(this.createConfirmBtn, 'CREATE');
    }
  }

  private async handleJoin(): Promise<void> {
    this.busy = true;
    this.joinConfirmBtn.disabled = true;
    this.setButtonLabel(this.joinConfirmBtn, 'JOINING...');
    this.hideError(this.errorJoinEl);
    try {
      await this.cb.onJoinRoom(this.codeInput.value, this.selectedName, this.selectedColor);
    } catch (err) {
      const message = this.formatError(err);
      console.error('[Lobby] Join room failed:', err);
      this.showError(this.errorJoinEl, message);
    } finally {
      this.busy = false;
      this.joinConfirmBtn.disabled = false;
      this.setButtonLabel(this.joinConfirmBtn, 'JOIN');
    }
  }

  private formatError(err: unknown): string {
    if (err instanceof NetworkError) return err.message;
    if (err instanceof Error) return err.message;
    return 'Something went wrong. Please try again.';
  }

  private showError(el: HTMLElement, msg: string): void {
    el.textContent = msg;
    el.hidden = false;
  }

  private hideError(el: HTMLElement): void {
    el.hidden = true;
    el.textContent = '';
  }

  private syncColorSelection(): void {
    this.colorBtns.forEach((b) => {
      b.classList.toggle('is-active', b.dataset.color?.toLowerCase() === this.selectedColor.toLowerCase());
    });
  }

  private async copyText(text: string, btn: HTMLButtonElement, doneLabel: string, origLabel: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        // ignore
      }
      document.body.removeChild(ta);
    }
    const span = btn.querySelector('span');
    if (span) {
      span.textContent = doneLabel;
      window.setTimeout(() => {
        span.textContent = origLabel;
      }, 1500);
    }
  }

  public get screen(): LobbyScreen {
    return this.currentScreen;
  }

  public showScreen(screen: LobbyScreen): void {
    this.currentScreen = screen;
    this.homeEl.classList.toggle('is-visible', screen === 'home');
    this.createEl.classList.toggle('is-visible', screen === 'create');
    this.joinEl.classList.toggle('is-visible', screen === 'join');
    this.roomEl.classList.toggle('is-visible', screen === 'room');
  }

  public prefillRoomCodeAndOpen(code: string): void {
    this.codeInput.value = sanitizeRoomCode(code);
    this.showScreen('join');
  }

  public showRoomError(msg: string): void {
    this.showError(this.errorRoomEl, msg);
  }

  public setConnected(connected: boolean): void {
    this.connBannerEl.hidden = connected;
  }

  public setDefaultPlayerName(name: string): void {
    this.selectedName = name;
    this.nameInput.value = name;
  }

  public renderRoom(snap: RoomSnapshot): void {
    this.currentSnap = snap;
    this.roomCodeEl.textContent = snap.code;
    const trackDef = MULTIPLAYER_TRACKS.find((t) => t.id === snap.meta.trackId) ?? MULTIPLAYER_TRACKS[0];
    this.roomMetaEl.textContent = `${trackDef.label.toUpperCase()} · ${snap.players.length} / ${snap.meta.maxPlayers}`;
    this.connBannerEl.hidden = snap.connected;
    this.hideError(this.errorRoomEl);

    const listHtml = snap.players
      .map((p) => {
        const isMe = p.uid === snap.localUid;
        const statusCls = p.disconnected ? 'is-dc' : p.ready ? 'is-ready' : 'is-wait';
        const statusLabel = p.disconnected ? 'OFFLINE' : p.ready ? 'READY' : 'WAIT';
        const hostTag = p.isHost ? `<span class="mp-tag is-host">HOST</span>` : '';
        const meTag = isMe ? `<span class="mp-tag">YOU</span>` : '';
        const carName = getCarById(p.carId).name;
        return `
          <div class="mp-player-row sr-friend-row">
            ${renderAvatarHtml(p.avatarId, 32)}
            <span class="sr-friend-meta">
              <span class="mp-player-name"><span class="mp-color-dot" style="background:${p.color};display:inline-block;margin-right:6px;vertical-align:middle"></span>${this.escapeHtml(p.name)}</span>
              <small class="sr-friend-status">${this.escapeHtml(carName)}</small>
            </span>
            <span class="mp-tags">${hostTag}${meTag}<span class="mp-tag ${statusCls}">${statusLabel}</span></span>
          </div>
        `;
      })
      .join('');
    this.playerListEl.innerHTML = listHtml;

    const me = snap.players.find((p) => p.uid === snap.localUid);
    const readySpan = this.readyBtn.querySelector('span');
    if (readySpan) readySpan.textContent = me?.ready ? 'UNREADY' : 'READY';
    this.readyBtn.classList.toggle('is-ready-active', Boolean(me?.ready));

    const readyCount = snap.players.filter((p) => p.ready && !p.disconnected).length;
    this.startBtn.hidden = !snap.isHost;
    this.startBtn.disabled = readyCount < NETWORK_CONFIG.minReadyToStart;
    const startSpan = this.startBtn.querySelector('span');
    if (startSpan) {
      startSpan.textContent =
        readyCount < NETWORK_CONFIG.minReadyToStart
          ? `NEED ${NETWORK_CONFIG.minReadyToStart} READY (${readyCount})`
          : `START RACE (${readyCount}/${snap.players.length})`;
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
