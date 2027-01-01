import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { FXAAPass } from 'three/examples/jsm/postprocessing/FXAAPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SoundEngine, type EngineAudioFrame, type RemoteCarAudioSlot } from './audio';
import { CameraController } from './camera';
import { buildCarFromGltf, buildPlaceholderCar, loadCarAsset, type CarLivery, type CarVisual } from './car';
import {
  createPresetConfig,
  SURFACES,
  type DriveType,
  type HandlingPresetId,
  type SteeringMode,
  type VehicleTuningConfig,
} from './config';
import { ControlsManager } from './controls';
import { GameHud, type Difficulty, type GraphicsQuality, type StandingEntry } from './hud';
import { LobbyUI } from './lobby';
import {
  NETWORK_CONFIG,
  NetworkManager,
  sanitizeRoomCode,
  type RoomSnapshot,
  type SampledRemoteState,
} from './network';
import { AuthScreenUI, AuthService } from './auth';
import { FriendsService, FriendsUI } from './friends';
import { GarageUI } from './garage';
import { ProfileService, ProfileUI, type UserProfile } from './profile';
import { SOCIAL_CONFIG, getCarById, renderAvatarHtml } from './socialConfig';
import { buildGameTextures, type GameTextures } from './textures';
import { RAIL_LIMIT, TUNNEL_END_S, TUNNEL_START_S, Track } from './track';
import { VehicleSim } from './vehicle';
import { buildWorld, type WorldHandles } from './world';

type GameMode = 'menu' | 'lobby' | 'countdown' | 'racing' | 'paused' | 'finished';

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
const TUNING_KEY = 'skyline_rush_tuning_v2';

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
  private config: VehicleTuningConfig;
  private vehicle: VehicleSim;
  private controls: ControlsManager;
  private camCtrl: CameraController;
  private audio: SoundEngine;
  private hud: GameHud;
  private network: NetworkManager;
  private lobby: LobbyUI;

  // Multiplayer runtime state (leaves single-player physics completely untouched)
  private carGltf: GLTF | null = null;
  private maxAniso = 8;
  private isMultiplayer = false;
  private mpRoomSnap: RoomSnapshot | null = null;
  private mpCurrentLap = 1;
  private mpTotalLaps = 1;
  private mpStartAtServerMs = 0;
  private mpCountdownActive = false;
  private mpProgressSendTimer = 0;
  private mpStandingsTimer = 0;
  private mpRemoteVisuals = new Map<string, { visual: CarVisual; tagEl: HTMLElement; colorHex: number; carId: string }>();
  private authService!: AuthService;
  private authUI!: AuthScreenUI;
  private profileService = new ProfileService();
  private profileUI!: ProfileUI;
  private garageUI!: GarageUI;
  private friendsService!: FriendsService;
  private friendsUI!: FriendsUI;
  private selectedCarId: string = SOCIAL_CONFIG.defaultCarId;
  private pendingRoomCode: string | null = null;
  private mpRemoteSample: SampledRemoteState = {
    x: 0,
    y: 0,
    z: 0,
    h: 0,
    speedMs: 0,
    steerRad: 0,
    drifting: false,
    braking: false,
    disconnected: false,
    valid: false,
  };
  private mpAudioSlots: RemoteCarAudioSlot[] = [
    { active: false, distance: 999, speedMs: 0, drifting: false, braking: false },
    { active: false, distance: 999, speedMs: 0, drifting: false, braking: false },
    { active: false, distance: 999, speedMs: 0, drifting: false, braking: false },
  ];
  private tmpProjVec = new THREE.Vector3();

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

  // Graphics Quality, Difficulty, Vibration, Ghost Car
  private quality: GraphicsQuality = 'medium';
  private difficulty: Difficulty = 'medium';
  private vibrationEnabled = true;
  private ghostVisual: CarVisual | null = null;
  private bestGhost: GhostSample[] = [];
  private currentGhost: GhostSample[] = [];
  private ghostRecordTimer = 0;

  // Adaptive resolution state (DPR capped at 2; drops only below 40 FPS)
  private currentPixelRatio = 1.5;
  private emaDt = 1 / 60;
  private adaptTimer = 0;
  private reducedMotion = false;

  // Reusable scratch vectors & audio frame (zero per-frame heap allocations!)
  private tmpPos = new THREE.Vector3();
  private tmpTan = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpUp = new THREE.Vector3();
  private tmpNegTan = new THREE.Vector3();
  private tmpBasis = new THREE.Matrix4();
  private tmpSpawnPos = new THREE.Vector3();
  private tmpSpawnVel = new THREE.Vector3();
  private tmpFogColor = new THREE.Color();
  private tmpRainQuat = new THREE.Quaternion();
  private tmpCarFwd = new THREE.Vector3();
  private tmpCarRight = new THREE.Vector3();
  private audioFrame: EngineAudioFrame = {
    active: false,
    rpm: 1050,
    rpmNorm: 0,
    speedMs: 0,
    throttle: 0,
    boostBar: 0,
    nitroActive: false,
    frontSlipNorm: 0,
    rearSlipNorm: 0,
    frontSurface: 'tarmac',
    rearSurface: 'tarmac',
    scraping: false,
    airborne: false,
  };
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
    this.config = this.loadTuningConfig();
    this.vibrationEnabled = this.config.controls.vibrationEnabled;

    this.vehicle = new VehicleSim(this.track, this.config);
    this.audio = new SoundEngine();
    this.audio.setProfile(this.config.audio.carProfile);
    this.audio.setMasterVolume(this.config.audio.masterVolume);

    this.camCtrl = new CameraController(this.camera, this.config);
    this.controls = new ControlsManager(this.config, {
      onShiftUp: () => this.vehicle.shiftUp(),
      onShiftDown: () => this.vehicle.shiftDown(),
      onToggleCamera: () => this.cycleCamera(),
      onToggleSound: () => this.toggleSound(),
      onToggleDebug: () => this.toggleDebug(),
      onPause: () => this.togglePause(),
      onFirstGesture: () => this.audio.unlock(),
    });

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

    this.hud = new GameHud(
      uiRoot,
      this.track.checkpoints,
      this.track.finishS,
      this.controls,
      this.config,
      {
        onStartRace: () => this.openPreRaceGarage(),
        onOpenMultiplayer: () => this.openMultiplayer(),
        onOpenProfile: () => this.openProfilePage(),
        onOpenGarage: () => this.openGarage('menu'),
        onOpenFriends: () => this.openFriendsPage(),
        onRematch: () => void this.network.triggerRematch(),
        onLeaveMultiplayer: () => void this.leaveMultiplayerToMenu(),
        onToggleCamera: () => this.cycleCamera(),
        onToggleSound: () => this.toggleSound(),
        onToggleVibration: () => this.toggleVibration(),
        onToggleDebug: () => this.toggleDebug(),
        onSetQuality: (q) => this.applyQuality(q),
        onSetDifficulty: (d) => this.setDifficulty(d),
        onSetPreset: (p) => this.applyPreset(p),
        onSetDriveType: (dt) => this.setDriveType(dt),
        onSetSteeringMode: (m) => this.setSteeringMode(m),
        onCalibrateTilt: () => this.controls.calibrateTilt(),
        onConfigChange: () => this.applyConfigChanges(),
        onShiftUp: () => this.vehicle.shiftUp(),
        onShiftDown: () => this.vehicle.shiftDown(),
        onPause: () => this.togglePause(),
        onResume: () => this.resumeRace(),
        onRestart: () => (this.isMultiplayer ? void this.leaveMultiplayerToMenu() : this.startCountdown()),
        onQuitToMenu: () => (this.isMultiplayer ? void this.leaveMultiplayerToMenu() : this.returnToMenu()),
        onFirstGesture: () => this.audio.unlock(),
      }
    );
    this.hud.setBestTime(this.bestTime);
    this.hud.setSoundMuted(this.audio.muted);
    this.hud.setVibrationEnabled(this.vibrationEnabled);
    this.hud.setQuality(this.quality);
    this.hud.setDifficulty(this.difficulty);
    this.hud.setCameraLabel(this.camCtrl.getLabel());

    // Multiplayer network + decoupled lobby UI
    this.network = new NetworkManager({
      onRoomUpdate: (snap) => this.handleRoomUpdate(snap),
      onConnectionChange: (conn) => {
        this.lobby.setConnected(conn);
        if (this.isMultiplayer) this.hud.setReconnecting(!conn);
      },
      onRematch: () => this.handleRematchReturnToLobby(),
      onRoomClosed: () => {
        this.clearRemoteVisuals();
        this.isMultiplayer = false;
        this.mpRoomSnap = null;
        this.lobby.showScreen('home');
        this.hud.showAlert('ROOM CLOSED', 'orange', 1.6);
      },
      onRoomError: (msg) => {
        this.lobby.showRoomError(msg);
        this.hud.showAlert('NETWORK ERROR', 'orange', 1.8);
      },
      onRoomPresence: (roomCode, roomStatus) => {
        this.friendsService?.setActiveRoom(roomCode, roomStatus);
      },
    });

    this.lobby = new LobbyUI(uiRoot, this.network.isConfigured, {
      onBackToMenu: () => this.returnToMenu(),
      onCreateRoom: async (maxPlayers, trackId, name, color) => {
        const avatarId = this.profileService.current?.avatarId ?? SOCIAL_CONFIG.defaultAvatarId;
        const effectiveName = this.profileService.current?.name || name;
        const snap = await this.network.createRoom(
          maxPlayers,
          trackId,
          effectiveName,
          color,
          avatarId,
          this.selectedCarId
        );
        this.isMultiplayer = true;
        this.mpRoomSnap = snap;
        this.lobby.renderRoom(snap);
        this.lobby.showScreen('room');
      },
      onJoinRoom: async (code, name, color) => {
        const avatarId = this.profileService.current?.avatarId ?? SOCIAL_CONFIG.defaultAvatarId;
        const effectiveName = this.profileService.current?.name || name;
        const snap = await this.network.joinRoom(code, effectiveName, color, avatarId, this.selectedCarId);
        this.isMultiplayer = true;
        this.mpRoomSnap = snap;
        this.lobby.renderRoom(snap);
        this.lobby.showScreen('room');
      },
      onToggleReady: async (ready) => {
        await this.network.setReady(ready);
      },
      onStartRace: async () => {
        await this.network.startRace();
      },
      onLeaveRoom: async () => {
        await this.leaveMultiplayerToMenu();
      },
      onOpenGarage: () => this.openGarage('lobby'),
      onOpenInviteFriends: () => this.friendsUI.showInviteModal(),
    });

    // Social UI modules: Profile, Garage, Friends, and Google Auth
    this.profileUI = new ProfileUI(uiRoot, {
      onCompleteSetup: async (name, avatarId, bannerId) => {
        const user = this.authService.currentUser;
        if (!user) throw new Error('Not signed in.');
        const profile = await this.profileService.createProfile(user.uid, name, avatarId, bannerId);
        this.onProfileReady(profile);
      },
      onSaveProfile: async (name, avatarId, bannerId) => {
        const updated = await this.profileService.updateProfile(name, avatarId, bannerId);
        this.friendsService.updateLocalProfileRef(updated);
        this.hud.setMenuProfile(updated.name, updated.avatarId);
        this.lobby.setDefaultPlayerName(updated.name);
        if (this.mpRoomSnap) {
          void this.network.updateLocalPlayerMeta({ name: updated.name, avatarId: updated.avatarId });
        }
        this.profileUI.showProfile(updated);
      },
      onSignOut: async () => {
        await this.handleSignOut();
      },
      onClose: () => this.returnToMenu(),
    });

    this.garageUI = new GarageUI(uiRoot, {
      onSelectCar: (carId) => {
        this.selectedCarId = getCarById(carId).id;
        void this.profileService.setSelectedCar(this.selectedCarId);
        if (this.mpRoomSnap) {
          void this.network.updateLocalPlayerMeta({ carId: this.selectedCarId });
        }
      },
      onConfirmRace: (carId) => {
        this.selectedCarId = getCarById(carId).id;
        void this.profileService.setSelectedCar(this.selectedCarId);
        this.startCountdown();
      },
      onClose: (context) => {
        if (context === 'lobby') {
          this.mode = 'lobby';
          this.hud.setMode('lobby');
          this.lobby.showScreen('room');
        } else {
          this.returnToMenu();
        }
      },
    });

    this.friendsService = new FriendsService({
      onStateChange: (state) => {
        this.hud.setFriendsBadge(state.pendingRequests.length);
        this.friendsUI.render(state);
      },
      onJoinInvite: async (code) => {
        await this.joinRoomByCodeFromSocial(code);
      },
      onJoinFriendRoom: async (code) => {
        await this.joinRoomByCodeFromSocial(code);
      },
      onError: (msg) => {
        console.warn('[Friends]', msg);
      },
    });

    this.friendsUI = new FriendsUI(uiRoot, {
      onSendRequest: (q) => this.friendsService.sendFriendRequest(q),
      onAcceptRequest: (uid) => this.friendsService.acceptRequest(uid),
      onDeclineRequest: (uid) => this.friendsService.declineRequest(uid),
      onRemoveFriend: (uid) => this.friendsService.removeFriend(uid),
      onJoinFriendRoom: async (code) => {
        this.friendsUI.hide();
        await this.joinRoomByCodeFromSocial(code);
      },
      onInviteFriend: async (friendUid) => {
        if (!this.mpRoomSnap) throw new Error('Create or join a room first.');
        await this.friendsService.sendRaceInvite(friendUid, this.mpRoomSnap.code, this.mpRoomSnap.meta.trackId);
      },
      onAcceptInvite: async (invite) => {
        await this.friendsService.respondInvite(invite.id, 'joined');
        this.friendsUI.hide();
        await this.joinRoomByCodeFromSocial(invite.roomCode);
      },
      onDeclineInvite: async (invite) => {
        await this.friendsService.respondInvite(invite.id, 'declined');
      },
      onClose: () => this.returnToMenu(),
    });

    this.authUI = new AuthScreenUI(uiRoot, async (preferRedirect) => {
      await this.authService.signInWithGoogle(preferRedirect);
    });
    this.authUI.setChecking(true);

    this.authService = new AuthService({
      onSignedIn: (user) => {
        void this.handleUserSignedIn(user.uid, user.displayName ?? '');
      },
      onSignedOut: () => {
        this.friendsService.stop();
        this.profileUI.hideAll();
        this.garageUI.hide();
        this.friendsUI.hide();
        this.lobby.showScreen('hidden');
        this.mode = 'lobby';
        this.hud.setMode('lobby');
        this.authUI.setChecking(false);
        this.authUI.show();
      },
      onError: (msg) => {
        this.authUI.setChecking(false);
        this.authUI.setError(msg);
      },
    });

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

    this.maxAniso = Math.min(16, this.renderer.capabilities.getMaxAnisotropy());
    loadCarAsset()
      .then((gltf) => {
        this.carGltf = gltf;
        for (const r of this.racers) {
          const wasVisible = r.visual.root.visible;
          this.scene.remove(r.visual.root);
          r.visual = buildCarFromGltf(gltf, r.livery, this.textures, this.maxAniso);
          r.visual.root.visible = wasVisible;
          this.scene.add(r.visual.root);
          this.placeRacerMesh(r);
        }
        // Best-lap cyan translucent Ghost car (LOD2)
        this.ghostVisual = buildCarFromGltf(
          gltf,
          { bodyHex: 0x24f0ff, isGhost: true, lod: 'lod2' },
          this.textures,
          this.maxAniso
        );
        this.ghostVisual.root.visible = false;
        this.scene.add(this.ghostVisual.root);
      })
      .catch((err) => {
        console.warn('Failed to load Orange Track Special GLB:', err);
      });

    window.addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.mode === 'racing' && !this.isMultiplayer) {
        this.togglePause();
      }
    });

    // Save any ?room=ABCDE deep-link until after sign-in and profile setup complete
    const roomParam = new URLSearchParams(window.location.search).get('room');
    if (roomParam) {
      const clean = sanitizeRoomCode(roomParam);
      if (clean.length === NETWORK_CONFIG.roomCodeLength) {
        this.pendingRoomCode = clean;
      }
    }

    // Hide main menu under the Google Sign-In screen until auth resolves
    this.mode = 'lobby';
    this.hud.setMode('lobby');
    void this.authService.init();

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

  private loadTuningConfig(): VehicleTuningConfig {
    const base = createPresetConfig('forza');
    try {
      const raw = localStorage.getItem(TUNING_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Partial<{
          preset: HandlingPresetId;
          driveType: DriveType;
          steeringMode: SteeringMode;
          sensitivity: number;
          deadZone: number;
          frontGripScale: number;
          rearGripScale: number;
          peakSlipDeg: number;
          steeringAssist: boolean;
          stabilityAssist: boolean;
          tractionControl: boolean;
          autoGearbox: boolean;
          autoAccel: boolean;
          motionBlur: boolean;
          vibrationEnabled: boolean;
          masterVolume: number;
          fovChaseRest: number;
          fovFarRest: number;
          fovHood: number;
          fovBumper: number;
        }>;
        if (saved.preset === 'arcade' || saved.preset === 'forza' || saved.preset === 'simulation') {
          Object.assign(base, createPresetConfig(saved.preset));
        }
        if (saved.driveType === 'RWD' || saved.driveType === 'FWD' || saved.driveType === 'AWD') {
          base.drivetrain.driveType = saved.driveType;
          base.drivetrain.awdFrontSplit = saved.driveType === 'AWD' ? 0.26 : saved.driveType === 'FWD' ? 1.0 : 0.0;
        }
        if (saved.steeringMode === 'buttons' || saved.steeringMode === 'slider' || saved.steeringMode === 'tilt') {
          base.controls.steeringMode = saved.steeringMode;
        }
        if (typeof saved.sensitivity === 'number') base.controls.sensitivity = saved.sensitivity;
        if (typeof saved.deadZone === 'number') base.controls.deadZone = saved.deadZone;
        if (typeof saved.frontGripScale === 'number') base.tyre.frontGripScale = saved.frontGripScale;
        if (typeof saved.rearGripScale === 'number') base.tyre.rearGripScale = saved.rearGripScale;
        if (typeof saved.peakSlipDeg === 'number') base.tyre.peakSlipDeg = saved.peakSlipDeg;
        if (typeof saved.steeringAssist === 'boolean') base.assists.steeringAssist = saved.steeringAssist;
        if (typeof saved.stabilityAssist === 'boolean') base.assists.stabilityAssist = saved.stabilityAssist;
        if (typeof saved.tractionControl === 'boolean') base.assists.tractionControl = saved.tractionControl;
        if (typeof saved.autoGearbox === 'boolean') base.assists.autoGearbox = saved.autoGearbox;
        if (typeof saved.autoAccel === 'boolean') base.assists.autoAccel = saved.autoAccel;
        if (typeof saved.motionBlur === 'boolean') base.camera.motionBlur = saved.motionBlur;
        if (typeof saved.vibrationEnabled === 'boolean') base.controls.vibrationEnabled = saved.vibrationEnabled;
        if (typeof saved.masterVolume === 'number') base.audio.masterVolume = saved.masterVolume;
        if (typeof saved.fovChaseRest === 'number') {
          base.camera.fovChaseRest = saved.fovChaseRest;
          base.camera.fovChaseTop = saved.fovChaseRest + 20;
        }
        if (typeof saved.fovFarRest === 'number') {
          base.camera.fovFarRest = saved.fovFarRest;
          base.camera.fovFarTop = saved.fovFarRest + 18;
        }
        if (typeof saved.fovHood === 'number') base.camera.fovHood = saved.fovHood;
        if (typeof saved.fovBumper === 'number') base.camera.fovBumper = saved.fovBumper;
      }
    } catch {
      // ignore storage errors
    }
    return base;
  }

  private saveTuningConfig(): void {
    try {
      localStorage.setItem(
        TUNING_KEY,
        JSON.stringify({
          preset: this.config.preset,
          driveType: this.config.drivetrain.driveType,
          steeringMode: this.config.controls.steeringMode,
          sensitivity: this.config.controls.sensitivity,
          deadZone: this.config.controls.deadZone,
          frontGripScale: this.config.tyre.frontGripScale,
          rearGripScale: this.config.tyre.rearGripScale,
          peakSlipDeg: this.config.tyre.peakSlipDeg,
          steeringAssist: this.config.assists.steeringAssist,
          stabilityAssist: this.config.assists.stabilityAssist,
          tractionControl: this.config.assists.tractionControl,
          autoGearbox: this.config.assists.autoGearbox,
          autoAccel: this.config.assists.autoAccel,
          motionBlur: this.config.camera.motionBlur,
          vibrationEnabled: this.config.controls.vibrationEnabled,
          masterVolume: this.config.audio.masterVolume,
          fovChaseRest: this.config.camera.fovChaseRest,
          fovFarRest: this.config.camera.fovFarRest,
          fovHood: this.config.camera.fovHood,
          fovBumper: this.config.camera.fovBumper,
        })
      );
    } catch {
      // ignore storage errors
    }
  }

  private applyPreset(preset: HandlingPresetId): void {
    const prevMode = this.config.controls.steeringMode;
    const prevView = this.config.camera.view;
    const prevVol = this.config.audio.masterVolume;
    const prevVib = this.config.controls.vibrationEnabled;
    const prevBlur = this.config.camera.motionBlur;
    this.config = createPresetConfig(preset);
    this.config.controls.steeringMode = prevMode;
    this.config.camera.view = prevView;
    this.config.audio.masterVolume = prevVol;
    this.config.controls.vibrationEnabled = prevVib;
    this.config.camera.motionBlur = prevBlur;
    this.vehicle.setConfig(this.config);
    this.controls.setConfig(this.config);
    this.camCtrl.setConfig(this.config);
    this.hud.setConfig(this.config);
    this.saveTuningConfig();
    this.hud.showAlert(`${preset.toUpperCase()} PRESET`, 'cyan', 1.1);
  }

  private setDriveType(driveType: DriveType): void {
    this.config.drivetrain.driveType = driveType;
    this.config.drivetrain.awdFrontSplit = driveType === 'AWD' ? 0.26 : driveType === 'FWD' ? 1.0 : 0.0;
    this.hud.syncFromConfig();
    this.saveTuningConfig();
  }

  private setSteeringMode(mode: SteeringMode): void {
    this.controls.setSteeringMode(mode);
    this.hud.syncFromConfig();
    this.saveTuningConfig();
  }

  private applyConfigChanges(): void {
    this.vibrationEnabled = this.config.controls.vibrationEnabled;
    this.audio.setMasterVolume(this.config.audio.masterVolume);
    this.hud.setVibrationEnabled(this.vibrationEnabled);
    this.saveTuningConfig();
  }

  private toggleDebug(): void {
    this.hud.setDebugVisible(!this.hud.isDebugVisible);
  }

  private toggleVibration(): void {
    this.vibrationEnabled = !this.vibrationEnabled;
    this.config.controls.vibrationEnabled = this.vibrationEnabled;
    try {
      localStorage.setItem(VIBRATION_KEY, this.vibrationEnabled ? '1' : '0');
    } catch {
      // ignore
    }
    this.saveTuningConfig();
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
        else if (tint === 3) this.pColor.setHex(0x98ad72);
        else this.pColor.setHex(0xe8eef5);
        this.smokeInst.setColorAt(i, this.pColor);
        if (this.smokeInst.instanceColor) this.smokeInst.instanceColor.needsUpdate = true;
        return;
      }
    }
  }

  private spawnSkidDecal(s: number, lateralX: number, yawOffset: number): void {
    const f = this.track.getFrameAt(s, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);
    this.pDummy.position
      .copy(f.pos)
      .addScaledVector(f.right, lateralX)
      .addScaledVector(f.up, 0.026);
    this.tmpNegTan.copy(f.tangent).negate();
    this.tmpBasis.makeBasis(f.right, f.up, this.tmpNegTan);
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
      if (r.isPlayer) {
        this.vehicle.reset(slot.s, slot.x);
      }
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
    this.currentGhost = [];
    this.ghostRecordTimer = 0;
    if (this.ghostVisual) this.ghostVisual.root.visible = false;

    this.camCtrl.snapBehind(this.track, this.vehicle.render);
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
    this.camera.updateProjectionMatrix();

    const fxRatio = Math.min(window.devicePixelRatio || 1, 2.0);
    this.fxCanvas.width = Math.floor(w * fxRatio);
    this.fxCanvas.height = Math.floor(h * fxRatio);
  }

  private async handleUserSignedIn(uid: string, displayName: string): Promise<void> {
    this.authUI.setChecking(true);
    this.authUI.setStatus('Loading your profile…');
    try {
      const profile = await this.profileService.loadProfile(uid);
      if (!profile) {
        this.authUI.hide();
        this.profileUI.showSetup(displayName);
        return;
      }
      this.onProfileReady(profile);
    } catch (err) {
      this.authUI.setChecking(false);
      this.authUI.setError(err instanceof Error ? err.message : 'Could not load profile.');
      this.authUI.show();
    }
  }

  private onProfileReady(profile: UserProfile): void {
    this.authUI.hide();
    this.profileUI.hideAll();
    this.selectedCarId = getCarById(profile.selectedCarId).id;
    this.hud.setMenuProfile(profile.name, profile.avatarId);
    this.lobby.setDefaultPlayerName(profile.name);
    this.friendsUI.setMyFriendCode(profile.friendCode);
    this.friendsService.start(profile);

    if (profile.stats.bestLapSec > 10 && (this.bestTime === null || profile.stats.bestLapSec < this.bestTime)) {
      this.bestTime = profile.stats.bestLapSec;
      this.hud.setBestTime(this.bestTime);
    }

    if (this.pendingRoomCode) {
      const code = this.pendingRoomCode;
      this.pendingRoomCode = null;
      this.openMultiplayer();
      this.lobby.prefillRoomCodeAndOpen(code);
      return;
    }

    this.returnToMenu();
  }

  private openProfilePage(): void {
    if (!this.profileService.current) return;
    this.audio.unlock();
    this.silenceAudio();
    this.mode = 'lobby';
    this.hud.setMode('lobby');
    this.lobby.showScreen('hidden');
    this.garageUI.hide();
    this.friendsUI.hide();
    this.profileUI.showProfile(this.profileService.current);
  }

  private openPreRaceGarage(): void {
    this.audio.unlock();
    this.openGarage('pre_single');
  }

  private openGarage(context: 'menu' | 'pre_single' | 'lobby'): void {
    this.audio.unlock();
    this.silenceAudio();
    this.mode = 'lobby';
    this.hud.setMode('lobby');
    if (context !== 'lobby') {
      this.lobby.showScreen('hidden');
    } else {
      this.lobby.showScreen('hidden');
    }
    this.profileUI.hideAll();
    this.friendsUI.hide();
    this.garageUI.show(context, this.selectedCarId);
  }

  private openFriendsPage(): void {
    this.audio.unlock();
    this.silenceAudio();
    this.mode = 'lobby';
    this.hud.setMode('lobby');
    this.lobby.showScreen('hidden');
    this.profileUI.hideAll();
    this.garageUI.hide();
    this.friendsUI.show();
  }

  private async joinRoomByCodeFromSocial(code: string): Promise<void> {
    this.audio.unlock();
    this.silenceAudio();
    this.profileUI.hideAll();
    this.garageUI.hide();
    this.friendsUI.hide();
    const profile = this.profileService.current;
    const playerName = profile?.name || 'Racer';
    const avatarId = profile?.avatarId ?? SOCIAL_CONFIG.defaultAvatarId;
    const carColor = getCarById(this.selectedCarId).defaultBodyCss;
    this.mode = 'lobby';
    this.hud.setMode('lobby');
    try {
      const snap = await this.network.joinRoom(code, playerName, carColor, avatarId, this.selectedCarId);
      this.isMultiplayer = true;
      this.mpRoomSnap = snap;
      this.lobby.renderRoom(snap);
      this.lobby.showScreen('room');
    } catch (err) {
      this.openMultiplayer();
      this.lobby.prefillRoomCodeAndOpen(code);
      throw err;
    }
  }

  private async handleSignOut(): Promise<void> {
    await this.friendsService.goOffline();
    this.friendsService.stop();
    if (this.mpRoomSnap) {
      await this.network.leaveRoom();
      this.clearRemoteVisuals();
      this.isMultiplayer = false;
      this.mpRoomSnap = null;
    }
    this.profileService.current = null;
    await this.authService.signOut();
  }

  private openMultiplayer(): void {
    this.audio.unlock();
    this.isMultiplayer = false;
    this.silenceAudio();
    this.mode = 'lobby';
    this.hud.setMode('lobby');
    this.hud.setMultiplayerHudVisible(false);
    this.lobby.showScreen('home');
  }

  private async leaveMultiplayerToMenu(): Promise<void> {
    await this.network.leaveRoom();
    this.clearRemoteVisuals();
    this.isMultiplayer = false;
    this.mpRoomSnap = null;
    this.mpCountdownActive = false;
    this.lobby.showScreen('hidden');
    this.hud.setMultiplayerHudVisible(false);
    this.hud.hideMultiplayerFinish();
    this.returnToMenu();
  }

  private handleRoomUpdate(snap: RoomSnapshot): void {
    this.mpRoomSnap = snap;
    if (this.mode === 'lobby') {
      this.lobby.renderRoom(snap);
    }

    if (snap.meta.status === 'countdown' && !this.mpCountdownActive && (this.mode === 'lobby' || this.mode === 'finished')) {
      this.startMultiplayerCountdown(snap);
    } else if (this.isMultiplayer && (this.mode === 'countdown' || this.mode === 'racing' || this.mode === 'finished')) {
      this.syncRemoteVisuals(snap);
      if (this.mode === 'finished') {
        const standings = this.computeMultiplayerStandings();
        this.hud.showMultiplayerFinish(standings, snap.isHost);
      }
    }
  }

  private startMultiplayerCountdown(snap: RoomSnapshot): void {
    this.audio.unlock();
    this.isMultiplayer = true;
    this.mpCountdownActive = true;
    this.mpTotalLaps = Math.max(1, snap.meta.totalLaps);
    this.mpCurrentLap = 1;
    this.mpStartAtServerMs = snap.meta.startAt;
    this.mpProgressSendTimer = 0;
    this.mpStandingsTimer = 0;

    // Position local car on assigned grid slot (0..3) and hide AI/ghost racers
    const me = snap.players.find((p) => p.uid === snap.localUid);
    const slot = me?.slot ?? 0;
    const gridCoords = [
      { s: 36, x: -3.5 },
      { s: 25, x: 3.4 },
      { s: 14, x: 0.0 },
      { s: 6, x: -3.6 },
    ];
    const mySlot = gridCoords[slot % gridCoords.length];

    this.resetGridPositions();
    this.player.s = mySlot.s;
    this.player.x = mySlot.x;
    this.vehicle.reset(mySlot.s, mySlot.x);
    this.placeRacerMesh(this.player);
    this.camCtrl.snapBehind(this.track, this.vehicle.render);

    // Hide single-player AI & ghost cars
    for (const r of this.racers) {
      if (!r.isPlayer) r.visual.root.visible = false;
    }
    if (this.ghostVisual) this.ghostVisual.root.visible = false;

    this.syncRemoteVisuals(snap);
    this.lobby.showScreen('hidden');
    this.hud.hideMultiplayerFinish();
    this.hud.setMultiplayerHudVisible(true, snap.players.length, 1, this.mpTotalLaps);
    this.hud.setReconnecting(!snap.connected);
    this.mode = 'countdown';
    this.lastCountdownStep = -1;
    this.hud.setMode('countdown');
  }

  private handleRematchReturnToLobby(): void {
    if (!this.isMultiplayer) return;
    this.mpCountdownActive = false;
    this.clearRemoteVisuals();
    this.silenceAudio();
    this.hud.hideMultiplayerFinish();
    this.hud.setMultiplayerHudVisible(false);
    this.mode = 'lobby';
    this.hud.setMode('lobby');
    if (this.mpRoomSnap) this.lobby.renderRoom(this.mpRoomSnap);
    this.lobby.showScreen('room');
  }

  private syncRemoteVisuals(snap: RoomSnapshot): void {
    const alive = new Set<string>();
    for (const p of snap.players) {
      if (p.uid === snap.localUid) continue;
      alive.add(p.uid);
      const carDef = getCarById(p.carId);
      const existing = this.mpRemoteVisuals.get(p.uid);
      if (existing && existing.carId !== carDef.id) {
        this.scene.remove(existing.visual.root);
        existing.tagEl.remove();
        this.mpRemoteVisuals.delete(p.uid);
      }
      if (!this.mpRemoteVisuals.has(p.uid)) {
        const livery: CarLivery = { bodyHex: p.colorHex || carDef.defaultBodyHex, accentHex: p.colorHex || carDef.accentHex, lod: 'lod1' };
        const visual = this.carGltf
          ? buildCarFromGltf(this.carGltf, livery, this.textures, this.maxAniso)
          : buildPlaceholderCar(livery, this.textures);
        this.scene.add(visual.root);

        const tagEl = document.createElement('div');
        tagEl.className = 'mp-car-tag sr-car-tag';
        tagEl.innerHTML = `${renderAvatarHtml(p.avatarId, 18)}<span></span>`;
        tagEl.querySelector('span')!.textContent = p.name;
        tagEl.style.borderBottomColor = p.color;
        tagEl.style.borderBottomWidth = '2px';
        this.hud.mpNameTagsLayer.appendChild(tagEl);

        this.mpRemoteVisuals.set(p.uid, { visual, tagEl, colorHex: p.colorHex, carId: carDef.id });
      }
    }

    for (const [uid, entry] of Array.from(this.mpRemoteVisuals.entries())) {
      if (!alive.has(uid)) {
        this.scene.remove(entry.visual.root);
        entry.tagEl.remove();
        this.mpRemoteVisuals.delete(uid);
      }
    }
  }

  private clearRemoteVisuals(): void {
    for (const entry of this.mpRemoteVisuals.values()) {
      this.scene.remove(entry.visual.root);
      entry.tagEl.remove();
    }
    this.mpRemoteVisuals.clear();
    this.audio.silenceRemoteCars();
  }

  private updateRemoteCarsAndAudio(dt: number): void {
    const snap = this.mpRoomSnap;
    if (!snap) return;
    const pPos = this.player.visual.root.position;
    const halfW = window.innerWidth * 0.5;
    const halfH = window.innerHeight * 0.5;

    let audioIdx = 0;
    for (const slot of this.mpAudioSlots) {
      slot.active = false;
      slot.distance = 999;
    }

    for (const p of snap.players) {
      if (p.uid === snap.localUid) continue;
      const entry = this.mpRemoteVisuals.get(p.uid);
      if (!entry) continue;

      const rs = this.network.sampleRemoteCar(p.uid, this.mpRemoteSample);
      if (!rs.valid) {
        entry.visual.root.visible = false;
        entry.tagEl.style.display = 'none';
        continue;
      }

      entry.visual.root.visible = true;
      entry.visual.root.position.set(rs.x, rs.y, rs.z);
      entry.visual.root.rotation.set(0, rs.h, 0);

      const dist = pPos.distanceTo(entry.visual.root.position);
      entry.visual.setLod(dist > 85 ? 'lod2' : 'lod1');
      entry.visual.updateEffects(
        dt,
        rs.speedMs,
        THREE.MathUtils.clamp(rs.steerRad / 0.3, -1.2, 1.2),
        rs.braking,
        false,
        this.globalTime
      );

      // Update projected floating player name tag (zero allocations)
      this.tmpProjVec.set(rs.x, rs.y + 2.15, rs.z).project(this.camera);
      if (this.tmpProjVec.z < 1 && this.tmpProjVec.z > -1 && dist < 130) {
        const sx = (this.tmpProjVec.x * halfW) + halfW;
        const sy = (-this.tmpProjVec.y * halfH) + halfH;
        entry.tagEl.style.display = 'block';
        entry.tagEl.style.transform = `translate(-50%, -100%) translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
        entry.tagEl.classList.toggle('is-dc', rs.disconnected);
        entry.tagEl.textContent = rs.disconnected ? `${p.name} (DC)` : p.name;
      } else {
        entry.tagEl.style.display = 'none';
      }

      if (audioIdx < this.mpAudioSlots.length) {
        const a = this.mpAudioSlots[audioIdx++];
        a.active = !rs.disconnected && this.mode === 'racing';
        a.distance = dist;
        a.speedMs = rs.speedMs;
        a.drifting = rs.drifting;
        a.braking = rs.braking;
      }
    }

    this.audio.updateRemoteCars(this.mpAudioSlots, NETWORK_CONFIG.maxRemoteAudioDistance);
  }

  private computeMultiplayerStandings(): StandingEntry[] {
    const snap = this.mpRoomSnap;
    if (!snap) return [];

    const entries: (StandingEntry & { sortScore: number })[] = snap.players.map((p) => {
      const isLocal = p.uid === snap.localUid;
      const lap = isLocal ? this.mpCurrentLap : p.progress.lap;
      const sVal = isLocal ? this.player.s : p.progress.s;
      const finished = isLocal ? this.player.finished : p.progress.finished;
      const finishTimeMs = isLocal ? this.player.finishTime * 1000 : p.progress.finishTimeMs;
      const sortScore = finished
        ? 1_000_000_000 - finishTimeMs
        : (p.disconnected ? -1_000_000 : 0) + (lap - 1) * this.track.finishS + sVal;

      return {
        uid: p.uid,
        name: p.name,
        color: p.color,
        rank: 1,
        lap,
        finished,
        finishTimeMs,
        disconnected: isLocal ? false : p.disconnected,
        isLocal,
        sortScore,
      };
    });

    entries.sort((a, b) => b.sortScore - a.sortScore);
    for (let i = 0; i < entries.length; i++) entries[i].rank = i + 1;
    return entries;
  }

  private startCountdown(): void {
    this.audio.unlock();
    this.isMultiplayer = false;
    this.clearRemoteVisuals();
    this.lobby.showScreen('hidden');
    this.hud.setMultiplayerHudVisible(false);
    for (const r of this.racers) r.visual.root.visible = true;
    this.resetGridPositions();
    this.savedBestTimeBeforeFinish = this.bestTime;
    this.mode = 'countdown';
    this.countdownTimer = 3.2;
    this.lastCountdownStep = -1;
    this.hud.setMode('countdown');
    this.hud.updateTelemetry(0, 3, this.vehicle.render, this.vehicle.wheels, 0, 0, '01 / HARBOUR', 0);
  }

  private returnToMenu(): void {
    this.isMultiplayer = false;
    this.clearRemoteVisuals();
    this.lobby.showScreen('hidden');
    this.hud.setMultiplayerHudVisible(false);
    this.hud.hideMultiplayerFinish();
    for (const r of this.racers) r.visual.root.visible = true;
    this.resetGridPositions();
    this.mode = 'menu';
    this.hud.setMode('menu');
    this.hud.setBestTime(this.bestTime);
    this.silenceAudio();
  }

  private silenceAudio(): void {
    this.audioFrame.active = false;
    this.audio.update(this.audioFrame, 0.016);
    this.audio.silenceRemoteCars();
  }

  private togglePause(): void {
    if (this.mode === 'racing' || this.mode === 'countdown') {
      this.pausedFromMode = this.mode;
      this.mode = 'paused';
      this.hud.setMode('paused');
      this.silenceAudio();
    } else if (this.mode === 'paused') {
      this.hud.closeSettings();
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
    this.camCtrl.cycleView();
    this.hud.setCameraLabel(this.camCtrl.getLabel());
    this.saveTuningConfig();
  }

  private toggleSound(): void {
    this.audio.unlock();
    this.audio.setMuted(!this.audio.muted);
    this.hud.setSoundMuted(this.audio.muted);
  }

  private updatePlayerPhysics(dt: number, nowMs: number): void {
    const r = this.player;
    const ctrlInput = this.controls.sample(dt);
    const snap = this.vehicle.update(dt, ctrlInput);
    const ev = this.vehicle.events;

    // Sync Racer summary fields so AI, ghost, checkpoints, and VFX work seamlessly
    r.s = snap.s;
    r.x = snap.lat;
    r.vx = snap.localVx;
    r.speedMs = snap.speedMs;
    r.yawOffset = snap.yawOffset;
    r.roll = snap.bodyRoll;
    r.steerVisual = THREE.MathUtils.clamp(snap.steerAngleRad / 0.32, -1.35, 1.35);
    r.nitro = snap.nitroCharge;
    r.nitroActive = snap.nitroActive;
    r.braking = snap.brake > 0.12;
    r.drifting = snap.drifting;
    r.scraping = snap.scraping;
    r.gear = snap.gear;
    r.rpmNorm = snap.rpmNorm;

    // Dispatch audio events from the 120 Hz simulation
    if (ev.shiftedUp || ev.shiftedDown) this.audio.playShift();
    if (ev.bovTriggered) this.audio.playBlowOff(snap.boostBar);
    if (ev.backfireTriggered) this.audio.playBackfire();

    if (ev.landed) {
      this.audio.playLanding(ev.landingImpact);
      this.camCtrl.addImpactShake(ev.landingImpact * 0.45);
      // Spawn landing dust burst around rear wheels
      this.tmpCarRight.set(Math.cos(snap.heading), 0, -Math.sin(snap.heading));
      for (const side of [-0.9, 0.9]) {
        this.tmpSpawnPos.set(snap.wx + this.tmpCarRight.x * side, snap.wy + 0.18, snap.wz + this.tmpCarRight.z * side);
        this.tmpSpawnVel.set((Math.random() - 0.5) * 3.5, 1.4 + Math.random() * 1.4, (Math.random() - 0.5) * 3.5);
        this.spawnParticle(this.tmpSpawnPos, this.tmpSpawnVel, false, 1.3 + ev.landingImpact, 0.42, 2);
      }
    }

    if (ev.driftComboTick) {
      this.hud.showAlert(`DRIFT x${this.vehicle.driftCombo}`, 'cyan', 0.95);
    } else if (this.vehicle.driftComboBankedBonus >= 2) {
      this.hud.showAlert(`COMBO x${this.vehicle.driftComboBankedBonus} +N2O`, 'orange', 1.15);
    }

    // Wall impact & scrape sparks (zero allocations)
    if (ev.wallImpact) {
      const intensity = THREE.MathUtils.clamp(ev.wallImpactSpeed / 12, 0.25, 1.0);
      this.audio.playCollision(intensity);
      this.camCtrl.addImpactShake(intensity * 0.55);
      if (this.scrapeCooldown <= 0) {
        this.hud.showAlert('GUARDRAIL SCRAPE', 'cyan', 1.1);
        this.scrapeCooldown = 1.15;
      }
    }
    if (ev.scrapingWall) {
      this.camCtrl.addImpactShake(0.18);
      this.track.getFrameAt(snap.s, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);
      const side = snap.wallSide || 1;
      this.tmpSpawnPos
        .copy(this.tmpPos)
        .addScaledVector(this.tmpRight, side * (RAIL_LIMIT + 0.8))
        .addScaledVector(this.tmpUp, 0.62);
      for (let k = 0; k < 2; k++) {
        this.tmpSpawnVel
          .copy(this.tmpTan)
          .multiplyScalar(-snap.speedMs * 0.25)
          .addScaledVector(this.tmpRight, -side * (2 + Math.random() * 3.8));
        this.tmpSpawnVel.y += 1.4 + Math.random() * 2.2;
        this.spawnParticle(this.tmpSpawnPos, this.tmpSpawnVel, true, 0.45, 0.24 + Math.random() * 0.14);
      }
    }

    // Dispatch haptic rhythm pulses (cooldown-gated inside ControlsManager!)
    this.controls.dispatchHaptics(snap, ev, nowMs);

    // Surface-driven tyre smoke / wet spray / gravel-dirt dust
    this.tmpCarFwd.set(-Math.sin(snap.heading), 0, -Math.cos(snap.heading));
    this.tmpCarRight.set(Math.cos(snap.heading), 0, -Math.sin(snap.heading));
    const rSurf = SURFACES[snap.rearSurface];
    const slipEmit = snap.rearSlipMax > 0.72 || snap.drifting || (snap.rearSurface !== 'tarmac' && snap.speedMs > 18);
    if (slipEmit && snap.speedMs > 10 && !snap.airborne) {
      this.sprayCooldown = Math.max(0, this.sprayCooldown - dt);
      if (this.sprayCooldown <= 0) {
        const tint = rSurf.particleTint;
        const sizeBase = 0.85 + Math.min(1, snap.rearSlipMax) * 0.85;
        for (const side of [-0.92, 0.92]) {
          this.tmpSpawnPos.set(
            snap.wx + this.tmpCarRight.x * side - this.tmpCarFwd.x * 1.45,
            snap.wy + 0.26,
            snap.wz + this.tmpCarRight.z * side - this.tmpCarFwd.z * 1.45
          );
          this.tmpSpawnVel.set(
            -this.tmpCarFwd.x * snap.speedMs * 0.08 + (Math.random() - 0.5) * 1.3,
            0.85 + Math.random() * 0.65,
            -this.tmpCarFwd.z * snap.speedMs * 0.08 + (Math.random() - 0.5) * 1.3
          );
          this.spawnParticle(this.tmpSpawnPos, this.tmpSpawnVel, false, sizeBase * (0.7 + Math.random() * 0.45), 0.36 + Math.random() * 0.2, tint);
        }
        this.sprayCooldown = snap.drifting ? 0.032 : 0.058;
      }
    }

    // Persistent road skid mark decals on high slip / drift / hard brake
    this.skidCooldown = Math.max(0, this.skidCooldown - dt);
    if (!snap.airborne && (snap.drifting || snap.rearSlipMax > 0.92 || (snap.brake > 0.5 && snap.speedMs > 20)) && this.skidCooldown <= 0) {
      if (snap.rearSurface === 'tarmac' || snap.rearSurface === 'wet') {
        this.spawnSkidDecal(snap.s - 1.25, snap.lat - 0.92, snap.yawOffset);
        this.spawnSkidDecal(snap.s - 1.25, snap.lat + 0.92, snap.yawOffset);
        this.skidCooldown = 0.032;
      }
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
      const curveSlow = Math.min(0.14, Math.abs(frame.curvature) * 18);
      const targetSpeed = (82.0 * r.basePace * (1 + rubber)) * (1 - curveSlow);

      r.speedMs = THREE.MathUtils.lerp(r.speedMs, THREE.MathUtils.clamp(targetSpeed, 48, 89), dt * 1.6);
      r.s += r.speedMs * dt;

      const dx = r.targetLane - r.x;
      r.vx = THREE.MathUtils.lerp(r.vx, THREE.MathUtils.clamp(dx * 2.2, -9, 9), dt * 4.5);
      r.x = THREE.MathUtils.clamp(r.x + r.vx * dt, -RAIL_LIMIT + 0.3, RAIL_LIMIT - 0.3);
      r.steerVisual = THREE.MathUtils.clamp(r.vx * 0.08, -1, 1);
      r.yawOffset = -r.vx * 0.015;
      r.roll = r.vx * 0.005;
      r.nitroActive = deltaS > 45;
      r.braking = curveSlow > 0.08;
    }
  }

  private resolveCollisions(): void {
    if (this.isMultiplayer && !NETWORK_CONFIG.enableCollisions) return;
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
            const sign = a.isPlayer ? pushX : -pushX;
            this.track.getFrameAt(this.player.s, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);
            this.vehicle.applyCarCollision(
              this.tmpRight.x * sign * 6200,
              this.tmpRight.z * sign * 6200,
              2.2,
              5.5
            );
            this.camCtrl.addImpactShake(0.36);
            this.tmpSpawnPos.copy(a.visual.root.position).lerp(b.visual.root.position, 0.5);
            this.tmpSpawnPos.y += 0.55;
            for (let k = 0; k < 5; k++) {
              this.tmpSpawnVel.set((Math.random() - 0.5) * 9, 2.5 + Math.random() * 4.5, (Math.random() - 0.5) * 9);
              this.spawnParticle(this.tmpSpawnPos, this.tmpSpawnVel, true, 0.5, 0.28 + Math.random() * 0.16);
            }
            if (this.lastAlertCooldown <= 0) {
              this.hud.showAlert('COLLISION', 'orange', 1.2);
              this.audio.playCollision(0.85);
              this.lastAlertCooldown = 0.72;
            }
          }
        }
      }
    }
  }

  private placeRacerMesh(r: Racer): void {
    this.track.getFrameAt(r.s, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp);
    this.tmpNegTan.copy(this.tmpTan).negate();
    this.tmpBasis.makeBasis(this.tmpRight, this.tmpUp, this.tmpNegTan);
    if (r.isPlayer) {
      const snap = this.vehicle.render;
      r.visual.root.position.set(snap.wx, snap.wy + snap.bodyHeave, snap.wz);
      r.visual.root.quaternion.setFromRotationMatrix(this.tmpBasis);
      r.visual.root.rotateY(snap.yawOffset);
      // Real suspension pitch (dive under braking / squat on launch) & roll outward in corners
      r.visual.bodyTilt.rotation.z = snap.bodyRoll;
      r.visual.bodyTilt.rotation.x = -snap.bodyPitch;
    } else {
      r.visual.root.position.copy(this.tmpPos).addScaledVector(this.tmpRight, r.x);
      r.visual.root.quaternion.setFromRotationMatrix(this.tmpBasis);
      r.visual.root.rotateY(r.yawOffset);
      r.visual.bodyTilt.rotation.z = r.roll;
      r.visual.bodyTilt.rotation.x = r.braking ? 0.022 : r.nitroActive ? -0.018 : 0;
    }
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
      this.tmpRainQuat.setFromUnitVectors(this.pUp, this.pDir);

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
        this.pDummy.quaternion.copy(this.tmpRainQuat);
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
    if (this.mode === 'menu' || this.mode === 'lobby') {
      this.camCtrl.updateMenu(dt, this.menuTime, this.track, this.vehicle.render);
      return;
    }
    this.camCtrl.update(dt, this.track, this.vehicle.render, this.reducedMotion);
  }

  private updateTunnelAtmosphere(dt: number): void {
    const inTunnel = this.player.s >= TUNNEL_START_S - 18 && this.player.s <= TUNNEL_END_S + 18;
    const targetMix = inTunnel ? 1.0 : 0.0;
    this.tunnelMix = THREE.MathUtils.lerp(this.tunnelMix, targetMix, Math.min(1, dt * 4.5));

    const targetFogDensity = inTunnel ? 0.0028 : 0.00072;
    this.fog.density = THREE.MathUtils.lerp(this.fog.density, targetFogDensity, Math.min(1, dt * 4));
    this.tmpFogColor.setHex(inTunnel ? 0x0d1724 : 0xcab59c);
    this.fog.color.lerp(this.tmpFogColor, Math.min(1, dt * 4));

    this.hemiLight.intensity = THREE.MathUtils.lerp(this.hemiLight.intensity, inTunnel ? 0.42 : 0.78, dt * 4);
    this.sunLight.intensity = THREE.MathUtils.lerp(this.sunLight.intensity, inTunnel ? 0.18 : 1.95, dt * 4);
    this.scene.environmentIntensity = 0.82 * (1 - this.tunnelMix) + 0.24 * this.tunnelMix;
    this.world.setTunnelMix(this.tunnelMix);
    this.world.sunFlare.material.opacity = 0.42 * (1 - this.tunnelMix * 0.92);

    // Move cyan & orange dynamic neon lights along with car inside tunnel so glossy clearcoat gleams!
    const targetNeon = inTunnel ? 44 : 0;
    this.tunnelGlowLight.intensity = THREE.MathUtils.lerp(this.tunnelGlowLight.intensity, targetNeon, dt * 6);
    this.tunnelWarmLight.intensity = THREE.MathUtils.lerp(this.tunnelWarmLight.intensity, targetNeon * 0.85, dt * 6);
    const cp = this.player.visual.root.position;
    this.tunnelGlowLight.position.set(cp.x - 4, cp.y + 5.5, cp.z + 2);
    this.tunnelWarmLight.position.set(cp.x + 4, cp.y + 3.2, cp.z - 3);
  }

  private drawSpeedFx(dt: number): void {
    const w = this.fxCanvas.width;
    const h = this.fxCanvas.height;
    const ctx = this.fxCtx;
    ctx.clearRect(0, 0, w, h);

    if (this.mode !== 'racing' || this.reducedMotion || !this.config.camera.motionBlur) return;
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
    this.tmpNegTan.copy(this.tmpTan).negate();
    this.tmpBasis.makeBasis(this.tmpRight, this.tmpUp, this.tmpNegTan);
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

    if (this.mode === 'menu' || this.mode === 'lobby') {
      this.menuTime += dt;
    } else if (this.mode === 'countdown') {
      let step = 0;
      if (this.isMultiplayer) {
        const remainSec = (this.mpStartAtServerMs - this.network.getServerNow()) / 1000;
        step = Math.ceil(remainSec);
        this.updateRemoteCarsAndAudio(dt);
      } else {
        this.countdownTimer -= dt;
        step = Math.ceil(this.countdownTimer);
      }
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
          if (this.isMultiplayer) {
            void this.network.markRacingStatus();
          }
        }
      }
      // Subtle idle rev sound during countdown
      this.audioFrame.active = true;
      this.audioFrame.rpm = this.config.drivetrain.idleRpm + Math.sin(this.globalTime * 14) * 90;
      this.audioFrame.rpmNorm = 0.08 + Math.max(0, Math.sin(this.globalTime * 3.1)) * 0.06;
      this.audioFrame.speedMs = 0;
      this.audioFrame.throttle = 0.25;
      this.audioFrame.boostBar = 0;
      this.audioFrame.nitroActive = false;
      this.audioFrame.frontSlipNorm = 0;
      this.audioFrame.rearSlipNorm = 0;
      this.audioFrame.frontSurface = 'tarmac';
      this.audioFrame.rearSurface = 'tarmac';
      this.audioFrame.scraping = false;
      this.audioFrame.airborne = false;
      this.audio.update(this.audioFrame, dt);

      for (const r of this.racers) {
        r.visual.updateEffects(dt, 0, 0, false, false, this.globalTime);
      }
    } else if (this.mode === 'racing') {
      this.raceTime += dt;
      this.lastAlertCooldown = Math.max(0, this.lastAlertCooldown - dt);
      this.scrapeCooldown = Math.max(0, this.scrapeCooldown - dt);

      this.updatePlayerPhysics(dt, nowMs);

      if (this.isMultiplayer) {
        this.placeRacerMesh(this.player);
        this.player.visual.updateEffects(
          dt,
          this.player.speedMs,
          this.player.steerVisual,
          this.player.braking,
          this.player.nitroActive,
          this.globalTime
        );
        // Send compact local state at ~10 Hz (writes ONLY to players/{uid}/state)
        const snap = this.vehicle.render;
        this.network.sendCarState(
          snap.wx,
          snap.wy + snap.bodyHeave,
          snap.wz,
          snap.heading,
          snap.speedMs,
          snap.steerAngleRad,
          snap.drifting,
          snap.brake > 0.12,
          nowMs
        );
        this.updateRemoteCarsAndAudio(dt);
      } else {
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
      }

      // Checkpoints & zone banner
      if (this.passedCheckpoints < this.track.checkpoints.length) {
        const nextCp = this.track.checkpoints[this.passedCheckpoints];
        if (this.player.s >= nextCp.s) {
          this.passedCheckpoints++;
          this.hud.showCheckpointFlash(nextCp.label);
          this.audio.playCheckpoint();
          this.vibrate(22);
          if (this.isMultiplayer) {
            this.network.sendProgress(this.mpCurrentLap, this.passedCheckpoints, this.player.s, false, 0);
          }
        }
      }

      // Periodic progress sync during multiplayer (~2 Hz keeps Firebase writes very cheap)
      if (this.isMultiplayer) {
        this.mpProgressSendTimer += dt;
        if (this.mpProgressSendTimer >= 0.5) {
          this.mpProgressSendTimer = 0;
          this.network.sendProgress(this.mpCurrentLap, this.passedCheckpoints, this.player.s, false, 0);
        }
      }

      // Compute rank (multiplayer standings OR single-player AI pack)
      let rank = this.getPlayerRank();
      let mpStandings: StandingEntry[] | null = null;
      if (this.isMultiplayer) {
        mpStandings = this.computeMultiplayerStandings();
        const meEntry = mpStandings.find((e) => e.isLocal);
        if (meEntry) rank = meEntry.rank;
      }

      if (rank < this.lastPlayerRank) {
        this.hud.showAlert(`OVERTAKE +${this.lastPlayerRank - rank}`, 'cyan', 1.45);
        this.audio.playOvertake();
        this.vibrate([20, 20, 30]);
        this.vehicle.nitroCharge = Math.min(1, this.vehicle.nitroCharge + 0.14);
      }
      this.lastPlayerRank = rank;

      // Lap / Finish line check!
      const crossedFinish = this.player.s >= this.track.finishS;
      if (this.isMultiplayer && crossedFinish && this.mpCurrentLap < this.mpTotalLaps) {
        this.mpCurrentLap++;
        this.passedCheckpoints = 0;
        const keepLat = this.player.x;
        this.vehicle.reset(14, keepLat);
        this.player.s = 14;
        this.placeRacerMesh(this.player);
        this.camCtrl.snapBehind(this.track, this.vehicle.render);
        this.hud.showAlert(
          this.mpCurrentLap === this.mpTotalLaps ? 'FINAL LAP!' : `LAP ${this.mpCurrentLap}/${this.mpTotalLaps}`,
          'cyan',
          1.45
        );
        this.audio.playCheckpoint();
        this.network.sendProgress(this.mpCurrentLap, 0, this.player.s, false, 0);
      } else if (crossedFinish) {
        this.mode = 'finished';
        this.player.finished = true;
        this.player.finishTime = this.raceTime;
        this.audio.playFinish();
        this.vibrate([50, 30, 50, 30, 100]);
        this.silenceAudio();
        this.hud.setMode('finished');

        if (this.isMultiplayer) {
          this.network.sendProgress(this.mpCurrentLap, this.track.checkpoints.length, this.track.finishS, true, this.raceTime * 1000);
          const finalStandings = this.computeMultiplayerStandings();
          this.hud.showMultiplayerFinish(finalStandings, Boolean(this.mpRoomSnap?.isHost));
          const localStanding = finalStandings.find((s) => s.isLocal);
          void this.profileService.recordRaceResult({
            won: (localStanding?.rank ?? rank) === 1,
            lapSec: this.raceTime / Math.max(1, this.mpTotalLaps),
          });
        } else {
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
          void this.profileService.recordRaceResult({
            won: rank === 1,
            lapSec: this.raceTime,
          });
          this.hud.setBestTime(this.bestTime);
          this.hud.showFinish(rank, this.raceTime, this.bestTime ?? this.raceTime, isNewBest);
        }
      } else {
        const snap = this.vehicle.render;
        const zoneNames: Record<string, string> = {
          HARBOUR: 'HARBOUR',
          TUNNEL: 'NEON TUNNEL',
          SKYWAY: 'SKYWAY BRIDGE',
          BAY: 'BAY COAST',
          SUMMIT: 'MOUNTAIN PASS',
          FINISH: 'FINISH SPRINT',
        };
        const currentZone = this.track.getFrameAt(this.player.s, this.tmpPos, this.tmpTan, this.tmpRight, this.tmpUp).zone;
        this.hud.updateTelemetry(
          dt,
          rank,
          snap,
          this.vehicle.wheels,
          this.track.getProgress(snap.s),
          this.passedCheckpoints,
          zoneNames[currentZone] ?? 'SKYLINE RUSH',
          this.raceTime
        );

        if (this.isMultiplayer && mpStandings) {
          this.mpStandingsTimer += dt;
          if (this.mpStandingsTimer >= 0.2) {
            this.mpStandingsTimer = 0;
            this.hud.updateMultiplayerStandings(mpStandings, this.mpCurrentLap, this.mpTotalLaps);
          }
        }

        // Update 3-layer Web Audio engine with zero allocations
        this.audioFrame.active = true;
        this.audioFrame.rpm = snap.rpm;
        this.audioFrame.rpmNorm = snap.rpmNorm;
        this.audioFrame.speedMs = snap.speedMs;
        this.audioFrame.throttle = snap.throttle;
        this.audioFrame.boostBar = snap.boostBar;
        this.audioFrame.nitroActive = snap.nitroActive;
        this.audioFrame.frontSlipNorm = snap.frontSlipMax;
        this.audioFrame.rearSlipNorm = snap.rearSlipMax;
        this.audioFrame.frontSurface = snap.frontSurface;
        this.audioFrame.rearSurface = snap.rearSurface;
        this.audioFrame.scraping = snap.scraping;
        this.audioFrame.airborne = snap.airborne;
        this.audio.update(this.audioFrame, dt);
      }
    } else if (this.mode === 'finished' && this.isMultiplayer) {
      // Keep rendering remote cars crossing the finish line smoothly!
      this.updateRemoteCarsAndAudio(dt);
    }

    this.updateParticles(dt);
    this.updateCamera(dt);
    this.updateTunnelAtmosphere(dt);
    this.world.update(this.globalTime, dt, this.camera.position);

    if (this.quality === 'low') {
      // Ultra-crisp fast direct path for Low quality on budget phones
      this.renderer.render(this.scene, this.camera);
    } else {
      // Subtle edge-only motion blur & chroma (respects Motion Blur setting!)
      const allowBlur = this.mode === 'racing' && !this.reducedMotion && this.config.camera.motionBlur;
      const speedKmh = this.player.speedMs * 3.6;
      const speedBlur = allowBlur
        ? THREE.MathUtils.clamp((speedKmh - 190) / 155, 0, 1) * 0.018 + (this.player.nitroActive ? 0.016 : 0)
        : 0;
      const chroma = allowBlur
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
    this.network.dispose();
    this.controls.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }
}
