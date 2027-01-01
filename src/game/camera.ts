/**
 * Dynamic Forza Horizon-style camera controller.
 * Views: chase, far, hood, bumper — each with its own FOV setting.
 * Zero heap allocations inside update().
 */

import * as THREE from 'three';
import type { CameraViewMode, VehicleTuningConfig } from './config';
import type { Track } from './track';
import type { VehicleSnapshot } from './vehicle';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export class CameraController {
  private readonly camera: THREE.PerspectiveCamera;
  private config: VehicleTuningConfig;

  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private targetPos = new THREE.Vector3();
  private targetLook = new THREE.Vector3();
  private carPos = new THREE.Vector3();
  private carFwd = new THREE.Vector3();
  private carRight = new THREE.Vector3();
  private trackPos = new THREE.Vector3();
  private trackTan = new THREE.Vector3();
  private trackRight = new THREE.Vector3();
  private trackUp = new THREE.Vector3();
  private smoothedLean = 0;
  private smoothedKick = 0;
  private smoothedDriftYaw = 0;
  private shakeAmp = 0;
  private shakeTime = 0;

  constructor(camera: THREE.PerspectiveCamera, config: VehicleTuningConfig) {
    this.camera = camera;
    this.config = config;
  }

  public setConfig(config: VehicleTuningConfig): void {
    this.config = config;
  }

  public get view(): CameraViewMode {
    return this.config.camera.view;
  }

  public setView(view: CameraViewMode): void {
    this.config.camera.view = view;
  }

  public cycleView(): CameraViewMode {
    const order: CameraViewMode[] = ['chase', 'far', 'hood', 'bumper'];
    const next = order[(order.indexOf(this.config.camera.view) + 1) % order.length];
    this.config.camera.view = next;
    return next;
  }

  public getLabel(): string {
    switch (this.config.camera.view) {
      case 'chase': return 'CAM';
      case 'far': return 'FAR';
      case 'hood': return 'HOOD';
      case 'bumper': return 'BMPR';
    }
  }

  public addImpactShake(amount: number): void {
    this.shakeAmp = Math.max(this.shakeAmp, clamp(amount, 0, 0.8));
  }

  public snapBehind(track: Track, snap: VehicleSnapshot): void {
    track.getFrameAt(snap.s, this.trackPos, this.trackTan, this.trackRight, this.trackUp);
    this.carPos.set(snap.wx, snap.wy, snap.wz);
    this.camPos
      .copy(this.carPos)
      .addScaledVector(this.trackTan, -8.35)
      .addScaledVector(this.trackUp, 2.75);
    this.camLook
      .copy(this.carPos)
      .addScaledVector(this.trackTan, 18)
      .addScaledVector(this.trackUp, 0.55);
    this.smoothedKick = 0;
    this.smoothedLean = 0;
    this.smoothedDriftYaw = 0;
    this.shakeAmp = 0;
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
  }

  public updateMenu(dt: number, menuTime: number, track: Track, snap: VehicleSnapshot): void {
    track.getFrameAt(snap.s, this.trackPos, this.trackTan, this.trackRight, this.trackUp);
    this.carPos.set(snap.wx, snap.wy, snap.wz);
    const angle = Math.sin(menuTime * 0.28) * 0.14;
    const dist = 8.4;
    this.targetPos
      .copy(this.carPos)
      .addScaledVector(this.trackRight, Math.sin(angle) * dist)
      .addScaledVector(this.trackTan, -Math.cos(angle) * dist)
      .addScaledVector(this.trackUp, 2.72 + Math.sin(menuTime * 0.45) * 0.08);
    this.targetLook
      .copy(this.carPos)
      .addScaledVector(this.trackTan, 16)
      .addScaledVector(this.trackUp, 0.35);

    this.camPos.lerp(this.targetPos, clamp(dt * 4, 0, 1));
    this.camLook.lerp(this.targetLook, clamp(dt * 5, 0, 1));
    const targetFov = this.camera.aspect < 1 ? 66 : 58;
    this.camera.fov = lerp(this.camera.fov, targetFov, clamp(dt * 4, 0, 1));
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.camPos);
    this.camera.rotation.z = 0;
    this.camera.lookAt(this.camLook);
  }

  public update(dt: number, track: Track, snap: VehicleSnapshot, reducedMotion: boolean): void {
    const cc = this.config.camera;
    const isPortrait = this.camera.aspect < 1;
    const speedNorm = clamp(snap.speedMs / Math.max(1, this.config.drivetrain.topSpeedMs), 0, 1.15);

    // Track frame used as stable high-speed baseline so fast straights never feel dizzying
    track.getFrameAt(snap.s, this.trackPos, this.trackTan, this.trackRight, this.trackUp);
    this.carPos.set(snap.wx, snap.wy + snap.bodyHeave * 0.35, snap.wz);

    // Vehicle heading basis
    const sinH = Math.sin(snap.heading);
    const cosH = Math.cos(snap.heading);
    this.carFwd.set(-sinH, 0, -cosH);
    this.carRight.set(cosH, 0, -sinH);

    // Dynamic FOV per view (adjustable in settings!)
    let targetFov = cc.fovChaseRest;
    if (cc.view === 'chase') {
      targetFov = lerp(cc.fovChaseRest, cc.fovChaseTop, clamp(speedNorm, 0, 1)) + (snap.nitroActive ? 6 : 0);
      if (isPortrait) targetFov += 4;
    } else if (cc.view === 'far') {
      targetFov = lerp(cc.fovFarRest, cc.fovFarTop, clamp(speedNorm, 0, 1)) + (snap.nitroActive ? 5 : 0);
      if (isPortrait) targetFov += 3;
    } else if (cc.view === 'hood') {
      targetFov = cc.fovHood + speedNorm * 6 + (snap.nitroActive ? 4 : 0);
    } else {
      targetFov = cc.fovBumper + speedNorm * 8 + (snap.nitroActive ? 5 : 0);
    }
    this.camera.fov = lerp(this.camera.fov, clamp(targetFov, 55, 112), clamp(dt * 6.5, 0, 1));
    this.camera.updateProjectionMatrix();

    // Acceleration kick-back / braking dive-forward (spring-smoothed)
    const kickTarget =
      snap.brake > 0.15
        ? -cc.brakeKickForward * snap.brake
        : clamp(snap.aLong / 12, 0, 1.2) * cc.accelKickBack + (snap.nitroActive ? 0.45 : 0);
    this.smoothedKick = lerp(this.smoothedKick, kickTarget, clamp(dt * 5.2, 0, 1));

    // Lateral camera drift look-ahead (swings smoothly toward travel direction, damped at high speed)
    const travelYaw = snap.speedMs > 5 ? Math.atan2(-snap.vx, -snap.vz) : snap.heading;
    let deltaToTravel = travelYaw - snap.heading;
    while (deltaToTravel > Math.PI) deltaToTravel -= Math.PI * 2;
    while (deltaToTravel < -Math.PI) deltaToTravel += Math.PI * 2;
    const desiredDriftYaw = clamp(deltaToTravel * cc.driftLookAhead, -0.42, 0.42) * (1 - clamp((speedNorm - 0.75) * 0.45, 0, 0.35));
    this.smoothedDriftYaw = lerp(this.smoothedDriftYaw, desiredDriftYaw, clamp(dt * 6.5, 0, 1));

    // Blend track forward and drifted car/travel forward for the chase pivot
    const camBlendHeading = snap.heading + this.smoothedDriftYaw;
    const pivotFwdX = -Math.sin(camBlendHeading);
    const pivotFwdZ = -Math.cos(camBlendHeading);
    const pivotRgtX = Math.cos(camBlendHeading);
    const pivotRgtZ = -Math.sin(camBlendHeading);

    // Subtle corner lean into turns
    const leanTarget = reducedMotion ? 0 : clamp(-snap.aLat * 0.0022, -cc.cornerLeanRad, cc.cornerLeanRad);
    this.smoothedLean = lerp(this.smoothedLean, leanTarget, clamp(dt * 5.5, 0, 1));

    // Track slope elevation follow so downhill drops and crests keep the apex ahead cleanly framed
    const slopeLookY = clamp(this.trackTan.y * 16, -2.8, 3.2);
    const maxCamLat = 7.45; // safely inside tunnel shell & guardrail envelope

    if (cc.view === 'hood') {
      this.targetPos
        .copy(this.carPos)
        .addScaledVector(this.carFwd, 0.85)
        .addScaledVector(this.trackUp, 1.26);
      this.targetLook
        .copy(this.carPos)
        .addScaledVector(this.carFwd, 36)
        .addScaledVector(this.trackUp, 0.92 + slopeLookY * 0.65);
    } else if (cc.view === 'bumper') {
      this.targetPos
        .copy(this.carPos)
        .addScaledVector(this.carFwd, 2.28)
        .addScaledVector(this.trackUp, 0.68);
      this.targetLook
        .copy(this.carPos)
        .addScaledVector(this.carFwd, 34)
        .addScaledVector(this.trackUp, 0.56 + slopeLookY * 0.65);
    } else if (cc.view === 'far') {
      const dist = (isPortrait ? 10.2 : 8.6) + speedNorm * 0.9 + this.smoothedKick;
      this.targetPos.set(
        this.carPos.x - pivotFwdX * dist - pivotRgtX * (snap.localVx * 0.045),
        this.carPos.y + (isPortrait ? 4.05 : 3.55) - slopeLookY * 0.18,
        this.carPos.z - pivotFwdZ * dist - pivotRgtZ * (snap.localVx * 0.045)
      );
      this.targetLook.set(
        this.carPos.x + pivotFwdX * 22 + this.trackTan.x * 4,
        this.carPos.y + 0.72 + slopeLookY * 0.55,
        this.carPos.z + pivotFwdZ * 22 + this.trackTan.z * 4
      );
    } else {
      // Hero Horizon Chase Cam
      const dist = (isPortrait ? 8.15 : 6.65) + speedNorm * 0.55 + this.smoothedKick;
      const height = isPortrait ? 2.75 : 2.38;
      this.targetPos.set(
        this.carPos.x - pivotFwdX * dist - pivotRgtX * (snap.localVx * 0.035),
        this.carPos.y + height - slopeLookY * 0.15,
        this.carPos.z - pivotFwdZ * dist - pivotRgtZ * (snap.localVx * 0.035)
      );
      this.targetLook.set(
        this.carPos.x + pivotFwdX * 20 + this.trackTan.x * 3,
        this.carPos.y + (isPortrait ? 0.68 : 1.02) + slopeLookY * 0.55,
        this.carPos.z + pivotFwdZ * 20 + this.trackTan.z * 3
      );
    }

    // Prevent chase/far camera from swinging outside guardrails or clipping tunnel walls on wall scrapes
    if (cc.view === 'chase' || cc.view === 'far') {
      const offX = this.targetPos.x - this.trackPos.x;
      const offZ = this.targetPos.z - this.trackPos.z;
      const camLat = offX * this.trackRight.x + offZ * this.trackRight.z;
      if (Math.abs(camLat) > maxCamLat) {
        const pushBack = camLat - Math.sign(camLat) * maxCamLat;
        this.targetPos.x -= this.trackRight.x * pushBack;
        this.targetPos.z -= this.trackRight.z * pushBack;
      }
    }

    const follow = cc.view === 'hood' || cc.view === 'bumper' ? 32 : cc.followStiffness;
    const lookK = cc.view === 'hood' || cc.view === 'bumper' ? 36 : cc.lookStiffness;
    this.camPos.lerp(this.targetPos, clamp(dt * follow, 0, 1));
    this.camLook.lerp(this.targetLook, clamp(dt * lookK, 0, 1));

    this.camera.position.copy(this.camPos);

    // Speed-based micro-shake ONLY (zero extra bump shake on gravel/dirt!), applied along camera-local axes
    if (!reducedMotion) {
      this.shakeTime += dt * (24 + speedNorm * 28);
      const speedShakeMag = Math.pow(clamp(speedNorm - 0.35, 0, 1), 1.8) * cc.speedShake * 0.12;
      const wallDamp = snap.scraping ? 0.45 : 1.0;
      const totalShake = (this.shakeAmp * 0.28 + speedShakeMag) * wallDamp;
      if (totalShake > 0.002) {
        const sx = Math.sin(this.shakeTime * 1.13) * totalShake;
        const sy = Math.cos(this.shakeTime * 1.47) * totalShake * 0.7;
        this.camera.position.x += this.carRight.x * sx;
        this.camera.position.z += this.carRight.z * sx;
        this.camera.position.y += sy;
      }
      this.shakeAmp = Math.max(0, this.shakeAmp - dt * 2.0);
    }

    this.camera.lookAt(this.camLook);
    if (cc.view === 'chase' || cc.view === 'far') {
      this.camera.rotateZ(this.smoothedLean);
    }
  }
}
