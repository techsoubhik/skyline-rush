/**
 * Procedural Web Audio API engine for Skyline Rush (Forza Horizon-style).
 * No external audio files required — works out of the box on Android Chrome!
 *
 * Architecture:
 * - 3 RPM-crossfaded engine layers: Intake, Engine Block (sawtooth + square + sub), Exhaust
 * - Optional drop-in loop sample crossfade mode (idle/mid/high) via `loadEngineSamples()`
 * - Turbo spool whistle + blow-off valve flutter on throttle release
 * - Soft straight-cut gear whine rising with speed
 * - Gear-shift dip & pop + deceleration backfire/burble pops
 * - Separate Front & Rear tyre channels rising *before* peak slip (tarmac squeal, wet spray, gravel/dirt scrub, grass hush)
 * - Road-roll hum + speed-scaled wind noise + pitch-varied impact thuds & side-swipe scrape
 */

import { SURFACES, type EngineAudioProfile, type SurfaceId } from './config';

export interface EngineAudioFrame {
  active: boolean;
  rpm: number;
  rpmNorm: number;
  speedMs: number;
  throttle: number;
  boostBar: number;
  nitroActive: boolean;
  frontSlipNorm: number;
  rearSlipNorm: number;
  frontSurface: SurfaceId;
  rearSurface: SurfaceId;
  scraping: boolean;
  airborne: boolean;
}

export interface RemoteCarAudioSlot {
  active: boolean;
  distance: number;
  speedMs: number;
  drifting: boolean;
  braking: boolean;
  audioProfileId?: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  // Engine 3-layer synth nodes (Intake / Block / Exhaust)
  private engMasterGain: GainNode | null = null;
  private intakeOsc: OscillatorNode | null = null;
  private intakeFilter: BiquadFilterNode | null = null;
  private intakeGain: GainNode | null = null;

  private blockSaw: OscillatorNode | null = null;
  private blockSquare: OscillatorNode | null = null;
  private blockSub: OscillatorNode | null = null;
  private blockFilter: BiquadFilterNode | null = null;
  private blockGain: GainNode | null = null;

  private exhaustOsc: OscillatorNode | null = null;
  private exhaustFilter: BiquadFilterNode | null = null;
  private exhaustGain: GainNode | null = null;

  // Optional V12 upper-order scream & 48V hybrid supercapacitor e-motor (only active when profile requests them)
  private v12HarmOsc: OscillatorNode | null = null;
  private v12HarmFilter: BiquadFilterNode | null = null;
  private v12HarmGain: GainNode | null = null;
  private hybridOsc: OscillatorNode | null = null;
  private hybridGain: GainNode | null = null;

  // Optional RPM-crossfaded sample mode
  private sampleModeActive = false;
  private sampleNodes: {
    idle?: { src: AudioBufferSourceNode; gain: GainNode; baseRpm: number };
    mid?: { src: AudioBufferSourceNode; gain: GainNode; baseRpm: number };
    high?: { src: AudioBufferSourceNode; gain: GainNode; baseRpm: number };
  } = {};

  // Turbo whistle & gear whine
  private turboOsc: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;
  private whineOsc: OscillatorNode | null = null;
  private whineGain: GainNode | null = null;

  // Separate Front & Rear tyre slip channels (squeal + surface scrub)
  private frontSquealFilter: BiquadFilterNode | null = null;
  private frontSquealGain: GainNode | null = null;
  private rearSquealFilter: BiquadFilterNode | null = null;
  private rearSquealGain: GainNode | null = null;
  private scrubFilter: BiquadFilterNode | null = null;
  private scrubGain: GainNode | null = null;

  // Wind, road-roll hum, nitro jet roar & guardrail scrape
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private roadRollFilter: BiquadFilterNode | null = null;
  private roadRollGain: GainNode | null = null;
  private nitroFilter: BiquadFilterNode | null = null;
  private nitroGain: GainNode | null = null;
  private scrapeFilter: BiquadFilterNode | null = null;
  private scrapeGain: GainNode | null = null;

  private profile: EngineAudioProfile = {
    id: 'default',
    name: 'Default',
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
  };

  // Remote multiplayer car voices (max 3 other cars, distance-attenuated, zero allocs)
  private remoteVoices: {
    osc: OscillatorNode;
    filter: BiquadFilterNode;
    engGain: GainNode;
    tyreFilter: BiquadFilterNode;
    tyreGain: GainNode;
  }[] = [];

  public muted = false;
  public masterVolume = 0.62;
  private initialized = false;
  private shiftDipUntil = 0;
  private idleJitterPhase = 0;
  private lastCollisionMs = 0;

  public setProfile(profile: EngineAudioProfile): void {
    this.profile = profile;
    if (this.initialized && profile.samples && !this.sampleModeActive) {
      void this.loadEngineSamples(profile.samples);
    }
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = clamp(vol, 0, 1);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.masterVolume * 0.68, this.ctx.currentTime, 0.04);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.masterVolume * 0.68, this.ctx.currentTime, 0.04);
    }
  }

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.masterVolume * 0.68;

    // Gentle compressor prevents clipping when engine + squeal + turbo + impacts stack
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 18;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.14;
    comp.connect(this.masterGain);
    this.masterGain.connect(this.ctx.destination);

    // Reusable 2s white/pink noise buffer
    const sr = this.ctx.sampleRate;
    this.noiseBuffer = this.ctx.createBuffer(1, sr * 2, sr);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    // Engine bus
    this.engMasterGain = this.ctx.createGain();
    this.engMasterGain.gain.value = 0;
    this.engMasterGain.connect(comp);

    // 1. Intake layer (airy triangle/bandpass following throttle opening & upper RPM)
    this.intakeOsc = this.ctx.createOscillator();
    this.intakeOsc.type = 'sawtooth';
    this.intakeFilter = this.ctx.createBiquadFilter();
    this.intakeFilter.type = 'bandpass';
    this.intakeFilter.frequency.value = 620;
    this.intakeFilter.Q.value = 2.0;
    this.intakeGain = this.ctx.createGain();
    this.intakeGain.gain.value = 0;
    this.intakeOsc.connect(this.intakeFilter);
    this.intakeFilter.connect(this.intakeGain);
    this.intakeGain.connect(this.engMasterGain);
    this.intakeOsc.start();

    // 2. Engine block layer (sawtooth + square + low sub oscillator)
    this.blockSaw = this.ctx.createOscillator();
    this.blockSaw.type = 'sawtooth';
    this.blockSquare = this.ctx.createOscillator();
    this.blockSquare.type = 'square';
    this.blockSub = this.ctx.createOscillator();
    this.blockSub.type = 'sine';
    const subTrim = this.ctx.createGain();
    subTrim.gain.value = 0.55;
    const sqTrim = this.ctx.createGain();
    sqTrim.gain.value = 0.34;
    this.blockFilter = this.ctx.createBiquadFilter();
    this.blockFilter.type = 'lowpass';
    this.blockFilter.frequency.value = 340;
    this.blockFilter.Q.value = 1.9;
    this.blockGain = this.ctx.createGain();
    this.blockGain.gain.value = 0;
    this.blockSaw.connect(this.blockFilter);
    this.blockSquare.connect(sqTrim);
    sqTrim.connect(this.blockFilter);
    this.blockSub.connect(subTrim);
    subTrim.connect(this.blockFilter);
    this.blockFilter.connect(this.blockGain);
    this.blockGain.connect(this.engMasterGain);
    this.blockSaw.start();
    this.blockSquare.start();
    this.blockSub.start();

    // 3. Exhaust layer (low gritty harmonic resonance)
    this.exhaustOsc = this.ctx.createOscillator();
    this.exhaustOsc.type = 'triangle';
    const shaper = this.ctx.createWaveShaper();
    shaper.curve = this.makeSoftClipCurve(2.2);
    this.exhaustFilter = this.ctx.createBiquadFilter();
    this.exhaustFilter.type = 'lowpass';
    this.exhaustFilter.frequency.value = 480;
    this.exhaustFilter.Q.value = 2.6;
    this.exhaustGain = this.ctx.createGain();
    this.exhaustGain.gain.value = 0;
    this.exhaustOsc.connect(shaper);
    shaper.connect(this.exhaustFilter);
    this.exhaustFilter.connect(this.exhaustGain);
    this.exhaustGain.connect(this.engMasterGain);
    this.exhaustOsc.start();

    // 4. Optional V12 upper-order harmonic scream (silenced unless profile sets v12ScreamBlend > 0)
    this.v12HarmOsc = this.ctx.createOscillator();
    this.v12HarmOsc.type = 'sawtooth';
    this.v12HarmFilter = this.ctx.createBiquadFilter();
    this.v12HarmFilter.type = 'bandpass';
    this.v12HarmFilter.frequency.value = 1200;
    this.v12HarmFilter.Q.value = 2.4;
    this.v12HarmGain = this.ctx.createGain();
    this.v12HarmGain.gain.value = 0;
    this.v12HarmOsc.connect(this.v12HarmFilter);
    this.v12HarmFilter.connect(this.v12HarmGain);
    this.v12HarmGain.connect(this.engMasterGain);
    this.v12HarmOsc.start();

    // 5. Optional 48V supercapacitor hybrid e-motor hum (silenced unless profile sets hybridMotorVol > 0)
    this.hybridOsc = this.ctx.createOscillator();
    this.hybridOsc.type = 'sine';
    this.hybridOsc.frequency.value = 420;
    this.hybridGain = this.ctx.createGain();
    this.hybridGain.gain.value = 0;
    this.hybridOsc.connect(this.hybridGain);
    this.hybridGain.connect(comp);
    this.hybridOsc.start();

    // Turbo spool whistle
    this.turboOsc = this.ctx.createOscillator();
    this.turboOsc.type = 'sine';
    this.turboOsc.frequency.value = 2100;
    this.turboGain = this.ctx.createGain();
    this.turboGain.gain.value = 0;
    this.turboOsc.connect(this.turboGain);
    this.turboGain.connect(comp);
    this.turboOsc.start();

    // Soft straight-cut gear whine
    this.whineOsc = this.ctx.createOscillator();
    this.whineOsc.type = 'triangle';
    this.whineOsc.frequency.value = 320;
    const whineFilter = this.ctx.createBiquadFilter();
    whineFilter.type = 'bandpass';
    whineFilter.frequency.value = 1100;
    whineFilter.Q.value = 3.2;
    this.whineGain = this.ctx.createGain();
    this.whineGain.gain.value = 0;
    this.whineOsc.connect(whineFilter);
    whineFilter.connect(this.whineGain);
    this.whineGain.connect(comp);
    this.whineOsc.start();

    // Front tyre squeal (slightly brighter pitch)
    const fSquealSrc = this.ctx.createBufferSource();
    fSquealSrc.buffer = this.noiseBuffer;
    fSquealSrc.loop = true;
    this.frontSquealFilter = this.ctx.createBiquadFilter();
    this.frontSquealFilter.type = 'bandpass';
    this.frontSquealFilter.frequency.value = 1750;
    this.frontSquealFilter.Q.value = 7.5;
    this.frontSquealGain = this.ctx.createGain();
    this.frontSquealGain.gain.value = 0;
    fSquealSrc.connect(this.frontSquealFilter);
    this.frontSquealFilter.connect(this.frontSquealGain);
    this.frontSquealGain.connect(comp);
    fSquealSrc.start();

    // Rear tyre squeal (slightly deeper roar)
    const rSquealSrc = this.ctx.createBufferSource();
    rSquealSrc.buffer = this.noiseBuffer;
    rSquealSrc.loop = true;
    this.rearSquealFilter = this.ctx.createBiquadFilter();
    this.rearSquealFilter.type = 'bandpass';
    this.rearSquealFilter.frequency.value = 1320;
    this.rearSquealFilter.Q.value = 6.2;
    this.rearSquealGain = this.ctx.createGain();
    this.rearSquealGain.gain.value = 0;
    rSquealSrc.connect(this.rearSquealFilter);
    this.rearSquealFilter.connect(this.rearSquealGain);
    this.rearSquealGain.connect(comp);
    rSquealSrc.start();

    // Surface scrub (gravel / dirt / wet hiss)
    const scrubSrc = this.ctx.createBufferSource();
    scrubSrc.buffer = this.noiseBuffer;
    scrubSrc.loop = true;
    this.scrubFilter = this.ctx.createBiquadFilter();
    this.scrubFilter.type = 'bandpass';
    this.scrubFilter.frequency.value = 820;
    this.scrubFilter.Q.value = 1.6;
    this.scrubGain = this.ctx.createGain();
    this.scrubGain.gain.value = 0;
    scrubSrc.connect(this.scrubFilter);
    this.scrubFilter.connect(this.scrubGain);
    this.scrubGain.connect(comp);
    scrubSrc.start();

    // Wind rush noise (grows smoothly with speed)
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;
    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 540;
    this.windFilter.Q.value = 0.9;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(comp);
    windSrc.start();

    // Road-roll hum
    const rollSrc = this.ctx.createBufferSource();
    rollSrc.buffer = this.noiseBuffer;
    rollSrc.loop = true;
    this.roadRollFilter = this.ctx.createBiquadFilter();
    this.roadRollFilter.type = 'lowpass';
    this.roadRollFilter.frequency.value = 140;
    this.roadRollFilter.Q.value = 1.5;
    this.roadRollGain = this.ctx.createGain();
    this.roadRollGain.gain.value = 0;
    rollSrc.connect(this.roadRollFilter);
    this.roadRollFilter.connect(this.roadRollGain);
    this.roadRollGain.connect(comp);
    rollSrc.start();

    // Nitro jet roar
    const nitroSrc = this.ctx.createBufferSource();
    nitroSrc.buffer = this.noiseBuffer;
    nitroSrc.loop = true;
    this.nitroFilter = this.ctx.createBiquadFilter();
    this.nitroFilter.type = 'bandpass';
    this.nitroFilter.frequency.value = 440;
    this.nitroFilter.Q.value = 1.4;
    this.nitroGain = this.ctx.createGain();
    this.nitroGain.gain.value = 0;
    nitroSrc.connect(this.nitroFilter);
    this.nitroFilter.connect(this.nitroGain);
    this.nitroGain.connect(comp);
    nitroSrc.start();

    // Side-swipe guardrail metallic scrape
    const scrapeSrc = this.ctx.createBufferSource();
    scrapeSrc.buffer = this.noiseBuffer;
    scrapeSrc.loop = true;
    this.scrapeFilter = this.ctx.createBiquadFilter();
    this.scrapeFilter.type = 'highpass';
    this.scrapeFilter.frequency.value = 1950;
    this.scrapeGain = this.ctx.createGain();
    this.scrapeGain.gain.value = 0;
    scrapeSrc.connect(this.scrapeFilter);
    this.scrapeFilter.connect(this.scrapeGain);
    this.scrapeGain.connect(comp);
    scrapeSrc.start();

    // Pre-allocate 3 lightweight remote car audio voices (engine + tyre squeal)
    for (let i = 0; i < 3; i++) {
      const rOsc = this.ctx.createOscillator();
      rOsc.type = 'sawtooth';
      rOsc.frequency.value = 82 + i * 7;
      const rFilter = this.ctx.createBiquadFilter();
      rFilter.type = 'lowpass';
      rFilter.frequency.value = 420;
      rFilter.Q.value = 1.6;
      const rEngGain = this.ctx.createGain();
      rEngGain.gain.value = 0;
      rOsc.connect(rFilter);
      rFilter.connect(rEngGain);
      rEngGain.connect(comp);
      rOsc.start();

      const rTyreSrc = this.ctx.createBufferSource();
      rTyreSrc.buffer = this.noiseBuffer;
      rTyreSrc.loop = true;
      const rTyreFilter = this.ctx.createBiquadFilter();
      rTyreFilter.type = 'bandpass';
      rTyreFilter.frequency.value = 1480 + i * 90;
      rTyreFilter.Q.value = 5.5;
      const rTyreGain = this.ctx.createGain();
      rTyreGain.gain.value = 0;
      rTyreSrc.connect(rTyreFilter);
      rTyreFilter.connect(rTyreGain);
      rTyreGain.connect(comp);
      rTyreSrc.start();

      this.remoteVoices.push({
        osc: rOsc,
        filter: rFilter,
        engGain: rEngGain,
        tyreFilter: rTyreFilter,
        tyreGain: rTyreGain,
      });
    }

    this.initialized = true;

    if (this.profile.samples) {
      void this.loadEngineSamples(this.profile.samples);
    }
  }

  public updateRemoteCars(slots: readonly RemoteCarAudioSlot[], maxDist = 120): void {
    if (!this.initialized || !this.ctx || this.remoteVoices.length === 0) return;
    const now = this.ctx.currentTime;
    const invRange = 1 / Math.max(10, maxDist);

    for (let i = 0; i < this.remoteVoices.length; i++) {
      const v = this.remoteVoices[i];
      const s = slots[i];
      if (!s || !s.active || this.muted || s.distance >= maxDist) {
        v.engGain.gain.setTargetAtTime(0, now, 0.08);
        v.tyreGain.gain.setTargetAtTime(0, now, 0.06);
        continue;
      }

      const dNorm = clamp(1 - s.distance * invRange, 0, 1);
      const falloff = dNorm * dNorm * (1 / (1 + (s.distance / 22) * (s.distance / 22)));
      const spdNorm = clamp(s.speedMs / 90, 0, 1);
      const isV12 = s.audioProfileId === 'countach_lpi800_4';
      const freq = isV12 ? 72 + spdNorm * 225 + (i % 2) * 9 : 58 + spdNorm * 165 + (i % 2) * 8;
      v.osc.frequency.setTargetAtTime(freq, now, 0.05);
      v.filter.frequency.setTargetAtTime(isV12 ? 320 + spdNorm * 1350 : 240 + spdNorm * 880, now, 0.06);
      // Quieter than player car so player engine always dominates
      v.engGain.gain.setTargetAtTime(falloff * (0.04 + spdNorm * 0.08), now, 0.05);

      const tyreLevel = (s.drifting ? 0.075 : s.braking && s.speedMs > 16 ? 0.035 : 0) * falloff;
      v.tyreGain.gain.setTargetAtTime(tyreLevel, now, 0.05);
      v.tyreFilter.frequency.setTargetAtTime(1280 + spdNorm * 480, now, 0.06);
    }
  }

  public silenceRemoteCars(): void {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < this.remoteVoices.length; i++) {
      this.remoteVoices[i].engGain.gain.setTargetAtTime(0, now, 0.08);
      this.remoteVoices[i].tyreGain.gain.setTargetAtTime(0, now, 0.06);
    }
  }

  /**
   * Optional: load idle / mid / high RPM loop samples and crossfade them with granular playbackRate.
   */
  public async loadEngineSamples(samples: NonNullable<EngineAudioProfile['samples']>): Promise<boolean> {
    if (!this.ctx || !this.engMasterGain) return false;
    try {
      const entries: ['idle' | 'mid' | 'high', string | undefined, number][] = [
        ['idle', samples.idle, samples.idleBaseRpm ?? 1200],
        ['mid', samples.mid, samples.midBaseRpm ?? 4200],
        ['high', samples.high, samples.highBaseRpm ?? 7600],
      ];
      let loaded = 0;
      for (const [key, url, baseRpm] of entries) {
        if (!url) continue;
        const resp = await fetch(url);
        if (!resp.ok) continue;
        const arr = await resp.arrayBuffer();
        const buf = await this.ctx.decodeAudioData(arr);
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const g = this.ctx.createGain();
        g.gain.value = 0;
        src.connect(g);
        g.connect(this.engMasterGain);
        src.start();
        this.sampleNodes[key] = { src, gain: g, baseRpm };
        loaded++;
      }
      if (loaded >= 2) {
        this.sampleModeActive = true;
        return true;
      }
    } catch {
      // Fall back silently to procedural synth if sample URLs are missing
    }
    return false;
  }

  private makeSoftClipCurve(amount: number): Float32Array<ArrayBuffer> {
    const n = 256;
    const buffer = new ArrayBuffer(n * 4);
    const curve = new Float32Array(buffer);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = Math.tanh(x * amount);
    }
    return curve;
  }

  public update(frame: EngineAudioFrame, dt: number): void {
    if (!this.initialized || !this.ctx || !this.engMasterGain) return;
    const now = this.ctx.currentTime;

    if (!frame.active) {
      this.engMasterGain.gain.setTargetAtTime(0, now, 0.08);
      this.v12HarmGain?.gain.setTargetAtTime(0, now, 0.06);
      this.hybridGain?.gain.setTargetAtTime(0, now, 0.06);
      this.turboGain?.gain.setTargetAtTime(0, now, 0.06);
      this.whineGain?.gain.setTargetAtTime(0, now, 0.06);
      this.frontSquealGain?.gain.setTargetAtTime(0, now, 0.05);
      this.rearSquealGain?.gain.setTargetAtTime(0, now, 0.05);
      this.scrubGain?.gain.setTargetAtTime(0, now, 0.05);
      this.windGain?.gain.setTargetAtTime(0, now, 0.08);
      this.roadRollGain?.gain.setTargetAtTime(0, now, 0.08);
      this.nitroGain?.gain.setTargetAtTime(0, now, 0.06);
      this.scrapeGain?.gain.setTargetAtTime(0, now, 0.05);
      return;
    }

    const prof = this.profile;
    const speedNorm = clamp(frame.speedMs / 92, 0, 1);
    const rpmNorm = clamp(frame.rpmNorm, 0, 1);
    const load = clamp(frame.throttle * 0.8 + (frame.nitroActive ? 0.35 : 0), 0.08, 1.15);
    const inShiftDip = now < this.shiftDipUntil;

    // Subtle rough idle jitter when RPM is near idle
    this.idleJitterPhase += dt * (28 + rpmNorm * 40);
    const idleFactor = clamp(1 - rpmNorm * 3.2, 0, 1);
    const jitter = idleFactor * (Math.sin(this.idleJitterPhase) * 0.025 + Math.sin(this.idleJitterPhase * 2.7) * 0.014);

    // Firing frequency derived from RPM * cylinder count / 120 (4-stroke cycle)
    const firingHz = Math.max(
      28,
      ((frame.rpm * prof.cylinders) / 120) * prof.firingPitch * (1 + jitter) * (inShiftDip ? 0.84 : 1)
    );

    const engLevel = (inShiftDip ? 0.14 : 0.24) + load * 0.16 + rpmNorm * 0.14;
    this.engMasterGain.gain.setTargetAtTime(engLevel, now, 0.03);

    if (this.sampleModeActive) {
      // Silence procedural synth layers
      this.intakeGain?.gain.setTargetAtTime(0, now, 0.04);
      this.blockGain?.gain.setTargetAtTime(0, now, 0.04);
      this.exhaustGain?.gain.setTargetAtTime(0, now, 0.04);
      this.v12HarmGain?.gain.setTargetAtTime(0, now, 0.04);

      const sIdle = this.sampleNodes.idle;
      const sMid = this.sampleNodes.mid;
      const sHigh = this.sampleNodes.high;
      if (sIdle) {
        sIdle.src.playbackRate.setTargetAtTime(clamp(frame.rpm / sIdle.baseRpm, 0.65, 2.2), now, 0.03);
        sIdle.gain.gain.setTargetAtTime(clamp(1 - rpmNorm * 2.1, 0, 1) * 0.9, now, 0.04);
      }
      if (sMid) {
        sMid.src.playbackRate.setTargetAtTime(clamp(frame.rpm / sMid.baseRpm, 0.55, 2.1), now, 0.03);
        const midCurve = clamp(1 - Math.abs(rpmNorm - 0.52) * 2.1, 0, 1);
        sMid.gain.gain.setTargetAtTime(midCurve * 0.95, now, 0.04);
      }
      if (sHigh) {
        sHigh.src.playbackRate.setTargetAtTime(clamp(frame.rpm / sHigh.baseRpm, 0.55, 1.8), now, 0.03);
        sHigh.gain.gain.setTargetAtTime(clamp((rpmNorm - 0.42) * 1.9, 0, 1) * 1.0, now, 0.04);
      }
    } else {
      // 3-layer RPM crossfade: Intake + Engine Block + Exhaust
      const intakeCurve = clamp(0.18 + rpmNorm * 0.92, 0, 1) * (0.55 + load * 0.55) * prof.intakeVol;
      const blockCurve = clamp(0.75 + rpmNorm * 0.25 - Math.abs(rpmNorm - 0.45) * 0.15, 0.4, 1) * (0.65 + load * 0.35) * prof.blockVol;
      const exhaustCurve = clamp(0.32 + rpmNorm * 0.78, 0.2, 1.1) * (0.55 + load * 0.5) * prof.exhaustVol;

      if (this.intakeOsc && this.intakeFilter && this.intakeGain) {
        this.intakeOsc.frequency.setTargetAtTime(firingHz * 0.5, now, 0.025);
        this.intakeFilter.frequency.setTargetAtTime(420 + rpmNorm * 1650 + load * 520, now, 0.04);
        this.intakeGain.gain.setTargetAtTime(intakeCurve * 0.55, now, 0.04);
      }
      if (this.blockSaw && this.blockSquare && this.blockSub && this.blockFilter && this.blockGain) {
        this.blockSaw.frequency.setTargetAtTime(firingHz * 0.25, now, 0.022);
        this.blockSquare.frequency.setTargetAtTime(firingHz * 0.501, now, 0.022);
        this.blockSub.frequency.setTargetAtTime(Math.max(24, firingHz * 0.125), now, 0.025);
        this.blockFilter.frequency.setTargetAtTime(220 + rpmNorm * 980 + load * 420, now, 0.04);
        this.blockGain.gain.setTargetAtTime(blockCurve * 0.48, now, 0.04);
      }
      if (this.exhaustOsc && this.exhaustFilter && this.exhaustGain) {
        this.exhaustOsc.frequency.setTargetAtTime(firingHz * 0.375, now, 0.025);
        this.exhaustFilter.frequency.setTargetAtTime(280 + rpmNorm * 1350 + (frame.nitroActive ? 450 : 0), now, 0.04);
        this.exhaustGain.gain.setTargetAtTime(exhaustCurve * 0.52, now, 0.04);
      }
      // V12 upper-order scream (only active when profile enables v12ScreamBlend)
      const screamBlend = prof.v12ScreamBlend ?? 0;
      if (this.v12HarmOsc && this.v12HarmFilter && this.v12HarmGain) {
        const screamLevel = screamBlend * clamp((rpmNorm - 0.32) / 0.65, 0, 1) * (0.45 + load * 0.55) * 0.32;
        this.v12HarmOsc.frequency.setTargetAtTime(firingHz * 0.75, now, 0.02);
        this.v12HarmFilter.frequency.setTargetAtTime(860 + rpmNorm * 1950 + load * 320, now, 0.035);
        this.v12HarmGain.gain.setTargetAtTime(screamLevel, now, 0.035);
      }
    }

    // 48V supercapacitor hybrid electric motor hum (torque-fill whine at low speed/shifts)
    const hybridVol = prof.hybridMotorVol ?? 0;
    if (this.hybridOsc && this.hybridGain) {
      const hybridPresence = clamp(frame.throttle * (1 - speedNorm * 0.55) + (inShiftDip ? 0.6 : 0), 0, 1);
      this.hybridOsc.frequency.setTargetAtTime(340 + speedNorm * 1120 + rpmNorm * 380, now, 0.045);
      this.hybridGain.gain.setTargetAtTime(hybridVol * 0.08 * hybridPresence, now, 0.05);
    }

    // Turbo spool whistle (audible, quieter than intake; 0 on NA Countach)
    const boostNorm = clamp(frame.boostBar / 1.35, 0, 1);
    if (this.turboOsc && this.turboGain) {
      this.turboOsc.frequency.setTargetAtTime(1600 + boostNorm * 2900, now, 0.05);
      this.turboGain.gain.setTargetAtTime(boostNorm * 0.055 * prof.turboVol, now, 0.05);
    }

    // Soft gear whine rising smoothly with speed
    if (this.whineOsc && this.whineGain) {
      this.whineOsc.frequency.setTargetAtTime(260 + speedNorm * 1380, now, 0.05);
      this.whineGain.gain.setTargetAtTime(speedNorm * 0.06 * prof.gearWhineVol, now, 0.06);
    }

    // Tyre squeal rises *before* peak grip is broken (starts around 0.55 slipNorm!)
    const fSurf = SURFACES[frame.frontSurface];
    const rSurf = SURFACES[frame.rearSurface];
    const onGround = frame.airborne ? 0 : 1;

    const fSlipAudio = clamp((frame.frontSlipNorm - 0.52) / 0.72, 0, 1) * clamp(frame.speedMs / 16, 0, 1) * onGround;
    const rSlipAudio = clamp((frame.rearSlipNorm - 0.50) / 0.72, 0, 1) * clamp(frame.speedMs / 16, 0, 1) * onGround;

    if (this.frontSquealGain && this.frontSquealFilter) {
      this.frontSquealGain.gain.setTargetAtTime(fSlipAudio * fSurf.squealGain * 0.11, now, 0.035);
      this.frontSquealFilter.frequency.setTargetAtTime(1550 + fSlipAudio * 680 + speedNorm * 260, now, 0.05);
    }
    if (this.rearSquealGain && this.rearSquealFilter) {
      this.rearSquealGain.gain.setTargetAtTime(rSlipAudio * rSurf.squealGain * 0.15, now, 0.035);
      this.rearSquealFilter.frequency.setTargetAtTime(1180 + rSlipAudio * 520 + speedNorm * 220, now, 0.05);
    }

    // Surface scrub (gravel/dirt/wet spray hiss)
    const scrubAmt =
      Math.max(fSlipAudio * fSurf.scrubGain, rSlipAudio * rSurf.scrubGain, speedNorm * Math.max(fSurf.scrubGain, rSurf.scrubGain) * 0.35) * onGround;
    if (this.scrubGain && this.scrubFilter) {
      this.scrubGain.gain.setTargetAtTime(scrubAmt * 0.16, now, 0.045);
      const isWet = frame.rearSurface === 'wet' || frame.frontSurface === 'wet';
      this.scrubFilter.frequency.setTargetAtTime(isWet ? 1850 + speedNorm * 850 : 620 + speedNorm * 440, now, 0.06);
    }

    // Wind rush + road-roll hum
    if (this.windGain && this.windFilter) {
      this.windGain.gain.setTargetAtTime(Math.pow(speedNorm, 1.55) * 0.14, now, 0.08);
      this.windFilter.frequency.setTargetAtTime(340 + speedNorm * 950, now, 0.08);
    }
    if (this.roadRollGain && this.roadRollFilter) {
      this.roadRollGain.gain.setTargetAtTime(speedNorm * 0.11 * onGround, now, 0.08);
      this.roadRollFilter.frequency.setTargetAtTime(95 + speedNorm * 140, now, 0.08);
    }

    // Nitro jet roar
    if (this.nitroGain && this.nitroFilter) {
      this.nitroGain.gain.setTargetAtTime(frame.nitroActive ? 0.25 : 0, now, 0.05);
      this.nitroFilter.frequency.setTargetAtTime(340 + speedNorm * 620, now, 0.08);
    }

    // Metallic side-swipe guardrail scrape
    if (this.scrapeGain && this.scrapeFilter) {
      this.scrapeGain.gain.setTargetAtTime(frame.scraping ? clamp(0.06 + speedNorm * 0.1, 0, 0.15) : 0, now, 0.03);
      this.scrapeFilter.frequency.setTargetAtTime(1700 + speedNorm * 1100, now, 0.04);
    }
  }

  /** Gear shift dip + subtle throttle-lift exhaust pop (uses profile.shiftCutMs for ISR speed). */
  public playShift(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const cutSec = (this.profile.shiftCutMs ?? 85) * 0.001;
    this.shiftDipUntil = now + cutSec;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(this.profile.v12ScreamBlend ? 155 : 110, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + Math.max(0.04, cutSec * 0.9));
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + Math.max(0.045, cutSec));
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + Math.max(0.055, cutSec + 0.01));
  }

  /** Turbo blow-off valve flutter on throttle release (silent when turboVol === 0). */
  public playBlowOff(boostBar = 1.0): void {
    if (!this.ctx || !this.masterGain || this.muted || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const lvl = clamp(boostBar / 1.35, 0.25, 1) * this.profile.turboVol;
    if (lvl < 0.03) return;

    // 3 quick flutter chirps ("stu-tu-tu")
    for (let i = 0; i < 3; i++) {
      const t0 = now + i * 0.055;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const f = this.ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.setValueAtTime(2400 - i * 320, t0);
      f.Q.value = 5.5;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(lvl * 0.16 * (1 - i * 0.28), t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.05);
      src.connect(f);
      f.connect(g);
      g.connect(this.masterGain);
      src.start(t0);
      src.stop(t0 + 0.055);
    }
  }

  /** Deceleration exhaust crackle / backfire pop (lighter titanium crackle when crackleToneHz is set). */
  public playBackfire(): void {
    if (!this.ctx || !this.masterGain || this.muted || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const baseHz = this.profile.crackleToneHz ?? 280;
    const isLightCrackle = baseHz > 450;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = baseHz + Math.random() * 240;
    f.Q.value = isLightCrackle ? 3.2 : 1.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(isLightCrackle ? 0.11 + Math.random() * 0.08 : 0.16 + Math.random() * 0.12, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + (isLightCrackle ? 0.048 : 0.065));
    src.connect(f);
    f.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.075);
  }

  /**
   * Short Garage rev test blip synthesized directly from the selected car's config profile.
   * No samples required — showcases idle rumble, sweep to near redline, quick lift, and crackle.
   */
  public playRevTest(prof: EngineAudioProfile): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const isV12 = (prof.v12ScreamBlend ?? 0) > 0;
    const fIdle = Math.max(35, ((prof.idleRpm * prof.cylinders) / 120) * prof.firingPitch * 0.5);
    const fPeak = ((prof.redlineRpm * 0.95 * prof.cylinders) / 120) * prof.firingPitch * 0.5;
    const fMid = fIdle + (fPeak - fIdle) * 0.55;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(0.28, now + 0.08);
    env.gain.setValueAtTime(0.26, now + 0.28);
    env.gain.linearRampToValueAtTime(0.42, now + 1.02);
    env.gain.exponentialRampToValueAtTime(0.14, now + 1.38);
    env.gain.exponentialRampToValueAtTime(0.001, now + 2.15);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = isV12 ? 2.8 : 2.0;
    lp.frequency.setValueAtTime(420, now);
    lp.frequency.exponentialRampToValueAtTime(isV12 ? 3200 : 1900, now + 1.02);
    lp.frequency.exponentialRampToValueAtTime(480, now + 2.05);

    const saw = ctx.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.setValueAtTime(fIdle, now);
    saw.frequency.exponentialRampToValueAtTime(fMid, now + 0.32);
    saw.frequency.exponentialRampToValueAtTime(fIdle * 1.35, now + 0.44);
    saw.frequency.exponentialRampToValueAtTime(fPeak, now + 1.02);
    saw.frequency.exponentialRampToValueAtTime(fIdle * 1.05, now + 2.08);

    const sub = ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(fIdle * 0.5, now);
    sub.frequency.exponentialRampToValueAtTime(fMid * 0.5, now + 0.32);
    sub.frequency.exponentialRampToValueAtTime(fIdle * 0.675, now + 0.44);
    sub.frequency.exponentialRampToValueAtTime(fPeak * 0.5, now + 1.02);
    sub.frequency.exponentialRampToValueAtTime(fIdle * 0.525, now + 2.08);

    const subG = ctx.createGain();
    subG.gain.value = 0.65;

    saw.connect(lp);
    sub.connect(subG);
    subG.connect(lp);
    lp.connect(env);
    env.connect(this.masterGain);

    saw.start(now);
    sub.start(now);
    saw.stop(now + 2.2);
    sub.stop(now + 2.2);

    // Optional upper V12 harmonic scream layer for Countach
    if (isV12) {
      const harm = ctx.createOscillator();
      harm.type = 'sawtooth';
      harm.frequency.setValueAtTime(fIdle * 1.5, now);
      harm.frequency.exponentialRampToValueAtTime(fMid * 1.5, now + 0.32);
      harm.frequency.exponentialRampToValueAtTime(fIdle * 2.0, now + 0.44);
      harm.frequency.exponentialRampToValueAtTime(fPeak * 1.5, now + 1.02);
      harm.frequency.exponentialRampToValueAtTime(fIdle * 1.55, now + 2.08);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1100, now);
      bp.frequency.exponentialRampToValueAtTime(2800, now + 1.02);
      bp.Q.value = 2.6;
      const hg = ctx.createGain();
      hg.gain.setValueAtTime(0.01, now);
      hg.gain.linearRampToValueAtTime(0.28, now + 1.0);
      hg.gain.exponentialRampToValueAtTime(0.001, now + 1.9);
      harm.connect(bp);
      bp.connect(hg);
      hg.connect(this.masterGain);
      harm.start(now);
      harm.stop(now + 2.0);
    }

    // Light exhaust crackle pops on lift-off (zero turbo blow-off on NA Countach)
    if (this.noiseBuffer && prof.backfireLevel > 0.1) {
      const popBase = prof.crackleToneHz ?? 300;
      const pops = isV12 ? [1.14, 1.24, 1.38] : [1.12, 1.26];
      for (const dtPop of pops) {
        const t0 = now + dtPop;
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const pf = ctx.createBiquadFilter();
        pf.type = 'bandpass';
        pf.frequency.value = popBase + Math.random() * 260;
        pf.Q.value = isV12 ? 3.4 : 1.9;
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(0.11 * prof.backfireLevel, t0);
        pg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.055);
        src.connect(pf);
        pf.connect(pg);
        pg.connect(this.masterGain);
        src.start(t0);
        src.stop(t0 + 0.065);
      }
    }
  }

  /** Impact thud scaled by speed with slight pitch variation per hit. */
  public playCollision(intensity = 0.8): void {
    if (!this.ctx || !this.masterGain || this.muted || !this.noiseBuffer) return;
    const nowMs = performance.now();
    if (nowMs - this.lastCollisionMs < 95) return;
    this.lastCollisionMs = nowMs;

    const now = this.ctx.currentTime;
    const pitchJitter = 0.86 + Math.random() * 0.28;
    const k = clamp(intensity, 0.2, 1.2);

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(145 * pitchJitter, now);
    osc.frequency.exponentialRampToValueAtTime(36 * pitchJitter, now + 0.18);
    g.gain.setValueAtTime(0.42 * k, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const nf = this.ctx.createBiquadFilter();
    nf.type = 'lowpass';
    nf.frequency.value = 820 * pitchJitter;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.24 * k, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    src.connect(nf);
    nf.connect(ng);
    ng.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.16);
  }

  public playLanding(intensity = 0.6): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.16);
    g.gain.setValueAtTime(0.28 * clamp(intensity, 0.25, 1), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  public playCountdownBeep(isGo: boolean): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = isGo ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(isGo ? 880 : 440, now);
    g.gain.setValueAtTime(isGo ? 0.34 : 0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + (isGo ? 0.42 : 0.18));
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + (isGo ? 0.45 : 0.2));
  }

  public playCheckpoint(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.06);
      g.gain.setValueAtTime(0.18, now + i * 0.06);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.06 + 0.26);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + i * 0.06);
      osc.stop(now + i * 0.06 + 0.28);
    });
  }

  public playOvertake(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(840, now + 0.18);
    g.gain.setValueAtTime(0.16, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  public playFinish(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.09);
      g.gain.setValueAtTime(0.24, now + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.09 + 0.55);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + i * 0.09);
      osc.stop(now + i * 0.09 + 0.58);
    });
  }
}
