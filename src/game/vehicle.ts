/**
 * Custom 120 Hz fixed-timestep Forza Horizon-style vehicle simulation.
 *
 * Coordinate convention (matches Three.js Y-up & Skyline Rush track):
 * - Track forward tangent points roughly along -Z.
 * - heading = 0 faces -Z; fwd = (-sin(heading), 0, -cos(heading)); right = (cos(heading), 0, -sin(heading)).
 * - Steering RIGHT (+1) decreases heading (yawRate < 0); steering LEFT (-1) increases heading (yawRate > 0).
 * - Zero heap allocations inside step() and interpolate().
 */

import * as THREE from 'three';
import {
  SURFACES,
  type SurfaceConfig,
  type SurfaceId,
  type VehicleTuningConfig,
} from './config';
import {
  BAY_END_S,
  BAY_START_S,
  BRIDGE_END_S,
  BRIDGE_START_S,
  HALF_ROAD,
  MOUNTAIN_END_S,
  MOUNTAIN_START_S,
  RAIL_LIMIT,
  TUNNEL_END_S,
  TUNNEL_START_S,
  type Track,
} from './track';

export const WHEEL_FL = 0;
export const WHEEL_FR = 1;
export const WHEEL_RL = 2;
export const WHEEL_RR = 3;

export interface VehicleInput {
  /** Desired steering [-1 left .. +1 right]. */
  steer: number;
  /** Throttle [0 .. 1]. */
  throttle: number;
  /** Brake / reverse [0 .. 1]. */
  brake: number;
  /** Handbrake / drift trigger [0 .. 1]. */
  handbrake: number;
  /** Nitro boost active. */
  nitro: boolean;
  /** True when steering comes from touch/tilt (receives extra mobile front-grip assist). */
  isTouchInput: boolean;
}

export interface WheelTelemetry {
  name: 'FL' | 'FR' | 'RL' | 'RR';
  /** Signed slip angle in degrees. */
  slipAngleDeg: number;
  /** Longitudinal slip ratio [-1 .. +1+]. */
  slipRatio: number;
  /** Combined slip magnitude [0 .. 1.5+] normalized to peak grip limit. */
  slipNorm: number;
  /** Vertical tyre load (Newtons). */
  loadN: number;
  /** Suspension compression (meters, positive = compressed). */
  compression: number;
  /** True when tyre is touching the ground. */
  grounded: boolean;
  /** Surface currently under this wheel. */
  surface: SurfaceId;
  /** Wheel spin angle (rad). */
  spinAngle: number;
  /** Wheel angular velocity (rad/s). */
  omega: number;
  /** Applied steering angle on this wheel (rad). */
  steerAngleRad: number;
  /** Peak lateral force this step (N). */
  latForceN: number;
  /** Peak longitudinal force this step (N). */
  longForceN: number;
  /** Multi-point smoothed ground height offset relative to track plane. */
  groundOffsetY: number;
}

export interface VehicleEvents {
  shiftedUp: boolean;
  shiftedDown: boolean;
  revLimiterHit: boolean;
  bovTriggered: boolean;
  backfireTriggered: boolean;
  landed: boolean;
  landingImpact: number;
  wallImpact: boolean;
  wallImpactSpeed: number;
  scrapingWall: boolean;
  kerbHit: boolean;
  kerbIntensity: number;
  carImpactSpeed: number;
  driftComboTick: boolean;
}

export interface VehicleSnapshot {
  s: number;
  lat: number;
  wx: number;
  wy: number;
  wz: number;
  heading: number;
  yawOffset: number;
  bodyPitch: number;
  bodyRoll: number;
  bodyHeave: number;
  speedMs: number;
  vx: number;
  vz: number;
  localVx: number;
  localVz: number;
  yawRate: number;
  steerAngleRad: number;
  autoCounterSteerDeg: number;
  slipAngleDeg: number;
  rpm: number;
  rpmNorm: number;
  gear: number; // -1 = R, 1..7 = forward
  boostBar: number;
  throttle: number;
  brake: number;
  handbrake: number;
  nitroActive: boolean;
  nitroCharge: number;
  drifting: boolean;
  driftIntensity: number;
  driftAngleDeg: number;
  groundedCount: number;
  airborne: boolean;
  frontSlipMax: number;
  rearSlipMax: number;
  frontSurface: SurfaceId;
  rearSurface: SurfaceId;
  scraping: boolean;
  wallSide: number;
  aLong: number;
  aLat: number;
  frontGripEffective: number;
  rearGripEffective: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function evaluateTorqueCurve(curve: readonly [number, number, number, number, number], frac: number): number {
  const f = clamp(frac, 0, 1) * 4;
  const i0 = Math.min(3, Math.floor(f));
  const t = f - i0;
  return lerp(curve[i0], curve[i0 + 1], t);
}

/**
 * Simplified Pacejka-style Magic Formula curve with gentle post-peak falloff
 * so street tyres peak smoothly (6–10°) and drifts stay catchable.
 */
function pacejkaNormalized(slipNorm: number, shape: number, minPostPeak: number): number {
  const absS = Math.abs(slipNorm);
  if (absS < 1e-5) return 0;
  const sign = slipNorm < 0 ? -1 : 1;
  // Classic simplified magic curve peaking at |slipNorm| = 1.0
  const B = 1.18;
  const C = shape;
  const E = -0.35;
  const x = B * absS;
  const raw = Math.sin(C * Math.atan(x - E * (x - Math.atan(x))));
  // Normalize peak near ~1 and enforce gentle floor after peak so grip never drops off a cliff
  const peak = Math.max(0.55, Math.sin(C * Math.atan(B - E * (B - Math.atan(B)))));
  let y = raw / peak;
  if (absS > 1.0) {
    const excess = clamp((absS - 1.0) * 0.42, 0, 1);
    const floor = minPostPeak + (1 - minPostPeak) * Math.exp(-excess * 2.2);
    y = Math.max(y, floor);
  }
  return sign * clamp(y, -1.05, 1.05);
}

function makeEmptySnapshot(): VehicleSnapshot {
  return {
    s: 14,
    lat: 0,
    wx: 0,
    wy: 6,
    wz: -14,
    heading: 0,
    yawOffset: 0,
    bodyPitch: 0,
    bodyRoll: 0,
    bodyHeave: 0,
    speedMs: 0,
    vx: 0,
    vz: 0,
    localVx: 0,
    localVz: 0,
    yawRate: 0,
    steerAngleRad: 0,
    autoCounterSteerDeg: 0,
    slipAngleDeg: 0,
    rpm: 1050,
    rpmNorm: 0.12,
    gear: 1,
    boostBar: 0,
    throttle: 0,
    brake: 0,
    handbrake: 0,
    nitroActive: false,
    nitroCharge: 0.65,
    drifting: false,
    driftIntensity: 0,
    driftAngleDeg: 0,
    groundedCount: 4,
    airborne: false,
    frontSlipMax: 0,
    rearSlipMax: 0,
    frontSurface: 'tarmac',
    rearSurface: 'tarmac',
    scraping: false,
    wallSide: 0,
    aLong: 0,
    aLat: 0,
    frontGripEffective: 1,
    rearGripEffective: 1,
  };
}

function copySnapshot(dst: VehicleSnapshot, src: VehicleSnapshot): void {
  dst.s = src.s;
  dst.lat = src.lat;
  dst.wx = src.wx;
  dst.wy = src.wy;
  dst.wz = src.wz;
  dst.heading = src.heading;
  dst.yawOffset = src.yawOffset;
  dst.bodyPitch = src.bodyPitch;
  dst.bodyRoll = src.bodyRoll;
  dst.bodyHeave = src.bodyHeave;
  dst.speedMs = src.speedMs;
  dst.vx = src.vx;
  dst.vz = src.vz;
  dst.localVx = src.localVx;
  dst.localVz = src.localVz;
  dst.yawRate = src.yawRate;
  dst.steerAngleRad = src.steerAngleRad;
  dst.autoCounterSteerDeg = src.autoCounterSteerDeg;
  dst.slipAngleDeg = src.slipAngleDeg;
  dst.rpm = src.rpm;
  dst.rpmNorm = src.rpmNorm;
  dst.gear = src.gear;
  dst.boostBar = src.boostBar;
  dst.throttle = src.throttle;
  dst.brake = src.brake;
  dst.handbrake = src.handbrake;
  dst.nitroActive = src.nitroActive;
  dst.nitroCharge = src.nitroCharge;
  dst.drifting = src.drifting;
  dst.driftIntensity = src.driftIntensity;
  dst.driftAngleDeg = src.driftAngleDeg;
  dst.groundedCount = src.groundedCount;
  dst.airborne = src.airborne;
  dst.frontSlipMax = src.frontSlipMax;
  dst.rearSlipMax = src.rearSlipMax;
  dst.frontSurface = src.frontSurface;
  dst.rearSurface = src.rearSurface;
  dst.scraping = src.scraping;
  dst.wallSide = src.wallSide;
  dst.aLong = src.aLong;
  dst.aLat = src.aLat;
  dst.frontGripEffective = src.frontGripEffective;
  dst.rearGripEffective = src.rearGripEffective;
}

export class VehicleSim {
  public config: VehicleTuningConfig;
  private readonly track: Track;

  public readonly wheels: [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry];
  public readonly prev: VehicleSnapshot = makeEmptySnapshot();
  public readonly curr: VehicleSnapshot = makeEmptySnapshot();
  public readonly render: VehicleSnapshot = makeEmptySnapshot();
  public readonly events: VehicleEvents = {
    shiftedUp: false,
    shiftedDown: false,
    revLimiterHit: false,
    bovTriggered: false,
    backfireTriggered: false,
    landed: false,
    landingImpact: 0,
    wallImpact: false,
    wallImpactSpeed: 0,
    scrapingWall: false,
    kerbHit: false,
    kerbIntensity: 0,
    carImpactSpeed: 0,
    driftComboTick: false,
  };

  // Fixed-timestep accumulator
  private accumulator = 0;

  // Dynamic internal physics state
  private wx = 0;
  private wy = 6;
  private wz = -14;
  private vx = 0;
  private vy = 0;
  private vz = 0;
  private heading = 0;
  private yawRate = 0;
  private pitchVel = 0;
  private rollVel = 0;
  private heaveVel = 0;

  private trackS = 14;
  private trackLat = 0;
  private trackHeading = 0;

  private smoothedSteer = 0;
  private autoCounterSteer = 0;
  private aLong = 0;
  private aLat = 0;
  private lastThrottle = 0;

  private gear = 1; // -1 reverse, 1..7 forward
  private rpm = 1050;
  private boostBar = 0;
  private shiftTimer = 0;
  private shiftCooldown = 0;
  private revCutTimer = 0;
  private backfireCooldown = 0;
  private wasAirborne = false;
  private wallHitCooldown = 0;
  private lastFrameScrape = false;

  // Drift tracking (explicitly triggered ONLY by handbrake or hard braking while turning)
  private driftModeActive = false;
  private driftRecovery = 0; // 1 = full drift dip, decays smoothly to 0 as rear grip recovers
  public driftDuration = 0;
  public driftCombo = 0;
  public driftComboGrace = 0;
  public driftComboBankedBonus = 0;
  public nitroCharge = 0.65;

  // Suspension previous compression for damper velocity
  private prevComp = new Float32Array(4);
  private wheelLatSlipRelax = new Float32Array(4);
  private wheelLongSlipRelax = new Float32Array(4);

  // Scratch Three.js vectors (zero allocations during simulation!)
  private tmpPos = new THREE.Vector3();
  private tmpTan = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpUp = new THREE.Vector3();
  private tmpPos2 = new THREE.Vector3();
  private tmpTan2 = new THREE.Vector3();
  private tmpRight2 = new THREE.Vector3();
  private tmpUp2 = new THREE.Vector3();

  // Wheel local coords relative to CoG (computed from config each step so live slider changes apply!)
  private wheelLocalX = new Float32Array(4);
  private wheelLocalZ = new Float32Array(4);
  private wheelLoad = new Float32Array(4);
  private wheelGroundY = new Float32Array(4);

  constructor(track: Track, config: VehicleTuningConfig) {
    this.track = track;
    this.config = config;

    const names: ('FL' | 'FR' | 'RL' | 'RR')[] = ['FL', 'FR', 'RL', 'RR'];
    this.wheels = names.map((name) => ({
      name,
      slipAngleDeg: 0,
      slipRatio: 0,
      slipNorm: 0,
      loadN: config.tyre.nominalWheelLoad,
      compression: 0.08,
      grounded: true,
      surface: 'tarmac' as SurfaceId,
      spinAngle: 0,
      omega: 0,
      steerAngleRad: 0,
      latForceN: 0,
      longForceN: 0,
      groundOffsetY: 0,
    })) as [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry];

    this.reset(14, 0);
  }

  public setConfig(config: VehicleTuningConfig): void {
    this.config = config;
  }

  public reset(startS = 14, startLat = 0): void {
    this.trackS = startS;
    this.trackLat = startLat;
    this.track.getFrameAt(startS, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);

    this.wx = this.tmpPos.x + this.tmpRight.x * startLat;
    this.wy = this.tmpPos.y;
    this.wz = this.tmpPos.z + this.tmpRight.z * startLat;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;

    // Heading where fwd = (-sin h, 0, -cos h) aligns with track tangent
    this.trackHeading = Math.atan2(-this.tmpTan.x, -this.tmpTan.z);
    this.heading = this.trackHeading;
    this.yawRate = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.heaveVel = 0;

    this.smoothedSteer = 0;
    this.autoCounterSteer = 0;
    this.aLong = 0;
    this.aLat = 0;
    this.lastThrottle = 0;

    this.gear = 1;
    this.rpm = this.config.drivetrain.idleRpm;
    this.boostBar = 0;
    this.shiftTimer = 0;
    this.shiftCooldown = 0;
    this.revCutTimer = 0;
    this.backfireCooldown = 0;
    this.wasAirborne = false;
    this.wallHitCooldown = 0;
    this.lastFrameScrape = false;
    this.accumulator = 0;

    this.driftModeActive = false;
    this.driftRecovery = 0;
    this.driftDuration = 0;
    this.driftCombo = 0;
    this.driftComboGrace = 0;
    this.driftComboBankedBonus = 0;
    this.nitroCharge = 0.65;

    for (let i = 0; i < 4; i++) {
      this.prevComp[i] = 0.08;
      this.wheelLatSlipRelax[i] = 0;
      this.wheelLongSlipRelax[i] = 0;
      this.wheels[i].slipAngleDeg = 0;
      this.wheels[i].slipRatio = 0;
      this.wheels[i].slipNorm = 0;
      this.wheels[i].loadN = (this.config.chassis.mass * this.config.physics.gravity) * 0.25;
      this.wheels[i].compression = 0.08;
      this.wheels[i].grounded = true;
      this.wheels[i].surface = 'tarmac';
      this.wheels[i].omega = 0;
      this.wheels[i].steerAngleRad = 0;
      this.wheels[i].latForceN = 0;
      this.wheels[i].longForceN = 0;
      this.wheels[i].groundOffsetY = 0;
    }

    this.curr.bodyPitch = 0;
    this.curr.bodyRoll = 0;
    this.curr.bodyHeave = 0;
    this.curr.drifting = false;
    this.curr.driftIntensity = 0;
    this.curr.driftAngleDeg = 0;
    this.curr.groundedCount = 4;
    this.curr.airborne = false;
    this.curr.frontSlipMax = 0;
    this.curr.rearSlipMax = 0;
    this.curr.frontSurface = 'tarmac';
    this.curr.rearSurface = 'tarmac';
    this.curr.scraping = false;
    this.curr.wallSide = 0;
    this.curr.frontGripEffective = this.config.tyre.frontGripScale;
    this.curr.rearGripEffective = this.config.tyre.rearGripScale;

    this.writeSnapshot(this.curr, 0, 0, 0, false);
    copySnapshot(this.prev, this.curr);
    copySnapshot(this.render, this.curr);
    this.clearEvents();
  }

  public clearEvents(): void {
    this.events.shiftedUp = false;
    this.events.shiftedDown = false;
    this.events.revLimiterHit = false;
    this.events.bovTriggered = false;
    this.events.backfireTriggered = false;
    this.events.landed = false;
    this.events.landingImpact = 0;
    this.events.wallImpact = false;
    this.events.wallImpactSpeed = 0;
    this.events.scrapingWall = false;
    this.events.kerbHit = false;
    this.events.kerbIntensity = 0;
    this.events.carImpactSpeed = 0;
    this.events.driftComboTick = false;
    this.driftComboBankedBonus = 0;
  }

  /** Manual gear shift actions (when autoGearbox is off). */
  public shiftUp(): void {
    if (this.gear < this.config.drivetrain.gearRatios.length) {
      this.gear = this.gear < 1 ? 1 : this.gear + 1;
      this.shiftTimer = this.config.drivetrain.shiftTimeSec;
      this.events.shiftedUp = true;
    }
  }

  public shiftDown(): void {
    if (this.gear > 1) {
      this.gear--;
      this.shiftTimer = this.config.drivetrain.shiftTimeSec * 0.7;
      this.events.shiftedDown = true;
    } else if (this.gear === 1 && this.curr.speedMs < 3.5) {
      this.gear = -1;
    }
  }

  /** Apply gentle lateral/longitudinal bump impulse from an AI racer collision. */
  public applyCarCollision(impulseX: number, impulseZ: number, speedLoss: number, impactSpeed: number): void {
    const invMass = 1 / Math.max(400, this.config.chassis.mass);
    this.vx += impulseX * invMass;
    this.vz += impulseZ * invMass;
    const spd = Math.hypot(this.vx, this.vz);
    if (spd > 14 && speedLoss > 0) {
      const keep = Math.max(12, spd - speedLoss) / spd;
      this.vx *= keep;
      this.vz *= keep;
    }
    this.events.carImpactSpeed = Math.max(this.events.carImpactSpeed, impactSpeed);
  }

  /** Sample surface type from track longitudinal position `s` and lateral offset `lat`. */
  public getSurfaceAt(s: number, lat: number): SurfaceId {
    const absLat = Math.abs(lat);
    // Outermost shoulder next to rail
    if (absLat > HALF_ROAD - 1.55) {
      if (s >= MOUNTAIN_START_S && s <= MOUNTAIN_END_S) return 'grass';
      if (s >= BAY_START_S && s <= BAY_END_S) return 'gravel';
      if (s > TUNNEL_START_S && s < TUNNEL_END_S) return 'tarmac';
      return 'dirt';
    }
    // Mountain pass outer edge dirt strip
    if (s >= MOUNTAIN_START_S && s <= MOUNTAIN_END_S && absLat > HALF_ROAD - 2.6) {
      return 'dirt';
    }
    // Coastal bay & bridge damp/wet patches
    if (s >= BAY_START_S && s <= BAY_END_S) {
      return absLat > HALF_ROAD - 3.2 ? 'gravel' : 'wet';
    }
    if (s >= BRIDGE_START_S && s <= BRIDGE_END_S) {
      return 'wet';
    }
    // Tunnel is dry grippy tarmac
    if (s >= TUNNEL_START_S && s <= TUNNEL_END_S) {
      return 'tarmac';
    }
    // Harbour has light rain-damp tarmac
    if (s < TUNNEL_START_S && absLat < 4.5 && ((Math.sin(s * 0.045) * 0.5 + 0.5) > 0.55)) {
      return 'wet';
    }
    return 'tarmac';
  }

  /**
   * Multi-point smoothed ground height offset at world-space wheel location `(s, lat)`.
   * Averages 3 sample points longitudinally so kerbs & rough dirt feel like texture, not hard spikes.
   */
  private sampleGroundAtWheel(s: number, lat: number, surface: SurfaceConfig): { y: number; bumpOffset: number; kerb: number } {
    let bumpSum = 0;
    let kerbFlag = 0;
    const absLat = Math.abs(lat);
    const onKerb = absLat > 6.55 && absLat <= HALF_ROAD - 1.1;

    // 3-point footprint filter along the tyre contact patch (~0.32m span)
    for (let k = -1; k <= 1; k++) {
      const sk = s + k * 0.16;
      const w = k === 0 ? 0.5 : 0.25;
      let h = 0;
      if (surface.bumpAmp > 0) {
        h += Math.sin(sk * surface.bumpFreq + lat * 2.1) * surface.bumpAmp * 0.65;
        h += Math.cos(sk * surface.bumpFreq * 2.3 - lat * 3.7) * surface.bumpAmp * 0.35;
      }
      if (onKerb) {
        const rumble = Math.sin(sk * 3.8) > 0 ? 0.022 : 0.004;
        h += rumble;
        kerbFlag = 1;
      }
      bumpSum += h * w;
    }

    // Road crest elevation sampled cleanly from track spline
    this.track.getFrameAt(s, this.tmpPos2, this.tmpTan2, this.tmpRight2, this.tmpUp2);
    const baseY = this.tmpPos2.y + this.tmpRight2.y * lat;
    return { y: baseY + bumpSum, bumpOffset: bumpSum, kerb: kerbFlag };
  }

  /**
   * Advance the simulation with a fixed 120 Hz accumulator and produce
   * interpolated rendering state for smooth 60/120 Hz display.
   */
  public update(frameDt: number, input: VehicleInput): VehicleSnapshot {
    const cfg = this.config;
    const fixedDt = 1 / Math.max(60, cfg.physics.fixedHz);
    const clampedFrame = Math.min(0.05, Math.max(0.0001, frameDt));

    this.clearEvents();
    this.accumulator += clampedFrame;

    let steps = 0;
    while (this.accumulator >= fixedDt && steps < cfg.physics.maxSubsteps) {
      copySnapshot(this.prev, this.curr);
      this.stepPhysics(fixedDt, input);
      this.accumulator -= fixedDt;
      steps++;
    }
    if (steps === cfg.physics.maxSubsteps) {
      this.accumulator = 0;
    }

    const alpha = clamp(this.accumulator / fixedDt, 0, 1);
    this.interpolate(alpha);
    return this.render;
  }

  /** Fixed-timestep physics step (usable directly in headless Node acceptance tests!). */
  public stepPhysics(dt: number, input: VehicleInput): void {
    const cfg = this.config;
    const ch = cfg.chassis;
    const sus = cfg.suspension;
    const ty = cfg.tyre;
    const dr = cfg.drivetrain;
    const st = cfg.steering;
    const as = cfg.assists;
    const grav = cfg.physics.gravity;

    // Timers
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    if (this.shiftCooldown > 0) this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    if (this.revCutTimer > 0) this.revCutTimer = Math.max(0, this.revCutTimer - dt);
    if (this.backfireCooldown > 0) this.backfireCooldown = Math.max(0, this.backfireCooldown - dt);
    if (this.wallHitCooldown > 0) this.wallHitCooldown = Math.max(0, this.wallHitCooldown - dt);

    // 1. Update local track coordinates (s, lat) around current trackS
    this.projectOntoTrack();
    this.track.getFrameAt(this.trackS, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);
    this.trackHeading = Math.atan2(-this.tmpTan.x, -this.tmpTan.z);

    // 2. Orientation basis from current heading
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    // Forward = (-sinH, -cosH), Right = (cosH, -sinH)
    const fwdX = -sinH;
    const fwdZ = -cosH;
    const rgtX = cosH;
    const rgtZ = -sinH;

    // Velocity in chassis local space (localVz negative = forward in -Z convention, so we use vLong = dot(v, fwd))
    const vLong = this.vx * fwdX + this.vz * fwdZ; // positive = forward
    const vLat = this.vx * rgtX + this.vz * rgtZ;  // positive = moving right
    const speedMs = Math.hypot(vLong, vLat);

    // Body slip angle (positive when tail swings left while car slides right)
    const bodySlipRad = speedMs > 1.8 ? Math.atan2(vLat, Math.max(1.5, Math.abs(vLong))) : 0;
    const bodySlipDeg = bodySlipRad * (180 / Math.PI);
    const absBodySlipDeg = Math.abs(bodySlipDeg);

    // Handle throttle / brake / reverse seamlessly
    let throttleIn = clamp(input.throttle, 0, 1);
    let brakeIn = clamp(input.brake, 0, 1);
    const hbIn = clamp(input.handbrake, 0, 1);

    // Reverse engagement when stopped or reversing slowly with brake held
    if (brakeIn > 0.25 && vLong < 2.2 && !as.autoAccel) {
      this.gear = -1;
      throttleIn = brakeIn;
      brakeIn = 0;
    } else if (this.gear === -1 && input.throttle > 0.25 && vLong > -1.5) {
      this.gear = 1;
    } else if (as.autoAccel && brakeIn > 0.5 && vLong < 3.0) {
      // Keep arcade auto-accel playable without getting stuck backwards
      brakeIn = 0.35;
    }

    // Nitro management
    const canNitro = input.nitro && this.nitroCharge > 0.02 && brakeIn < 0.2;
    if (canNitro) {
      this.nitroCharge = Math.max(0, this.nitroCharge - dt * 0.29);
    } else {
      this.nitroCharge = Math.min(1, this.nitroCharge + dt * 0.045);
    }

    // 3. Asymmetric steering assist + speed-sensitive lock + explicit drift entry/recovery
    const speedFrac = clamp(speedMs / Math.max(1, st.highSpeedRefMs), 0, 1);
    const speedBlend = Math.pow(speedFrac, Math.max(0.15, st.speedLockCurve));
    let maxLockDeg = lerp(st.maxLockLowSpeedDeg, st.maxLockHighSpeedDeg, speedBlend);

    // Check whether steering input opposes the current lateral slide (counter-steering!)
    const slidingRight = vLat > 0.7 && speedMs > 6;
    const slidingLeft = vLat < -0.7 && speedMs > 6;
    const isCounterSteerInput =
      (slidingRight && input.steer > 0.05) || (slidingLeft && input.steer < -0.05);

    if (as.steeringAssist && isCounterSteerInput && (this.driftModeActive || absBodySlipDeg > 8)) {
      // Much wider lock when catching an active slide!
      maxLockDeg += st.counterSteerExtraDeg * clamp(absBodySlipDeg / 35, 0, 1);
    }

    const steerRate = isCounterSteerInput || Math.abs(input.steer) < Math.abs(this.smoothedSteer)
      ? st.counterSteerRate
      : st.turnInRate;
    this.smoothedSteer = lerp(this.smoothedSteer, clamp(input.steer, -1, 1), clamp(dt * steerRate, 0, 1));

    // Drift starts with the handbrake only (unless `allowBrakeToDrift` is explicitly enabled in config).
    const hardBrakeTurn =
      as.allowBrakeToDrift &&
      brakeIn >= as.driftBrakeThreshold &&
      Math.abs(this.smoothedSteer) > 0.35 &&
      speedMs > 10;
    const driftRequested = hbIn > 0.2 || hardBrakeTurn;
    if (driftRequested && speedMs > 8) {
      this.driftModeActive = true;
      this.driftRecovery = Math.max(this.driftRecovery, hbIn > 0.2 ? hbIn : 0.75);
    } else {
      // Smoothly recover full rear grip after handbrake / hard brake is released
      this.driftRecovery = Math.max(0, this.driftRecovery - dt * as.driftRecoveryRate);
      if (this.driftRecovery <= 0.01 && absBodySlipDeg < 6.0) {
        this.driftModeActive = false;
      }
    }

    // Automatic counter-steer steers front wheels toward the slide direction
    // (Stronger during drift recovery after releasing handbrake so car straightens smoothly!)
    let targetAutoCS = 0;
    const recoveringFromDrift = !driftRequested && this.driftModeActive;
    if (as.steeringAssist && speedMs > 9 && absBodySlipDeg > (recoveringFromDrift ? 1.8 : 4.5)) {
      const thresh = recoveringFromDrift ? 1.8 : 4.5;
      const slipNormCS = clamp((absBodySlipDeg - thresh) / 24, 0, 1);
      const slideSign = vLat >= 0 ? 1 : -1;
      const recovBoost = recoveringFromDrift ? 1.18 : 1.0;
      targetAutoCS = slideSign * slipNormCS * as.autoCounterSteer * 0.85 * recovBoost;
    }
    this.autoCounterSteer = lerp(this.autoCounterSteer, targetAutoCS, clamp(dt * 14, 0, 1));

    // Blend player steer with auto counter-steer (player always stays in command!)
    const combinedSteerNorm = clamp(this.smoothedSteer + this.autoCounterSteer, -1.25, 1.25);
    const frontSteerRad = combinedSteerNorm * (maxLockDeg * Math.PI / 180);

    // 4. Wheel positions in local chassis coords
    const frontDist = ch.wheelbase * (1 - ch.frontWeightDist);
    const rearDist = ch.wheelbase * ch.frontWeightDist;
    const halfTrack = ch.trackWidth * 0.5;
    this.wheelLocalX[WHEEL_FL] = -halfTrack;
    this.wheelLocalZ[WHEEL_FL] = -frontDist;
    this.wheelLocalX[WHEEL_FR] = halfTrack;
    this.wheelLocalZ[WHEEL_FR] = -frontDist;
    this.wheelLocalX[WHEEL_RL] = -halfTrack;
    this.wheelLocalZ[WHEEL_RL] = rearDist;
    this.wheelLocalX[WHEEL_RR] = halfTrack;
    this.wheelLocalZ[WHEEL_RR] = rearDist;

    // 5. Aerodynamic drag & downforce
    const qDyn = 0.5 * cfg.aero.airDensity * speedMs * speedMs;
    const dragForce = qDyn * cfg.aero.dragArea;
    const totalDownforce = qDyn * cfg.aero.downforceArea;
    const dfFront = totalDownforce * cfg.aero.downforceFrontBias;
    const dfRear = totalDownforce * (1 - cfg.aero.downforceFrontBias);

    // 6. Per-wheel ground sampling, surface lookup & 4-wheel suspension physics
    let groundedCount = 0;
    let totalSuspForce = 0;
    let anyKerb = false;
    let maxKerb = 0;
    let frontSurf: SurfaceId = 'tarmac';
    let rearSurf: SurfaceId = 'tarmac';

    // Longitudinal & lateral weight transfer (clamped to stay numerically rock solid)
    const longTransfer = clamp((this.aLong * ch.mass * ch.cogHeight) / ch.wheelbase, -ch.mass * grav * 0.36, ch.mass * grav * 0.36);
    const latTransfer = clamp((this.aLat * ch.mass * ch.cogHeight) / ch.trackWidth, -ch.mass * grav * 0.36, ch.mass * grav * 0.36);

    const staticFrontAxle = ch.mass * grav * ch.frontWeightDist;
    const staticRearAxle = ch.mass * grav * (1 - ch.frontWeightDist);
    const frontAxleLoad = Math.max(0, staticFrontAxle - longTransfer + dfFront);
    const rearAxleLoad = Math.max(0, staticRearAxle + longTransfer + dfRear);

    // Track surface pitch / height beneath center of car
    let avgGroundY = 0;
    for (let i = 0; i < 4; i++) {
      const isFront = i === WHEEL_FL || i === WHEEL_FR;
      const isRight = i === WHEEL_FR || i === WHEEL_RR;
      // Local wheel offset rotated into world XZ (forward = (-sinH,-cosH), right = (cosH,-sinH))
      const lx = this.wheelLocalX[i];
      const lz = this.wheelLocalZ[i]; // negative = front
      const wOffX = rgtX * lx - fwdX * lz;
      const wOffZ = rgtZ * lx - fwdZ * lz;
      const wLat = this.trackLat + (wOffX * this.tmpRight.x + wOffZ * this.tmpRight.z);
      const wS = this.trackS + (wOffX * this.tmpTan.x + wOffZ * this.tmpTan.z);

      const surfId = this.getSurfaceAt(wS, wLat);
      const surf = SURFACES[surfId];
      const gSample = this.sampleGroundAtWheel(wS, wLat, surf);

      this.wheels[i].surface = surfId;
      this.wheels[i].groundOffsetY = gSample.bumpOffset;
      this.wheelGroundY[i] = gSample.y;
      avgGroundY += gSample.y * 0.25;

      if (i === WHEEL_FL) frontSurf = surfId;
      if (i === WHEEL_RL) rearSurf = surfId;
      if (gSample.kerb > 0 && speedMs > 10) {
        anyKerb = true;
        maxKerb = Math.max(maxKerb, clamp(speedMs / 70, 0.25, 1));
      }

      // Compute suspension compression from chassis height & body pitch/roll relative to ground
      const cornerPitchY = -lz * Math.sin(this.curr.bodyPitch);
      const cornerRollY = lx * Math.sin(this.curr.bodyRoll);
      const chassisWheelTop = this.wy + sus.restLength + cornerPitchY + cornerRollY;
      const distToGround = chassisWheelTop - gSample.y;
      const comp = sus.restLength - distToGround;

      const grounded = comp > -sus.maxDroop;
      this.wheels[i].grounded = grounded;
      if (grounded) {
        groundedCount++;
        const clampedComp = clamp(comp, 0, sus.maxCompression);
        const compVel = (clampedComp - this.prevComp[i]) / dt;
        this.prevComp[i] = clampedComp;
        this.wheels[i].compression = clampedComp;

        const springK = isFront ? sus.springRateFront : sus.springRateRear;
        const damperC = isFront ? sus.damperRateFront : sus.damperRateRear;
        const springF = Math.max(0, clampedComp * springK + compVel * damperC);
        totalSuspForce += springF;
      } else {
        this.prevComp[i] = 0;
        this.wheels[i].compression = 0;
      }

      // Static + weight-transfer load per wheel (anti-roll added below)
      const axleLoad = isFront ? frontAxleLoad : rearAxleLoad;
      const sideSign = isRight ? 1 : -1;
      const wheelLatShift = latTransfer * (isFront ? 0.54 : 0.46) * sideSign;
      this.wheelLoad[i] = grounded ? Math.max(120, axleLoad * 0.5 + wheelLatShift) : 0;
    }

    // Anti-roll bar coupling (transfers load between left/right wheels to resist roll)
    const arbFront = (this.wheels[WHEEL_FL].compression - this.wheels[WHEEL_FR].compression) * sus.antiRollFront;
    const arbRear = (this.wheels[WHEEL_RL].compression - this.wheels[WHEEL_RR].compression) * sus.antiRollRear;
    if (this.wheels[WHEEL_FL].grounded && this.wheels[WHEEL_FR].grounded) {
      this.wheelLoad[WHEEL_FL] = Math.max(80, this.wheelLoad[WHEEL_FL] + arbFront);
      this.wheelLoad[WHEEL_FR] = Math.max(80, this.wheelLoad[WHEEL_FR] - arbFront);
    }
    if (this.wheels[WHEEL_RL].grounded && this.wheels[WHEEL_RR].grounded) {
      this.wheelLoad[WHEEL_RL] = Math.max(80, this.wheelLoad[WHEEL_RL] + arbRear);
      this.wheelLoad[WHEEL_RR] = Math.max(80, this.wheelLoad[WHEEL_RR] - arbRear);
    }

    // Vertical height & air/landing physics (keep car glued smoothly on road crests, float cleanly off jumps!)
    const roadDiff = this.wy - avgGroundY;
    const isAirborne = roadDiff > 0.24 || groundedCount === 0;
    if (isAirborne) {
      this.vy -= grav * dt;
      this.wy += this.vy * dt;
      if (this.wy <= avgGroundY) {
        const impact = Math.abs(this.vy);
        this.wy = avgGroundY;
        this.vy = 0;
        if (this.wasAirborne && impact > 1.2) {
          this.events.landed = true;
          this.events.landingImpact = clamp(impact / 8.0, 0.2, 1.0);
          // Soft landing compression squat!
          this.heaveVel -= impact * sus.landingSoftness * 0.45;
        }
      }
    } else {
      // Smoothly track road elevation + subtle vertical suspension heave spring
      const roadYVel = (avgGroundY - this.wy) / dt;
      this.wy = avgGroundY;
      this.vy = lerp(this.vy, clamp(roadYVel, -10, 10), clamp(dt * 14, 0, 1));
    }
    this.wasAirborne = isAirborne;
    void totalSuspForce; // kept for future chassis vertical solver extension

    if (anyKerb) {
      this.events.kerbHit = true;
      this.events.kerbIntensity = maxKerb;
    }

    // 7. Turbo spool, blow-off valve & deceleration backfire pops
    const throttleDrop = this.lastThrottle - throttleIn;
    if (throttleDrop > 0.45 && this.boostBar > 0.45) {
      this.events.bovTriggered = true;
    }
    const targetBoost = throttleIn > 0.15 && this.rpm > dr.idleRpm * 2.1
      ? dr.turboMaxBar * throttleIn * clamp((this.rpm - dr.idleRpm * 1.5) / (dr.redlineRpm * 0.7), 0, 1) * (canNitro ? 1.18 : 1.0)
      : 0;
    this.boostBar = lerp(this.boostBar, targetBoost, clamp(dt * (targetBoost > this.boostBar ? dr.turboSpoolRate : 7.5), 0, 1));

    if (throttleIn < 0.08 && this.rpm > dr.redlineRpm * 0.52 && this.backfireCooldown <= 0 && speedMs > 18) {
      if (Math.random() < cfg.audio.carProfile.backfireLevel * dt * 2.8) {
        this.events.backfireTriggered = true;
        this.backfireCooldown = 0.22 + Math.random() * 0.35;
      }
    }
    this.lastThrottle = throttleIn;

    // 8. Drivetrain: engine torque, gearbox (drift-aware auto!), rev limiter, shift cut
    const gearRatio = this.gear === -1 ? dr.reverseRatio : dr.gearRatios[clamp(this.gear - 1, 0, dr.gearRatios.length - 1)];
    const totalRatio = gearRatio * dr.finalDrive;
    const driveWheelOmega = Math.max(0, Math.abs(vLong) / dr.wheelRadius);
    const wheelRpm = (driveWheelOmega * 60) / (Math.PI * 2);
    const targetRpm = clamp(
      Math.max(dr.idleRpm, wheelRpm * Math.abs(totalRatio)),
      dr.idleRpm,
      dr.redlineRpm * 1.04
    );
    // Allow brief slight RPM rev-up on rear wheelspin or nitro
    const spinBonus = Math.max(0, Math.abs(this.wheels[WHEEL_RL].slipRatio) + Math.abs(this.wheels[WHEEL_RR].slipRatio)) * 420;
    this.rpm = lerp(this.rpm, clamp(targetRpm + (this.shiftTimer > 0 ? -950 : spinBonus), dr.idleRpm, dr.redlineRpm * 1.03), clamp(dt * 18, 0, 1));

    // Rev limiter cut (soft bounce in top gear or when bouncing near redline inside a held drift)
    let cutMult = 1.0;
    if (this.rpm >= dr.redlineRpm * 0.995) {
      if (this.revCutTimer <= 0) {
        this.revCutTimer = dr.revLimiterCutSec;
        this.events.revLimiterHit = true;
      }
    }
    if (this.revCutTimer > 0) cutMult = 0.25;
    if (this.shiftTimer > 0) cutMult *= 0.22;

    // Drift-aware Automatic Gearbox: DO NOT upshift while the car is sliding or handbraking!
    // (Allow normal upshifts when driving straight so high-torque launches always climb gears cleanly.)
    const maxRearSlipDeg = Math.max(
      Math.abs(this.wheels[WHEEL_RL].slipAngleDeg),
      Math.abs(this.wheels[WHEEL_RR].slipAngleDeg),
      absBodySlipDeg
    );
    const maxRearSlipRatio = Math.max(
      Math.abs(this.wheels[WHEEL_RL].slipRatio),
      Math.abs(this.wheels[WHEEL_RR].slipRatio)
    );
    const isWheelSpinning = maxRearSlipRatio > ty.peakSlipRatio * 1.45;
    const isCorneringOrSliding = maxRearSlipDeg > as.gearHoldSlipDeg || absBodySlipDeg > 9;
    const holdGearForDrift =
      isCorneringOrSliding || hbIn > 0.2 || (absBodySlipDeg > 5 && isWheelSpinning);

    if (as.autoGearbox && this.gear >= 1 && this.shiftCooldown <= 0) {
      const rpmFrac = this.rpm / dr.redlineRpm;
      if (rpmFrac >= dr.upshiftRpmFrac && this.gear < dr.gearRatios.length && !holdGearForDrift) {
        this.gear++;
        this.shiftTimer = dr.shiftTimeSec;
        this.shiftCooldown = 0.28;
        this.events.shiftedUp = true;
        this.events.backfireTriggered = true; // sporty upshift pop!
      } else if (
        rpmFrac <= dr.downshiftRpmFrac &&
        this.gear > 1 &&
        vLong <
          (dr.redlineRpm * 0.44 * Math.PI * 2 * dr.wheelRadius) /
            (60 * Math.abs(dr.gearRatios[this.gear - 2] * dr.finalDrive))
      ) {
        this.gear--;
        this.shiftTimer = dr.shiftTimeSec * 0.6;
        this.shiftCooldown = 0.26;
        this.events.shiftedDown = true;
      }
    }

    // Engine torque & wheel torque distribution (RWD / FWD / AWD split)
    const rpmNorm = clamp((this.rpm - dr.idleRpm) / Math.max(1, dr.redlineRpm - dr.idleRpm), 0, 1);
    const torqueShape = evaluateTorqueCurve(dr.torqueCurve, rpmNorm);
    const topSpeedLimit = canNitro ? dr.nitroTopSpeedMs : dr.topSpeedMs;
    const speedHeadroom = clamp(1 - Math.pow(Math.max(0, vLong) / topSpeedLimit, 4), 0, 1);
    let engTorque =
      dr.peakTorque * torqueShape * throttleIn * (canNitro ? dr.nitroTorqueMult : 1.0) * cutMult * speedHeadroom;

    // Engine braking on lift-off
    if (throttleIn < 0.05 && vLong > 2) {
      engTorque -= dr.engineBrakeTorque * (0.4 + rpmNorm * 0.8);
    }

    // Traction control (softly trims excessive rear torque when toggled ON & driving straight)
    if (as.tractionControl && isWheelSpinning && hbIn < 0.15 && absBodySlipDeg < as.driftWindowMinDeg) {
      const overSlip = clamp((maxRearSlipRatio - ty.peakSlipRatio) / 0.35, 0, 1);
      engTorque *= 1 - overSlip * as.tcStrength;
    }

    const totalDriveTorque = engTorque * totalRatio * dr.efficiency;
    let frontTorqueFrac = 0;
    let rearTorqueFrac = 1;
    if (dr.driveType === 'FWD') {
      frontTorqueFrac = 1;
      rearTorqueFrac = 0;
    } else if (dr.driveType === 'AWD') {
      frontTorqueFrac = clamp(dr.awdFrontSplit, 0, 1);
      rearTorqueFrac = 1 - frontTorqueFrac;
    }

    // 9. Per-wheel Pacejka-style tyre forces with load sensitivity, friction circle & relaxation delay!
    let sumFx = 0; // local Right (+X)
    let sumFz = 0; // local Forward (+Z in our vLong convention)
    let sumYawTorque = 0; // CCW positive (turning LEFT)
    let frontGripEffSum = 0;
    let rearGripEffSum = 0;
    let frontSlipMax = 0;
    let rearSlipMax = 0;

    // Is the car inside the Forza drift sweet-spot window?
    // ONLY active when drift was initiated via handbrake or hard braking while turning!
    const inDriftWindow =
      this.driftModeActive &&
      speedMs > 12 &&
      absBodySlipDeg >= as.driftWindowMinDeg &&
      absBodySlipDeg <= as.driftWindowMaxDeg;

    const refLoad = ty.nominalWheelLoad;
    const basePeakRad = (ty.peakSlipDeg * Math.PI) / 180;
    const shiftPeakRad = (ty.peakSlipLoadShiftDeg * Math.PI) / 180;

    for (let i = 0; i < 4; i++) {
      const isFront = i === WHEEL_FL || i === WHEEL_FR;
      const w = this.wheels[i];
      const surf = SURFACES[w.surface];
      const loadN = this.wheelLoad[i];
      w.loadN = loadN;

      const lx = this.wheelLocalX[i];
      const lz = this.wheelLocalZ[i]; // negative = front, positive = rear
      const steerRad = isFront ? frontSteerRad : 0;
      w.steerAngleRad = steerRad;

      if (!w.grounded || loadN <= 1) {
        w.slipAngleDeg = 0;
        w.slipRatio = 0;
        w.slipNorm = 0;
        w.latForceN = 0;
        w.longForceN = 0;
        w.omega = lerp(w.omega, Math.max(0, vLong / dr.wheelRadius), dt * 2);
        w.spinAngle += w.omega * dt;
        continue;
      }

      // Wheel contact patch velocity in chassis frame (yawRate > 0 = turning LEFT = CCW)
      // At front wheel (lz < 0), turning LEFT adds negative X velocity (moves left): vx_w = vLat - yawRate * (-lz) = vLat + yawRate * lz
      // Verify: yawRate > 0 (LEFT), lz = -1.3 (front) -> yawRate * lz = -1.3 * yawRate < 0 (LEFT!). Exact!
      const wheelVx = vLat + this.yawRate * lz;
      const wheelVz = vLong + this.yawRate * lx;

      // Rotate velocity into wheel heading frame (steerRad > 0 = RIGHT)
      const cs = Math.cos(steerRad);
      const sn = Math.sin(steerRad);
      const wLongVel = wheelVz * cs + wheelVx * sn;
      const wLatVel = wheelVx * cs - wheelVz * sn;

      // Raw slip angle (with soft relaxation length delay so turn-in builds progressively over a few ms!)
      const rawSlipAngle = Math.atan2(wLatVel, Math.max(2.2, Math.abs(wLongVel)));
      const relaxTau = ty.relaxationLength / Math.max(6.0, speedMs);
      const relaxAlpha = clamp(dt / Math.max(0.008, relaxTau), 0.08, 1);
      this.wheelLatSlipRelax[i] = lerp(this.wheelLatSlipRelax[i], rawSlipAngle, relaxAlpha);

      let effSlipAngle = this.wheelLatSlipRelax[i];
      // Forza front slip cap: front tyres never plough straight on even at full steering lock!
      if (isFront && as.steeringAssist) {
        const capRad = (as.frontSlipCapDeg * Math.PI) / 180;
        effSlipAngle = clamp(effSlipAngle, -capRad, capRad);
      }
      w.slipAngleDeg = effSlipAngle * (180 / Math.PI);

      // Load-sensitive peak grip: F_max ∝ (load / refLoad)^0.8
      const normLoad = Math.max(0.05, loadN / refLoad);
      let axleGripMult = isFront ? ty.frontGripScale : ty.rearGripScale;
      if (isFront && as.steeringAssist) {
        axleGripMult *= as.frontGripBoostBase + (input.isTouchInput ? as.frontGripBoostTouchBonus : 0);
      }
      if (isFront && surf.understeerBias > 0) {
        axleGripMult *= 1 - surf.understeerBias * 0.45;
      }
      // Smooth rear grip dip on handbrake / hard-brake-turn drift, recovering cleanly once released!
      if (!isFront && this.driftRecovery > 0.01) {
        axleGripMult *= lerp(1.0, 0.46, this.driftRecovery);
      }
      // Inside drift window, keep rear tyres smoothly predictable so throttle controls angle
      if (!isFront && inDriftWindow) {
        axleGripMult *= lerp(1.0, 0.86 + (1 - throttleIn) * 0.14, as.driftHoldAssist * 0.55);
      }

      const maxGripF = ty.baseGrip * axleGripMult * surf.grip * refLoad * Math.pow(normLoad, ty.loadSensitivity);
      if (isFront) frontGripEffSum += axleGripMult * 0.5;
      else rearGripEffSum += axleGripMult * 0.5;

      // Peak slip angle shifts slightly higher under heavy vertical load
      const peakAngleRad = basePeakRad + shiftPeakRad * clamp(normLoad - 0.8, -0.3, 1.2);
      const latSlipNorm = effSlipAngle / Math.max(0.04, peakAngleRad);

      // Longitudinal force demand (drive + service brake + handbrake)
      const driveT = 0.5 * totalDriveTorque * (isFront ? frontTorqueFrac : rearTorqueFrac);
      const brakeBias = isFront ? dr.brakeFrontBias : 1 - dr.brakeFrontBias;
      const brakeF = brakeIn * dr.maxBrakeTorque * brakeBias * 0.5;
      const hbBrakeF = !isFront ? hbIn * dr.maxBrakeTorque * 0.65 : 0;

      let reqLongF = driveT / dr.wheelRadius;
      if (Math.abs(wLongVel) > 0.2) {
        reqLongF -= Math.sign(wLongVel) * (brakeF + hbBrakeF);
      } else if (this.gear !== -1) {
        reqLongF -= Math.sign(reqLongF || 1) * Math.min(Math.abs(reqLongF), brakeF + hbBrakeF);
      }

      // Slip ratio mapped cleanly relative to grip limit:
      // within 0..maxGripF -> 0..peakSlipRatio (no false squeal/smoke under normal accel!)
      // above maxGripF -> progressive wheelspin past peak slip!
      const loadFrac = reqLongF / Math.max(400, maxGripF);
      let rawSlipRatio: number;
      if (Math.abs(loadFrac) <= 1.0) {
        rawSlipRatio = loadFrac * ty.peakSlipRatio;
      } else {
        rawSlipRatio = Math.sign(loadFrac) * (ty.peakSlipRatio + (Math.abs(loadFrac) - 1.0) * 0.55);
      }
      if (!isFront && hbIn > 0.2 && speedMs > 3) {
        rawSlipRatio = -dr.handbrakeRearLockSlip * hbIn;
      }
      this.wheelLongSlipRelax[i] = lerp(this.wheelLongSlipRelax[i], clamp(rawSlipRatio, -1.6, 1.6), clamp(dt * 26, 0, 1));
      w.slipRatio = this.wheelLongSlipRelax[i];

      // Pacejka longitudinal & lateral forces
      const longCurve = pacejkaNormalized(w.slipRatio / Math.max(0.04, ty.peakSlipRatio), ty.shapeLong, ty.minPostPeakRatio);
      const latCurve = pacejkaNormalized(-latSlipNorm, ty.shapeLat, ty.minPostPeakRatio);

      // Combined friction circle! Braking or excess throttle gently trades away lateral grip
      let fLongW = longCurve * maxGripF;
      let fLatW = latCurve * maxGripF;
      const fMag = Math.hypot(fLongW, fLatW);
      if (fMag > maxGripF) {
        const s = maxGripF / fMag;
        // Preserve a bit more lateral grip on front tyres during turn-in braking (Forza feel!)
        if (isFront && as.steeringAssist) {
          fLongW *= lerp(s, 1, 0.14);
          fLatW *= clamp(Math.sqrt(Math.max(0, maxGripF * maxGripF - fLongW * fLongW)) / Math.max(1, Math.abs(fLatW)), 0, 1);
        } else {
          fLongW *= s;
          fLatW *= s;
        }
      }

      // Rolling resistance per wheel on current surface
      fLongW -= Math.sign(wLongVel) * loadN * ty.rollingResistance * surf.rollingDrag;

      // Low-speed lateral damping prevents jitter near zero velocity
      if (speedMs < 3.5) {
        fLatW -= wLatVel * ty.lowSpeedDamp * (loadN / refLoad) * 24;
      }

      // Rotate wheel forces back into chassis frame
      const fxC = fLatW * cs + fLongW * sn; // Right (+X)
      const fzC = fLongW * cs - fLatW * sn; // Forward (+Z)

      // Torque about CoG: yaw positive = CCW (LEFT).
      // Verify: at front wheel (lz < 0), pushing RIGHT (fxC > 0) turns RIGHT (yaw < 0): tau = fxC * lz < 0.
      // At right wheel (lx > 0), pushing FORWARD (fzC > 0) turns LEFT (yaw > 0): tau = fzC * lx > 0.
      sumFx += fxC;
      sumFz += fzC;
      sumYawTorque += fxC * lz + fzC * lx;

      // Wheel spin visuals & telemetry
      w.latForceN = fLatW;
      w.longForceN = fLongW;
      w.slipNorm = clamp(Math.hypot(latSlipNorm, (w.slipRatio / Math.max(0.05, ty.peakSlipRatio)) * 0.72), 0, 1.8);
      const targetOmega = !isFront && hbIn > 0.5
        ? 0
        : Math.max(0, vLong / dr.wheelRadius) * (1 + clamp(w.slipRatio * 0.35, -0.5, 0.8));
      w.omega = lerp(w.omega, targetOmega, dt * 18);
      w.spinAngle += w.omega * dt;

      if (isFront) frontSlipMax = Math.max(frontSlipMax, w.slipNorm);
      else rearSlipMax = Math.max(rearSlipMax, w.slipNorm);
    }

    // 10. Apply aerodynamic drag + Forza Drift Assist + Handbrake Yaw Kick + Stability Assist!
    if (speedMs > 0.5) {
      const invSpd = 1 / speedMs;
      sumFx -= dragForce * (vLat * invSpd);
      sumFz -= dragForce * (vLong * invSpd);
    }

    // Handbrake (or hard brake while turning) yaw kick initiates a drift intentionally!
    if ((hbIn > 0.15 || hardBrakeTurn) && Math.abs(this.smoothedSteer) > 0.08 && speedMs > 3.5) {
      const kickScale = speedMs < 18 ? 1.35 : 1.0;
      const kickAmt = hbIn > 0.15 ? hbIn : 0.65;
      sumYawTorque += -Math.sign(this.smoothedSteer) * dr.handbrakeYawKick * kickAmt * kickScale;
    }

    // Throttle-steered drift feel inside the 14°–50° sweet-spot window (only in active drift mode)
    if (inDriftWindow) {
      // More throttle widens drift angle; lifting off gently tightens & straightens the car
      const slideSign = vLat >= 0 ? 1 : -1; // yaw torque that widens the current slide
      const angleFactor = 1 - Math.abs(absBodySlipDeg - 30) / 28;
      sumYawTorque += slideSign * (throttleIn - 0.42) * as.driftThrottleSteer * 2800 * clamp(angleFactor, 0.25, 1);

      // Keep speed loss low while gracefully holding a drift
      if (throttleIn > 0.2) {
        sumFz += as.driftSpeedKeep * 2800 * throttleIn;
      }
    }

    // Stability Assist: gently corrects excessive yaw rate / slip and smoothly recovers after handbrake release!
    if (as.stabilityAssist && speedMs > 6 && !isAirborne) {
      const recoveryActive = !driftRequested && this.driftModeActive;
      const effThreshDeg = recoveryActive ? 10 : as.stabilitySlipThresholdDeg;
      const excessSlipDeg = absBodySlipDeg - effThreshDeg;
      if (excessSlipDeg > 0) {
        const slipDir = vLat >= 0 ? -1 : 1; // torque to align heading with velocity vector
        const recovGain = recoveryActive ? 1.25 : 1.8;
        sumYawTorque += slipDir * (excessSlipDeg * Math.PI / 180) * as.stabilityStrength * recovGain;
      }
      // Smooth yaw-rate ceiling keeps quick flicks catchable without ever killing drifts
      if (Math.abs(this.yawRate) > as.stabilityMaxYawRate) {
        const overYaw = this.yawRate - Math.sign(this.yawRate) * as.stabilityMaxYawRate;
        sumYawTorque -= overYaw * as.stabilityStrength * 1.2;
      }
      // Self-centering damping when player releases steering and isn't actively holding handbrake
      if (Math.abs(input.steer) < 0.05 && !driftRequested && absBodySlipDeg > 2.5) {
        sumYawTorque -= Math.sign(this.yawRate) * Math.min(Math.abs(this.yawRate), 1.4) * as.stabilityStrength * 0.55;
      }
    }

    // Subtle air control while jumping
    if (isAirborne) {
      sumYawTorque += -this.smoothedSteer * as.airControl * 1200;
    }

    // 11. Integrate linear & angular rigid body motion
    const invMass = 1 / ch.mass;
    this.aLong = sumFz * invMass;
    this.aLat = sumFx * invMass;

    // Transform local acceleration back to world XZ
    const worldAx = rgtX * this.aLat + fwdX * this.aLong;
    const worldAz = rgtZ * this.aLat + fwdZ * this.aLong;

    this.vx += worldAx * dt;
    this.vz += worldAz * dt;

    // Slight gentle rotational damping keeps simulation silky
    const yawAccel = sumYawTorque / ch.yawInertia;
    this.yawRate += yawAccel * dt;
    this.yawRate *= 1 - clamp(dt * (groundedCount > 0 ? 1.8 : 0.4), 0, 0.25);

    this.heading = wrapAngle(this.heading + this.yawRate * dt);
    this.wx += this.vx * dt;
    this.wz += this.vz * dt;

    // Keep track projection synced & apply gentle guardrail bounce/slide
    this.projectOntoTrack();
    this.resolveGuardrails(dt);

    // 12. Visual body pitch (braking/squat), roll (cornering), and vertical landing heave
    const targetPitch = clamp(
      (-this.aLong * 0.0024 * ch.bodyPitchGain) + (throttleIn > 0.6 && speedMs < 24 ? -0.022 * ch.launchSquatGain : 0),
      -0.06,
      0.06
    );
    const targetRoll = clamp(this.aLat * 0.0038 * ch.bodyRollGain, -0.095, 0.095);
    this.pitchVel += (targetPitch - this.curr.bodyPitch) * 95 * dt - this.pitchVel * 11 * dt;
    this.rollVel += (targetRoll - this.curr.bodyRoll) * 85 * dt - this.rollVel * 10 * dt;
    this.heaveVel += (0 - this.curr.bodyHeave) * 110 * dt - this.heaveVel * 11 * dt;
    const nextPitch = clamp(this.curr.bodyPitch + this.pitchVel * dt, -0.08, 0.08);
    const nextRoll = clamp(this.curr.bodyRoll + this.rollVel * dt, -0.12, 0.12);
    const nextHeave = clamp(this.curr.bodyHeave + this.heaveVel * dt, -0.18, 0.12);

    // 13. Drift combo & N2O rewards (only while genuinely drifting!)
    const isDrifting =
      speedMs > 12 && (this.driftModeActive && (hbIn > 0.2 || absBodySlipDeg > 9.5));
    const driftIntensity = isDrifting ? clamp((absBodySlipDeg - 7) / 34, 0, 1) : 0;
    if (isDrifting) {
      this.driftDuration += dt;
      this.driftComboGrace = 0.95;
      const mult = Math.min(5, 1 + Math.floor(this.driftDuration / 0.85));
      if (mult > this.driftCombo) {
        this.driftCombo = mult;
        this.events.driftComboTick = true;
      }
      this.nitroCharge = Math.min(1, this.nitroCharge + dt * (0.14 + this.driftCombo * 0.03));
    } else if (this.driftCombo > 0) {
      this.driftComboGrace -= dt;
      if (this.driftComboGrace <= 0) {
        const bonus = Math.min(0.28, this.driftCombo * 0.055);
        this.nitroCharge = Math.min(1, this.nitroCharge + bonus);
        this.driftComboBankedBonus = this.driftCombo;
        this.driftCombo = 0;
        this.driftDuration = 0;
      }
    }

    // Store snapshot
    this.curr.bodyPitch = nextPitch;
    this.curr.bodyRoll = nextRoll;
    this.curr.bodyHeave = nextHeave;
    this.curr.frontSurface = frontSurf;
    this.curr.rearSurface = rearSurf;
    this.curr.frontSlipMax = frontSlipMax;
    this.curr.rearSlipMax = rearSlipMax;
    this.curr.groundedCount = groundedCount;
    this.curr.airborne = isAirborne;
    this.curr.drifting = isDrifting;
    this.curr.driftIntensity = driftIntensity;
    this.curr.driftAngleDeg = bodySlipDeg;
    this.curr.frontGripEffective = frontGripEffSum;
    this.curr.rearGripEffective = rearGripEffSum;
    this.writeSnapshot(this.curr, throttleIn, brakeIn, hbIn, canNitro);
  }

  private projectOntoTrack(): void {
    // Local search around current trackS for ultra-fast O(1) projection (zero allocations)
    const totalLen = this.track.totalLength;
    const step = this.track.sampleStep;
    const samples = this.track.samples;
    const baseIdx = clamp(Math.floor(this.trackS / step), 0, samples.length - 2);
    const lo = Math.max(0, baseIdx - 6);
    const hi = Math.min(samples.length - 2, baseIdx + 10);

    let bestDistSq = Infinity;
    let bestS = this.trackS;
    let bestLat = this.trackLat;

    for (let i = lo; i <= hi; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      const dx = this.wx - a.pos.x;
      const dz = this.wz - a.pos.z;
      const segX = b.pos.x - a.pos.x;
      const segZ = b.pos.z - a.pos.z;
      const segLenSq = segX * segX + segZ * segZ;
      const t = segLenSq > 1e-6 ? clamp((dx * segX + dz * segZ) / segLenSq, 0, 1) : 0;
      const px = a.pos.x + segX * t;
      const pz = a.pos.z + segZ * t;
      const rx = this.wx - px;
      const rz = this.wz - pz;
      const dSq = rx * rx + rz * rz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestS = a.s + (b.s - a.s) * t;
        bestLat = rx * lerp(a.right.x, b.right.x, t) + rz * lerp(a.right.z, b.right.z, t);
      }
    }

    this.trackS = clamp(bestS, 0, totalLen);
    this.trackLat = bestLat;
  }

  private resolveGuardrails(dt: number): void {
    this.track.getFrameAt(this.trackS, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);
    const absLat = Math.abs(this.trackLat);
    this.curr.scraping = false;
    this.curr.wallSide = 0;

    if (absLat > RAIL_LIMIT) {
      const side = this.trackLat >= 0 ? 1 : -1;
      this.curr.wallSide = side;
      this.trackLat = side * RAIL_LIMIT;
      this.wx = this.tmpPos.x + this.tmpRight.x * this.trackLat;
      this.wz = this.tmpPos.z + this.tmpRight.z * this.trackLat;

      // Decompose velocity into wall-normal (right) & wall-tangent (forward)
      const vNormal = this.vx * this.tmpRight.x + this.vz * this.tmpRight.z;
      const vTang = this.vx * this.tmpTan.x + this.vz * this.tmpTan.z;
      const impactIntoWall = vNormal * side;

      if (impactIntoWall > 0) {
        // Gate minimum bounce velocity to initial contact so continuous wall scrapes glide cleanly without chatter
        const bounce = -side * (
          !this.lastFrameScrape && impactIntoWall > 1.2
            ? Math.max(1.2, impactIntoWall * this.config.assists.wallBounce)
            : impactIntoWall * 0.15
        );
        const slideFactor = lerp(1.0, this.config.assists.wallSlideKeep, dt * 8);
        const keepTang =
          vTang > 14
            ? Math.max(10, vTang * slideFactor)
            : vTang * slideFactor;
        this.vx = this.tmpTan.x * keepTang + this.tmpRight.x * bounce;
        this.vz = this.tmpTan.z * keepTang + this.tmpRight.z * bounce;

        // Gently guide nose along wall so car slides cleanly instead of getting wedged!
        const th = Math.atan2(-this.tmpTan.x, -this.tmpTan.z);
        const diff = wrapAngle(th - this.heading);
        this.heading = wrapAngle(this.heading + diff * clamp(dt * 4.5, 0, 0.28));
        this.yawRate *= 0.65;

        if (!this.lastFrameScrape && this.wallHitCooldown <= 0 && impactIntoWall > 2.2) {
          this.events.wallImpact = true;
          this.events.wallImpactSpeed = impactIntoWall;
          this.wallHitCooldown = 0.28;
        }
      }
      this.curr.scraping = true;
      this.events.scrapingWall = true;
      this.lastFrameScrape = true;
    } else {
      this.lastFrameScrape = false;
    }
  }

  private writeSnapshot(
    dst: VehicleSnapshot,
    throttle: number,
    brake: number,
    handbrake: number,
    nitroActive: boolean
  ): void {
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    const vLong = this.vx * (-sinH) + this.vz * (-cosH);
    const vLat = this.vx * cosH + this.vz * (-sinH);
    const speedMs = Math.hypot(vLong, vLat);
    const slipDeg = speedMs > 1.8 ? Math.atan2(vLat, Math.max(1.5, Math.abs(vLong))) * (180 / Math.PI) : 0;

    dst.s = this.trackS;
    dst.lat = this.trackLat;
    dst.wx = this.wx;
    dst.wy = this.wy;
    dst.wz = this.wz;
    dst.heading = this.heading;
    dst.yawOffset = wrapAngle(this.heading - this.trackHeading);
    dst.speedMs = speedMs;
    dst.vx = this.vx;
    dst.vz = this.vz;
    dst.localVx = vLat;
    dst.localVz = vLong;
    dst.yawRate = this.yawRate;
    dst.steerAngleRad = this.wheels[WHEEL_FL].steerAngleRad;
    dst.autoCounterSteerDeg = this.autoCounterSteer * this.config.steering.maxLockLowSpeedDeg;
    dst.slipAngleDeg = slipDeg;
    dst.rpm = this.rpm;
    dst.rpmNorm = clamp(
      (this.rpm - this.config.drivetrain.idleRpm) /
        Math.max(1, this.config.drivetrain.redlineRpm - this.config.drivetrain.idleRpm),
      0,
      1
    );
    dst.gear = this.gear;
    dst.boostBar = this.boostBar;
    dst.throttle = throttle;
    dst.brake = brake;
    dst.handbrake = handbrake;
    dst.nitroActive = nitroActive;
    dst.nitroCharge = this.nitroCharge;
    dst.aLong = this.aLong;
    dst.aLat = this.aLat;
  }

  private interpolate(alpha: number): void {
    const a = this.prev;
    const b = this.curr;
    const r = this.render;

    r.s = lerp(a.s, b.s, alpha);
    r.lat = lerp(a.lat, b.lat, alpha);
    r.wx = lerp(a.wx, b.wx, alpha);
    r.wy = lerp(a.wy, b.wy, alpha);
    r.wz = lerp(a.wz, b.wz, alpha);
    r.heading = a.heading + wrapAngle(b.heading - a.heading) * alpha;
    r.yawOffset = a.yawOffset + wrapAngle(b.yawOffset - a.yawOffset) * alpha;
    r.bodyPitch = lerp(a.bodyPitch, b.bodyPitch, alpha);
    r.bodyRoll = lerp(a.bodyRoll, b.bodyRoll, alpha);
    r.bodyHeave = lerp(a.bodyHeave, b.bodyHeave, alpha);
    r.speedMs = lerp(a.speedMs, b.speedMs, alpha);
    r.vx = lerp(a.vx, b.vx, alpha);
    r.vz = lerp(a.vz, b.vz, alpha);
    r.localVx = lerp(a.localVx, b.localVx, alpha);
    r.localVz = lerp(a.localVz, b.localVz, alpha);
    r.yawRate = lerp(a.yawRate, b.yawRate, alpha);
    r.steerAngleRad = lerp(a.steerAngleRad, b.steerAngleRad, alpha);
    r.autoCounterSteerDeg = lerp(a.autoCounterSteerDeg, b.autoCounterSteerDeg, alpha);
    r.slipAngleDeg = lerp(a.slipAngleDeg, b.slipAngleDeg, alpha);
    r.rpm = lerp(a.rpm, b.rpm, alpha);
    r.rpmNorm = lerp(a.rpmNorm, b.rpmNorm, alpha);
    r.gear = b.gear;
    r.boostBar = lerp(a.boostBar, b.boostBar, alpha);
    r.throttle = b.throttle;
    r.brake = b.brake;
    r.handbrake = b.handbrake;
    r.nitroActive = b.nitroActive;
    r.nitroCharge = b.nitroCharge;
    r.drifting = b.drifting;
    r.driftIntensity = lerp(a.driftIntensity, b.driftIntensity, alpha);
    r.driftAngleDeg = lerp(a.driftAngleDeg, b.driftAngleDeg, alpha);
    r.groundedCount = b.groundedCount;
    r.airborne = b.airborne;
    r.frontSlipMax = b.frontSlipMax;
    r.rearSlipMax = b.rearSlipMax;
    r.frontSurface = b.frontSurface;
    r.rearSurface = b.rearSurface;
    r.scraping = b.scraping;
    r.wallSide = b.wallSide;
    r.aLong = lerp(a.aLong, b.aLong, alpha);
    r.aLat = lerp(a.aLat, b.aLat, alpha);
    r.frontGripEffective = b.frontGripEffective;
    r.rearGripEffective = b.rearGripEffective;
  }
}
