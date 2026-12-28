import type { CheckpointDef } from './track';

export interface InputState {
  left: boolean;
  right: boolean;
  brake: boolean;
  drift: boolean;
  nitro: boolean;
}

export type GraphicsQuality = 'low' | 'medium' | 'high';
export type Difficulty = 'easy' | 'medium' | 'hard';

export interface HudCallbacks {
  onStartRace: () => void;
  onToggleCamera: () => void;
  onToggleSound: () => void;
  onToggleVibration: () => void;
  onSetQuality: (q: GraphicsQuality) => void;
  onSetDifficulty: (d: Difficulty) => void;
  onPause: () => void;
  onResume: () => void;
  onRestart: () => void;
  onQuitToMenu: () => void;
}

export function formatRaceTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  const whole = Math.floor(rem);
  const hundredths = Math.floor((rem - whole) * 100);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

export class GameHud {
  public readonly input: InputState = {
    left: false,
    right: false,
    brake: false,
    drift: false,
    nitro: false,
  };

  private hudEl: HTMLElement;
  private menuEl: HTMLElement;
  private countdownEl: HTMLElement;
  private countdownValueEl: HTMLElement;
  private pauseEl: HTMLElement;
  private finishEl: HTMLElement;

  private posNumEl: HTMLElement;
  private progressFillEl: HTMLElement;
  private tickEls: HTMLElement[] = [];
  private zoneEl: HTMLElement;
  private timerEl: HTMLElement;
  private alertEl: HTMLElement;
  private alertTextEl: HTMLElement;
  private cpFlashEl: HTMLElement;
  private cpFlashTextEl: HTMLElement;

  private speedValEl: HTMLElement;
  private gearEl: HTMLElement;
  private rpmSegs: HTMLElement[] = [];
  private nitroFillEl: HTMLElement;

  private camBtn: HTMLButtonElement;
  private soundBtn: HTMLButtonElement;
  private menuSoundBtn: HTMLButtonElement;
  private menuVibBtn: HTMLButtonElement;
  private qualityBtns: HTMLButtonElement[] = [];
  private diffBtns: HTMLButtonElement[] = [];
  private nitroBtn: HTMLButtonElement;
  private btnMap: Record<keyof InputState, HTMLButtonElement>;

  private menuBestEl: HTMLElement;
  private finishPosEl: HTMLElement;
  private finishTimeEl: HTMLElement;
  private finishBestEl: HTMLElement;
  private finishNewBestEl: HTMLElement;

  private alertTimer = 0;
  private cpFlashTimer = 0;
  private activePointers = new Map<number, keyof InputState>();
  private keyInputs: Record<keyof InputState, boolean> = {
    left: false,
    right: false,
    brake: false,
    drift: false,
    nitro: false,
  };
  private touchInputs: Record<keyof InputState, boolean> = {
    left: false,
    right: false,
    brake: false,
    drift: false,
    nitro: false,
  };

  constructor(root: HTMLElement, checkpoints: CheckpointDef[], finishS: number, cb: HudCallbacks) {
    const tickHtml = checkpoints
      .map((cp) => {
        const pct = (cp.s / finishS) * 100;
        return `<span class="progress-tick" style="left:${pct.toFixed(1)}%"></span>`;
      })
      .join('');

    const rpmHtml = Array.from({ length: 22 }, (_, i) => {
      const redline = i >= 17 ? ' is-redline' : '';
      return `<span class="rpm-seg${redline}"></span>`;
    }).join('');

    root.innerHTML = `
      <div class="hud" id="hud">
        <div class="hud-top">
          <div class="hud-top-row">
            <div class="pos-block" aria-live="polite">
              <span class="pos-num" id="hud-pos">03</span>
              <span class="pos-total">/ 04</span>
            </div>
            <div class="hud-actions">
              <button type="button" class="slant-btn" id="btn-cam" aria-label="Switch camera">
                <span>CAM</span>
              </button>
              <button type="button" class="slant-btn" id="btn-sound" aria-label="Toggle sound">
                <span>SFX</span>
              </button>
              <button type="button" class="slant-btn" id="btn-pause" aria-label="Pause race">
                <span aria-hidden="true">II</span>
              </button>
            </div>
          </div>

          <div class="progress-wrap" aria-label="Race progress">
            <div class="progress-track">
              <div class="progress-fill" id="progress-fill"></div>
            </div>
            <div class="progress-ticks">
              <span class="progress-tick is-passed" style="left:0%"></span>
              ${tickHtml}
              <span class="progress-tick" style="left:100%"></span>
            </div>
          </div>

          <div class="hud-meta-row">
            <span class="hud-zone" id="hud-zone">01 / HARBOUR</span>
            <span class="hud-timer" id="hud-timer">00:00.00</span>
          </div>

          <div class="alert-slot">
            <div class="alert-banner" id="hud-alert" role="status" aria-live="polite">
              <span id="hud-alert-text">OVERTAKE +1</span>
            </div>
          </div>
        </div>

        <div class="checkpoint-flash" id="cp-flash" aria-hidden="true">
          <span id="cp-flash-text">03 / BAY</span>
        </div>

        <div class="hud-bottom">
          <div class="speed-cluster">
            <div class="speed-top">
              <span class="speed-value" id="hud-speed">0</span>
              <div class="speed-side">
                <div class="gear-box"><span id="hud-gear">1</span></div>
                <span class="speed-unit">KM/H</span>
              </div>
            </div>
            <div class="rpm-bar" id="rpm-bar">${rpmHtml}</div>
            <div class="nitro-row">
              <span class="nitro-label">N2O</span>
              <div class="nitro-track">
                <div class="nitro-fill" id="nitro-fill"></div>
              </div>
            </div>
          </div>

          <div class="controls-row">
            <div class="controls-left">
              <button type="button" class="ctrl-btn" id="btn-left" data-ctrl="left" aria-label="Steer left">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5l-9 7 9 7z"/></svg>
              </button>
              <button type="button" class="ctrl-btn" id="btn-right" data-ctrl="right" aria-label="Steer right">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l9 7-9 7z"/></svg>
              </button>
            </div>

            <div class="controls-right">
              <button type="button" class="ctrl-btn ctrl-btn-drift" id="btn-drift" data-ctrl="drift">
                <span>DRIFT</span>
              </button>
              <div class="controls-right-bottom">
                <button type="button" class="ctrl-btn" id="btn-brake" data-ctrl="brake">
                  <span>BRAKE</span>
                </button>
                <button type="button" class="ctrl-btn ctrl-btn-nitro is-ready" id="btn-nitro" data-ctrl="nitro">
                  <span>NITRO</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="countdown-overlay" id="countdown-overlay" aria-live="assertive">
        <div class="countdown-value" id="countdown-value">3</div>
      </div>

      <section class="overlay is-visible" id="menu-overlay" aria-label="Start Menu">
        <div class="menu-top">
          <div class="brand-lockup">
            <span class="brand-kicker">Golden Hour Sprint</span>
            <h1 class="brand-title">SKYLINE <span class="accent">RUSH</span></h1>
          </div>
          <div class="menu-top-actions">
            <button type="button" class="slant-btn" id="menu-vib-btn" aria-label="Toggle vibration">
              <span>VIB ON</span>
            </button>
            <button type="button" class="slant-btn" id="menu-sound-btn" aria-label="Toggle sound">
              <span>SFX ON</span>
            </button>
          </div>
        </div>

        <div class="menu-bottom">
          <div class="stat-strip">
            <div class="stat-tile">
              <div>
                <div class="stat-label">Best Time</div>
                <div class="stat-value is-cyan" id="menu-best">--:--.--</div>
              </div>
            </div>
            <div class="stat-tile">
              <div>
                <div class="stat-label">Sprint</div>
                <div class="stat-value is-orange">4 GATES</div>
              </div>
            </div>
          </div>
          <div class="menu-opts-row">
            <div class="opt-group" role="group" aria-label="Graphics quality">
              <span class="opt-label">GFX</span>
              <button type="button" class="opt-pill" data-quality="low"><span>LOW</span></button>
              <button type="button" class="opt-pill is-active" data-quality="medium"><span>MED</span></button>
              <button type="button" class="opt-pill" data-quality="high"><span>HIGH</span></button>
            </div>
            <div class="opt-group" role="group" aria-label="Difficulty">
              <span class="opt-label">AI</span>
              <button type="button" class="opt-pill is-diff" data-diff="easy"><span>EASY</span></button>
              <button type="button" class="opt-pill is-diff is-active" data-diff="medium"><span>MED</span></button>
              <button type="button" class="opt-pill is-diff" data-diff="hard"><span>HARD</span></button>
            </div>
          </div>
          <button type="button" class="cta-btn" id="btn-start">
            <span>START RACE</span>
          </button>
          <div class="menu-footnote">
            <span>Auto-accel &middot; Drift builds N2O &amp; combo &middot; Best-lap Ghost</span>
            <span>"Orange Track Special" by <a href="https://vinish.dev/free-3d-models/" target="_blank" rel="noopener noreferrer">vinish.dev</a>, CC BY 4.0</span>
          </div>
        </div>
      </section>

      <section class="overlay overlay-center" id="pause-overlay" aria-label="Paused">
        <div class="modal-card">
          <div class="modal-header">
            <span class="modal-kicker">Race Paused</span>
            <h2 class="modal-title">PAUSED</h2>
          </div>
          <div class="modal-actions">
            <button type="button" class="cta-btn" id="btn-resume"><span>RESUME</span></button>
            <button type="button" class="secondary-btn" id="btn-restart"><span>RESTART</span></button>
            <button type="button" class="secondary-btn" id="btn-quit"><span>QUIT</span></button>
          </div>
        </div>
      </section>

      <section class="overlay overlay-center" id="finish-overlay" aria-label="Race Finished">
        <div class="modal-card">
          <div class="modal-header">
            <span class="modal-kicker">Finish Line</span>
            <h2 class="modal-title">RACE COMPLETE</h2>
          </div>
          <div class="finish-pos-hero">
            <span class="big" id="finish-pos">01</span>
            <span class="sub">/ 04</span>
          </div>
          <div class="new-best-tag" id="finish-new-best" hidden><span>NEW BEST TIME</span></div>
          <div class="stat-strip">
            <div class="stat-tile">
              <div>
                <div class="stat-label">Race Time</div>
                <div class="stat-value" id="finish-time">00:00.00</div>
              </div>
            </div>
            <div class="stat-tile">
              <div>
                <div class="stat-label">Best Time</div>
                <div class="stat-value is-cyan" id="finish-best">--:--.--</div>
              </div>
            </div>
          </div>
          <div class="modal-actions">
            <button type="button" class="cta-btn" id="btn-race-again"><span>RACE AGAIN</span></button>
            <button type="button" class="secondary-btn" id="btn-finish-menu"><span>MENU</span></button>
          </div>
        </div>
      </section>
    `;

    this.hudEl = root.querySelector('#hud')!;
    this.menuEl = root.querySelector('#menu-overlay')!;
    this.countdownEl = root.querySelector('#countdown-overlay')!;
    this.countdownValueEl = root.querySelector('#countdown-value')!;
    this.pauseEl = root.querySelector('#pause-overlay')!;
    this.finishEl = root.querySelector('#finish-overlay')!;

    this.posNumEl = root.querySelector('#hud-pos')!;
    this.progressFillEl = root.querySelector('#progress-fill')!;
    this.tickEls = Array.from(root.querySelectorAll('.progress-tick'));
    this.zoneEl = root.querySelector('#hud-zone')!;
    this.timerEl = root.querySelector('#hud-timer')!;
    this.alertEl = root.querySelector('#hud-alert')!;
    this.alertTextEl = root.querySelector('#hud-alert-text')!;
    this.cpFlashEl = root.querySelector('#cp-flash')!;
    this.cpFlashTextEl = root.querySelector('#cp-flash-text')!;

    this.speedValEl = root.querySelector('#hud-speed')!;
    this.gearEl = root.querySelector('#hud-gear')!;
    this.rpmSegs = Array.from(root.querySelectorAll('.rpm-seg'));
    this.nitroFillEl = root.querySelector('#nitro-fill')!;

    this.camBtn = root.querySelector('#btn-cam')!;
    this.soundBtn = root.querySelector('#btn-sound')!;
    this.menuSoundBtn = root.querySelector('#menu-sound-btn')!;
    this.menuVibBtn = root.querySelector('#menu-vib-btn')!;
    this.qualityBtns = Array.from(root.querySelectorAll('[data-quality]'));
    this.diffBtns = Array.from(root.querySelectorAll('[data-diff]'));
    this.nitroBtn = root.querySelector('#btn-nitro')!;

    this.btnMap = {
      left: root.querySelector('#btn-left')!,
      right: root.querySelector('#btn-right')!,
      brake: root.querySelector('#btn-brake')!,
      drift: root.querySelector('#btn-drift')!,
      nitro: this.nitroBtn,
    };

    this.menuBestEl = root.querySelector('#menu-best')!;
    this.finishPosEl = root.querySelector('#finish-pos')!;
    this.finishTimeEl = root.querySelector('#finish-time')!;
    this.finishBestEl = root.querySelector('#finish-best')!;
    this.finishNewBestEl = root.querySelector('#finish-new-best')!;

    // Wire action buttons
    root.querySelector('#btn-start')!.addEventListener('click', cb.onStartRace);
    this.camBtn.addEventListener('click', cb.onToggleCamera);
    this.soundBtn.addEventListener('click', cb.onToggleSound);
    this.menuSoundBtn.addEventListener('click', cb.onToggleSound);
    this.menuVibBtn.addEventListener('click', cb.onToggleVibration);
    this.qualityBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.dataset.quality as GraphicsQuality;
        this.setQuality(q);
        cb.onSetQuality(q);
      });
    });
    this.diffBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = btn.dataset.diff as Difficulty;
        this.setDifficulty(d);
        cb.onSetDifficulty(d);
      });
    });
    root.querySelector('#btn-pause')!.addEventListener('click', cb.onPause);
    root.querySelector('#btn-resume')!.addEventListener('click', cb.onResume);
    root.querySelector('#btn-restart')!.addEventListener('click', cb.onRestart);
    root.querySelector('#btn-quit')!.addEventListener('click', cb.onQuitToMenu);
    root.querySelector('#btn-race-again')!.addEventListener('click', cb.onRestart);
    root.querySelector('#btn-finish-menu')!.addEventListener('click', cb.onQuitToMenu);

    // Multi-touch pointer bindings on driving controls
    (Object.keys(this.btnMap) as (keyof InputState)[]).forEach((ctrl) => {
      const btn = this.btnMap[ctrl];
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        btn.setPointerCapture?.(e.pointerId);
        this.activePointers.set(e.pointerId, ctrl);
        this.recomputeTouch();
      });
      const release = (e: PointerEvent) => {
        if (this.activePointers.has(e.pointerId)) {
          this.activePointers.delete(e.pointerId);
          this.recomputeTouch();
        }
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
    });

    // Keyboard bindings for desktop play & verification
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const code = e.code;
      if (code === 'ArrowLeft' || code === 'KeyA') this.keyInputs.left = true;
      else if (code === 'ArrowRight' || code === 'KeyD') this.keyInputs.right = true;
      else if (code === 'ArrowDown' || code === 'KeyS') this.keyInputs.brake = true;
      else if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'Space') {
        e.preventDefault();
        this.keyInputs.drift = true;
      } else if (code === 'KeyN' || code === 'KeyW' || code === 'ArrowUp' || code === 'KeyX') {
        this.keyInputs.nitro = true;
      } else if (code === 'KeyC') cb.onToggleCamera();
      else if (code === 'KeyM') cb.onToggleSound();
      else if (code === 'KeyP' || code === 'Escape') cb.onPause();
      this.syncInput();
    });

    window.addEventListener('keyup', (e) => {
      const code = e.code;
      if (code === 'ArrowLeft' || code === 'KeyA') this.keyInputs.left = false;
      else if (code === 'ArrowRight' || code === 'KeyD') this.keyInputs.right = false;
      else if (code === 'ArrowDown' || code === 'KeyS') this.keyInputs.brake = false;
      else if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'Space') this.keyInputs.drift = false;
      else if (code === 'KeyN' || code === 'KeyW' || code === 'ArrowUp' || code === 'KeyX') this.keyInputs.nitro = false;
      this.syncInput();
    });

    window.addEventListener('blur', () => this.clearInputs());
  }

  private recomputeTouch(): void {
    this.touchInputs.left = false;
    this.touchInputs.right = false;
    this.touchInputs.brake = false;
    this.touchInputs.drift = false;
    this.touchInputs.nitro = false;
    for (const ctrl of this.activePointers.values()) {
      this.touchInputs[ctrl] = true;
    }
    this.syncInput();
  }

  private syncInput(): void {
    (Object.keys(this.input) as (keyof InputState)[]).forEach((k) => {
      const pressed = this.touchInputs[k] || this.keyInputs[k];
      this.input[k] = pressed;
      this.btnMap[k].classList.toggle('is-pressed', pressed);
    });
  }

  public clearInputs(): void {
    this.activePointers.clear();
    (Object.keys(this.input) as (keyof InputState)[]).forEach((k) => {
      this.touchInputs[k] = false;
      this.keyInputs[k] = false;
      this.input[k] = false;
      this.btnMap[k].classList.remove('is-pressed');
    });
  }

  public setMode(mode: 'menu' | 'countdown' | 'racing' | 'paused' | 'finished'): void {
    this.menuEl.classList.toggle('is-visible', mode === 'menu');
    this.hudEl.classList.toggle('is-visible', mode === 'countdown' || mode === 'racing' || mode === 'paused');
    this.countdownEl.classList.toggle('is-visible', mode === 'countdown');
    this.pauseEl.classList.toggle('is-visible', mode === 'paused');
    this.finishEl.classList.toggle('is-visible', mode === 'finished');
    if (mode !== 'racing') this.clearInputs();
  }

  public setCountdown(text: string, isGo: boolean): void {
    this.countdownValueEl.textContent = text;
    this.countdownValueEl.classList.toggle('is-go', isGo);
    this.countdownValueEl.classList.remove('is-pop');
    void this.countdownValueEl.offsetWidth;
    this.countdownValueEl.classList.add('is-pop');
  }

  public setBestTime(sec: number | null): void {
    this.menuBestEl.textContent = sec === null ? '--:--.--' : formatRaceTime(sec);
  }

  public setSoundMuted(muted: boolean): void {
    this.soundBtn.classList.toggle('is-muted', muted);
    this.soundBtn.querySelector('span')!.textContent = muted ? 'MUTE' : 'SFX';
    this.menuSoundBtn.classList.toggle('is-muted', muted);
    this.menuSoundBtn.querySelector('span')!.textContent = muted ? 'SFX OFF' : 'SFX ON';
  }

  public setVibrationEnabled(enabled: boolean): void {
    this.menuVibBtn.classList.toggle('is-muted', !enabled);
    this.menuVibBtn.querySelector('span')!.textContent = enabled ? 'VIB ON' : 'VIB OFF';
  }

  public setQuality(q: GraphicsQuality): void {
    this.qualityBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.quality === q);
    });
  }

  public setDifficulty(d: Difficulty): void {
    this.diffBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.diff === d);
    });
  }

  public setCameraLabel(label: string): void {
    this.camBtn.querySelector('span')!.textContent = label;
  }

  public showAlert(text: string, tone: 'cyan' | 'orange', duration = 1.45): void {
    this.alertTextEl.textContent = text;
    this.alertEl.classList.remove('is-cyan', 'is-orange');
    this.alertEl.classList.add(tone === 'cyan' ? 'is-cyan' : 'is-orange', 'is-visible');
    this.alertTimer = duration;
  }

  public showCheckpointFlash(label: string): void {
    this.cpFlashTextEl.textContent = label;
    this.cpFlashEl.classList.add('is-visible');
    this.cpFlashTimer = 1.65;
  }

  public showFinish(position: number, raceTime: number, bestTime: number, isNewBest: boolean): void {
    this.finishPosEl.textContent = String(position).padStart(2, '0');
    this.finishTimeEl.textContent = formatRaceTime(raceTime);
    this.finishBestEl.textContent = formatRaceTime(bestTime);
    this.finishNewBestEl.hidden = !isNewBest;
  }

  public updateTelemetry(
    dt: number,
    position: number,
    speedKmh: number,
    gear: number,
    rpmNorm: number,
    nitro: number,
    progress: number,
    passedCheckpoints: number,
    zoneLabel: string,
    raceTime: number
  ): void {
    this.posNumEl.textContent = String(position).padStart(2, '0');
    this.speedValEl.textContent = String(Math.round(speedKmh));
    this.gearEl.textContent = String(gear);
    this.progressFillEl.style.width = `${(progress * 100).toFixed(2)}%`;
    this.zoneEl.textContent = zoneLabel;
    this.timerEl.textContent = formatRaceTime(raceTime);

    for (let i = 0; i < this.tickEls.length; i++) {
      const passed = i === 0 || i <= passedCheckpoints || (i === this.tickEls.length - 1 && progress >= 0.999);
      this.tickEls[i].classList.toggle('is-passed', passed);
    }

    const litCount = Math.round(rpmNorm * this.rpmSegs.length);
    for (let i = 0; i < this.rpmSegs.length; i++) {
      this.rpmSegs[i].classList.toggle('is-on', i < litCount);
    }

    this.nitroFillEl.style.width = `${(nitro * 100).toFixed(1)}%`;
    this.nitroBtn.classList.toggle('is-ready', nitro > 0.08);

    if (this.alertTimer > 0) {
      this.alertTimer -= dt;
      if (this.alertTimer <= 0) {
        this.alertEl.classList.remove('is-visible');
      }
    }
    if (this.cpFlashTimer > 0) {
      this.cpFlashTimer -= dt;
      if (this.cpFlashTimer <= 0) {
        this.cpFlashEl.classList.remove('is-visible');
      }
    }
  }
}
