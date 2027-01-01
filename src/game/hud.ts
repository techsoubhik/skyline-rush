import type {
  CameraViewMode,
  DriveType,
  HandlingPresetId,
  SteeringMode,
  VehicleTuningConfig,
} from './config';
import type { ControlsManager, RawControlButtons } from './controls';
import type { CheckpointDef } from './track';
import type { VehicleSnapshot, WheelTelemetry } from './vehicle';
import { renderAvatarHtml } from './socialConfig';

export type GraphicsQuality = 'low' | 'medium' | 'high';
export type Difficulty = 'easy' | 'medium' | 'hard';

export interface StandingEntry {
  uid: string;
  name: string;
  color: string;
  rank: number;
  lap: number;
  finished: boolean;
  finishTimeMs: number;
  disconnected: boolean;
  isLocal: boolean;
}

export interface HudCallbacks {
  onStartRace: () => void;
  onOpenMultiplayer: () => void;
  onOpenProfile?: () => void;
  onOpenGarage?: () => void;
  onOpenFriends?: () => void;
  onRematch: () => void;
  onLeaveMultiplayer: () => void;
  onToggleCamera: () => void;
  onToggleSound: () => void;
  onToggleVibration: () => void;
  onToggleDebug: () => void;
  onSetQuality: (q: GraphicsQuality) => void;
  onSetDifficulty: (d: Difficulty) => void;
  onSetPreset: (p: HandlingPresetId) => void;
  onSetDriveType: (dt: DriveType) => void;
  onSetSteeringMode: (mode: SteeringMode) => void;
  onCalibrateTilt: () => void;
  onConfigChange: () => void;
  onShiftUp: () => void;
  onShiftDown: () => void;
  onPause: () => void;
  onResume: () => void;
  onRestart: () => void;
  onQuitToMenu: () => void;
  onFirstGesture: () => void;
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
  private root: HTMLElement;
  private controls: ControlsManager;
  private config: VehicleTuningConfig;
  private cb: HudCallbacks;

  private hudEl: HTMLElement;
  private menuEl: HTMLElement;
  private countdownEl: HTMLElement;
  private countdownValueEl: HTMLElement;
  private pauseEl: HTMLElement;
  private finishEl: HTMLElement;
  private settingsEl: HTMLElement;
  private debugEl: HTMLElement;
  private debugContentEl: HTMLElement;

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
  private surfaceTagEl: HTMLElement;
  private rpmSegs: HTMLElement[] = [];
  private nitroFillEl: HTMLElement;

  private camBtn: HTMLButtonElement;
  private soundBtn: HTMLButtonElement;
  private debugBtn: HTMLButtonElement;
  private menuSoundBtn: HTMLButtonElement;
  private menuVibBtn: HTMLButtonElement;
  private qualityBtns: HTMLButtonElement[] = [];
  private diffBtns: HTMLButtonElement[] = [];
  private nitroBtn: HTMLButtonElement;
  private gasBtn: HTMLButtonElement;
  private btnLeft: HTMLButtonElement;
  private btnRight: HTMLButtonElement;
  private btnSteerGroup: HTMLElement;
  private sliderWrap: HTMLElement;
  private steerSlider: HTMLInputElement;
  private tiltCalPill: HTMLButtonElement;
  private shiftRow: HTMLElement;
  private btnMap: Record<keyof RawControlButtons, HTMLButtonElement>;

  private menuBestEl: HTMLElement;
  private finishPosEl: HTMLElement;
  private finishTimeEl: HTMLElement;
  private finishBestEl: HTMLElement;
  private finishNewBestEl: HTMLElement;

  // Multiplayer HUD elements
  private posTotalEl: HTMLElement;
  private mpLapBadgeEl: HTMLElement;
  private mpStandingsEl: HTMLElement;
  private mpReconnEl: HTMLElement;
  private mpFinishEl: HTMLElement;
  private mpFinishListEl: HTMLElement;
  private mpRematchBtn: HTMLButtonElement;
  public readonly mpNameTagsLayer: HTMLElement;

  // Settings panel refs
  private presetBtns: HTMLButtonElement[] = [];
  private driveBtns: HTMLButtonElement[] = [];
  private steerModeBtns: HTMLButtonElement[] = [];
  private fovRange: HTMLInputElement;
  private fovValEl: HTMLElement;
  private sensRange: HTMLInputElement;
  private sensValEl: HTMLElement;
  private dzRange: HTMLInputElement;
  private dzValEl: HTMLElement;
  private fGripRange: HTMLInputElement;
  private fGripValEl: HTMLElement;
  private rGripRange: HTMLInputElement;
  private rGripValEl: HTMLElement;
  private slipWinRange: HTMLInputElement;
  private slipWinValEl: HTMLElement;
  private volRange: HTMLInputElement;
  private volValEl: HTMLElement;
  private chkSteerAssist: HTMLInputElement;
  private chkStabAssist: HTMLInputElement;
  private chkTc: HTMLInputElement;
  private chkAutoGear: HTMLInputElement;
  private chkAutoAccel: HTMLInputElement;
  private chkBlur: HTMLInputElement;
  private chkVib: HTMLInputElement;

  private alertTimer = 0;
  private cpFlashTimer = 0;
  private debugVisible = false;
  private debugTick = 0;

  constructor(
    root: HTMLElement,
    checkpoints: CheckpointDef[],
    finishS: number,
    controls: ControlsManager,
    config: VehicleTuningConfig,
    cb: HudCallbacks
  ) {
    this.root = root;
    this.controls = controls;
    this.config = config;
    this.cb = cb;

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
      <div class="mp-name-tags" id="mp-name-tags" aria-hidden="true"></div>
      <div class="hud" id="hud">
        <div class="hud-top">
          <div class="hud-top-row">
            <div class="pos-block" aria-live="polite">
              <span class="pos-num" id="hud-pos">03</span>
              <span class="pos-total" id="hud-pos-total">/ 04</span>
              <span class="mp-lap-badge" id="mp-lap-badge" hidden>LAP 1/1</span>
            </div>
            <div class="hud-actions">
              <button type="button" class="slant-btn" id="btn-dbg" aria-label="Toggle telemetry debug overlay">
                <span>DBG</span>
              </button>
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
            <span class="hud-surface" id="hud-surface">TARMAC</span>
            <span class="hud-timer" id="hud-timer">00:00.00</span>
          </div>

          <div class="mp-reconn-pill" id="mp-reconn-pill" hidden>Reconnecting…</div>
          <div class="mp-standings" id="mp-standings" hidden></div>

          <div class="alert-slot">
            <div class="alert-banner" id="hud-alert" role="status" aria-live="polite">
              <span id="hud-alert-text">OVERTAKE +1</span>
            </div>
          </div>
        </div>

        <pre class="debug-overlay" id="debug-overlay" hidden><code id="debug-content"></code></pre>

        <div class="checkpoint-flash" id="cp-flash" aria-hidden="true">
          <span id="cp-flash-text">03 / BAY</span>
        </div>

        <div class="hud-bottom">
          <div class="hud-mid-strip">
            <button type="button" class="slant-btn tilt-cal-pill" id="btn-tilt-cal-hud" hidden>
              <span>CAL TILT</span>
            </button>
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
          </div>

          <div class="controls-row">
            <div class="controls-left">
              <div class="btn-steer-group" id="btn-steer-group">
                <button type="button" class="ctrl-btn" id="btn-left" data-ctrl="left" aria-label="Steer left">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5l-9 7 9 7z"/></svg>
                </button>
                <button type="button" class="ctrl-btn" id="btn-right" data-ctrl="right" aria-label="Steer right">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l9 7-9 7z"/></svg>
                </button>
              </div>
              <div class="steer-slider-wrap" id="steer-slider-wrap" hidden>
                <input type="range" id="steer-slider" class="steer-slider" min="-1" max="1" step="0.01" value="0" aria-label="Steering slider" />
                <span class="steer-slider-label">STEER</span>
              </div>
              <div class="shift-row" id="shift-row" hidden>
                <button type="button" class="ctrl-btn ctrl-btn-shift" id="btn-shift-down" aria-label="Shift down"><span>-</span></button>
                <button type="button" class="ctrl-btn ctrl-btn-shift" id="btn-shift-up" aria-label="Shift up"><span>+</span></button>
              </div>
            </div>

            <div class="controls-right">
              <div class="controls-right-top">
                <button type="button" class="ctrl-btn ctrl-btn-drift" id="btn-drift" data-ctrl="handbrake">
                  <span>H-BRK</span>
                </button>
                <button type="button" class="ctrl-btn ctrl-btn-nitro is-ready" id="btn-nitro" data-ctrl="nitro">
                  <span>NITRO</span>
                </button>
              </div>
              <div class="controls-right-bottom">
                <button type="button" class="ctrl-btn" id="btn-brake" data-ctrl="brake">
                  <span>BRAKE</span>
                </button>
                <button type="button" class="ctrl-btn ctrl-btn-gas" id="btn-gas" data-ctrl="gas" hidden>
                  <span>GAS</span>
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
            <span class="brand-kicker">Horizon Physics Edition</span>
            <h1 class="brand-title">SKYLINE <span class="accent">RUSH</span></h1>
          </div>
          <div class="menu-top-actions sr-menu-actions">
            <button type="button" class="slant-btn sr-profile-chip" id="menu-profile-btn" aria-label="Open profile">
              <span class="sr-profile-chip-inner">
                <span id="menu-profile-avatar"></span>
                <span id="menu-profile-name">PROFILE</span>
              </span>
            </button>
            <button type="button" class="slant-btn" id="menu-garage-btn" aria-label="Open garage">
              <span>GARAGE</span>
            </button>
            <button type="button" class="slant-btn sr-badge-btn" id="menu-friends-btn" aria-label="Open friends">
              <span>FRIENDS <b class="sr-badge sr-badge-inline" id="menu-friends-badge" hidden>0</b></span>
            </button>
            <button type="button" class="slant-btn" id="menu-settings-btn" aria-label="Open tuning settings">
              <span>TUNE</span>
            </button>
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
                <div class="stat-label">Physics</div>
                <div class="stat-value is-orange" id="menu-preset-label">FORZA</div>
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
          <div class="menu-mode-row">
            <button type="button" class="cta-btn" id="btn-start">
              <span>SINGLE PLAYER</span>
            </button>
            <button type="button" class="cta-btn cta-btn-mp" id="btn-multiplayer">
              <span>MULTIPLAYER</span>
            </button>
          </div>
          <div class="menu-footnote">
            <span>120 Hz Pacejka Tyres &middot; Tilt / Slider / Touch &middot; Drift-Hold Auto Gear</span>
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
            <button type="button" class="secondary-btn" id="btn-pause-settings"><span>TUNING &amp; SETTINGS</span></button>
            <button type="button" class="secondary-btn" id="btn-restart"><span>RESTART</span></button>
            <button type="button" class="secondary-btn" id="btn-quit"><span>QUIT</span></button>
          </div>
        </div>
      </section>

      <section class="overlay overlay-center" id="settings-overlay" aria-label="Handling and Controls Settings">
        <div class="modal-card settings-card">
          <div class="modal-header">
            <span class="modal-kicker">Forza Physics &amp; Controls</span>
            <h2 class="modal-title">TUNING</h2>
          </div>

          <div class="settings-scroll">
            <div class="setting-block">
              <div class="setting-heading">Handling Preset</div>
              <div class="pill-row">
                <button type="button" class="opt-pill" data-preset="arcade"><span>ARCADE</span></button>
                <button type="button" class="opt-pill is-active" data-preset="forza"><span>FORZA</span></button>
                <button type="button" class="opt-pill" data-preset="simulation"><span>SIM</span></button>
              </div>
            </div>

            <div class="setting-block">
              <div class="setting-heading">Drivetrain</div>
              <div class="pill-row">
                <button type="button" class="opt-pill" data-drive="RWD"><span>RWD</span></button>
                <button type="button" class="opt-pill" data-drive="FWD"><span>FWD</span></button>
                <button type="button" class="opt-pill is-active" data-drive="AWD"><span>AWD</span></button>
              </div>
            </div>

            <div class="setting-block">
              <div class="setting-heading">Steering Input</div>
              <div class="pill-row">
                <button type="button" class="opt-pill is-active" data-steer="buttons"><span>BTNS</span></button>
                <button type="button" class="opt-pill" data-steer="slider"><span>SLIDER</span></button>
                <button type="button" class="opt-pill" data-steer="tilt"><span>TILT</span></button>
              </div>
              <button type="button" class="secondary-btn small-btn" id="btn-cal-tilt"><span>CALIBRATE TILT</span></button>
            </div>

            <label class="slider-row">
              <span>Steer Sensitivity <strong id="val-sens">1.00</strong></span>
              <input type="range" id="rng-sens" min="0.5" max="1.6" step="0.05" value="1.0" />
            </label>
            <label class="slider-row">
              <span>Dead Zone <strong id="val-dz">0.08</strong></span>
              <input type="range" id="rng-dz" min="0" max="0.25" step="0.01" value="0.08" />
            </label>

            <div class="setting-heading" style="margin-top:4px">Tyre Setup</div>
            <label class="slider-row">
              <span>Front Grip <strong id="val-fgrip">1.08</strong></span>
              <input type="range" id="rng-fgrip" min="0.75" max="1.45" step="0.02" value="1.08" />
            </label>
            <label class="slider-row">
              <span>Rear Grip <strong id="val-rgrip">0.96</strong></span>
              <input type="range" id="rng-rgrip" min="0.65" max="1.35" step="0.02" value="0.96" />
            </label>
            <label class="slider-row">
              <span>Peak Slip Window <strong id="val-slipwin">8.5°</strong></span>
              <input type="range" id="rng-slipwin" min="5.5" max="13.5" step="0.5" value="8.5" />
            </label>

            <div class="setting-heading" style="margin-top:4px">Camera &amp; Audio</div>
            <label class="slider-row">
              <span>Active View FOV <strong id="val-fov">75°</strong></span>
              <input type="range" id="rng-fov" min="62" max="105" step="1" value="75" />
            </label>
            <label class="slider-row">
              <span>Master Volume <strong id="val-vol">62%</strong></span>
              <input type="range" id="rng-vol" min="0" max="1" step="0.02" value="0.62" />
            </label>

            <div class="setting-heading" style="margin-top:4px">Assists &amp; Comfort</div>
            <div class="toggle-grid">
              <label class="toggle-chip"><input type="checkbox" id="chk-steer-assist" checked /><span>Steer Assist</span></label>
              <label class="toggle-chip"><input type="checkbox" id="chk-stab-assist" checked /><span>Stability</span></label>
              <label class="toggle-chip"><input type="checkbox" id="chk-tc" checked /><span>Traction Ctrl</span></label>
              <label class="toggle-chip"><input type="checkbox" id="chk-auto-gear" checked /><span>Auto Gear</span></label>
              <label class="toggle-chip"><input type="checkbox" id="chk-auto-accel" checked /><span>Auto Accel</span></label>
              <label class="toggle-chip"><input type="checkbox" id="chk-blur" /><span>Motion Blur</span></label>
              <label class="toggle-chip"><input type="checkbox" id="chk-vib" checked /><span>Vibration</span></label>
            </div>
          </div>

          <button type="button" class="cta-btn" id="btn-close-settings"><span>DONE</span></button>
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
      <section class="overlay overlay-center" id="mp-finish-overlay" aria-label="Multiplayer Results">
        <div class="modal-card mp-card">
          <div class="modal-header">
            <span class="modal-kicker">Online Race Complete</span>
            <h2 class="modal-title">RESULTS</h2>
          </div>
          <div class="mp-player-list" id="mp-finish-list"></div>
          <div class="modal-actions">
            <button type="button" class="cta-btn" id="mp-btn-rematch"><span>REMATCH</span></button>
            <button type="button" class="secondary-btn" id="mp-btn-finish-leave"><span>LEAVE ROOM</span></button>
          </div>
        </div>
      </section>
    `;

    // Query HUD elements
    this.hudEl = root.querySelector('#hud')!;
    this.menuEl = root.querySelector('#menu-overlay')!;
    this.countdownEl = root.querySelector('#countdown-overlay')!;
    this.countdownValueEl = root.querySelector('#countdown-value')!;
    this.pauseEl = root.querySelector('#pause-overlay')!;
    this.finishEl = root.querySelector('#finish-overlay')!;
    this.settingsEl = root.querySelector('#settings-overlay')!;
    this.debugEl = root.querySelector('#debug-overlay')!;
    this.debugContentEl = root.querySelector('#debug-content')!;

    this.posNumEl = root.querySelector('#hud-pos')!;
    this.posTotalEl = root.querySelector('#hud-pos-total')!;
    this.mpLapBadgeEl = root.querySelector('#mp-lap-badge')!;
    this.mpStandingsEl = root.querySelector('#mp-standings')!;
    this.mpReconnEl = root.querySelector('#mp-reconn-pill')!;
    this.mpFinishEl = root.querySelector('#mp-finish-overlay')!;
    this.mpFinishListEl = root.querySelector('#mp-finish-list')!;
    this.mpRematchBtn = root.querySelector('#mp-btn-rematch')!;
    this.mpNameTagsLayer = root.querySelector('#mp-name-tags')!;
    this.progressFillEl = root.querySelector('#progress-fill')!;
    this.tickEls = Array.from(root.querySelectorAll('.progress-tick'));
    this.zoneEl = root.querySelector('#hud-zone')!;
    this.surfaceTagEl = root.querySelector('#hud-surface')!;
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
    this.debugBtn = root.querySelector('#btn-dbg')!;
    this.menuSoundBtn = root.querySelector('#menu-sound-btn')!;
    this.menuVibBtn = root.querySelector('#menu-vib-btn')!;
    this.qualityBtns = Array.from(root.querySelectorAll('[data-quality]'));
    this.diffBtns = Array.from(root.querySelectorAll('[data-diff]'));
    this.nitroBtn = root.querySelector('#btn-nitro')!;
    this.gasBtn = root.querySelector('#btn-gas')!;
    this.btnLeft = root.querySelector('#btn-left')!;
    this.btnRight = root.querySelector('#btn-right')!;
    this.btnSteerGroup = root.querySelector('#btn-steer-group')!;
    this.sliderWrap = root.querySelector('#steer-slider-wrap')!;
    this.steerSlider = root.querySelector('#steer-slider')!;
    this.tiltCalPill = root.querySelector('#btn-tilt-cal-hud')!;
    this.shiftRow = root.querySelector('#shift-row')!;

    this.btnMap = {
      left: this.btnLeft,
      right: this.btnRight,
      gas: this.gasBtn,
      brake: root.querySelector('#btn-brake')!,
      handbrake: root.querySelector('#btn-drift')!,
      nitro: this.nitroBtn,
    };

    this.menuBestEl = root.querySelector('#menu-best')!;
    this.finishPosEl = root.querySelector('#finish-pos')!;
    this.finishTimeEl = root.querySelector('#finish-time')!;
    this.finishBestEl = root.querySelector('#finish-best')!;
    this.finishNewBestEl = root.querySelector('#finish-new-best')!;

    // Settings controls
    this.presetBtns = Array.from(root.querySelectorAll('[data-preset]'));
    this.driveBtns = Array.from(root.querySelectorAll('[data-drive]'));
    this.steerModeBtns = Array.from(root.querySelectorAll('[data-steer]'));
    this.fovRange = root.querySelector('#rng-fov')!;
    this.fovValEl = root.querySelector('#val-fov')!;
    this.sensRange = root.querySelector('#rng-sens')!;
    this.sensValEl = root.querySelector('#val-sens')!;
    this.dzRange = root.querySelector('#rng-dz')!;
    this.dzValEl = root.querySelector('#val-dz')!;
    this.fGripRange = root.querySelector('#rng-fgrip')!;
    this.fGripValEl = root.querySelector('#val-fgrip')!;
    this.rGripRange = root.querySelector('#rng-rgrip')!;
    this.rGripValEl = root.querySelector('#val-rgrip')!;
    this.slipWinRange = root.querySelector('#rng-slipwin')!;
    this.slipWinValEl = root.querySelector('#val-slipwin')!;
    this.volRange = root.querySelector('#rng-vol')!;
    this.volValEl = root.querySelector('#val-vol')!;
    this.chkSteerAssist = root.querySelector('#chk-steer-assist')!;
    this.chkStabAssist = root.querySelector('#chk-stab-assist')!;
    this.chkTc = root.querySelector('#chk-tc')!;
    this.chkAutoGear = root.querySelector('#chk-auto-gear')!;
    this.chkAutoAccel = root.querySelector('#chk-auto-accel')!;
    this.chkBlur = root.querySelector('#chk-blur')!;
    this.chkVib = root.querySelector('#chk-vib')!;

    this.bindEvents();
    this.syncFromConfig();
  }

  private bindEvents(): void {
    const cb = this.cb;
    const unlock = () => cb.onFirstGesture();

    this.root.querySelector('#btn-start')!.addEventListener('click', () => {
      unlock();
      cb.onStartRace();
    });
    this.root.querySelector('#btn-multiplayer')!.addEventListener('click', () => {
      unlock();
      cb.onOpenMultiplayer();
    });
    this.root.querySelector('#menu-profile-btn')!.addEventListener('click', () => {
      unlock();
      cb.onOpenProfile?.();
    });
    this.root.querySelector('#menu-garage-btn')!.addEventListener('click', () => {
      unlock();
      cb.onOpenGarage?.();
    });
    this.root.querySelector('#menu-friends-btn')!.addEventListener('click', () => {
      unlock();
      cb.onOpenFriends?.();
    });
    this.mpRematchBtn.addEventListener('click', () => cb.onRematch());
    this.root.querySelector('#mp-btn-finish-leave')!.addEventListener('click', () => cb.onLeaveMultiplayer());
    this.camBtn.addEventListener('click', cb.onToggleCamera);
    this.soundBtn.addEventListener('click', cb.onToggleSound);
    this.debugBtn.addEventListener('click', cb.onToggleDebug);
    this.menuSoundBtn.addEventListener('click', cb.onToggleSound);
    this.menuVibBtn.addEventListener('click', cb.onToggleVibration);
    this.root.querySelector('#menu-settings-btn')!.addEventListener('click', () => this.openSettings());
    this.root.querySelector('#btn-pause-settings')!.addEventListener('click', () => this.openSettings());
    this.root.querySelector('#btn-close-settings')!.addEventListener('click', () => this.closeSettings());
    this.root.querySelector('#btn-cal-tilt')!.addEventListener('click', () => cb.onCalibrateTilt());
    this.tiltCalPill.addEventListener('click', () => cb.onCalibrateTilt());

    this.root.querySelector('#btn-shift-up')!.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      unlock();
      cb.onShiftUp();
    });
    this.root.querySelector('#btn-shift-down')!.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      unlock();
      cb.onShiftDown();
    });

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
    this.root.querySelector('#btn-pause')!.addEventListener('click', cb.onPause);
    this.root.querySelector('#btn-resume')!.addEventListener('click', cb.onResume);
    this.root.querySelector('#btn-restart')!.addEventListener('click', cb.onRestart);
    this.root.querySelector('#btn-quit')!.addEventListener('click', cb.onQuitToMenu);
    this.root.querySelector('#btn-race-again')!.addEventListener('click', cb.onRestart);
    this.root.querySelector('#btn-finish-menu')!.addEventListener('click', cb.onQuitToMenu);

    // Multi-touch pointer bindings routed into ControlsManager
    (Object.keys(this.btnMap) as (keyof RawControlButtons)[]).forEach((ctrl) => {
      const btn = this.btnMap[ctrl];
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        btn.setPointerCapture?.(e.pointerId);
        this.controls.setTouchButtonPointer(e.pointerId, ctrl);
      });
      const release = (e: PointerEvent) => this.controls.releasePointer(e.pointerId);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
    });

    // Smooth steering slider
    this.steerSlider.addEventListener('input', () => {
      unlock();
      this.controls.setSliderSteer(Number(this.steerSlider.value));
    });
    const resetSlider = () => {
      this.steerSlider.value = '0';
      this.controls.setSliderSteer(0);
    };
    this.steerSlider.addEventListener('pointerup', resetSlider);
    this.steerSlider.addEventListener('pointercancel', resetSlider);

    // Settings buttons
    this.presetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = btn.dataset.preset as HandlingPresetId;
        cb.onSetPreset(p);
      });
    });
    this.driveBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = btn.dataset.drive as DriveType;
        cb.onSetDriveType(d);
      });
    });
    this.steerModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.steer as SteeringMode;
        cb.onSetSteeringMode(m);
      });
    });

    // Settings sliders
    this.sensRange.addEventListener('input', () => {
      this.config.controls.sensitivity = Number(this.sensRange.value);
      this.sensValEl.textContent = this.config.controls.sensitivity.toFixed(2);
      cb.onConfigChange();
    });
    this.dzRange.addEventListener('input', () => {
      this.config.controls.deadZone = Number(this.dzRange.value);
      this.dzValEl.textContent = this.config.controls.deadZone.toFixed(2);
      cb.onConfigChange();
    });
    this.fGripRange.addEventListener('input', () => {
      this.config.tyre.frontGripScale = Number(this.fGripRange.value);
      this.fGripValEl.textContent = this.config.tyre.frontGripScale.toFixed(2);
      cb.onConfigChange();
    });
    this.rGripRange.addEventListener('input', () => {
      this.config.tyre.rearGripScale = Number(this.rGripRange.value);
      this.rGripValEl.textContent = this.config.tyre.rearGripScale.toFixed(2);
      cb.onConfigChange();
    });
    this.slipWinRange.addEventListener('input', () => {
      this.config.tyre.peakSlipDeg = Number(this.slipWinRange.value);
      this.slipWinValEl.textContent = `${this.config.tyre.peakSlipDeg.toFixed(1)}°`;
      cb.onConfigChange();
    });
    this.fovRange.addEventListener('input', () => {
      const val = Number(this.fovRange.value);
      this.setActiveViewFov(val);
      this.fovValEl.textContent = `${val}°`;
      cb.onConfigChange();
    });
    this.volRange.addEventListener('input', () => {
      this.config.audio.masterVolume = Number(this.volRange.value);
      this.volValEl.textContent = `${Math.round(this.config.audio.masterVolume * 100)}%`;
      cb.onConfigChange();
    });

    // Assists & comfort checkboxes
    this.chkSteerAssist.addEventListener('change', () => {
      this.config.assists.steeringAssist = this.chkSteerAssist.checked;
      cb.onConfigChange();
    });
    this.chkStabAssist.addEventListener('change', () => {
      this.config.assists.stabilityAssist = this.chkStabAssist.checked;
      cb.onConfigChange();
    });
    this.chkTc.addEventListener('change', () => {
      this.config.assists.tractionControl = this.chkTc.checked;
      cb.onConfigChange();
    });
    this.chkAutoGear.addEventListener('change', () => {
      this.config.assists.autoGearbox = this.chkAutoGear.checked;
      this.shiftRow.hidden = this.config.assists.autoGearbox;
      cb.onConfigChange();
    });
    this.chkAutoAccel.addEventListener('change', () => {
      this.config.assists.autoAccel = this.chkAutoAccel.checked;
      this.gasBtn.hidden = this.config.assists.autoAccel;
      cb.onConfigChange();
    });
    this.chkBlur.addEventListener('change', () => {
      this.config.camera.motionBlur = this.chkBlur.checked;
      cb.onConfigChange();
    });
    this.chkVib.addEventListener('change', () => {
      this.config.controls.vibrationEnabled = this.chkVib.checked;
      this.setVibrationEnabled(this.config.controls.vibrationEnabled);
      cb.onConfigChange();
    });
  }

  private getActiveViewFov(): number {
    const v: CameraViewMode = this.config.camera.view;
    if (v === 'far') return this.config.camera.fovFarRest;
    if (v === 'hood') return this.config.camera.fovHood;
    if (v === 'bumper') return this.config.camera.fovBumper;
    return this.config.camera.fovChaseRest;
  }

  private setActiveViewFov(val: number): void {
    const v: CameraViewMode = this.config.camera.view;
    if (v === 'far') {
      this.config.camera.fovFarRest = val;
      this.config.camera.fovFarTop = val + 18;
    } else if (v === 'hood') {
      this.config.camera.fovHood = val;
    } else if (v === 'bumper') {
      this.config.camera.fovBumper = val;
    } else {
      this.config.camera.fovChaseRest = val;
      this.config.camera.fovChaseTop = val + 20;
    }
  }

  public setConfig(config: VehicleTuningConfig): void {
    this.config = config;
    this.syncFromConfig();
  }

  public syncFromConfig(): void {
    const c = this.config;
    const presetLabel = c.preset === 'forza' ? 'FORZA' : c.preset === 'arcade' ? 'ARCADE' : 'SIM';
    const menuPreset = this.root.querySelector('#menu-preset-label');
    if (menuPreset) menuPreset.textContent = presetLabel;

    this.presetBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.preset === c.preset));
    this.driveBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.drive === c.drivetrain.driveType));
    this.steerModeBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.steer === c.controls.steeringMode));

    // Toggle steering HUD widgets cleanly
    const mode = c.controls.steeringMode;
    this.btnSteerGroup.hidden = mode !== 'buttons';
    this.sliderWrap.hidden = mode !== 'slider';
    this.tiltCalPill.hidden = mode !== 'tilt';
    this.gasBtn.hidden = c.assists.autoAccel;
    this.shiftRow.hidden = c.assists.autoGearbox;

    // Sliders
    this.sensRange.value = String(c.controls.sensitivity);
    this.sensValEl.textContent = c.controls.sensitivity.toFixed(2);
    this.dzRange.value = String(c.controls.deadZone);
    this.dzValEl.textContent = c.controls.deadZone.toFixed(2);
    this.fGripRange.value = String(c.tyre.frontGripScale);
    this.fGripValEl.textContent = c.tyre.frontGripScale.toFixed(2);
    this.rGripRange.value = String(c.tyre.rearGripScale);
    this.rGripValEl.textContent = c.tyre.rearGripScale.toFixed(2);
    this.slipWinRange.value = String(c.tyre.peakSlipDeg);
    this.slipWinValEl.textContent = `${c.tyre.peakSlipDeg.toFixed(1)}°`;
    const fov = this.getActiveViewFov();
    this.fovRange.value = String(fov);
    this.fovValEl.textContent = `${fov}°`;
    this.volRange.value = String(c.audio.masterVolume);
    this.volValEl.textContent = `${Math.round(c.audio.masterVolume * 100)}%`;

    // Toggles
    this.chkSteerAssist.checked = c.assists.steeringAssist;
    this.chkStabAssist.checked = c.assists.stabilityAssist;
    this.chkTc.checked = c.assists.tractionControl;
    this.chkAutoGear.checked = c.assists.autoGearbox;
    this.chkAutoAccel.checked = c.assists.autoAccel;
    this.chkBlur.checked = c.camera.motionBlur;
    this.chkVib.checked = c.controls.vibrationEnabled;
    this.setVibrationEnabled(c.controls.vibrationEnabled);
  }

  public openSettings(): void {
    this.syncFromConfig();
    this.settingsEl.classList.add('is-visible');
  }

  public closeSettings(): void {
    this.settingsEl.classList.remove('is-visible');
  }

  public setDebugVisible(visible: boolean): void {
    this.debugVisible = visible;
    this.debugEl.hidden = !visible;
    this.debugBtn.classList.toggle('is-active-dbg', visible);
  }

  public get isDebugVisible(): boolean {
    return this.debugVisible;
  }

  public setMode(mode: 'menu' | 'countdown' | 'racing' | 'paused' | 'finished' | 'lobby'): void {
    this.menuEl.classList.toggle('is-visible', mode === 'menu');
    this.hudEl.classList.toggle('is-visible', mode === 'countdown' || mode === 'racing' || mode === 'paused');
    this.countdownEl.classList.toggle('is-visible', mode === 'countdown');
    this.pauseEl.classList.toggle('is-visible', mode === 'paused');
    this.finishEl.classList.toggle('is-visible', mode === 'finished');
    if (mode !== 'finished') this.mpFinishEl.classList.remove('is-visible');
    if (mode !== 'racing') this.controls.clear();
  }

  public setMultiplayerHudVisible(visible: boolean, totalPlayers = 4, lap = 1, totalLaps = 1): void {
    this.mpLapBadgeEl.hidden = !visible;
    this.mpStandingsEl.hidden = !visible;
    this.posTotalEl.textContent = `/ ${String(Math.max(1, totalPlayers)).padStart(2, '0')}`;
    if (visible) {
      this.mpLapBadgeEl.textContent = `LAP ${lap}/${totalLaps}`;
    } else {
      this.mpReconnEl.hidden = true;
      this.mpNameTagsLayer.innerHTML = '';
    }
  }

  public setReconnecting(reconnecting: boolean): void {
    this.mpReconnEl.hidden = !reconnecting;
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  public updateMultiplayerStandings(standings: readonly StandingEntry[], lap: number, totalLaps: number): void {
    this.posTotalEl.textContent = `/ ${String(Math.max(1, standings.length)).padStart(2, '0')}`;
    this.mpLapBadgeEl.textContent = `LAP ${lap}/${totalLaps}`;
    this.mpStandingsEl.innerHTML = standings
      .map((s) => {
        const cls = s.isLocal ? ' is-me' : s.disconnected ? ' is-dc' : '';
        const tag = s.disconnected ? ' DC' : s.finished ? ' FIN' : '';
        return `<div class="mp-st-row${cls}"><span class="mp-st-rank">${s.rank}</span><span class="mp-st-dot" style="background:${s.color}"></span><span class="mp-st-name">${this.escapeHtml(s.name)}${tag}</span></div>`;
      })
      .join('');
  }

  public showMultiplayerFinish(standings: readonly StandingEntry[], isHost: boolean): void {
    this.finishEl.classList.remove('is-visible');
    this.mpFinishEl.classList.add('is-visible');
    this.mpFinishListEl.innerHTML = standings
      .map((s) => {
        const timeStr = s.disconnected
          ? 'DISCONNECTED'
          : s.finished
            ? formatRaceTime(s.finishTimeMs / 1000)
            : 'RACING…';
        return `<div class="mp-player-row${s.isLocal ? ' is-me-row' : ''}">
          <span class="mp-st-rank mp-res-rank">#${s.rank}</span>
          <span class="mp-color-dot" style="background:${s.color}"></span>
          <span class="mp-player-name">${this.escapeHtml(s.name)}</span>
          <span class="mp-res-time">${timeStr}</span>
        </div>`;
      })
      .join('');
    this.mpRematchBtn.disabled = !isHost;
    const span = this.mpRematchBtn.querySelector('span');
    if (span) span.textContent = isHost ? 'REMATCH' : 'WAITING FOR HOST…';
  }

  public hideMultiplayerFinish(): void {
    this.mpFinishEl.classList.remove('is-visible');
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
    this.chkVib.checked = enabled;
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
    const fov = this.getActiveViewFov();
    this.fovRange.value = String(fov);
    this.fovValEl.textContent = `${fov}°`;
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

  public syncButtonVisuals(): void {
    (Object.keys(this.btnMap) as (keyof RawControlButtons)[]).forEach((k) => {
      this.btnMap[k].classList.toggle('is-pressed', this.controls.buttons[k]);
    });
  }

  public updateTelemetry(
    dt: number,
    position: number,
    snap: VehicleSnapshot,
    wheels: readonly WheelTelemetry[],
    progress: number,
    passedCheckpoints: number,
    zoneLabel: string,
    raceTime: number
  ): void {
    this.syncButtonVisuals();
    this.posNumEl.textContent = String(position).padStart(2, '0');
    this.speedValEl.textContent = String(Math.round(snap.speedMs * 3.6));
    this.gearEl.textContent = snap.gear === -1 ? 'R' : String(snap.gear);
    this.surfaceTagEl.textContent = snap.rearSurface.toUpperCase();
    this.progressFillEl.style.width = `${(progress * 100).toFixed(2)}%`;
    this.zoneEl.textContent = zoneLabel;
    this.timerEl.textContent = formatRaceTime(raceTime);

    for (let i = 0; i < this.tickEls.length; i++) {
      const passed = i === 0 || i <= passedCheckpoints || (i === this.tickEls.length - 1 && progress >= 0.999);
      this.tickEls[i].classList.toggle('is-passed', passed);
    }

    const litCount = Math.round(snap.rpmNorm * this.rpmSegs.length);
    for (let i = 0; i < this.rpmSegs.length; i++) {
      this.rpmSegs[i].classList.toggle('is-on', i < litCount);
    }

    this.nitroFillEl.style.width = `${(snap.nitroCharge * 100).toFixed(1)}%`;
    this.nitroBtn.classList.toggle('is-ready', snap.nitroCharge > 0.08);

    if (this.alertTimer > 0) {
      this.alertTimer -= dt;
      if (this.alertTimer <= 0) this.alertEl.classList.remove('is-visible');
    }
    if (this.cpFlashTimer > 0) {
      this.cpFlashTimer -= dt;
      if (this.cpFlashTimer <= 0) this.cpFlashEl.classList.remove('is-visible');
    }

    // Update debug telemetry ~15 Hz so DOM work stays virtually zero on Android Chrome
    if (this.debugVisible) {
      this.debugTick += dt;
      if (this.debugTick >= 0.066) {
        this.debugTick = 0;
        const kmh = (snap.speedMs * 3.6).toFixed(1);
        const wLines = wheels
          .map(
            (w) =>
              `${w.name}  slip:${w.slipAngleDeg.toFixed(1).padStart(5)}°  sr:${w.slipRatio.toFixed(2).padStart(5)}  load:${Math.round(w.loadN).toString().padStart(5)}N  ${w.grounded ? w.surface.toUpperCase().padEnd(6) : 'AIR   '}`
          )
          .join('\n');
        this.debugContentEl.textContent =
          `[${this.config.preset.toUpperCase()} | ${this.config.drivetrain.driveType}]  ${kmh} km/h  G${snap.gear === -1 ? 'R' : snap.gear}  ${Math.round(snap.rpm)} RPM  Boost:${snap.boostBar.toFixed(2)}bar\n` +
          `BodySlip:${snap.slipAngleDeg.toFixed(1)}°  YawR:${snap.yawRate.toFixed(2)}  AutoCS:${snap.autoCounterSteerDeg.toFixed(1)}°  Air:${snap.airborne ? 'Y' : 'N'}\n` +
          wLines;
      }
    }
  }

  public setMenuProfile(name: string, avatarId: string): void {
    const nameEl = this.root.querySelector('#menu-profile-name');
    const avatarEl = this.root.querySelector('#menu-profile-avatar');
    if (nameEl) nameEl.textContent = name || 'PROFILE';
    if (avatarEl) avatarEl.innerHTML = renderAvatarHtml(avatarId, 20);
  }

  public setFriendsBadge(count: number): void {
    const badge = this.root.querySelector('#menu-friends-badge') as HTMLElement | null;
    if (!badge) return;
    badge.textContent = String(count);
    badge.hidden = count <= 0;
  }
}
