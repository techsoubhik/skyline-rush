/**
 * Single centralized configuration for Skyline Rush's Forza Horizon-style
 * vehicle simulation, assists, surfaces, controls, audio, and camera.
 *
 * Feel quick-reference:
 * - Want MORE grip? Raise `tyre.baseGrip`, `assists.frontGripBoost`, or `surfaces.tarmac.grip`.
 * - Want EASIER drifts? Lower `tyre.rearGripBias`, widen `tyre.peakSlipDeg`, or raise `assists.driftHoldAssist`.
 * - Want MORE forgiving saves? Raise `assists.stabilityStrength` and `assists.autoCounterSteer`.
 * - Want SNAPPIER turn-in? Raise `steering.responseRate`, lower `tyre.relaxationLength`.
 * - Want SOFTER body motion? Lower `suspension.springRate` and `suspension.antiRollFront`/`antiRollRear`.
 */

export type HandlingPresetId = 'arcade' | 'forza' | 'simulation';
export type DriveType = 'RWD' | 'FWD' | 'AWD';
export type SurfaceId = 'tarmac' | 'wet' | 'gravel' | 'dirt' | 'grass';
export type CameraViewMode = 'chase' | 'far' | 'hood' | 'bumper';
export type SteeringMode = 'buttons' | 'slider' | 'tilt';

export interface SurfaceConfig {
  id: SurfaceId;
  label: string;
  /** Peak friction multiplier relative to nominal tarmac (1.0). */
  grip: number;
  /** Extra longitudinal rolling drag multiplier. */
  rollingDrag: number;
  /** Additional steering plough/understeer factor (dirt/gravel feel softer). */
  understeerBias: number;
  /** Procedural height bump amplitude in meters (sampled smoothly across wheel footprint). */
  bumpAmp: number;
  /** Spatial frequency of procedural surface roughness (cycles/m). */
  bumpFreq: number;
  /** Tyre sound profile mix. */
  squealGain: number;
  scrubGain: number;
  /** Visual particle tint: 0 = white smoke, 1 = water spray, 2 = warm dirt/dust, 3 = grass dust. */
  particleTint: number;
  particleDensity: number;
}

export interface EngineAudioProfile {
  id: string;
  name: string;
  idleRpm: number;
  redlineRpm: number;
  cylinders: number;
  /** Base firing frequency multiplier (tweaks engine pitch character per car). */
  firingPitch: number;
  /** Relative volumes for the 3 RPM-crossfaded synthesis layers. */
  intakeVol: number;
  blockVol: number;
  exhaustVol: number;
  /** Turbo whistle & blow-off intensity (0 = naturally aspirated). */
  turboVol: number;
  /** Soft straight-cut gear whine volume scaling with speed. */
  gearWhineVol: number;
  /** Deceleration exhaust burble/backfire probability. */
  backfireLevel: number;
  /** Optional 48V mild-hybrid electric motor hum volume (0 or omitted = ICE only). */
  hybridMotorVol?: number;
  /** Optional upper-order V12 harmonic scream blend (0 or omitted = unchanged default sound). */
  v12ScreamBlend?: number;
  /** Optional gear-shift torque-cut duration in ms (defaults to 85 ms). */
  shiftCutMs?: number;
  /** Optional lift-off crackle bandpass center Hz (defaults to ~400 Hz). */
  crackleToneHz?: number;
  /**
   * Optional loop sample URLs for idle/mid/high RPM crossfade mode.
   * Supplying these switches the audio engine seamlessly from synth to granular sample crossfade.
   */
  samples?: {
    idle?: string;
    mid?: string;
    high?: string;
    idleBaseRpm?: number;
    midBaseRpm?: number;
    highBaseRpm?: number;
  };
}

export interface VehicleTuningConfig {
  preset: HandlingPresetId;

  physics: {
    /** Fixed simulation step rate in Hz (120 Hz recommended for stable tyre & suspension math). */
    fixedHz: number;
    /** Max physics substeps per frame to prevent spiral of death on slow frames. */
    maxSubsteps: number;
    /** Gravity magnitude (m/s^2). */
    gravity: number;
  };

  chassis: {
    /** Total vehicle mass (kg). Higher = weightier feel and slower transitions. */
    mass: number;
    /** Yaw moment of inertia (kg·m^2). Lower = nimbler rotation; higher = calmer slides. */
    yawInertia: number;
    /** Wheelbase distance between front and rear axles (m). */
    wheelbase: number;
    /** Track width between left and right tyres (m). */
    trackWidth: number;
    /** Fraction of static weight on the front axle (0.45–0.58 typical). */
    frontWeightDist: number;
    /** Centre of gravity height above ground (m). Higher = more weight transfer & body roll. */
    cogHeight: number;
    /** Static chassis visual pitch/roll damping. */
    bodyPitchGain: number;
    bodyRollGain: number;
    launchSquatGain: number;
  };

  suspension: {
    /** Total usable suspension travel per wheel (m). Generous travel prevents bouncing off bumps. */
    restLength: number;
    maxCompression: number;
    maxDroop: number;
    /** Spring stiffness per wheel (N/m). Higher = flatter cornering, sharper bumps. */
    springRateFront: number;
    springRateRear: number;
    /** Damping rate per wheel (N·s/m). Higher = fewer oscillations after landings. */
    damperRateFront: number;
    damperRateRear: number;
    /** Anti-roll bar stiffness coupling left/right wheel compression (N/m). */
    antiRollFront: number;
    antiRollRear: number;
    /** Extra bump absorption when landing from air to keep landings plush. */
    landingSoftness: number;
  };

  tyre: {
    /** Base grip scale for all four tyres (higher = stickier cornering & stronger braking). */
    baseGrip: number;
    /** Multiplier on front grip (user-tunable "front tyre pressure" feel slider). */
    frontGripScale: number;
    /** Multiplier on rear grip (lower = easier power oversteer / wider drift angle). */
    rearGripScale: number;
    /**
     * Load sensitivity exponent: F_max ∝ (load / refLoad)^loadSensitivity.
     * 0.8 gives authentic diminishing grip on heavily loaded outer tyres.
     */
    loadSensitivity: number;
    /** Reference vertical load per wheel (N) used to normalize load sensitivity. */
    nominalWheelLoad: number;
    /** Peak slip angle in degrees for unloaded/nominal street tyres (6–10° typical). */
    peakSlipDeg: number;
    /** How much extra degrees of peak slip angle appear under heavy vertical load. */
    peakSlipLoadShiftDeg: number;
    /** Peak longitudinal slip ratio (0.10–0.18 typical). */
    peakSlipRatio: number;
    /** Pacejka-like shape factor controlling falloff steepness (smaller = gentler, catchable slides). */
    shapeLat: number;
    shapeLong: number;
    /** Post-peak minimum grip ratio (keeps slides controllable instead of falling off a cliff). */
    minPostPeakRatio: number;
    /** Tyre relaxation length (m). Short delay (~few ms) gives soft, progressive turn-in. */
    relaxationLength: number;
    /** Lateral damping added at very low speed to prevent jitter while stopped. */
    lowSpeedDamp: number;
    /** Rolling resistance coefficient on nominal tarmac. */
    rollingResistance: number;
  };

  drivetrain: {
    driveType: DriveType;
    /** Torque fraction routed to the front axle in AWD mode (0.0 = pure RWD, 0.5 = 50/50). */
    awdFrontSplit: number;
    /** Peak engine torque (N·m). */
    peakTorque: number;
    /** Engine torque curve shape multipliers (idle, low, mid, peak, redline). */
    torqueCurve: readonly [number, number, number, number, number];
    /** RPM values. */
    idleRpm: number;
    redlineRpm: number;
    revLimiterCutSec: number;
    /** 7 forward gear ratios + reverse ratio. */
    gearRatios: readonly number[];
    reverseRatio: number;
    finalDrive: number;
    /** Wheel rolling radius (m). */
    wheelRadius: number;
    /** Drivetrain efficiency (0.85–0.92). */
    efficiency: number;
    /** Momentary power cut during upshifts (s). */
    shiftTimeSec: number;
    /** Maximum speed limiters (m/s). Normal ~310 km/h, Nitro ~345 km/h. */
    topSpeedMs: number;
    nitroTopSpeedMs: number;
    /** Nitro bonus torque multiplier. */
    nitroTorqueMult: number;
    /** Engine braking torque factor when off-throttle. */
    engineBrakeTorque: number;
    /** Upshift/downshift RPM thresholds as fraction of redline. */
    upshiftRpmFrac: number;
    downshiftRpmFrac: number;
    /** Turbo boost spool rate & blow-off threshold. */
    turboSpoolRate: number;
    turboMaxBar: number;
    /** Max brake torque total (N·m) and front bias (0.60–0.68). */
    maxBrakeTorque: number;
    brakeFrontBias: number;
    /** Handbrake locks rear wheels and kicks the tail out cleanly. */
    handbrakeRearLockSlip: number;
    handbrakeYawKick: number;
  };

  aero: {
    /** Air density (kg/m^3). */
    airDensity: number;
    /** Drag coefficient * frontal area (Cd·A). */
    dragArea: number;
    /** Downforce coefficient * area (Cl·A). Keeps the car planted at high speed. */
    downforceArea: number;
    /** Front share of aero downforce (0.40–0.48). */
    downforceFrontBias: number;
  };

  steering: {
    /** Max front wheel steering lock at low speed (deg). */
    maxLockLowSpeedDeg: number;
    /** Max front wheel steering lock at high speed (deg). */
    maxLockHighSpeedDeg: number;
    /** Speed (m/s) where high-speed lock limit is fully blended in. */
    highSpeedRefMs: number;
    /** Exponent shaping speed-lock falloff (< 1 drops lock faster at 80–150 km/h). */
    speedLockCurve: number;
    /** How fast the steering ramps INTO a corner (1/s). */
    turnInRate: number;
    /** How fast the steering returns/counter-steers (1/s). Asymmetric for instant catches! */
    counterSteerRate: number;
    /** Extra steering lock allowance when counter-steering into a slide (deg). */
    counterSteerExtraDeg: number;
  };

  assists: {
    /** Master toggles exposed in settings. */
    steeringAssist: boolean;
    stabilityAssist: boolean;
    tractionControl: boolean;
    autoGearbox: boolean;
    autoAccel: boolean;

    /**
     * Hidden Forza-style front grip multiplier that prevents understeer ploughing.
     * Keep balanced with `tyre.rearGripScale` so normal steering never oversteers!
     */
    frontGripBoostBase: number;
    frontGripBoostTouchBonus: number;
    /** Cap on effective front slip angle (deg) so full lock never scrubs into a straight plough. */
    frontSlipCapDeg: number;

    /** Automatic counter-steer strength toward slide direction (0 = off, 1 = full). */
    autoCounterSteer: number;
    /** Max yaw/slip angle (deg) before stability assist applies corrective torque. */
    stabilitySlipThresholdDeg: number;
    /** Corrective yaw torque gain when past the stability threshold (N·m/rad). */
    stabilityStrength: number;
    /** Max yaw rate (rad/s) allowed before soft damping kicks in. */
    stabilityMaxYawRate: number;

    /** When false (default), ONLY the handbrake starts a drift. Set true to also allow hard-brake-turn drifts. */
    allowBrakeToDrift: boolean;
    /** Hard brake level (while turning) required to initiate a drift when `allowBrakeToDrift` is true. */
    driftBrakeThreshold: number;
    /** Rate at which rear grip smoothly recovers after releasing handbrake (1/s). */
    driftRecoveryRate: number;
    /** Drift sweet-spot window (deg). Inside this window during a drift, slides hold effortlessly. */
    driftWindowMinDeg: number;
    driftWindowMaxDeg: number;
    /** Extra lateral hold + gentle forward push inside the drift window so speed loss stays tiny. */
    driftHoldAssist: number;
    /** How strongly throttle widens the drift angle vs lifting tightens it. */
    driftThrottleSteer: number;
    /** Speed loss reduction factor while drifting cleanly (0 = full scrub, 0.7 = playful arcade). */
    driftSpeedKeep: number;

    /** Traction control aggressiveness when rear wheel slip ratio exceeds peak. */
    tcStrength: number;
    /** Drift-aware auto gearbox: slip angle above which upshifts are held so drift keeps power. */
    gearHoldSlipDeg: number;
    /** Wall bounce restitution & slide speed preservation. */
    wallBounce: number;
    wallSlideKeep: number;
    /** Air pitch/yaw control authority while airborne. */
    airControl: number;
  };

  controls: {
    steeringMode: SteeringMode;
    sensitivity: number;
    deadZone: number;
    /** Time (s) for steering input to ramp gradually from 0 to full lock when held (~0.25 s). */
    steerRampUpSec: number;
    /** Time (s) for steering input to return quickly back to centre on release. */
    steerReturnSec: number;
    vibrationEnabled: boolean;
    /** Haptic cooldown (ms) so multi-frame collisions don't stutter. */
    collisionHapticCooldownMs: number;
    kerbHapticCooldownMs: number;
  };

  camera: {
    view: CameraViewMode;
    /** Per-view base FOV at rest (degrees). */
    fovChaseRest: number;
    fovChaseTop: number;
    fovFarRest: number;
    fovFarTop: number;
    fovHood: number;
    fovBumper: number;
    /** Chase spring follow stiffness. */
    followStiffness: number;
    lookStiffness: number;
    /** Camera kick-back under accel / dive-forward under braking (m). */
    accelKickBack: number;
    brakeKickForward: number;
    /** Fraction of drift angle the camera swings toward direction of travel (0–0.8). */
    driftLookAhead: number;
    /** Subtle roll lean into corners (rad). */
    cornerLeanRad: number;
    /** Speed-based micro shake intensity (zero bump shake added on gravel/dirt). */
    speedShake: number;
    /** Motion blur / speed lines toggle (off by default on low-end phones). */
    motionBlur: boolean;
  };

  audio: {
    masterVolume: number;
    carProfile: EngineAudioProfile;
  };
}

export const SURFACES: Record<SurfaceId, SurfaceConfig> = {
  tarmac: {
    id: 'tarmac',
    label: 'TARMAC',
    grip: 1.0,
    rollingDrag: 1.0,
    understeerBias: 0.0,
    bumpAmp: 0.008,
    bumpFreq: 0.55,
    squealGain: 1.0,
    scrubGain: 0.0,
    particleTint: 0,
    particleDensity: 1.0,
  },
  wet: {
    id: 'wet',
    label: 'WET',
    grip: 0.84,
    rollingDrag: 1.08,
    understeerBias: 0.06,
    bumpAmp: 0.01,
    bumpFreq: 0.5,
    squealGain: 0.62,
    scrubGain: 0.45,
    particleTint: 1,
    particleDensity: 1.25,
  },
  gravel: {
    id: 'gravel',
    label: 'GRAVEL',
    grip: 0.72,
    rollingDrag: 1.38,
    understeerBias: 0.16,
    bumpAmp: 0.045,
    bumpFreq: 1.4,
    squealGain: 0.08,
    scrubGain: 1.0,
    particleTint: 2,
    particleDensity: 1.45,
  },
  dirt: {
    id: 'dirt',
    label: 'DIRT',
    grip: 0.66,
    rollingDrag: 1.5,
    understeerBias: 0.22,
    bumpAmp: 0.055,
    bumpFreq: 1.25,
    squealGain: 0.04,
    scrubGain: 0.88,
    particleTint: 2,
    particleDensity: 1.55,
  },
  grass: {
    id: 'grass',
    label: 'GRASS',
    grip: 0.56,
    rollingDrag: 1.85,
    understeerBias: 0.28,
    bumpAmp: 0.07,
    bumpFreq: 1.1,
    squealGain: 0.0,
    scrubGain: 0.32,
    particleTint: 3,
    particleDensity: 1.2,
  },
};

export const CAR_AUDIO_PROFILES: Record<string, EngineAudioProfile> = {
  orange_track_special: {
    id: 'orange_track_special',
    name: 'Orange Track Special V10',
    idleRpm: 1050,
    redlineRpm: 8600,
    cylinders: 10,
    firingPitch: 1.0,
    intakeVol: 0.42,
    blockVol: 0.55,
    exhaustVol: 0.68,
    turboVol: 0.26,
    gearWhineVol: 0.12,
    backfireLevel: 0.65,
    // To use real recorded loops later, uncomment & provide public audio URLs:
    // samples: {
    //   idle: '/audio/v10-idle.ogg',
    //   mid: '/audio/v10-mid.ogg',
    //   high: '/audio/v10-high.ogg',
    //   idleBaseRpm: 1200,
    //   midBaseRpm: 4200,
    //   highBaseRpm: 7800,
    // },
  },
  /**
   * 2021 Lamborghini Countach LPI 800-4 (L539 6.5L NA 60° V12 + 48V supercapacitor hybrid):
   * - Firing order: 1-12-4-9-2-11-6-7-3-10-5-8 (even 60° crank intervals -> smooth harmonic howl)
   * - Peak power 780 CV @ 8,500 rpm, max engine speed 8,700 rpm, warm idle ~900 rpm
   * - Naturally aspirated: turboVol MUST stay 0 (no turbo whistle, no blow-off valve)
   * - 7-speed ISR shifts: quick ~55 ms torque cut + light titanium crackle on lift-off
   */
  countach_lpi800_4: {
    id: 'countach_lpi800_4',
    name: 'Countach LPI 800-4 6.5L V12 Hybrid',
    idleRpm: 900,
    redlineRpm: 8700,
    cylinders: 12,
    firingPitch: 1.06,
    intakeVol: 0.56,
    blockVol: 0.62,
    exhaustVol: 0.78,
    turboVol: 0,
    gearWhineVol: 0.10,
    backfireLevel: 0.42,
    hybridMotorVol: 0.14,
    v12ScreamBlend: 0.85,
    shiftCutMs: 55,
    crackleToneHz: 680,
  },
};

export function detectLowEndMobile(): boolean {
  if (typeof navigator === 'undefined') return false;
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 4;
  const cores = navigator.hardwareConcurrency ?? 4;
  const reduced =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  return Boolean(reduced || mem <= 3 || cores <= 4);
}

function makeBaseConfig(): VehicleTuningConfig {
  const lowEnd = detectLowEndMobile();
  return {
    preset: 'forza',
    physics: {
      fixedHz: 120,
      maxSubsteps: 6,
      gravity: 9.81,
    },
    chassis: {
      mass: 1460,
      yawInertia: 2550,
      wheelbase: 2.68,
      trackWidth: 1.66,
      frontWeightDist: 0.48,
      cogHeight: 0.52,
      bodyPitchGain: 1.0,
      bodyRollGain: 1.0,
      launchSquatGain: 1.15,
    },
    suspension: {
      restLength: 0.36,
      maxCompression: 0.19,
      maxDroop: 0.22,
      springRateFront: 46000,
      springRateRear: 43000,
      damperRateFront: 4600,
      damperRateRear: 4350,
      antiRollFront: 14500,
      antiRollRear: 11500,
      landingSoftness: 0.65,
    },
    tyre: {
      baseGrip: 1.38,
      frontGripScale: 1.02,
      rearGripScale: 1.24, // Strong rear grip so steering + throttle alone never starts a drift!
      loadSensitivity: 0.8,
      nominalWheelLoad: 3600,
      peakSlipDeg: 9.0,
      peakSlipLoadShiftDeg: 2.2,
      peakSlipRatio: 0.14,
      shapeLat: 1.28,
      shapeLong: 1.4,
      minPostPeakRatio: 0.76,
      relaxationLength: 0.30,
      lowSpeedDamp: 6.0,
      rollingResistance: 0.015,
    },
    drivetrain: {
      driveType: 'AWD',
      awdFrontSplit: 0.34, // Balanced AWD puts power down cleanly without kicking the tail out!
      peakTorque: 690,
      torqueCurve: [0.58, 0.78, 0.95, 1.0, 0.86],
      idleRpm: 1050,
      redlineRpm: 8600,
      revLimiterCutSec: 0.045,
      gearRatios: [3.22, 2.26, 1.68, 1.30, 1.04, 0.85, 0.70],
      reverseRatio: -3.05,
      finalDrive: 3.42,
      wheelRadius: 0.345,
      efficiency: 0.89,
      shiftTimeSec: 0.085,
      topSpeedMs: 86.5, // ~311 km/h
      nitroTopSpeedMs: 96.0, // ~346 km/h
      nitroTorqueMult: 1.48,
      engineBrakeTorque: 120,
      upshiftRpmFrac: 0.93,
      downshiftRpmFrac: 0.48,
      turboSpoolRate: 3.4,
      turboMaxBar: 1.35,
      maxBrakeTorque: 18500,
      brakeFrontBias: 0.64,
      handbrakeRearLockSlip: 0.88,
      handbrakeYawKick: 5400,
    },
    aero: {
      airDensity: 1.225,
      dragArea: 0.56,
      downforceArea: 0.42,
      downforceFrontBias: 0.43,
    },
    steering: {
      maxLockLowSpeedDeg: 32,
      maxLockHighSpeedDeg: 5.5,
      highSpeedRefMs: 62,
      speedLockCurve: 0.42, // Brings lock down cleanly around 100 km/h (~11°) and ~5.5° at top speed
      turnInRate: 6.5,
      counterSteerRate: 14.5,
      counterSteerExtraDeg: 18,
    },
    assists: {
      steeringAssist: true,
      stabilityAssist: true,
      tractionControl: true,
      autoGearbox: true,
      autoAccel: true,

      frontGripBoostBase: 1.04,
      frontGripBoostTouchBonus: 0.03,
      frontSlipCapDeg: 10.5,

      autoCounterSteer: 0.82,
      stabilitySlipThresholdDeg: 40,
      stabilityStrength: 9500,
      stabilityMaxYawRate: 2.25,

      allowBrakeToDrift: false,
      driftBrakeThreshold: 0.55,
      driftRecoveryRate: 2.8,
      driftWindowMinDeg: 14,
      driftWindowMaxDeg: 50,
      driftHoldAssist: 0.72,
      driftThrottleSteer: 0.65,
      driftSpeedKeep: 0.68,

      tcStrength: 0.62,
      gearHoldSlipDeg: 13.0,
      wallBounce: 0.34,
      wallSlideKeep: 0.91,
      airControl: 1.1,
    },
    controls: {
      steeringMode: 'buttons',
      sensitivity: 1.0,
      deadZone: 0.08,
      steerRampUpSec: 0.25,
      steerReturnSec: 0.08,
      vibrationEnabled: true,
      collisionHapticCooldownMs: 320,
      kerbHapticCooldownMs: 110,
    },
    camera: {
      view: 'chase',
      fovChaseRest: 75,
      fovChaseTop: 95,
      fovFarRest: 72,
      fovFarTop: 90,
      fovHood: 78,
      fovBumper: 82,
      followStiffness: 11.5,
      lookStiffness: 14.0,
      accelKickBack: 0.55,
      brakeKickForward: 0.42,
      driftLookAhead: 0.58,
      cornerLeanRad: 0.042,
      speedShake: 0.08,
      motionBlur: !lowEnd,
    },
    audio: {
      masterVolume: 0.62,
      carProfile: CAR_AUDIO_PROFILES.orange_track_special,
    },
  };
}

/** Deep preset definitions selectable at runtime: Arcade, Forza Horizon (default), Simulation. */
export function createPresetConfig(preset: HandlingPresetId): VehicleTuningConfig {
  const cfg = makeBaseConfig();
  cfg.preset = preset;

  if (preset === 'arcade') {
    cfg.tyre.baseGrip = 1.58;
    cfg.tyre.frontGripScale = 1.06;
    cfg.tyre.rearGripScale = 1.32;
    cfg.tyre.peakSlipDeg = 10.5;
    cfg.tyre.shapeLat = 1.18;
    cfg.tyre.minPostPeakRatio = 0.84;
    cfg.tyre.relaxationLength = 0.22;

    cfg.suspension.antiRollFront = 18000;
    cfg.suspension.antiRollRear = 14500;
    cfg.suspension.springRateFront = 52000;
    cfg.suspension.springRateRear = 49000;

    cfg.steering.maxLockLowSpeedDeg = 34;
    cfg.steering.maxLockHighSpeedDeg = 6.2;
    cfg.steering.speedLockCurve = 0.45;
    cfg.steering.turnInRate = 8.0;
    cfg.steering.counterSteerRate = 17.5;

    cfg.assists.steeringAssist = true;
    cfg.assists.stabilityAssist = true;
    cfg.assists.tractionControl = true;
    cfg.assists.frontGripBoostBase = 1.08;
    cfg.assists.frontGripBoostTouchBonus = 0.04;
    cfg.assists.frontSlipCapDeg = 9.5;
    cfg.assists.autoCounterSteer = 0.90;
    cfg.assists.stabilitySlipThresholdDeg = 34;
    cfg.assists.stabilityStrength = 13500;
    cfg.assists.driftHoldAssist = 0.88;
    cfg.assists.driftSpeedKeep = 0.84;
    cfg.assists.wallSlideKeep = 0.95;
  } else if (preset === 'simulation') {
    cfg.tyre.baseGrip = 1.18;
    cfg.tyre.frontGripScale = 1.0;
    cfg.tyre.rearGripScale = 1.08;
    cfg.tyre.peakSlipDeg = 7.4;
    cfg.tyre.shapeLat = 1.50;
    cfg.tyre.minPostPeakRatio = 0.60;
    cfg.tyre.relaxationLength = 0.38;

    cfg.drivetrain.driveType = 'RWD';
    cfg.drivetrain.awdFrontSplit = 0.0;

    cfg.steering.maxLockLowSpeedDeg = 30;
    cfg.steering.maxLockHighSpeedDeg = 5.0;
    cfg.steering.speedLockCurve = 0.40;
    cfg.steering.turnInRate = 5.0;
    cfg.steering.counterSteerRate = 9.5;
    cfg.steering.counterSteerExtraDeg = 8;

    cfg.assists.steeringAssist = false;
    cfg.assists.stabilityAssist = false;
    cfg.assists.tractionControl = false;
    cfg.assists.frontGripBoostBase = 1.0;
    cfg.assists.frontGripBoostTouchBonus = 0.0;
    cfg.assists.frontSlipCapDeg = 28;
    cfg.assists.autoCounterSteer = 0.15;
    cfg.assists.stabilitySlipThresholdDeg = 58;
    cfg.assists.stabilityStrength = 2600;
    cfg.assists.driftHoldAssist = 0.18;
    cfg.assists.driftSpeedKeep = 0.15;
    cfg.assists.tcStrength = 0.25;
    cfg.assists.wallBounce = 0.42;
    cfg.assists.wallSlideKeep = 0.82;
  }

  return cfg;
}

export function cloneConfig(cfg: VehicleTuningConfig): VehicleTuningConfig {
  return {
    ...cfg,
    physics: { ...cfg.physics },
    chassis: { ...cfg.chassis },
    suspension: { ...cfg.suspension },
    tyre: { ...cfg.tyre },
    drivetrain: { ...cfg.drivetrain },
    aero: { ...cfg.aero },
    steering: { ...cfg.steering },
    assists: { ...cfg.assists },
    controls: { ...cfg.controls },
    camera: { ...cfg.camera },
    audio: { ...cfg.audio },
  };
}
