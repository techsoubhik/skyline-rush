/**
 * Mobile-first controls & haptic feedback manager.
 * Supports:
 * - Multi-touch buttons (left/right, gas, brake/reverse, handbrake, nitro, manual gear +/-)
 * - Smooth analogue touch steering slider
 * - DeviceOrientation tilt steering with calibration button & iOS 13+ permission request
 * - Analogue dead-zone & sensitivity shaping + smooth ramping
 * - Vibration API haptics: slip-modulated tyre pulse, kerbs, landing, gear shifts & cooldown-gated collisions
 */

import type { SteeringMode, VehicleTuningConfig } from './config';
import type { VehicleEvents, VehicleInput, VehicleSnapshot } from './vehicle';

export interface RawControlButtons {
  left: boolean;
  right: boolean;
  gas: boolean;
  brake: boolean;
  handbrake: boolean;
  nitro: boolean;
}

export interface ControlCallbacks {
  onShiftUp?: () => void;
  onShiftDown?: () => void;
  onToggleCamera?: () => void;
  onToggleSound?: () => void;
  onToggleDebug?: () => void;
  onPause?: () => void;
  onFirstGesture?: () => void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function applyDeadZoneAndSensitivity(raw: number, deadZone: number, sensitivity: number): number {
  const abs = Math.abs(raw);
  if (abs <= deadZone) return 0;
  const scaled = (abs - deadZone) / Math.max(0.01, 1 - deadZone);
  // Subtle non-linear response curve gives fine control near center & snappy full lock
  const curved = Math.pow(clamp(scaled * sensitivity, 0, 1), 1.25);
  return raw < 0 ? -curved : curved;
}

export class ControlsManager {
  public readonly input: VehicleInput = {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: 0,
    nitro: false,
    isTouchInput: false,
  };

  public readonly buttons: RawControlButtons = {
    left: false,
    right: false,
    gas: false,
    brake: false,
    handbrake: false,
    nitro: false,
  };

  private readonly touchButtons: RawControlButtons = {
    left: false,
    right: false,
    gas: false,
    brake: false,
    handbrake: false,
    nitro: false,
  };

  private readonly keyButtons: RawControlButtons = {
    left: false,
    right: false,
    gas: false,
    brake: false,
    handbrake: false,
    nitro: false,
  };

  private activePointers = new Map<number, keyof RawControlButtons>();
  private sliderSteerRaw = 0;
  private tiltRawDeg = 0;
  private tiltZeroDeg = 0;
  private tiltSupported = false;
  private tiltListening = false;
  private lastButtonSteer = 0;
  private lastBrakeSmooth = 0;
  private lastThrottleSmooth = 0;

  // Haptic rhythm cooldown timers (ms)
  private lastCollisionHapticMs = 0;
  private lastKerbHapticMs = 0;
  private lastSlipHapticMs = 0;

  private config: VehicleTuningConfig;
  private callbacks: ControlCallbacks;

  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onKeyUpBound: (e: KeyboardEvent) => void;
  private onDeviceOrientationBound: (e: DeviceOrientationEvent) => void;
  private onBlurBound: () => void;

  constructor(config: VehicleTuningConfig, callbacks: ControlCallbacks = {}) {
    this.config = config;
    this.callbacks = callbacks;
    this.tiltSupported = typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;

    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onKeyUpBound = (e) => this.handleKeyUp(e);
    this.onDeviceOrientationBound = (e) => this.handleOrientation(e);
    this.onBlurBound = () => this.clear();

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);
  }

  public setConfig(config: VehicleTuningConfig): void {
    this.config = config;
    if (config.controls.steeringMode === 'tilt') {
      void this.enableTilt();
    }
  }

  public get isTiltSupported(): boolean {
    return this.tiltSupported;
  }

  public get isTiltActive(): boolean {
    return this.config.controls.steeringMode === 'tilt' && this.tiltListening;
  }

  public async enableTilt(): Promise<boolean> {
    if (!this.tiltSupported) return false;
    try {
      const DOE = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof DOE.requestPermission === 'function') {
        const res = await DOE.requestPermission();
        if (res !== 'granted') return false;
      }
      if (!this.tiltListening) {
        window.addEventListener('deviceorientation', this.onDeviceOrientationBound);
        this.tiltListening = true;
      }
      return true;
    } catch {
      return false;
    }
  }

  public calibrateTilt(): void {
    this.tiltZeroDeg = this.tiltRawDeg;
    this.vibrate(20);
  }

  public setSteeringMode(mode: SteeringMode): void {
    this.config.controls.steeringMode = mode;
    if (mode === 'tilt') {
      void this.enableTilt();
    }
  }

  public setSliderSteer(value: number): void {
    this.sliderSteerRaw = clamp(value, -1, 1);
    this.input.isTouchInput = true;
  }

  public setTouchButtonPointer(pointerId: number, ctrl: keyof RawControlButtons | null): void {
    this.callbacks.onFirstGesture?.();
    if (ctrl === null) {
      this.activePointers.delete(pointerId);
    } else {
      this.activePointers.set(pointerId, ctrl);
      this.input.isTouchInput = true;
    }
    this.recomputeTouch();
  }

  public releasePointer(pointerId: number): void {
    if (this.activePointers.delete(pointerId)) {
      this.recomputeTouch();
    }
  }

  private recomputeTouch(): void {
    this.touchButtons.left = false;
    this.touchButtons.right = false;
    this.touchButtons.gas = false;
    this.touchButtons.brake = false;
    this.touchButtons.handbrake = false;
    this.touchButtons.nitro = false;
    for (const ctrl of this.activePointers.values()) {
      this.touchButtons[ctrl] = true;
    }
    this.syncButtons();
  }

  private syncButtons(): void {
    this.buttons.left = this.touchButtons.left || this.keyButtons.left;
    this.buttons.right = this.touchButtons.right || this.keyButtons.right;
    this.buttons.gas = this.touchButtons.gas || this.keyButtons.gas;
    this.buttons.brake = this.touchButtons.brake || this.keyButtons.brake;
    this.buttons.handbrake = this.touchButtons.handbrake || this.keyButtons.handbrake;
    this.buttons.nitro = this.touchButtons.nitro || this.keyButtons.nitro;
  }

  public clear(): void {
    this.activePointers.clear();
    this.sliderSteerRaw = 0;
    this.lastButtonSteer = 0;
    this.lastThrottleSmooth = 0;
    this.lastBrakeSmooth = 0;
    for (const k of Object.keys(this.buttons) as (keyof RawControlButtons)[]) {
      this.touchButtons[k] = false;
      this.keyButtons[k] = false;
      this.buttons[k] = false;
    }
    this.input.steer = 0;
    this.input.throttle = 0;
    this.input.brake = 0;
    this.input.handbrake = 0;
    this.input.nitro = false;
  }

  private handleOrientation(e: DeviceOrientationEvent): void {
    // Handle portrait vs landscape cleanly on Android Chrome
    const orientation =
      (window.screen?.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0) | 0;
    let raw = 0;
    if (orientation === 90) raw = e.beta ?? 0;
    else if (orientation === -90 || orientation === 270) raw = -(e.beta ?? 0);
    else if (orientation === 180) raw = -(e.gamma ?? 0);
    else raw = e.gamma ?? 0;
    this.tiltRawDeg = clamp(raw, -60, 60);
  }

  private handleKeyDown(e: KeyboardEvent): void {
    this.callbacks.onFirstGesture?.();
    if (e.repeat) return;
    const code = e.code;
    if (code === 'ArrowLeft' || code === 'KeyA') {
      this.keyButtons.left = true;
      this.input.isTouchInput = false;
    } else if (code === 'ArrowRight' || code === 'KeyD') {
      this.keyButtons.right = true;
      this.input.isTouchInput = false;
    } else if (code === 'ArrowUp' || code === 'KeyW') {
      this.keyButtons.gas = true;
      this.input.isTouchInput = false;
    } else if (code === 'ArrowDown' || code === 'KeyS') {
      this.keyButtons.brake = true;
      this.input.isTouchInput = false;
    } else if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'Space') {
      e.preventDefault();
      this.keyButtons.handbrake = true;
    } else if (code === 'KeyN' || code === 'KeyX') {
      this.keyButtons.nitro = true;
    } else if (code === 'KeyE') {
      this.callbacks.onShiftUp?.();
    } else if (code === 'KeyQ') {
      this.callbacks.onShiftDown?.();
    } else if (code === 'KeyC') {
      this.callbacks.onToggleCamera?.();
    } else if (code === 'KeyM') {
      this.callbacks.onToggleSound?.();
    } else if (code === 'F3' || code === 'Backquote') {
      e.preventDefault();
      this.callbacks.onToggleDebug?.();
    } else if (code === 'KeyR') {
      this.calibrateTilt();
    } else if (code === 'KeyP' || code === 'Escape') {
      this.callbacks.onPause?.();
    }
    this.syncButtons();
  }

  private handleKeyUp(e: KeyboardEvent): void {
    const code = e.code;
    if (code === 'ArrowLeft' || code === 'KeyA') this.keyButtons.left = false;
    else if (code === 'ArrowRight' || code === 'KeyD') this.keyButtons.right = false;
    else if (code === 'ArrowUp' || code === 'KeyW') this.keyButtons.gas = false;
    else if (code === 'ArrowDown' || code === 'KeyS') this.keyButtons.brake = false;
    else if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'Space') this.keyButtons.handbrake = false;
    else if (code === 'KeyN' || code === 'KeyX') this.keyButtons.nitro = false;
    this.syncButtons();
  }

  /**
   * Sample smoothed analogue vehicle input for this frame (zero allocations).
   */
  public sample(dt: number): VehicleInput {
    const ctrlCfg = this.config.controls;
    const autoAccel = this.config.assists.autoAccel;

    // 1. Steering source selection (buttons / slider / tilt) + keyboard override
    const btnDir = (this.buttons.right ? 1 : 0) - (this.buttons.left ? 1 : 0);
    let targetSteer = 0;

    if (this.keyButtons.left || this.keyButtons.right) {
      targetSteer = btnDir;
    } else if (ctrlCfg.steeringMode === 'tilt' && this.tiltListening) {
      const tiltDelta = clamp((this.tiltRawDeg - this.tiltZeroDeg) / 28, -1, 1);
      targetSteer = applyDeadZoneAndSensitivity(tiltDelta, ctrlCfg.deadZone, ctrlCfg.sensitivity);
      this.input.isTouchInput = true;
    } else if (ctrlCfg.steeringMode === 'slider') {
      targetSteer = applyDeadZoneAndSensitivity(this.sliderSteerRaw, ctrlCfg.deadZone, ctrlCfg.sensitivity);
    } else {
      targetSteer = btnDir * clamp(ctrlCfg.sensitivity, 0.5, 1.5);
    }

    // Smooth analogue steering ramp driven by config:
    // ~0.25 s to reach full lock when steering away from centre, fast return to centre on release.
    const clampedTarget = clamp(targetSteer, -1, 1);
    const sameSide =
      Math.abs(this.lastButtonSteer) < 1e-4 ||
      Math.sign(clampedTarget) === Math.sign(this.lastButtonSteer);
    const movingAway = sameSide && Math.abs(clampedTarget) > Math.abs(this.lastButtonSteer);
    const rampSec = movingAway ? Math.max(0.05, ctrlCfg.steerRampUpSec) : Math.max(0.03, ctrlCfg.steerReturnSec);
    const maxDelta = dt / rampSec;
    const diff = clampedTarget - this.lastButtonSteer;
    if (Math.abs(diff) <= maxDelta) {
      this.lastButtonSteer = clampedTarget;
    } else {
      this.lastButtonSteer += Math.sign(diff) * maxDelta;
    }
    this.input.steer = this.lastButtonSteer;

    // 2. Throttle / Brake / Handbrake / Nitro (supports auto-accel OR manual Gas pedal)
    const rawThrottle = autoAccel ? (this.buttons.brake ? 0 : 1) : (this.buttons.gas ? 1 : 0);
    const rawBrake = this.buttons.brake ? 1 : 0;

    // In auto-accel mode, holding W/ArrowUp activates Nitro too for convenience on desktop!
    const nitroFromGasKey = autoAccel && this.keyButtons.gas;

    this.lastThrottleSmooth += (rawThrottle - this.lastThrottleSmooth) * clamp(dt * 14, 0, 1);
    this.lastBrakeSmooth += (rawBrake - this.lastBrakeSmooth) * clamp(dt * 16, 0, 1);

    this.input.throttle = this.lastThrottleSmooth;
    this.input.brake = this.lastBrakeSmooth;
    this.input.handbrake = this.buttons.handbrake ? 1 : 0;
    this.input.nitro = this.buttons.nitro || nitroFromGasKey;

    return this.input;
  }

  /**
   * Dispatch haptic feedback pulses via the Vibration API with per-event cooldowns
   * so multi-frame crashes never stutter.
   */
  public dispatchHaptics(snap: VehicleSnapshot, events: VehicleEvents, nowMs: number): void {
    if (!this.config.controls.vibrationEnabled) return;
    if (typeof navigator === 'undefined' || !navigator.vibrate) return;

    const cc = this.config.controls;

    // 1. Collision impact (cooldown-gated!)
    if ((events.wallImpact || events.carImpactSpeed > 1.5) && nowMs - this.lastCollisionHapticMs > cc.collisionHapticCooldownMs) {
      const strength = clamp(Math.max(events.wallImpactSpeed, events.carImpactSpeed) / 14, 0.35, 1);
      const ms = Math.round(28 + strength * 48);
      this.vibrate(strength > 0.7 ? [ms, 22, Math.round(ms * 0.7)] : ms);
      this.lastCollisionHapticMs = nowMs;
      return;
    }

    // 2. Hard landing from jump
    if (events.landed && nowMs - this.lastCollisionHapticMs > 180) {
      const ms = Math.round(22 + events.landingImpact * 42);
      this.vibrate(ms);
      this.lastCollisionHapticMs = nowMs;
      return;
    }

    // 3. Gear shift crisp tick
    if (events.shiftedUp && nowMs - this.lastCollisionHapticMs > 120) {
      this.vibrate(14);
      this.lastSlipHapticMs = nowMs;
      return;
    }

    // 4. Kerb rumble buzz
    if (events.kerbHit && nowMs - this.lastKerbHapticMs > cc.kerbHapticCooldownMs) {
      this.vibrate(Math.round(8 + events.kerbIntensity * 12));
      this.lastKerbHapticMs = nowMs;
      return;
    }

    // 5. Slip-modulated subtle tyre pulse rhythm during drifts/limit grip
    const slip = Math.max(snap.frontSlipMax, snap.rearSlipMax);
    if (slip > 0.88 && snap.speedMs > 14) {
      const intervalMs = clamp(180 - (slip - 0.88) * 120, 75, 180);
      if (nowMs - this.lastSlipHapticMs > intervalMs) {
        this.vibrate(Math.round(7 + clamp(slip - 0.85, 0, 0.6) * 14));
        this.lastSlipHapticMs = nowMs;
      }
    }
  }

  public vibrate(pattern: number | number[]): void {
    if (!this.config.controls.vibrationEnabled) return;
    try {
      navigator.vibrate?.(pattern);
    } catch {
      // ignore unsupported browsers
    }
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    if (this.tiltListening) {
      window.removeEventListener('deviceorientation', this.onDeviceOrientationBound);
      this.tiltListening = false;
    }
  }
}
