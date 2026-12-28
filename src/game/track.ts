import * as THREE from 'three';

export type ZoneId = 'HARBOUR' | 'TUNNEL' | 'SKYWAY' | 'BAY' | 'SUMMIT' | 'FINISH';

export interface CheckpointDef {
  index: number;
  s: number;
  label: string;
  zone: ZoneId;
  color: 'cyan' | 'orange';
}

export interface TrackSample {
  s: number;
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  curvature: number;
  bank: number;
  zone: ZoneId;
}

export const ROAD_WIDTH = 17.5; // 3 generous arcade lanes + shoulders
export const HALF_ROAD = ROAD_WIDTH * 0.5;
export const RAIL_LIMIT = HALF_ROAD - 1.15;

export const TUNNEL_START_S = 450;
export const TUNNEL_END_S = 880;
export const BRIDGE_START_S = 910;
export const BRIDGE_END_S = 1430;
export const BAY_START_S = 1430;
export const BAY_END_S = 1920;
export const MOUNTAIN_START_S = 1920;
export const MOUNTAIN_END_S = 2420;

export class Track {
  public readonly curve: THREE.CatmullRomCurve3;
  public readonly totalLength: number;
  public readonly samples: TrackSample[] = [];
  public readonly sampleStep: number;
  public readonly checkpoints: CheckpointDef[] = [];
  public readonly finishS: number;
  public readonly sunDir: THREE.Vector3;

  constructor() {
    // Original coastal-to-mountain sprint layout heading generally toward golden sunset (-Z / +X arc)
    const controlPoints: THREE.Vector3[] = [
      // Harbour start straight + slight opening sweep
      new THREE.Vector3(0, 6, 0),
      new THREE.Vector3(0, 6, -180),
      new THREE.Vector3(24, 6.5, -360),
      // Sweeping right bend entering the neon tunnel
      new THREE.Vector3(96, 8, -520),
      // Inside neon tunnel: smooth left-bending arc for dramatic interior light perspective
      new THREE.Vector3(165, 9, -700),
      new THREE.Vector3(182, 10, -890),
      // Tunnel exit straight onto SKYWAY red suspension bridge
      new THREE.Vector3(172, 12.5, -1060),
      new THREE.Vector3(168, 17, -1240),
      new THREE.Vector3(166, 17, -1420),
      new THREE.Vector3(164, 13, -1580),
      // Elevated coastal BAY S-curve hugging the water
      new THREE.Vector3(110, 10, -1760),
      new THREE.Vector3(20, 9.5, -1930),
      new THREE.Vector3(-42, 11, -2100),
      // Climbing MOUNTAIN pass with pine forest & rock walls
      new THREE.Vector3(-25, 19, -2280),
      new THREE.Vector3(58, 28, -2460),
      new THREE.Vector3(135, 31, -2640),
      // Final downhill straight blasting straight into the sunset finish!
      new THREE.Vector3(160, 24, -2820),
      new THREE.Vector3(165, 18, -3010),
    ];

    this.curve = new THREE.CatmullRomCurve3(controlPoints, false, 'catmullrom', 0.45);
    this.totalLength = this.curve.getLength();
    this.finishS = this.totalLength - 130;

    // Place 4 checkpoint gates evenly across the sprint (matching HUD progress ticks)
    const cp1 = 420;
    const cp2 = 900;
    const cp3 = 1480;
    const cp4 = 2020;

    this.checkpoints = [
      { index: 1, s: cp1, label: '01 / HARBOUR', zone: 'HARBOUR', color: 'cyan' },
      { index: 2, s: cp2, label: '02 / SKYWAY', zone: 'SKYWAY', color: 'cyan' },
      { index: 3, s: cp3, label: '03 / BAY', zone: 'BAY', color: 'cyan' },
      { index: 4, s: cp4, label: '04 / SUMMIT', zone: 'SUMMIT', color: 'cyan' },
    ];

    // Sunset sits right beyond the suspension bridge and finish straight (-Z, slightly right)
    this.sunDir = new THREE.Vector3(0.08, 0.145, -0.986).normalize();

    const numSamples = Math.ceil(this.totalLength / 2.2);
    this.sampleStep = this.totalLength / numSamples;

    const worldUp = new THREE.Vector3(0, 1, 0);
    const prevTangent = new THREE.Vector3();
    const curTangent = new THREE.Vector3();

    for (let i = 0; i <= numSamples; i++) {
      const s = i * this.sampleStep;
      const u = THREE.MathUtils.clamp(s / this.totalLength, 0, 1);
      const pos = this.curve.getPointAt(u);
      const tangent = this.curve.getTangentAt(u).normalize();
      const right = new THREE.Vector3().crossVectors(tangent, worldUp).normalize();
      const up = new THREE.Vector3().crossVectors(right, tangent).normalize();

      let curvature = 0;
      if (i > 0) {
        const uPrev = THREE.MathUtils.clamp((i - 1) / numSamples, 0, 1);
        prevTangent.copy(this.curve.getTangentAt(uPrev)).normalize();
        curTangent.copy(tangent);
        // Signed yaw curvature (positive = turning right)
        const crossY = prevTangent.x * curTangent.z - prevTangent.z * curTangent.x;
        curvature = -crossY / Math.max(0.001, this.sampleStep);
      }

      const bank = THREE.MathUtils.clamp(curvature * 14, -0.075, 0.075);
      // Apply gentle banking around tangent axis
      if (Math.abs(bank) > 0.0005) {
        right.applyAxisAngle(tangent, bank).normalize();
        up.crossVectors(right, tangent).normalize();
      }

      this.samples.push({
        s,
        pos,
        tangent,
        right,
        up,
        curvature,
        bank,
        zone: this.resolveZone(s),
      });
    }

    // Smooth curvature slightly to keep chevrons and AI steering silky
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 1; i < this.samples.length - 1; i++) {
        this.samples[i].curvature =
          (this.samples[i - 1].curvature +
            this.samples[i].curvature * 2 +
            this.samples[i + 1].curvature) *
          0.25;
      }
    }
  }

  private resolveZone(s: number): ZoneId {
    if (s < TUNNEL_START_S) return 'HARBOUR';
    if (s < TUNNEL_END_S) return 'TUNNEL';
    if (s < BRIDGE_END_S) return 'SKYWAY';
    if (s < BAY_END_S) return 'BAY';
    if (s < this.finishS - 80) return 'SUMMIT';
    return 'FINISH';
  }

  public getFrameAt(s: number, outPos?: THREE.Vector3, outTan?: THREE.Vector3, outRight?: THREE.Vector3, outUp?: THREE.Vector3): TrackSample {
    const clampedS = THREE.MathUtils.clamp(s, 0, this.totalLength);
    const fIdx = clampedS / this.sampleStep;
    const i0 = Math.min(Math.floor(fIdx), this.samples.length - 2);
    const i1 = i0 + 1;
    const t = THREE.MathUtils.clamp(fIdx - i0, 0, 1);

    const a = this.samples[i0];
    const b = this.samples[i1];

    const pos = outPos ?? new THREE.Vector3();
    const tangent = outTan ?? new THREE.Vector3();
    const right = outRight ?? new THREE.Vector3();
    const up = outUp ?? new THREE.Vector3();

    pos.lerpVectors(a.pos, b.pos, t);
    tangent.lerpVectors(a.tangent, b.tangent, t).normalize();
    right.lerpVectors(a.right, b.right, t).normalize();
    up.lerpVectors(a.up, b.up, t).normalize();

    return {
      s: clampedS,
      pos,
      tangent,
      right,
      up,
      curvature: THREE.MathUtils.lerp(a.curvature, b.curvature, t),
      bank: THREE.MathUtils.lerp(a.bank, b.bank, t),
      zone: a.zone,
    };
  }

  public getProgress(s: number): number {
    return THREE.MathUtils.clamp(s / this.finishS, 0, 1);
  }
}
