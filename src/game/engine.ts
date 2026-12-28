import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { FXAAPass } from 'three/examples/jsm/postprocessing/FXAAPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { SoundEngine } from './audio';
import { buildCarFromGltf, buildPlaceholderCar, loadCarAsset, type CarLivery, type CarVisual } from './car';
import { GameHud, type Difficulty, type GraphicsQuality } from './hud';
import { buildGameTextures, type GameTextures } from './textures';
import { RAIL_LIMIT, TUNNEL_END_S, TUNNEL_START_S, Track } from './track';
import { buildWorld, type WorldHandles } from './world';

type GameMode = 'menu' | 'countdown' | 'racing' | 'paused' | 'finished';
type CameraMode = 'chase' | 'hood' | 'far';

interface GhostSample {
  t: number;
  s: number;
  x: number;
  y: number; // yawOffset
}

interface Racer {
  id: string;
  isPlayer: boolean;
  visual: CarVisual;
  livery: CarLivery;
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

interface SmokeParticle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  scale: number;
  life: number;
  maxLife: number;
  tint: number; // 0 = white drift smoke, 1 = blue-gray water spray, 2 = warm dust
}

interface SparkParticle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  floorY: number;
}

const MAX_SMOKE = 110;
const MAX_SPARKS = 84;
const MAX_SKIDS = 240;
const RAIN_COUNT = 220;
const DUST_COUNT = 140;

const CINEMATIC_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uBlurAmount: { value: 0.0 },
    uChroma: { value: 0.0 },
    uTunnelMix: { value: 0.0 },
    uTime: { value: 0.0 },
    uVignette: { value: 0.24 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uBlurAmount;
    uniform float uChroma;
    uniform float uTunnelMix;
    uniform float uTime;
    uniform float uVignette;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec2 center = vec2(0.5, 0.44);
      vec2 dir = vUv - center;
      float dist = length(dir);
      // Edge-only blur mask: keep the player car and road center razor-sharp!
      float edgeMask = smoothstep(0.28, 0.72, dist);

      vec3 col = vec3(0.0);
      float blur = uBlurAmount * edgeMask;
      if (blur > 0.0005) {
        float total = 0.0;
        for (int i = 0; i < 6; i++) {
          float fi = float(i) / 5.0;
          float w = 1.0 - fi * 0.5;
          vec2 offset = dir * (blur * fi * 0.95);
          col += texture2D(tDiffuse, clamp(vUv - offset, 0.001, 0.999)).rgb * w;
          total += w;
        }
        col /= total;
      } else {
        col = texture2D(tDiffuse, vUv).rgb;
      }

      // Subtle nitro edge-only chromatic aberration
      float chAmt = uChroma * edgeMask;
      if (chAmt > 0.0002) {
        vec2 cOff = dir * chAmt;
        float rCh = texture2D(tDiffuse, clamp(vUv + cOff, 0.001, 0.999)).r;
        float bCh = texture2D(tDiffuse, clamp(vUv - cOff, 0.001, 0.999)).b;
        col.r = mix(col.r, rCh, 0.5);
        col.b = mix(col.b, bCh, 0.5);
      }

      // Cinematic color grading (linear HDR pre-ACES)
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float shMask = 1.0 - smoothstep(0.0, 0.36, lum);
      float hiMask = smoothstep(0.28, 1.15, lum);

      vec3 outShadow = vec3(0.92, 0.99, 1.08);
      vec3 outHighlight = vec3(1.09, 1.01, 0.91);
      vec3 tunShadow = vec3(0.82, 0.98, 1.14);
      vec3 tunHighlight = vec3(1.02, 1.04, 1.08);

      vec3 shGain = mix(outShadow, tunShadow, uTunnelMix);
      vec3 hiGain = mix(outHighlight, tunHighlight, uTunnelMix);
      col *= mix(vec3(1.0), shGain, shMask * 0.6);
      col *= mix(vec3(1.0), hiGain, hiMask * 0.5);

      col = mix(vec3(lum), col, mix(1.08, 1.14, uTunnelMix));
      col = max(vec3(0.0), min(col, vec3(4.5)));

      float vig = smoothstep(1.05, 0.34, dist * (1.16 + uVignette * 0.3));
      col *= mix(1.0 - uVignette, 1.0, vig);

      float grain = (hash(vUv * 640.0 + fract(uTime * 13.7)) - 0.5) * 0.01;
      col = max(vec3(0.0), col + grain);

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

const BEST_TIME_KEY = 'skyline_rush_best_time_v1';
const BEST_GHOST_KEY = 'skyline_rush_best_ghost_v1';
const QUALITY_KEY = 'skyline_rush_quality_v1';
const DIFFICULTY_KEY = 'skyline_rush_difficulty_v1';
const VIBRATION_KEY = 'skyline_rush_vibration_v1';
const GEAR_MAX_KMH = [0, 56, 102, 148, 194, 240, 282, 345];

export class GameEngine {
  private fxCanvas: HTMLCanvasElement;
  private fxCtx: CanvasRenderingContext2D;
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private gradePass: ShaderPass;
  private fxaaPass: FXAAPass;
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
  private tunnelMix = 0;

  private racers: Racer[] = [];
  private player!: Racer;

  // GPU-Instanced particles & persistent road skid decals
  private smokePool: SmokeParticle[] = [];
  private sparkPool: SparkParticle[] = [];
  private smokeInst!: THREE.InstancedMesh;
  private sparkInst!: THREE.InstancedMesh;
  private skidInst!: THREE.InstancedMesh;
  private skidCursor = 0;
  private skidCooldown = 0;
  private sprayCooldown = 0;

  // Rain streaks & drifting golden airborne dust motes
  private rainInst!: THREE.InstancedMesh;
  private rainOffsets: Float32Array = new Float32Array(RAIN_COUNT * 3);
  private dustPoints!: THREE.Points;
  private dustOffsets: Float32Array = new Float32Array(DUST_COUNT * 3);

  private pDummy = new THREE.Object3D();
  private pColor = new THREE.Color();
  private pDir = new THREE.Vector3();
  private pUp = new THREE.Vector3(0, 1, 0);
  private pZeroScale = new THREE.Matrix4().makeScale(0, 0, 0);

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

  // Graphics Quality, Difficulty, Vibration, Ghost Car & Drift Combo
  private quality: GraphicsQuality = 'medium';
  private difficulty: Difficulty = 'medium';
  private vibrationEnabled = true;
  private ghostVisual: CarVisual | null = null;
  private bestGhost: GhostSample[] = [];
  private currentGhost: GhostSample[] = [];
  private ghostRecordTimer = 0;
  private driftSlip = 0; // signed progressive rear-step-out slip [-1..1]
  private driftDuration = 0;
  private driftCombo = 0;
  private driftComboGrace = 0;
  private driftIntensity = 0;

  // Adaptive resolution state (DPR capped at 2; drops only below 40 FPS)
  private currentPixelRatio = 1.5;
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

    // Load saved settings
    try {
      const sq = localStorage.getItem(QUALITY_KEY);
      if (sq === 'low' || sq === 'medium' || sq === 'high') this.quality = sq;
      const sd = localStorage.getItem(DIFFICULTY_KEY);
      if (sd === 'easy' || sd === 'medium' || sd === 'hard') this.difficulty = sd;
      const sv = localStorage.getItem(VIBRATION_KEY);
      if (sv === '0') this.vibrationEnabled = false;
      const sg = localStorage.getItem(BEST_GHOST_KEY);
      if (sg) {
        const parsed = JSON.parse(sg);
        if (Array.isArray(parsed) && parsed.length > 4) this.bestGhost = parsed;
      }
    } catch {
      // ignore storage errors
    }

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.currentPixelRatio = this.getMaxDprForQuality();
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.shadowMap.enabled = this.quality !== 'low';
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(0xcab59c, 0.00072);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.4, 2400);

    this.track = new Track();
    this.textures = buildGameTextures(this.renderer);
    this.scene.background = this.textures.skyMap;
    this.scene.environment = this.textures.envMap;
    this.scene.environmentIntensity = 0.82;

    // Golden-hour HDRI-balanced lighting rig with crisp side-angled dynamic sun shadow map
    this.hemiLight = new THREE.HemisphereLight(0xb8d0ea, 0x222933, 0.78);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffcb85, 1.95);
    this.sunLight.position.set(-45, 78, -95);
    this.sunLight.castShadow = this.quality !== 'low';
    const shSize = this.quality === 'high' ? 2048 : 1024;
    this.sunLight.shadow.mapSize.set(shSize, shSize);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 260;
    const shHalf = 42;
    this.sunLight.shadow.camera.left = -shHalf;
    this.sunLight.shadow.camera.right = shHalf;
    this.sunLight.shadow.camera.top = shHalf;
    this.sunLight.shadow.camera.bottom = -shHalf;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.04;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Subtle cool sky rim light behind player so clearcoat curves pop against shadows
    const rimLight = new THREE.DirectionalLight(0x7fb4eb, 0.58);
    rimLight.position.set(-120, 90, 260);
    this.scene.add(rimLight);

    // Dynamic tunnel accent lights carried near the player car
    this.tunnelGlowLight = new THREE.PointLight(0x28f0ff, 0, 48, 1.4);
    this.tunnelWarmLight = new THREE.PointLight(0xff8a30, 0, 44, 1.4);
    this.scene.add(this.tunnelGlowLight, this.tunnelWarmLight);

    // Cinematic HDR Post-Processing Pipeline (tight bloom + edge-only motion blur + color grade + OutputPass + sharp FXAA)
    const rt = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: 0,
    });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.16, 0.24, 1.42);
    this.composer.addPass(this.bloomPass);
    this.gradePass = new ShaderPass(CINEMATIC_GRADE_SHADER);
    this.composer.addPass(this.gradePass);
    this.composer.addPass(new OutputPass());
    this.fxaaPass = new FXAAPass();
    this.composer.addPass(this.fxaaPass);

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
      onToggleVibration: () => this.toggleVibration(),
      onSetQuality: (q) => this.applyQuality(q),
      onSetDifficulty: (d) => this.setDifficulty(d),
      onPause: () => this.togglePause(),
      onResume: () => this.resumeRace(),
      onRestart: () => this.startCountdown(),
      onQuitToMenu: () => this.returnToMenu(),
    });
    this.hud.setBestTime(this.bestTime);
    this.hud.setSoundMuted(this.audio.muted);
    this.hud.setVibrationEnabled(this.vibrationEnabled);
    this.hud.setQuality(this.quality);
    this.hud.setDifficulty(this.difficulty);
    this.hud.setCameraLabel('CAM');

    // Pre-allocate radial speed lines (subtle edge streaks)
    for (let i = 0; i < 42; i++) {
      this.speedLines.push({
        angle: (i / 42) * Math.PI * 2 + (Math.random() - 0.5) * 0.12,
        radius: 0.44 + Math.random() * 0.46,
        len: 0.12 + Math.random() * 0.2,
        speed: 1.2 + Math.random() * 1.4,
      });
    }

    // Build placeholder cars immediately, then swap to Meshopt-compressed Orange Track Special GLB as soon as it loads
    this.initRacers();
    this.initParticles();
    this.applyQuality(this.quality);
    this.resetGridPositions();

    const maxAniso = Math.min(16, this.renderer.capabilities.getMaxAnisotropy());
    loadCarAsset()
      .then((gltf) => {
        for (const r of this.racers) {
          this.scene.remove(r.visual.root);
          r.visual = buildCarFromGltf(gltf, r.livery, this.textures, maxAniso);
          this.scene.add(r.visual.root);
          this.placeRacerMesh(r);
        }
        // Best-lap cyan translucent Ghost car (LOD2)
        this.ghostVisual = buildCarFromGltf(
          gltf,
          { bodyHex: 0x24f0ff, isGhost: true, lod: 'lod2' },
          this.textures,
          maxAniso
        );
        this.ghostVisual.root.visible = false;
        this.scene.add(this.ghostVisual.root);
      })
      .catch((err) => {
        console.warn('Failed to load Orange Track Special GLB:', err);
      });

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

  private getMaxDprForQuality(): number {
    const dev = window.devicePixelRatio || 1;
    if (this.quality === 'low') return 1.0;
    if (this.quality === 'medium') return Math.min(dev, 1.5);
    return Math.min(dev, 2.0);
  }

  private applyQuality(q: GraphicsQuality): void {
    this.quality = q;
    try {
      localStorage.setItem(QUALITY_KEY, q);
    } catch {
      // ignore
    }
    this.currentPixelRatio = this.getMaxDprForQuality();
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.composer.setPixelRatio(this.currentPixelRatio);
    this.renderer.shadowMap.enabled = q !== 'low';
    this.sunLight.castShadow = q !== 'low';
    const shSize = q === 'high' ? 2048 : 1024;
    if (this.sunLight.shadow.mapSize.x !== shSize) {
      this.sunLight.shadow.mapSize.set(shSize, shSize);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }
    this.world.setReflectorVisible(q === 'high');
    this.bloomPass.enabled = q !== 'low';
    this.resize();
  }

  private setDifficulty(d: Difficulty): void {
    this.difficulty = d;
    try {
      localStorage.setItem(DIFFICULTY_KEY, d);
    } catch {
      // ignore
    }
    const mult = d === 'easy' ? 0.88 : d === 'hard' ? 1.07 : 1.0;
    const basePaces: Record<string, number> = {
      'ai-white': 0.96,
      'ai-yellow': 0.92,
      'ai-blue': 0.89,
    };
    for (const r of this.racers) {
      if (!r.isPlayer) r.basePace = (basePaces[r.id] ?? 0.92) * mult;
    }
  }

  private toggleVibration(): void {
    this.vibrationEnabled = !this.vibrationEnabled;
    try {
      localStorage.setItem(VIBRATION_KEY, this.vibrationEnabled ? '1' : '0');
    } catch {
      // ignore
    }
    this.hud.setVibrationEnabled(this.vibrationEnabled);
    if (this.vibrationEnabled) this.vibrate(25);
  }

  private vibrate(pattern: number | number[]): void {
    if (!this.vibrationEnabled) return;
    try {
      navigator.vibrate?.(pattern);
    } catch {
      // ignore unsupported browsers
    }
  }

  private initRacers(): void {
    const mult = this.difficulty === 'easy' ? 0.88 : this.difficulty === 'hard' ? 1.07 : 1.0;
    const defs: { id: string; isPlayer: boolean; livery: CarLivery; pace: number; lane: number }[] = [
      {
        id: 'ai-white',
        isPlayer: false,
        livery: { bodyHex: 0xecf0f5, accentHex: 0xd93226, lod: 'lod1' },
        pace: 0.96 * mult,
        lane: -3.4,
      },
      {
        id: 'ai-yellow',
        isPlayer: false,
        livery: { bodyHex: 0xf2c21a, accentHex: 0x181c24, lod: 'lod1' },
        pace: 0.92 * mult,
        lane: 3.3,
      },
      {
        id: 'player',
        isPlayer: true,
        livery: {
          bodyHex: 0xde4b24,
          accentHex: 0xff6e1a,
          isPlayer: true,
          plate: true,
          lod: 'lod0',
        },
        pace: 1.0,
        lane: 0.8,
      },
      {
        id: 'ai-blue',
        isPlayer: false,
        livery: { bodyHex: 0x1e60d6, accentHex: 0x24f0ff, lod: 'lod1' },
        pace: 0.89 * mult,
        lane: -3.2,
      },
    ];

    for (const def of defs) {
      const visual = buildPlaceholderCar(def.livery, this.textures);
      this.scene.add(visual.root);
      const r: Racer = {
        id: def.id,
        isPlayer: def.isPlayer,
        visual,
        livery: def.livery,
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
    // 1. GPU-instanced volumetric smoke / water spray / dust puffs
    const smokeGeo = new THREE.PlaneGeometry(1, 1);
    const smokeMat = new THREE.MeshBasicMaterial({
      map: this.textures.smokeMap,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      vertexColors: false,
    });
    this.smokeInst = new THREE.InstancedMesh(smokeGeo, smokeMat, MAX_SMOKE);
    this.smokeInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.smokeInst.frustumCulled = false;
    for (let i = 0; i < MAX_SMOKE; i++) {
      this.smokeInst.setMatrixAt(i, this.pZeroScale);
      this.smokeInst.setColorAt(i, new THREE.Color(0xe6ecf4));
      this.smokePool.push({
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        scale: 1,
        life: 0,
        maxLife: 1,
        tint: 0,
      });
    }
    this.scene.add(this.smokeInst);

    // 2. GPU-instanced stretched glowing HDR spark streaks (bloom brightly!)
    const sparkGeo = new THREE.BoxGeometry(0.055, 0.72, 0.055);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffc668,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkInst = new THREE.InstancedMesh(sparkGeo, sparkMat, MAX_SPARKS);
    this.sparkInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.sparkInst.frustumCulled = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparkInst.setMatrixAt(i, this.pZeroScale);
      this.sparkPool.push({
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 1,
        floorY: 0,
      });
    }
    this.scene.add(this.sparkInst);

    // 3. Persistent ring-buffer road tire skid-mark decals
    const skidGeo = new THREE.PlaneGeometry(0.36, 1.55);
    skidGeo.rotateX(-Math.PI / 2);
    const skidMat = new THREE.MeshBasicMaterial({
      color: 0x07080a,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.skidInst = new THREE.InstancedMesh(skidGeo, skidMat, MAX_SKIDS);
    this.skidInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.skidInst.frustumCulled = false;
    for (let i = 0; i < MAX_SKIDS; i++) {
      this.skidInst.setMatrixAt(i, this.pZeroScale);
    }
    this.scene.add(this.skidInst);

    // 4. Golden-lit diagonal falling rain streaks (GPU instanced, auto-hidden inside tunnel)
    const rainGeo = new THREE.BoxGeometry(0.022, 1.85, 0.022);
    const rainMat = new THREE.MeshBasicMaterial({
      color: 0xdcecff,
      transparent: true,
      opacity: 0.24,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.rainInst = new THREE.InstancedMesh(rainGeo, rainMat, RAIN_COUNT);
    this.rainInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rainInst.frustumCulled = false;
    for (let i = 0; i < RAIN_COUNT; i++) {
      this.rainOffsets[i * 3] = (Math.random() - 0.5) * 44;
      this.rainOffsets[i * 3 + 1] = Math.random() * 24;
      this.rainOffsets[i * 3 + 2] = (Math.random() - 0.5) * 58;
      this.rainInst.setMatrixAt(i, this.pZeroScale);
    }
    this.scene.add(this.rainInst);

    // 5. Drifting golden airborne dust motes (volumetric sunlit atmosphere)
    const dustPos = new Float32Array(DUST_COUNT * 3);
    for (let i = 0; i < DUST_COUNT; i++) {
      this.dustOffsets[i * 3] = (Math.random() - 0.5) * 48;
      this.dustOffsets[i * 3 + 1] = 0.6 + Math.random() * 14;
      this.dustOffsets[i * 3 + 2] = (Math.random() - 0.5) * 65;
      dustPos[i * 3] = this.dustOffsets[i * 3];
      dustPos[i * 3 + 1] = this.dustOffsets[i * 3 + 1];
      dustPos[i * 3 + 2] = this.dustOffsets[i * 3 + 2];
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    const dustMat = new THREE.PointsMaterial({
      color: 0xffd99e,
      map: this.textures.smokeMap,
      size: 0.48,
      transparent: true,
      opacity: 0.32,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.dustPoints = new THREE.Points(dustGeo, dustMat);
    this.dustPoints.frustumCulled = false;
    this.scene.add(this.dustPoints);
  }

  private spawnParticle(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    isSpark: boolean,
    scale: number,
    life: number,
    tint = 0
  ): void {
    if (isSpark) {
      for (let i = 0; i < MAX_SPARKS; i++) {
        const p = this.sparkPool[i];
        if (p.life <= 0) {
          p.pos.copy(pos);
          p.vel.copy(vel);
          p.life = life;
          p.maxLife = life;
          p.floorY = this.tmpPos.y + 0.08;
          return;
        }
      }
      return;
    }
    for (let i = 0; i < MAX_SMOKE; i++) {
      const p = this.smokePool[i];
      if (p.life <= 0) {
        p.pos.copy(pos);
        p.vel.copy(vel);
        p.scale = scale;
        p.life = life;
        p.maxLife = life;
        p.tint = tint;
        if (tint === 1) this.pColor.setHex(0xb8c8d8);
        else if (tint === 2) this.pColor.setHex(0xccb89c);
        else this.pColor.setHex(0xe8eef5);
        this.smokeInst.setColorAt(i, this.pColor);
        if (this.smokeInst.instanceColor) this.smokeInst.instanceColor.needsUpdate = true;
        return;
      }
    }
  }

  private spawnSkidDecal(s: number, lateralX: number, yawOffset: number): void {
    const f = this.track.getFrameAt(s);
    this.pDummy.position
      .copy(f.pos)
      .addScaledVector(f.right, lateralX)
      .addScaledVector(f.up, 0.026);
    this.tmpBasis.makeBasis(f.right, f.up, f.tangent.clone().negate());
    this.pDummy.quaternion.setFromRotationMatrix(this.tmpBasis);
    this.pDummy.rotateY(yawOffset);
    this.pDummy.scale.set(1, 1, 1);
    this.pDummy.updateMatrix();
    this.skidInst.setMatrixAt(this.skidCursor, this.pDummy.matrix);
    this.skidInst.instanceMatrix.needsUpdate = true;
    this.skidCursor = (this.skidCursor + 1) % MAX_SKIDS;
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

    // Clear old tire skid decals & active sparks/smoke on restart
    if (this.skidInst) {
      for (let i = 0; i < MAX_SKIDS; i++) this.skidInst.setMatrixAt(i, this.pZeroScale);
      this.skidInst.instanceMatrix.needsUpdate = true;
      this.skidCursor = 0;
    }
    for (const p of this.smokePool) p.life = 0;
    for (const sp of this.sparkPool) sp.life = 0;

    this.raceTime = 0;
    this.passedCheckpoints = 0;
    this.lastPlayerRank = 3;
    this.lastAlertCooldown = 0;
    this.scrapeCooldown = 0;
    this.camShake = 0;
    this.currentGhost = [];
    this.ghostRecordTimer = 0;
    this.driftSlip = 0;
    this.driftDuration = 0;
    this.driftCombo = 0;
    this.driftComboGrace = 0;
    this.driftIntensity = 0;
    if (this.ghostVisual) this.ghostVisual.root.visible = false;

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
    const pr = this.currentPixelRatio;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.composer.setPixelRatio(pr);
    this.bloomPass.resolution.set(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
    const fxaaRes = this.fxaaPass?.material?.uniforms?.['resolution'];
    if (fxaaRes) {
      fxaaRes.value.set(1 / Math.max(1, w * pr), 1 / Math.max(1, h * pr));
    }

    this.camera.aspect = w / Math.max(1, h);
    // Slightly widen base FOV in narrow portrait so side scenery + road lanes breathe nicely!
    this.camera.fov = w < h ? 62 : 55;
    this.camera.updateProjectionMatrix();

    const fxRatio = Math.min(window.devicePixelRatio || 1, 2.0);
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

    // Progressive real-racing Drift state: rear steps out and catches smoothly!
    const wantsDrift = input.drift && r.speedMs > 22 && Math.abs(steerInput) > 0;
    const targetSlip = wantsDrift ? steerInput * THREE.MathUtils.clamp(0.65 + (r.speedMs / 86) * 0.35, 0.5, 1.0) : 0;
    const slipRate = wantsDrift ? 3.8 : 6.4; // smooth progressive breakaway + snappy controlled catch
    this.driftSlip = THREE.MathUtils.lerp(this.driftSlip, targetSlip, Math.min(1, dt * slipRate));
    this.driftIntensity = Math.min(1, Math.abs(this.driftSlip));
    r.drifting = wantsDrift || this.driftIntensity > 0.24;

    if (wantsDrift) {
      this.driftDuration += dt;
      this.driftComboGrace = 0.85;
      const comboMult = Math.min(5, 1 + Math.floor(this.driftDuration / 0.75));
      if (comboMult > this.driftCombo) {
        this.driftCombo = comboMult;
        this.hud.showAlert(`DRIFT x${this.driftCombo}`, 'cyan', 0.95);
        this.vibrate(18);
      }
      r.nitro = Math.min(1, r.nitro + dt * (0.16 + this.driftCombo * 0.032));
    } else if (this.driftCombo > 0) {
      this.driftComboGrace -= dt;
      if (this.driftComboGrace <= 0) {
        // Bank clean drift exit combo bonus into Nitro!
        const bonus = Math.min(0.28, this.driftCombo * 0.055);
        r.nitro = Math.min(1, r.nitro + bonus);
        if (this.driftCombo >= 2) {
          this.hud.showAlert(`COMBO x${this.driftCombo} +N2O`, 'orange', 1.15);
          this.vibrate([18, 28, 22]);
        }
        this.driftCombo = 0;
        this.driftDuration = 0;
      }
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
      // Small realistic speed scrub only while sliding hard
      if (this.driftIntensity > 0.2) {
        r.speedMs = Math.max(40, r.speedMs - dt * 2.1 * this.driftIntensity);
      }
    }

    // Lateral steering + progressive drift authority + centrifugal curve push
    const steerPower = 24.5 + this.driftIntensity * 10.5;
    const curvePush = -frame.curvature * r.speedMs * r.speedMs * 0.032;
    const targetVx =
      steerInput * steerPower * (0.48 + 0.52 * (r.speedMs / maxNormalMs)) +
      this.driftSlip * 4.2 +
      curvePush * (0.35 - this.driftIntensity * 0.08);
    const grip = THREE.MathUtils.lerp(9.6, 3.9, this.driftIntensity);
    r.vx = THREE.MathUtils.lerp(r.vx, targetVx, Math.min(1, dt * grip));
    r.x += r.vx * dt;
    r.s += r.speedMs * dt;

    // Smooth visual steer, progressive rear yaw slip, body roll, and light drift shake
    r.steerVisual = THREE.MathUtils.lerp(r.steerVisual, steerInput, Math.min(1, dt * 10));
    const targetYaw = -this.driftSlip * 0.34 - r.vx * 0.009;
    r.yawOffset = THREE.MathUtils.lerp(r.yawOffset, targetYaw, Math.min(1, dt * 9));
    r.roll = THREE.MathUtils.lerp(
      r.roll,
      steerInput * 0.048 + this.driftSlip * 0.068,
      Math.min(1, dt * 9)
    );
    if (this.driftIntensity > 0.35 && !this.reducedMotion) {
      this.camShake = Math.max(this.camShake, this.driftIntensity * 0.075);
    }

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
        this.vibrate(40);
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
        if (Math.random() < 0.72) {
          const pPos = frame.pos
            .clone()
            .addScaledVector(frame.right, r.x + side)
            .addScaledVector(frame.tangent, -1.5)
            .addScaledVector(frame.up, 0.28);
          this.spawnParticle(
            pPos,
            frame.tangent.clone().multiplyScalar(-r.speedMs * 0.12).add(new THREE.Vector3((Math.random() - 0.5) * 1.4, 0.95, (Math.random() - 0.5) * 1.4)),
            false,
            1.15 + Math.random() * 0.95,
            0.42 + Math.random() * 0.22,
            0
          );
        }
      }
    }

    // Persistent road skid mark decals during drift or hard braking
    this.skidCooldown = Math.max(0, this.skidCooldown - dt);
    if ((r.drifting || (r.braking && r.speedMs > 26)) && this.skidCooldown <= 0) {
      this.spawnSkidDecal(r.s - 1.25, r.x - 0.94, r.yawOffset);
      this.spawnSkidDecal(r.s - 1.25, r.x + 0.94, r.yawOffset);
      this.skidCooldown = 0.032;
    }

    // High-speed wet-road tire water spray behind rear wheels
    this.sprayCooldown = Math.max(0, this.sprayCooldown - dt);
    if (r.speedMs > 38 && this.sprayCooldown <= 0) {
      for (const side of [-0.96, 0.96]) {
        const spPos = frame.pos
          .clone()
          .addScaledVector(frame.right, r.x + side)
          .addScaledVector(frame.tangent, -1.85)
          .addScaledVector(frame.up, 0.24);
        this.spawnParticle(
          spPos,
          frame.tangent.clone().multiplyScalar(-r.speedMs * 0.08).add(new THREE.Vector3((Math.random() - 0.5) * 0.9, 0.75 + Math.random() * 0.6, (Math.random() - 0.5) * 0.9)),
          false,
          0.95 + Math.random() * 0.65,
          0.26 + Math.random() * 0.14,
          1
        );
      }
      this.sprayCooldown = 0.055;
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
            const midPos = a.visual.root.position.clone().lerp(b.visual.root.position, 0.5).add(new THREE.Vector3(0, 0.55, 0));
            for (let k = 0; k < 6; k++) {
              this.spawnParticle(
                midPos,
                new THREE.Vector3((Math.random() - 0.5) * 9, 2.5 + Math.random() * 4.5, (Math.random() - 0.5) * 9),
                true,
                0.5,
                0.28 + Math.random() * 0.16
              );
            }
            if (this.lastAlertCooldown <= 0) {
              this.hud.showAlert('COLLISION', 'orange', 1.25);
              this.audio.playCollision(0.9);
              this.vibrate([55, 25, 45]);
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
    const camQ = this.camera.quaternion;

    // 1. Billboarding GPU-instanced smoke / spray / dust puffs
    let smokeDirty = false;
    for (let i = 0; i < MAX_SMOKE; i++) {
      const p = this.smokePool[i];
      if (p.life <= 0) continue;
      smokeDirty = true;
      p.life -= dt;
      if (p.life <= 0) {
        this.smokeInst.setMatrixAt(i, this.pZeroScale);
        continue;
      }
      p.pos.addScaledVector(p.vel, dt);
      p.scale *= 1 + dt * 1.9;
      const fade = p.life / p.maxLife;
      this.pDummy.position.copy(p.pos);
      this.pDummy.quaternion.copy(camQ);
      const s = p.scale * (0.45 + 0.55 * fade);
      this.pDummy.scale.set(s, s, 1);
      this.pDummy.updateMatrix();
      this.smokeInst.setMatrixAt(i, this.pDummy.matrix);
    }
    if (smokeDirty) this.smokeInst.instanceMatrix.needsUpdate = true;

    // 2. Oriented glowing HDR spark streaks with gravity + road bounce
    let sparkDirty = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const p = this.sparkPool[i];
      if (p.life <= 0) continue;
      sparkDirty = true;
      p.life -= dt;
      if (p.life <= 0) {
        this.sparkInst.setMatrixAt(i, this.pZeroScale);
        continue;
      }
      p.vel.y -= 16 * dt;
      p.pos.addScaledVector(p.vel, dt);
      if (p.pos.y < p.floorY && p.vel.y < 0) {
        p.pos.y = p.floorY;
        p.vel.y *= -0.45;
      }
      this.pDir.copy(p.vel).normalize();
      this.pDummy.position.copy(p.pos);
      this.pDummy.quaternion.setFromUnitVectors(this.pUp, this.pDir);
      const fade = p.life / p.maxLife;
      this.pDummy.scale.set(fade, 0.55 + fade * 1.45, fade);
      this.pDummy.updateMatrix();
      this.sparkInst.setMatrixAt(i, this.pDummy.matrix);
    }
    if (sparkDirty) this.sparkInst.instanceMatrix.needsUpdate = true;

    // 3. Golden-lit rain streaks orbiting around camera (disabled on Low quality & inside tunnel)
    const rainVis = this.quality !== 'low' ? (1 - this.tunnelMix) * (this.reducedMotion ? 0 : 1) : 0;
    if (rainVis > 0.04) {
      this.rainInst.visible = true;
      (this.rainInst.material as THREE.MeshBasicMaterial).opacity = 0.22 * rainVis;
      const basePos = this.camera.position;
      const speedShift = this.player.speedMs * 0.28 + 18;
      this.pDir.set(-0.14, -1.0, 0.22).normalize();
      const rainQuat = this.pDummy.quaternion.setFromUnitVectors(this.pUp, this.pDir).clone();

      for (let i = 0; i < RAIN_COUNT; i++) {
        const bi = i * 3;
        this.rainOffsets[bi + 1] -= dt * speedShift * (0.85 + (i % 5) * 0.08);
        this.rainOffsets[bi + 2] += dt * this.player.speedMs * 0.14;
        if (this.rainOffsets[bi + 1] < -4) this.rainOffsets[bi + 1] += 26;
        if (this.rainOffsets[bi + 2] > 28) this.rainOffsets[bi + 2] -= 56;
        this.pDummy.position.set(
          basePos.x + this.rainOffsets[bi],
          basePos.y + this.rainOffsets[bi + 1],
          basePos.z - 22 + this.rainOffsets[bi + 2]
        );
        this.pDummy.quaternion.copy(rainQuat);
        this.pDummy.scale.set(1, 0.8 + (this.player.speedMs / 95) * 0.9, 1);
        this.pDummy.updateMatrix();
        this.rainInst.setMatrixAt(i, this.pDummy.matrix);
      }
      this.rainInst.instanceMatrix.needsUpdate = true;
    } else {
      this.rainInst.visible = false;
    }

    // 4. Drifting sunlit golden airborne dust motes around the camera
    const posAttr = this.dustPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    const basePos = this.camera.position;
    for (let i = 0; i < DUST_COUNT; i++) {
      const bi = i * 3;
      const driftX = Math.sin(this.globalTime * 0.45 + i * 0.9) * 1.4;
      const driftY = Math.cos(this.globalTime * 0.35 + i * 1.3) * 0.8;
      posAttr.setXYZ(
        i,
        basePos.x + this.dustOffsets[bi] + driftX,
        basePos.y - 3.5 + this.dustOffsets[bi + 1] + driftY,
        basePos.z - 28 + this.dustOffsets[bi + 2]
      );
    }
    posAttr.needsUpdate = true;
    (this.dustPoints.material as THREE.PointsMaterial).opacity = 0.28 * (1 - this.tunnelMix * 0.65);

    // 5. Keep crisp side-angled directional sun shadow map frustum locked around the player car!
    const cp = this.player.visual.root.position;
    this.sunLight.target.position.copy(cp);
    this.sunLight.position.set(cp.x - 42, cp.y + 68, cp.z - 86);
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
    const targetMix = inTunnel ? 1.0 : 0.0;
    this.tunnelMix = THREE.MathUtils.lerp(this.tunnelMix, targetMix, Math.min(1, dt * 4.5));

    const targetFogDensity = inTunnel ? 0.0028 : 0.00072;
    this.fog.density = THREE.MathUtils.lerp(this.fog.density, targetFogDensity, Math.min(1, dt * 4));
    const targetFogColor = inTunnel ? new THREE.Color(0x0d1724) : new THREE.Color(0xcab59c);
    this.fog.color.lerp(targetFogColor, Math.min(1, dt * 4));

    this.hemiLight.intensity = THREE.MathUtils.lerp(this.hemiLight.intensity, inTunnel ? 0.42 : 0.78, dt * 4);
    this.sunLight.intensity = THREE.MathUtils.lerp(this.sunLight.intensity, inTunnel ? 0.18 : 1.95, dt * 4);
    this.scene.environmentIntensity = 0.82 * (1 - this.tunnelMix) + 0.24 * this.tunnelMix;
    this.world.setTunnelMix(this.tunnelMix);
    this.world.sunFlare.material.opacity = 0.42 * (1 - this.tunnelMix * 0.92);

    // Move cyan & orange dynamic neon lights along with car inside tunnel so glossy clearcoat gleams!
    const targetNeon = inTunnel ? 44 : 0;
    this.tunnelGlowLight.intensity = THREE.MathUtils.lerp(this.tunnelGlowLight.intensity, targetNeon, dt * 6);
    this.tunnelWarmLight.intensity = THREE.MathUtils.lerp(this.tunnelWarmLight.intensity, targetNeon * 0.85, dt * 6);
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

  private updateGhost(dt: number): void {
    // Record player ghost samples every 0.12s during active race
    this.ghostRecordTimer += dt;
    if (this.ghostRecordTimer >= 0.12) {
      this.ghostRecordTimer = 0;
      this.currentGhost.push({
        t: Number(this.raceTime.toFixed(2)),
        s: Number(this.player.s.toFixed(2)),
        x: Number(this.player.x.toFixed(2)),
        y: Number(this.player.yawOffset.toFixed(3)),
      });
    }

    // Replay best-lap ghost car if saved
    if (!this.ghostVisual || this.bestGhost.length < 2) return;
    const t = this.raceTime;
    const last = this.bestGhost[this.bestGhost.length - 1];
    if (t > last.t) {
      this.ghostVisual.root.visible = false;
      return;
    }

    let i = 0;
    while (i < this.bestGhost.length - 2 && this.bestGhost[i + 1].t < t) i++;
    const a = this.bestGhost[i];
    const b = this.bestGhost[i + 1];
    const frac = THREE.MathUtils.clamp((t - a.t) / Math.max(0.001, b.t - a.t), 0, 1);
    const gs = THREE.MathUtils.lerp(a.s, b.s, frac);
    const gx = THREE.MathUtils.lerp(a.x, b.x, frac);
    const gy = THREE.MathUtils.lerp(a.y, b.y, frac);

    this.track.getFrameAt(gs, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);
    this.ghostVisual.root.visible = true;
    this.ghostVisual.root.position.copy(this.tmpPos).addScaledVector(this.tmpRight, gx);
    this.tmpBasis.makeBasis(this.tmpRight, this.tmpUp, this.tmpTan.clone().negate());
    this.ghostVisual.root.quaternion.setFromRotationMatrix(this.tmpBasis);
    this.ghostVisual.root.rotateY(gy);
    this.ghostVisual.updateEffects(dt, 72, 0, false, false, this.globalTime);
  }

  private adaptResolution(dt: number): void {
    this.emaDt = this.emaDt * 0.92 + dt * 0.08;
    this.adaptTimer += dt;
    if (this.adaptTimer < 1.2) return;
    this.adaptTimer = 0;

    const maxPr = this.getMaxDprForQuality();
    const fps = 1 / Math.max(0.001, this.emaDt);
    let nextPr = this.currentPixelRatio;
    // Drop resolution ONLY below 40 FPS so phones stay crisp and sharp!
    if (fps < 40 && nextPr > 0.85) {
      nextPr = Math.max(0.85, nextPr - 0.15);
    } else if (fps > 52 && nextPr < maxPr) {
      nextPr = Math.min(maxPr, nextPr + 0.1);
    }
    if (Math.abs(nextPr - this.currentPixelRatio) >= 0.05) {
      this.currentPixelRatio = nextPr;
      this.renderer.setPixelRatio(this.currentPixelRatio);
      this.composer.setPixelRatio(this.currentPixelRatio);
      const fxaaRes = this.fxaaPass?.material?.uniforms?.['resolution'];
      if (fxaaRes) {
        fxaaRes.value.set(
          1 / Math.max(1, window.innerWidth * this.currentPixelRatio),
          1 / Math.max(1, window.innerHeight * this.currentPixelRatio)
        );
      }
    }
    if (this.quality === 'high') {
      this.world.setReflectorVisible(fps > 28);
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
          this.vibrate(25);
        } else if (step <= 0) {
          this.hud.setCountdown('GO!', true);
          this.audio.playCountdownBeep(true);
          this.vibrate([40, 20, 60]);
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
      this.updateGhost(dt);

      for (const r of this.racers) {
        this.placeRacerMesh(r);
        // Dynamic LOD1/LOD2 switching for AI cars based on distance to player
        if (!r.isPlayer) {
          const dist = Math.abs(r.s - this.player.s);
          r.visual.setLod(dist > 85 ? 'lod2' : 'lod1');
        }
        r.visual.updateEffects(dt, r.speedMs, r.steerVisual, r.braking, r.nitroActive, this.globalTime);
      }

      // Checkpoints & zone banner
      if (this.passedCheckpoints < this.track.checkpoints.length) {
        const nextCp = this.track.checkpoints[this.passedCheckpoints];
        if (this.player.s >= nextCp.s) {
          this.passedCheckpoints++;
          this.hud.showCheckpointFlash(nextCp.label);
          this.audio.playCheckpoint();
          this.vibrate(22);
        }
      }

      // Overtake detection!
      const rank = this.getPlayerRank();
      if (rank < this.lastPlayerRank) {
        this.hud.showAlert(`OVERTAKE +${this.lastPlayerRank - rank}`, 'cyan', 1.45);
        this.audio.playOvertake();
        this.vibrate([20, 20, 30]);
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
          this.bestGhost = this.currentGhost.slice();
          try {
            localStorage.setItem(BEST_TIME_KEY, this.raceTime.toFixed(3));
            localStorage.setItem(BEST_GHOST_KEY, JSON.stringify(this.bestGhost));
          } catch {
            // ignore
          }
        }
        this.hud.setBestTime(this.bestTime);
        this.hud.showFinish(rank, this.raceTime, this.bestTime ?? this.raceTime, isNewBest);
        this.hud.setMode('finished');
        this.audio.playFinish();
        this.vibrate([50, 30, 50, 30, 100]);
        this.audio.updateContinuous(false, 0, 0, false, false, false, 0);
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
          this.player.scraping,
          this.driftIntensity
        );
      }
    }

    this.updateParticles(dt);
    this.updateCamera(dt);
    this.updateTunnelAtmosphere(dt);
    this.world.update(this.globalTime, dt, this.camera.position);

    if (this.quality === 'low') {
      // Ultra-crisp fast direct path for Low quality on budget phones
      this.renderer.render(this.scene, this.camera);
    } else {
      // Subtle edge-only motion blur & chroma so center car and road stay razor-sharp
      const speedKmh = this.player.speedMs * 3.6;
      const speedBlur = this.mode === 'racing' && !this.reducedMotion
        ? THREE.MathUtils.clamp((speedKmh - 190) / 155, 0, 1) * 0.018 + (this.player.nitroActive ? 0.016 : 0)
        : 0;
      const chroma = this.mode === 'racing' && !this.reducedMotion
        ? THREE.MathUtils.clamp((speedKmh - 220) / 130, 0, 1) * 0.004 + (this.player.nitroActive ? 0.006 : 0)
        : 0;
      this.gradePass.uniforms.uBlurAmount.value = speedBlur;
      this.gradePass.uniforms.uChroma.value = chroma;
      this.gradePass.uniforms.uTunnelMix.value = this.tunnelMix;
      this.gradePass.uniforms.uTime.value = this.globalTime;
      this.composer.render();
    }

    this.drawSpeedFx(dt);
    if (this.mode === 'racing') {
      this.adaptResolution(rawDt);
    }
  };

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.composer.dispose();
    this.renderer.dispose();
  }
}
