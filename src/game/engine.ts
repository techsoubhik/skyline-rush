import * as THREE from 'three';
import { SoundEngine } from './audio';
import { buildSupercar, type CarVisual } from './car';
import { GameHud } from './hud';
import { buildGameTextures, type GameTextures } from './textures';
import { RAIL_LIMIT, TUNNEL_END_S, TUNNEL_START_S, Track } from './track';
import { buildWorld, type WorldHandles } from './world';

type GameMode = 'menu' | 'countdown' | 'racing' | 'paused' | 'finished';
type CameraMode = 'chase' | 'hood' | 'far';

interface Racer {
  id: string;
  isPlayer: boolean;
  visual: CarVisual;
  s: number;
  x: number;
  vx: number;
  speedMs: number;
  yawOffset: number;
  roll: number;
  steerVisual: number;
  nitro: number;
  drifting: boolean;
  nitroActive: boolean;
  braking: boolean;
  scraping: boolean;
  finished: boolean;
  finishTime: number;
  targetLane: number;
  laneTimer: number;
  basePace: number;
  gear: number;
  rpmNorm: number;
}

interface Particle {
  sprite: THREE.Sprite;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  isSpark: boolean;
}

const BEST_TIME_KEY = 'skyline_rush_best_time_v1';
const GEAR_MAX_KMH = [0, 56, 102, 148, 194, 240, 282, 345];

export class GameEngine {
  private fxCanvas: HTMLCanvasElement;
  private fxCtx: CanvasRenderingContext2D;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private track: Track;
  private textures: GameTextures;
  private world: WorldHandles;
  private audio: SoundEngine;
  private hud: GameHud;

  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private tunnelGlowLight: THREE.PointLight;
  private tunnelWarmLight: THREE.PointLight;
  private fog: THREE.FogExp2;

  private racers: Racer[] = [];
  private player!: Racer;
  private particles: Particle[] = [];

  private mode: GameMode = 'menu';
  private camMode: CameraMode = 'chase';
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camShake = 0;
  private menuTime = 0;
  private globalTime = 0;
  private raceTime = 0;
  private countdownTimer = 0;
  private lastCountdownStep = -1;
  private lastPlayerRank = 3;
  private passedCheckpoints = 0;
  private lastAlertCooldown = 0;
  private scrapeCooldown = 0;
  private bestTime: number | null = null;
  private savedBestTimeBeforeFinish: number | null = null;
  private rafId = 0;
  private lastFrameMs = 0;
  private pausedFromMode: GameMode = 'racing';

  // Adaptive resolution state for mid-range Android smoothness
  private currentPixelRatio = 1.25;
  private emaDt = 1 / 60;
  private adaptTimer = 0;
  private reducedMotion = false;

  // Scratch vectors to avoid GC churn
  private tmpPos = new THREE.Vector3();
  private tmpTan = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpUp = new THREE.Vector3();
  private tmpBasis = new THREE.Matrix4();
  private tmpTargetPos = new THREE.Vector3();
  private tmpTargetLook = new THREE.Vector3();
  private tmpCarPos = new THREE.Vector3();
  private speedLines: { angle: number; radius: number; len: number; speed: number }[] = [];

  constructor(canvas: HTMLCanvasElement, fxCanvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    this.fxCanvas = fxCanvas;
    this.fxCtx = fxCanvas.getContext('2d')!;
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.currentPixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.24;

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(0xd6c6b2, 0.00095);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.4, 2400);

    this.track = new Track();
    this.textures = buildGameTextures(this.renderer);
    this.scene.background = this.textures.skyMap;
    this.scene.environment = this.textures.envMap;

    // Golden-hour lighting rig
    this.hemiLight = new THREE.HemisphereLight(0xd2e2f2, 0x2e3540, 1.15);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffd494, 2.55);
    this.sunLight.position.copy(this.track.sunDir).multiplyScalar(300);
    this.scene.add(this.sunLight);

    // Subtle fill rim light behind player so the orange-red metallic clearcoat pops
    const rimLight = new THREE.DirectionalLight(0x8bb8e8, 0.68);
    rimLight.position.set(-120, 90, 260);
    this.scene.add(rimLight);

    // Dynamic tunnel accent lights carried near the player car
    this.tunnelGlowLight = new THREE.PointLight(0x28f0ff, 0, 42, 1.5);
    this.tunnelWarmLight = new THREE.PointLight(0xff8a30, 0, 38, 1.5);
    this.scene.add(this.tunnelGlowLight, this.tunnelWarmLight);

    this.world = buildWorld(this.scene, this.track, this.textures);
    this.audio = new SoundEngine();

    // Load best time from localStorage
    try {
      const raw = localStorage.getItem(BEST_TIME_KEY);
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed > 10) this.bestTime = parsed;
      }
    } catch {
      // ignore storage errors
    }

    this.hud = new GameHud(uiRoot, this.track.checkpoints, this.track.finishS, {
      onStartRace: () => this.startCountdown(),
      onToggleCamera: () => this.cycleCamera(),
      onToggleSound: () => this.toggleSound(),
      onPause: () => this.togglePause(),
      onResume: () => this.resumeRace(),
      onRestart: () => this.startCountdown(),
      onQuitToMenu: () => this.returnToMenu(),
    });
    this.hud.setBestTime(this.bestTime);
    this.hud.setSoundMuted(this.audio.muted);
    this.hud.setCameraLabel('CAM');

    // Pre-allocate radial speed lines
    for (let i = 0; i < 42; i++) {
      this.speedLines.push({
        angle: (i / 42) * Math.PI * 2 + (Math.random() - 0.5) * 0.12,
        radius: 0.34 + Math.random() * 0.52,
        len: 0.14 + Math.random() * 0.24,
        speed: 1.2 + Math.random() * 1.4,
      });
    }

    // Build 4 cars: Player (orange-red w/ blue & white stripe, SOUBHIK 007) + White, Yellow, Blue AI
    this.initRacers();
    this.initParticles();
    this.resetGridPositions();

    window.addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.mode === 'racing') {
        this.togglePause();
      }
    });

    this.resize();
    this.lastFrameMs = performance.now();
    this.loop(this.lastFrameMs);
  }

  private initRacers(): void {
    const defs = [
      {
        id: 'ai-white',
        isPlayer: false,
        livery: { bodyHex: 0xecf0f5, stripeHex: 0x1e2c44, pinStripeHex: 0xd93226, accentHex: 0xd93226 },
        pace: 0.96,
        lane: -3.4,
      },
      {
        id: 'ai-yellow',
        isPlayer: false,
        livery: { bodyHex: 0xf2c21a, stripeHex: 0x181c24, pinStripeHex: 0xffffff, accentHex: 0x181c24 },
        pace: 0.92,
        lane: 3.3,
      },
      {
        id: 'player',
        isPlayer: true,
        livery: {
          bodyHex: 0xde4b24,
          stripeHex: 0x183878,
          pinStripeHex: 0xf6f9ff,
          accentHex: 0xff6e1a,
          isPlayer: true,
          plate: true,
        },
        pace: 1.0,
        lane: 0.8,
      },
      {
        id: 'ai-blue',
        isPlayer: false,
        livery: { bodyHex: 0x1e60d6, stripeHex: 0xf2f6ff, pinStripeHex: 0x181c24, accentHex: 0x24f0ff },
        pace: 0.89,
        lane: -3.2,
      },
    ];

    for (const def of defs) {
      const visual = buildSupercar(def.livery, this.textures);
      this.scene.add(visual.root);
      const r: Racer = {
        id: def.id,
        isPlayer: def.isPlayer,
        visual,
        s: 0,
        x: def.lane,
        vx: 0,
        speedMs: 0,
        yawOffset: 0,
        roll: 0,
        steerVisual: 0,
        nitro: def.isPlayer ? 0.65 : 0.4,
        drifting: false,
        nitroActive: false,
        braking: false,
        scraping: false,
        finished: false,
        finishTime: 0,
        targetLane: def.lane,
        laneTimer: 2 + Math.random() * 2,
        basePace: def.pace,
        gear: 1,
        rpmNorm: 0.1,
      };
      this.racers.push(r);
      if (def.isPlayer) this.player = r;
    }
  }

  private initParticles(): void {
    for (let i = 0; i < 36; i++) {
      const isSpark = i >= 18;
      const mat = new THREE.SpriteMaterial({
        map: isSpark ? this.textures.sunFlareMap : this.textures.smokeMap,
        color: isSpark ? 0xffbb44 : 0xe8edf4,
        transparent: true,
        opacity: 0,
        blending: isSpark ? THREE.AdditiveBlending : THREE.NormalBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.scene.add(sprite);
      this.particles.push({
        sprite,
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 1,
        isSpark,
      });
    }
  }

  private spawnParticle(pos: THREE.Vector3, vel: THREE.Vector3, isSpark: boolean, scale: number, life: number): void {
    for (const p of this.particles) {
      if (p.life <= 0 && p.isSpark === isSpark) {
        p.sprite.position.copy(pos);
        p.sprite.scale.set(scale, scale, 1);
        p.sprite.visible = true;
        p.sprite.material.opacity = isSpark ? 0.95 : 0.55;
        p.vel.copy(vel);
        p.life = life;
        p.maxLife = life;
        return;
      }
    }
  }

  private resetGridPositions(): void {
    // Player starts 3rd out of 4!
    const grid = [
      { id: 'ai-white', s: 36, x: -3.5 },
      { id: 'ai-yellow', s: 25, x: 3.4 },
      { id: 'player', s: 14, x: 0.0 },
      { id: 'ai-blue', s: 6, x: -3.6 },
    ];

    for (const slot of grid) {
      const r = this.racers.find((x) => x.id === slot.id)!;
      r.s = slot.s;
      r.x = slot.x;
      r.targetLane = slot.x;
      r.vx = 0;
      r.speedMs = 0;
      r.yawOffset = 0;
      r.roll = 0;
      r.steerVisual = 0;
      r.nitro = r.isPlayer ? 0.65 : 0.4;
      r.drifting = false;
      r.nitroActive = false;
      r.braking = false;
      r.scraping = false;
      r.finished = false;
      r.finishTime = 0;
      r.gear = 1;
      r.rpmNorm = 0.1;
      this.placeRacerMesh(r);
    }

    this.raceTime = 0;
    this.passedCheckpoints = 0;
    this.lastPlayerRank = 3;
    this.lastAlertCooldown = 0;
    this.scrapeCooldown = 0;
    this.camShake = 0;

    // Snap camera immediately behind player
    this.track.getFrameAt(this.player.s, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);
    this.camPos
      .copy(this.tmpPos)
      .addScaledVector(this.tmpRight, this.player.x)
      .addScaledVector(this.tmpTan, -8.35)
      .addScaledVector(this.tmpUp, 2.75);
    this.camLook
      .copy(this.tmpPos)
      .addScaledVector(this.tmpRight, this.player.x)
      .addScaledVector(this.tmpTan, 18)
      .addScaledVector(this.tmpUp, 0.5);
  }

  private resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    // Slightly widen base FOV in narrow portrait so side scenery + road lanes breathe nicely!
    this.camera.fov = w < h ? 62 : 55;
    this.camera.updateProjectionMatrix();

    const fxRatio = Math.min(window.devicePixelRatio || 1, 1.25);
    this.fxCanvas.width = Math.floor(w * fxRatio);
    this.fxCanvas.height = Math.floor(h * fxRatio);
  }

  private startCountdown(): void {
    this.audio.unlock();
    this.resetGridPositions();
    this.savedBestTimeBeforeFinish = this.bestTime;
    this.mode = 'countdown';
    this.countdownTimer = 3.2;
    this.lastCountdownStep = -1;
    this.hud.setMode('countdown');
    this.hud.updateTelemetry(0, 3, 0, 1, 0.1, this.player.nitro, 0, 0, '01 / HARBOUR', 0);
  }

  private returnToMenu(): void {
    this.resetGridPositions();
    this.mode = 'menu';
    this.hud.setMode('menu');
    this.hud.setBestTime(this.bestTime);
    this.audio.updateContinuous(false, 0, 0, false, false, false);
  }

  private togglePause(): void {
    if (this.mode === 'racing' || this.mode === 'countdown') {
      this.pausedFromMode = this.mode;
      this.mode = 'paused';
      this.hud.setMode('paused');
      this.audio.updateContinuous(false, 0, 0, false, false, false);
    } else if (this.mode === 'paused') {
      this.resumeRace();
    }
  }

  private resumeRace(): void {
    if (this.mode !== 'paused') return;
    this.mode = this.pausedFromMode;
    this.hud.setMode(this.mode === 'countdown' ? 'countdown' : 'racing');
    this.lastFrameMs = performance.now();
  }

  private cycleCamera(): void {
    const order: CameraMode[] = ['chase', 'hood', 'far'];
    const labels: Record<CameraMode, string> = { chase: 'CAM', hood: 'HOOD', far: 'FAR' };
    this.camMode = order[(order.indexOf(this.camMode) + 1) % order.length];
    this.hud.setCameraLabel(labels[this.camMode]);
  }

  private toggleSound(): void {
    this.audio.unlock();
    this.audio.setMuted(!this.audio.muted);
    this.hud.setSoundMuted(this.audio.muted);
  }

  private computeGearAndRpm(speedKmh: number, nitro: boolean): { gear: number; rpmNorm: number } {
    let gear = 1;
    for (let g = 1; g <= 7; g++) {
      if (speedKmh >= GEAR_MAX_KMH[g - 1]) gear = g;
    }
    const low = GEAR_MAX_KMH[gear - 1];
    const high = GEAR_MAX_KMH[gear];
    const frac = THREE.MathUtils.clamp((speedKmh - low) / Math.max(1, high - low), 0, 1);
    const rpmNorm = THREE.MathUtils.clamp(0.28 + frac * 0.72 + (nitro ? 0.08 : 0), 0.15, 1);
    return { gear, rpmNorm };
  }

  private updatePlayerPhysics(dt: number): void {
    const r = this.player;
    const input = this.hud.input;
    const frame = this.track.getFrameAt(r.s, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);

    const steerInput = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    r.braking = input.brake;

    // Nitro consumes charge while held; refills passively over time and fast while drifting
    const canNitro = input.nitro && r.nitro > 0.02 && !r.braking;
    r.nitroActive = canNitro;
    if (canNitro) {
      r.nitro = Math.max(0, r.nitro - dt * 0.30);
    } else {
      r.nitro = Math.min(1, r.nitro + dt * 0.048);
    }

    // Drift state
    r.drifting = input.drift && r.speedMs > 24 && Math.abs(steerInput) > 0;
    if (r.drifting) {
      r.nitro = Math.min(1, r.nitro + dt * 0.19);
    }

    // Auto-acceleration to ~310 km/h (86.1 m/s); Nitro lifts top speed to ~342 km/h (95 m/s)
    const maxNormalMs = 86.1;
    const maxNitroMs = 95.0;
    const targetTopMs = r.nitroActive ? maxNitroMs : maxNormalMs;

    if (r.braking) {
      r.speedMs = Math.max(12, r.speedMs - dt * 44);
    } else {
      const accelCurve = 1 - THREE.MathUtils.clamp(r.speedMs / targetTopMs, 0, 1) * 0.62;
      const baseAccel = r.nitroActive ? 34.5 : 19.5;
      if (r.speedMs < targetTopMs) {
        r.speedMs = Math.min(targetTopMs, r.speedMs + baseAccel * accelCurve * dt);
      } else {
        r.speedMs = THREE.MathUtils.lerp(r.speedMs, targetTopMs, dt * 1.4);
      }
      // Mild scrub while drifting tightly
      if (r.drifting) {
        r.speedMs = Math.max(36, r.speedMs - dt * 3.8);
      }
    }

    // Lateral steering + centrifugal curve push
    const steerPower = r.drifting ? 34.0 : 24.5;
    const curvePush = -frame.curvature * r.speedMs * r.speedMs * 0.032;
    const targetVx = steerInput * steerPower * (0.45 + 0.55 * (r.speedMs / maxNormalMs)) + curvePush * 0.35;
    const grip = r.drifting ? 4.2 : 9.2;
    r.vx = THREE.MathUtils.lerp(r.vx, targetVx, Math.min(1, dt * grip));
    r.x += r.vx * dt;
    r.s += r.speedMs * dt;

    // Smooth visual steer, yaw slip (dramatic drift angle!), and body roll
    r.steerVisual = THREE.MathUtils.lerp(r.steerVisual, steerInput, Math.min(1, dt * 10));
    const targetYaw = r.drifting ? -steerInput * 0.28 : -r.vx * 0.011;
    r.yawOffset = THREE.MathUtils.lerp(r.yawOffset, targetYaw, Math.min(1, dt * 8));
    r.roll = THREE.MathUtils.lerp(r.roll, steerInput * (r.drifting ? 0.08 : 0.048), Math.min(1, dt * 9));

    // Guardrail collision & scrape sparks
    r.scraping = false;
    if (Math.abs(r.x) > RAIL_LIMIT) {
      const side = Math.sign(r.x);
      r.x = side * RAIL_LIMIT;
      r.vx = -side * Math.max(3.5, Math.abs(r.vx) * 0.32);
      r.speedMs = Math.max(24, r.speedMs - dt * 18);
      r.scraping = true;
      this.camShake = Math.max(this.camShake, 0.24);

      if (this.scrapeCooldown <= 0) {
        this.hud.showAlert('GUARDRAIL SCRAPE', 'cyan', 1.15);
        this.scrapeCooldown = 1.25;
      }

      // Sparks from guardrail contact
      const spPos = frame.pos
        .clone()
        .addScaledVector(frame.right, side * (RAIL_LIMIT + 0.85))
        .addScaledVector(frame.up, 0.65);
      for (let k = 0; k < 2; k++) {
        this.spawnParticle(
          spPos,
          frame.tangent.clone().multiplyScalar(-r.speedMs * 0.25).addScaledVector(frame.right, -side * (2 + Math.random() * 4)).add(new THREE.Vector3(0, 1.5 + Math.random() * 2.5, 0)),
          true,
          0.42 + Math.random() * 0.35,
          0.22 + Math.random() * 0.14
        );
      }
    }

    // Drift tire smoke puffs
    if (r.drifting && r.speedMs > 28) {
      for (const side of [-0.95, 0.95]) {
        if (Math.random() < 0.65) {
          const pPos = frame.pos
            .clone()
            .addScaledVector(frame.right, r.x + side)
            .addScaledVector(frame.tangent, -1.5)
            .addScaledVector(frame.up, 0.28);
          this.spawnParticle(
            pPos,
            frame.tangent.clone().multiplyScalar(-r.speedMs * 0.12).add(new THREE.Vector3((Math.random() - 0.5) * 1.4, 0.9, (Math.random() - 0.5) * 1.4)),
            false,
            1.1 + Math.random() * 0.9,
            0.38 + Math.random() * 0.22
          );
        }
      }
    }

    // Gear shift check + audio pop
    const oldGear = r.gear;
    const gr = this.computeGearAndRpm(r.speedMs * 3.6, r.nitroActive);
    r.gear = gr.gear;
    r.rpmNorm = gr.rpmNorm;
    if (r.gear > oldGear) {
      this.audio.playShift();
    }
  }

  private updateAiPhysics(dt: number): void {
    const playerS = this.player.s;

    for (const r of this.racers) {
      if (r.isPlayer) continue;
      const frame = this.track.getFrameAt(r.s, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);

      r.laneTimer -= dt;
      if (r.laneTimer <= 0) {
        r.targetLane = -5.2 + Math.random() * 10.4;
        r.laneTimer = 2.4 + Math.random() * 2.8;
      }

      // Mild obstacle/car avoidance
      for (const other of this.racers) {
        if (other === r) continue;
        const ds = other.s - r.s;
        if (ds > 2 && ds < 22 && Math.abs(other.x - r.targetLane) < 2.8) {
          r.targetLane = other.x > 0 ? -4.0 : 4.0;
        }
      }

      // Gentle rubber-banding keeps the pack competitive and exciting!
      const deltaS = playerS - r.s;
      const rubber = THREE.MathUtils.clamp(deltaS * 0.0022, -0.09, 0.14);
      const curveSlow = Math.min(0.12, Math.abs(frame.curvature) * 18);
      const targetSpeed = (82.0 * r.basePace * (1 + rubber)) * (1 - curveSlow);

      r.speedMs = THREE.MathUtils.lerp(r.speedMs, THREE.MathUtils.clamp(targetSpeed, 48, 89), dt * 1.6);
      r.s += r.speedMs * dt;

      const dx = r.targetLane - r.x;
      r.vx = THREE.MathUtils.lerp(r.vx, THREE.MathUtils.clamp(dx * 2.2, -9, 9), dt * 4.5);
      r.x = THREE.MathUtils.clamp(r.x + r.vx * dt, -RAIL_LIMIT + 0.3, RAIL_LIMIT - 0.3);
      r.steerVisual = THREE.MathUtils.clamp(r.vx * 0.08, -1, 1);
      r.yawOffset = -r.vx * 0.015;
      r.roll = r.vx * 0.005;
      r.nitroActive = deltaS > 40 && Math.random() < 0.02 ? true : deltaS > 45;
      r.braking = curveSlow > 0.08;
    }
  }

  private resolveCollisions(): void {
    for (let i = 0; i < this.racers.length; i++) {
      for (let j = i + 1; j < this.racers.length; j++) {
        const a = this.racers[i];
        const b = this.racers[j];
        const ds = a.s - b.s;
        const dx = a.x - b.x;
        if (Math.abs(ds) < 4.7 && Math.abs(dx) < 2.35) {
          const pushX = dx === 0 ? 1 : Math.sign(dx);
          const overlapX = 2.38 - Math.abs(dx);
          a.x = THREE.MathUtils.clamp(a.x + pushX * overlapX * 0.55, -RAIL_LIMIT, RAIL_LIMIT);
          b.x = THREE.MathUtils.clamp(b.x - pushX * overlapX * 0.55, -RAIL_LIMIT, RAIL_LIMIT);
          a.vx += pushX * 4.2;
          b.vx -= pushX * 4.2;

          if (a.isPlayer || b.isPlayer) {
            this.player.speedMs = Math.max(22, this.player.speedMs - 2.6);
            this.camShake = Math.max(this.camShake, 0.36);
            if (this.lastAlertCooldown <= 0) {
              this.hud.showAlert('COLLISION', 'orange', 1.25);
              this.audio.playCollision(0.9);
              this.lastAlertCooldown = 0.7;
            }
          }
        }
      }
    }
  }

  private placeRacerMesh(r: Racer): void {
    this.track.getFrameAt(r.s, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);
    r.visual.root.position.copy(this.tmpPos).addScaledVector(this.tmpRight, r.x);
    this.tmpBasis.makeBasis(this.tmpRight, this.tmpUp, this.tmpTan.clone().negate());
    r.visual.root.quaternion.setFromRotationMatrix(this.tmpBasis);
    r.visual.root.rotateY(r.yawOffset);
    r.visual.bodyTilt.rotation.z = r.roll;
    r.visual.bodyTilt.rotation.x = r.braking ? 0.022 : r.nitroActive ? -0.018 : 0;
  }

  private getPlayerRank(): number {
    let rank = 1;
    for (const r of this.racers) {
      if (!r.isPlayer && r.s > this.player.s) rank++;
    }
    return rank;
  }

  private updateParticles(dt: number): void {
    for (const p of this.particles) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.sprite.visible = false;
        continue;
      }
      p.sprite.position.addScaledVector(p.vel, dt);
      if (p.isSpark) {
        p.vel.y -= 12 * dt;
      } else {
        p.sprite.scale.multiplyScalar(1 + dt * 1.9);
      }
      const alpha = p.life / p.maxLife;
      p.sprite.material.opacity = alpha * (p.isSpark ? 0.95 : 0.45);
    }
  }

  private updateCamera(dt: number): void {
    const p = this.player;
    this.track.getFrameAt(p.s, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);
    this.tmpCarPos.copy(this.tmpPos).addScaledVector(this.tmpRight, p.x);

    if (this.mode === 'menu') {
      // Centered hero showcase camera framing full supercar cleanly above START RACE button
      const angle = Math.sin(this.menuTime * 0.28) * 0.12;
      const dist = 8.35;
      const side = Math.sin(angle) * dist;
      const back = -Math.cos(angle) * dist;
      this.tmpTargetPos
        .copy(this.tmpCarPos)
        .addScaledVector(this.tmpRight, side)
        .addScaledVector(this.tmpTan, back)
        .addScaledVector(this.tmpUp, 2.75 + Math.sin(this.menuTime * 0.45) * 0.1);
      this.tmpTargetLook
        .copy(this.tmpCarPos)
        .addScaledVector(this.tmpTan, 16)
        .addScaledVector(this.tmpUp, 0.35);
      this.camPos.lerp(this.tmpTargetPos, Math.min(1, dt * 4));
      this.camLook.lerp(this.tmpTargetLook, Math.min(1, dt * 5));
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      return;
    }

    const speedNorm = THREE.MathUtils.clamp(p.speedMs / 90, 0, 1);
    const isPortrait = this.camera.aspect < 1;
    const baseFov = isPortrait ? 62 : 54;
    const targetFov = baseFov + speedNorm * 15 + (p.nitroActive ? 8 : 0);
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, Math.min(1, dt * 6));
    this.camera.updateProjectionMatrix();

    if (this.camMode === 'hood') {
      this.tmpTargetPos
        .copy(this.tmpCarPos)
        .addScaledVector(this.tmpTan, 0.95)
        .addScaledVector(this.tmpUp, 1.24);
      this.tmpTargetLook
        .copy(this.tmpCarPos)
        .addScaledVector(this.tmpTan, 34)
        .addScaledVector(this.tmpUp, 0.9);
    } else if (this.camMode === 'far') {
      this.tmpTargetPos
        .copy(this.tmpCarPos)
        .addScaledVector(this.tmpTan, -(10.2 + speedNorm * 1.1))
        .addScaledVector(this.tmpRight, -p.vx * 0.08)
        .addScaledVector(this.tmpUp, 4.1);
      this.tmpTargetLook
        .copy(this.tmpCarPos)
        .addScaledVector(this.tmpTan, 22)
        .addScaledVector(this.tmpUp, 0.75);
    } else {
      // Hero chase camera (matches reference portrait proportions at both 0 and 310 km/h!)
      const baseDist = isPortrait ? 8.15 : 6.45;
      this.tmpTargetPos
        .copy(this.tmpCarPos)
        .addScaledVector(this.tmpTan, -(baseDist + speedNorm * 0.6 + (p.nitroActive ? 0.5 : 0)))
        .addScaledVector(this.tmpRight, -p.vx * 0.065)
        .addScaledVector(this.tmpUp, isPortrait ? 2.68 : 2.38);
      this.tmpTargetLook
        .copy(this.tmpCarPos)
        .addScaledVector(this.tmpTan, 20)
        .addScaledVector(this.tmpUp, isPortrait ? 0.6 : 1.05);
    }

    const follow = this.camMode === 'hood' ? 28 : 11.5;
    this.camPos.lerp(this.tmpTargetPos, Math.min(1, dt * follow));
    this.camLook.lerp(this.tmpTargetLook, Math.min(1, dt * 14));

    this.camera.position.copy(this.camPos);
    if (this.camShake > 0.005 && !this.reducedMotion) {
      const mag = this.camShake * 0.45;
      this.camera.position.x += (Math.random() - 0.5) * mag;
      this.camera.position.y += (Math.random() - 0.5) * mag;
      this.camShake = Math.max(0, this.camShake - dt * 1.8);
    }
    this.camera.lookAt(this.camLook);
  }

  private updateTunnelAtmosphere(dt: number): void {
    const inTunnel = this.player.s >= TUNNEL_START_S - 18 && this.player.s <= TUNNEL_END_S + 18;
    const targetFogDensity = inTunnel ? 0.0028 : 0.00095;
    this.fog.density = THREE.MathUtils.lerp(this.fog.density, targetFogDensity, Math.min(1, dt * 4));
    const targetFogColor = inTunnel ? new THREE.Color(0x1f2d3e) : new THREE.Color(0xd6c6b2);
    this.fog.color.lerp(targetFogColor, Math.min(1, dt * 4));

    this.hemiLight.intensity = THREE.MathUtils.lerp(this.hemiLight.intensity, inTunnel ? 0.88 : 1.15, dt * 4);
    this.sunLight.intensity = THREE.MathUtils.lerp(this.sunLight.intensity, inTunnel ? 0.35 : 2.55, dt * 4);

    // Move cyan & orange dynamic neon lights along with car inside tunnel so glossy clearcoat gleams!
    const targetNeon = inTunnel ? 36 : 0;
    this.tunnelGlowLight.intensity = THREE.MathUtils.lerp(this.tunnelGlowLight.intensity, targetNeon, dt * 6);
    this.tunnelWarmLight.intensity = THREE.MathUtils.lerp(this.tunnelWarmLight.intensity, targetNeon * 0.9, dt * 6);
    this.tunnelGlowLight.position.copy(this.player.visual.root.position).add(new THREE.Vector3(-4, 5.5, 2));
    this.tunnelWarmLight.position.copy(this.player.visual.root.position).add(new THREE.Vector3(4, 3.2, -3));
  }

  private drawSpeedFx(dt: number): void {
    const w = this.fxCanvas.width;
    const h = this.fxCanvas.height;
    const ctx = this.fxCtx;
    ctx.clearRect(0, 0, w, h);

    if (this.mode !== 'racing' || this.reducedMotion) return;
    const kmh = this.player.speedMs * 3.6;
    const intensity = THREE.MathUtils.clamp((kmh - 150) / 170, 0, 1);
    const nitroBoost = this.player.nitroActive ? 0.55 : 0;
    const total = THREE.MathUtils.clamp(intensity + nitroBoost, 0, 1.35);
    if (total <= 0.04) return;

    const cx = w * 0.5;
    const cy = h * 0.44;
    const maxR = Math.hypot(cx, cy);

    // Soft radial vignette edge blur feel at high speed
    const vig = ctx.createRadialGradient(cx, cy, maxR * 0.34, cx, cy, maxR);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, this.player.nitroActive ? `rgba(14, 48, 72, ${0.26 * total})` : `rgba(8, 12, 22, ${0.20 * total})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);

    // Crisp radiating motion-blur speed lines
    ctx.save();
    ctx.lineCap = 'round';
    for (const line of this.speedLines) {
      line.radius += line.speed * (0.45 + total) * dt * 1.4;
      if (line.radius > 1.15) {
        line.radius = 0.28 + Math.random() * 0.16;
      }
      const r0 = line.radius * maxR;
      const r1 = (line.radius + line.len * (0.7 + total * 0.7)) * maxR;
      const x0 = cx + Math.cos(line.angle) * r0;
      const y0 = cy + Math.sin(line.angle) * r0;
      const x1 = cx + Math.cos(line.angle) * r1;
      const y1 = cy + Math.sin(line.angle) * r1;

      const grad = ctx.createLinearGradient(x0, y0, x1, y1);
      const isCyan = this.player.nitroActive && Math.sin(line.angle * 5) > 0;
      const rgb = isCyan ? '36, 240, 255' : '255, 242, 222';
      grad.addColorStop(0, `rgba(${rgb}, 0)`);
      grad.addColorStop(0.65, `rgba(${rgb}, ${(0.22 * total).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${rgb}, 0)`);

      ctx.strokeStyle = grad;
      ctx.lineWidth = Math.max(1.2, (this.player.nitroActive ? 3.1 : 2.1) * (w / 420));
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    ctx.restore();
  }

  private adaptResolution(dt: number): void {
    this.emaDt = this.emaDt * 0.92 + dt * 0.08;
    this.adaptTimer += dt;
    if (this.adaptTimer < 1.2) return;
    this.adaptTimer = 0;

    const maxPr = Math.min(window.devicePixelRatio || 1, 1.75);
    const fps = 1 / Math.max(0.001, this.emaDt);
    let nextPr = this.currentPixelRatio;
    if (fps < 44 && nextPr > 0.75) {
      nextPr = Math.max(0.75, nextPr - 0.15);
    } else if (fps > 56 && nextPr < maxPr) {
      nextPr = Math.min(maxPr, nextPr + 0.1);
    }
    if (Math.abs(nextPr - this.currentPixelRatio) >= 0.05) {
      this.currentPixelRatio = nextPr;
      this.renderer.setPixelRatio(this.currentPixelRatio);
    }
  }

  private loop = (nowMs: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const rawDt = (nowMs - this.lastFrameMs) / 1000;
    this.lastFrameMs = nowMs;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    this.globalTime += dt;

    if (this.mode === 'menu') {
      this.menuTime += dt;
    } else if (this.mode === 'countdown') {
      this.countdownTimer -= dt;
      const step = Math.ceil(this.countdownTimer);
      if (step !== this.lastCountdownStep) {
        this.lastCountdownStep = step;
        if (step >= 1 && step <= 3) {
          this.hud.setCountdown(String(step), false);
          this.audio.playCountdownBeep(false);
        } else if (step <= 0) {
          this.hud.setCountdown('GO!', true);
          this.audio.playCountdownBeep(true);
          this.mode = 'racing';
          this.hud.setMode('racing');
        }
      }
      // Revving idle effect during countdown
      for (const r of this.racers) {
        r.visual.updateEffects(dt, 0, 0, false, false, this.globalTime);
      }
    } else if (this.mode === 'racing') {
      this.raceTime += dt;
      this.lastAlertCooldown = Math.max(0, this.lastAlertCooldown - dt);
      this.scrapeCooldown = Math.max(0, this.scrapeCooldown - dt);

      this.updatePlayerPhysics(dt);
      this.updateAiPhysics(dt);
      this.resolveCollisions();

      for (const r of this.racers) {
        this.placeRacerMesh(r);
        r.visual.updateEffects(dt, r.speedMs, r.steerVisual, r.braking, r.nitroActive, this.globalTime);
      }

      // Checkpoints & zone banner
      if (this.passedCheckpoints < this.track.checkpoints.length) {
        const nextCp = this.track.checkpoints[this.passedCheckpoints];
        if (this.player.s >= nextCp.s) {
          this.passedCheckpoints++;
          this.hud.showCheckpointFlash(nextCp.label);
          this.audio.playCheckpoint();
        }
      }

      // Overtake detection!
      const rank = this.getPlayerRank();
      if (rank < this.lastPlayerRank) {
        this.hud.showAlert(`OVERTAKE +${this.lastPlayerRank - rank}`, 'cyan', 1.45);
        this.audio.playOvertake();
        this.player.nitro = Math.min(1, this.player.nitro + 0.14);
      }
      this.lastPlayerRank = rank;

      // Finish line check!
      if (this.player.s >= this.track.finishS) {
        this.mode = 'finished';
        this.player.finished = true;
        this.player.finishTime = this.raceTime;
        const isNewBest = this.savedBestTimeBeforeFinish === null || this.raceTime < this.savedBestTimeBeforeFinish;
        if (isNewBest) {
          this.bestTime = this.raceTime;
          try {
            localStorage.setItem(BEST_TIME_KEY, this.raceTime.toFixed(3));
          } catch {
            // ignore
          }
        }
        this.hud.setBestTime(this.bestTime);
        this.hud.showFinish(rank, this.raceTime, this.bestTime ?? this.raceTime, isNewBest);
        this.hud.setMode('finished');
        this.audio.playFinish();
        this.audio.updateContinuous(false, 0, 0, false, false, false);
      } else {
        const zoneNames: Record<string, string> = {
          HARBOUR: 'HARBOUR',
          TUNNEL: 'NEON TUNNEL',
          SKYWAY: 'SKYWAY BRIDGE',
          BAY: 'BAY COAST',
          SUMMIT: 'MOUNTAIN PASS',
          FINISH: 'FINISH SPRINT',
        };
        const currentZone = this.track.getFrameAt(this.player.s).zone;
        this.hud.updateTelemetry(
          dt,
          rank,
          this.player.speedMs * 3.6,
          this.player.gear,
          this.player.rpmNorm,
          this.player.nitro,
          this.track.getProgress(this.player.s),
          this.passedCheckpoints,
          zoneNames[currentZone] ?? 'SKYLINE RUSH',
          this.raceTime
        );
        this.audio.updateContinuous(
          true,
          this.player.rpmNorm,
          THREE.MathUtils.clamp(this.player.speedMs / 92, 0, 1),
          this.player.drifting,
          this.player.nitroActive,
          this.player.scraping
        );
      }
    }

    this.updateParticles(dt);
    this.updateCamera(dt);
    this.updateTunnelAtmosphere(dt);
    this.world.update(this.globalTime, dt, this.camera.position);
    this.renderer.render(this.scene, this.camera);
    this.drawSpeedFx(dt);
    if (this.mode === 'racing') {
      this.adaptResolution(rawDt);
    }
  };

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.renderer.dispose();
  }
}
