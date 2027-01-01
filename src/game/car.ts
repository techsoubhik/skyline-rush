import * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { GameTextures } from './textures';

export interface CarLivery {
  bodyHex: number;
  stripeHex?: number;
  pinStripeHex?: number;
  accentHex?: number;
  isPlayer?: boolean;
  isGhost?: boolean;
  plate?: boolean;
  lod?: 'lod0' | 'lod1' | 'lod2';
}

export interface CarVisual {
  root: THREE.Group;
  bodyTilt: THREE.Group;
  wheels: THREE.Object3D[];
  frontWheelPivots: THREE.Object3D[];
  steeringWheel: THREE.Object3D | null;
  rearWing: THREE.Object3D | null;
  wingBaseRotX: number;
  tailLightMat: THREE.MeshStandardMaterial;
  brakeStripMat: THREE.MeshStandardMaterial;
  flameGroups: THREE.Group[];
  flameMats: THREE.MeshBasicMaterial[];
  tailGlowMesh: THREE.Mesh;
  tailGlowMat: THREE.MeshBasicMaterial;
  shadowMesh: THREE.Mesh;
  lod1Root: THREE.Object3D | null;
  lod2Root: THREE.Object3D | null;
  activeLod: 'lod0' | 'lod1' | 'lod2';
  setLod: (lod: 'lod1' | 'lod2') => void;
  mixer: THREE.AnimationMixer | null;
  updateEffects: (
    dt: number,
    speedMs: number,
    steer: number,
    braking: boolean,
    nitro: boolean,
    time: number,
    handbrake?: boolean
  ) => void;
}

const MODEL_URL = `${import.meta.env.BASE_URL}models/orange-track-special.glb`;
let sharedGltfPromise: Promise<GLTF> | null = null;

async function fetchCarGltfWithRetry(retries = 3): Promise<GLTF> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  let lastErr: unknown;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await loader.loadAsync(MODEL_URL);
    } catch (err) {
      lastErr = err;
      if (attempt < retries - 1) {
        await new Promise((res) => setTimeout(res, 600 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

const gltfCacheByPath = new Map<string, Promise<GLTF>>();

async function fetchGltfUrlWithRetry(url: string, retries = 3): Promise<GLTF> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  let lastErr: unknown;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await loader.loadAsync(url);
    } catch (err) {
      lastErr = err;
      if (attempt < retries - 1) {
        await new Promise((res) => setTimeout(res, 600 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

export function loadCarAsset(): Promise<GLTF> {
  if (!sharedGltfPromise) {
    sharedGltfPromise = fetchCarGltfWithRetry(3).catch((err) => {
      sharedGltfPromise = null;
      throw err;
    });
  }
  return sharedGltfPromise;
}

export function loadCarAssetByPath(modelPath: string): Promise<GLTF> {
  if (modelPath === 'models/orange-track-special.glb') {
    return loadCarAsset();
  }
  const url = `${import.meta.env.BASE_URL}${modelPath}`;
  let p = gltfCacheByPath.get(url);
  if (!p) {
    p = fetchGltfUrlWithRetry(url, 3).catch((err) => {
      gltfCacheByPath.delete(url);
      throw err;
    });
    gltfCacheByPath.set(url, p);
  }
  return p;
}

// Create layered electric-blue additive nitro flame cones pointing +Z (rear of rotated car)
function createBlueNitroFlame(): { group: THREE.Group; mats: THREE.MeshBasicMaterial[] } {
  const group = new THREE.Group();
  const outerMat = new THREE.MeshBasicMaterial({
    color: 0x0b7cff,
    transparent: true,
    opacity: 0.86,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const midMat = new THREE.MeshBasicMaterial({
    color: 0x24e8ff,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const coreMat = new THREE.MeshBasicMaterial({
    color: 0xe6fbff,
    transparent: true,
    opacity: 1.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const outerCone = new THREE.Mesh(new THREE.ConeGeometry(0.115, 1.35, 12, 1, true), outerMat);
  outerCone.rotation.x = Math.PI / 2;
  outerCone.position.z = 0.66;

  const midCone = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.92, 10, 1, true), midMat);
  midCone.rotation.x = Math.PI / 2;
  midCone.position.z = 0.45;

  const coreCone = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.48, 8, 1, true), coreMat);
  coreCone.rotation.x = Math.PI / 2;
  coreCone.position.z = 0.24;

  group.add(outerCone, midCone, coreCone);
  group.visible = false;
  return { group, mats: [outerMat, midMat, coreMat] };
}

function collectRigNodes(
  branch: THREE.Object3D,
  suffix: string
): {
  wheels: THREE.Object3D[];
  frontHubs: THREE.Object3D[];
  steeringWheel: THREE.Object3D | null;
  rearWing: THREE.Object3D | null;
  nitroNodes: THREE.Object3D[];
  brakeGlow: THREE.Object3D | null;
  headGlow: THREE.Object3D | null;
} {
  const names = {
    flW: `Wheel_FL${suffix}`,
    frW: `Wheel_FR${suffix}`,
    rlW: `Wheel_RL${suffix}`,
    rrW: `Wheel_RR${suffix}`,
    flH: `Hub_FL${suffix}`,
    frH: `Hub_FR${suffix}`,
    sw: `Steering_Wheel${suffix}`,
    rw: `Rear_Wing${suffix}`,
    n1: `Nitro_Flame_1${suffix}`,
    n2: `Nitro_Flame_2${suffix}`,
    bg: `Brake_Glow${suffix}`,
    hg: `Headlight_Glow${suffix}`,
  };
  const wheels: THREE.Object3D[] = [];
  const frontHubs: THREE.Object3D[] = [];
  const nitroNodes: THREE.Object3D[] = [];
  let steeringWheel: THREE.Object3D | null = null;
  let rearWing: THREE.Object3D | null = null;
  let brakeGlow: THREE.Object3D | null = null;
  let headGlow: THREE.Object3D | null = null;

  branch.traverse((obj) => {
    const nm = obj.name;
    if (nm === names.flW || nm === names.frW || nm === names.rlW || nm === names.rrW) {
      wheels.push(obj);
    } else if (nm === names.flH || nm === names.frH) {
      frontHubs.push(obj);
    } else if (nm === names.sw) {
      steeringWheel = obj;
    } else if (nm === names.rw) {
      rearWing = obj;
    } else if (nm === names.n1 || nm === names.n2) {
      nitroNodes.push(obj);
    } else if (nm === names.bg) {
      brakeGlow = obj;
    } else if (nm === names.hg) {
      headGlow = obj;
    }
  });

  return { wheels, frontHubs, steeringWheel, rearWing, nitroNodes, brakeGlow, headGlow };
}

function tuneCarMaterials(
  branch: THREE.Object3D,
  livery: CarLivery,
  maxAniso: number
): {
  brakeMats: THREE.MeshStandardMaterial[];
  bluePlumeMats: THREE.MeshStandardMaterial[];
} {
  const brakeMats: THREE.MeshStandardMaterial[] = [];
  const bluePlumeMats: THREE.MeshStandardMaterial[] = [];
  const matCache = new Map<THREE.Material, THREE.Material>();

  const ghostMat = livery.isGhost
    ? new THREE.MeshBasicMaterial({
        color: 0x24f0ff,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    : null;

  branch.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;

    if (livery.isGhost && ghostMat) {
      obj.material = ghostMat;
      obj.castShadow = false;
      obj.receiveShadow = false;
      return;
    }

    obj.castShadow = livery.lod !== 'lod2';
    obj.receiveShadow = true;

    const srcMat = obj.material;
    const processOne = (m: THREE.Material): THREE.Material => {
      if (matCache.has(m)) return matCache.get(m)!;
      const cloned = m.clone();
      const mn = cloned.name || '';

      if (cloned instanceof THREE.MeshStandardMaterial || cloned instanceof THREE.MeshPhysicalMaterial) {
        if (cloned.map) cloned.map.anisotropy = maxAniso;
        if (cloned.normalMap) cloned.normalMap.anisotropy = maxAniso;
        if (cloned.roughnessMap) cloned.roughnessMap.anisotropy = maxAniso;
        if (cloned.metalnessMap) cloned.metalnessMap.anisotropy = maxAniso;
        if (cloned.emissiveMap) cloned.emissiveMap.anisotropy = maxAniso;

        // Repaint car body shell for AI cars or non-default player colour selection,
        // keeping the original Tangerine metallic flake paint as the default.
        if (mn.includes('Paint_Tangerine')) {
          if (!livery.isPlayer || (livery.bodyHex && livery.bodyHex !== 0xde4b24)) {
            cloned.color.setHex(livery.bodyHex);
          }
          cloned.metalness = livery.isPlayer ? 0.62 : 0.48;
          cloned.roughness = 0.22;
          cloned.envMapIntensity = 1.35;
          if (cloned instanceof THREE.MeshPhysicalMaterial) {
            cloned.clearcoat = 1.0;
            cloned.clearcoatRoughness = 0.04;
          }
        } else if (mn.includes('Glass')) {
          cloned.envMapIntensity = 1.65;
          cloned.roughness = 0.04;
        } else if (mn.includes('Carbon')) {
          cloned.envMapIntensity = 1.05;
        } else if (mn.includes('Tyre') || mn.includes('Sidewall')) {
          cloned.roughness = 0.88;
        } else if (mn.includes('Alloy_Polished') || mn.includes('Chrome')) {
          cloned.metalness = 0.94;
          cloned.roughness = 0.14;
          cloned.envMapIntensity = 1.5;
        }

        // Emissive boosts for selective crisp HDR bloom
        if (mn.includes('LED_Red') || mn.includes('Glow_Stop') || mn.includes('Lens_Red')) {
          cloned.emissive = new THREE.Color(0xff100a);
          cloned.emissiveIntensity = mn.includes('Glow_Stop') ? 2.6 : 2.2;
          brakeMats.push(cloned);
        } else if (mn.includes('Glow_Head') || mn === 'LED') {
          cloned.emissive = new THREE.Color(0xeef6ff);
          cloned.emissiveIntensity = 2.4;
        } else if (mn.includes('Plume_Glass') || mn.includes('Plume_Core')) {
          // Recolor built-in exhaust plume meshes to electric blue nitro!
          cloned.color.setHex(mn.includes('Core') ? 0xd8faff : 0x16a8ff);
          cloned.emissive = new THREE.Color(mn.includes('Core') ? 0x99f2ff : 0x0b7cff);
          cloned.emissiveIntensity = 4.2;
          bluePlumeMats.push(cloned);
        }
      }

      matCache.set(m, cloned);
      return cloned;
    };

    if (Array.isArray(srcMat)) {
      obj.material = srcMat.map(processOne);
    } else if (srcMat) {
      obj.material = processOne(srcMat);
    }
  });

  return { brakeMats, bluePlumeMats };
}

/**
 * Instantiate player, AI (LOD1/LOD2 dynamic swap), or Ghost (LOD2 hologram) car from the shared GLB asset.
 */
export function buildCarFromGltf(
  gltf: GLTF,
  livery: CarLivery,
  textures: GameTextures,
  maxAniso = 8
): CarVisual {
  const root = new THREE.Group();
  const bodyTilt = new THREE.Group();
  root.add(bodyTilt);

  // Rotate GLB 180° around Y so its front (+Z in GLB) points along -Z (our track forward direction)
  const modelHolder = new THREE.Group();
  modelHolder.rotation.y = Math.PI;
  bodyTilt.add(modelHolder);

  // orange-track-special.glb stores LOD0, LOD1, and LOD2 in separate glTF scenes!
  const findSceneByName = (nm: string): THREE.Group | undefined =>
    gltf.scenes.find((s) => s.name === nm);
  const srcLod0 = findSceneByName('Orange Track Special') ?? gltf.scene;
  const srcLod1 = findSceneByName('LOD1') ?? srcLod0;
  const srcLod2 = findSceneByName('LOD2') ?? srcLod1;

  const targetLod: 'lod0' | 'lod1' | 'lod2' = livery.isGhost
    ? 'lod2'
    : livery.isPlayer
      ? 'lod0'
      : livery.lod ?? 'lod1';

  let lod0Node: THREE.Object3D | null = null;
  let lod1Node: THREE.Object3D | null = null;
  let lod2Node: THREE.Object3D | null = null;
  let brakeMats: THREE.MeshStandardMaterial[] = [];

  const mountBranch = (src: THREE.Group, lodTag: 'lod0' | 'lod1' | 'lod2', visible: boolean): THREE.Object3D => {
    const branch = src.clone(true);
    branch.traverse((obj) => {
      if (obj.name.startsWith('COL_')) obj.visible = false;
    });
    branch.visible = visible;
    modelHolder.add(branch);
    brakeMats.push(...tuneCarMaterials(branch, { ...livery, lod: lodTag }, maxAniso).brakeMats);
    return branch;
  };

  if (livery.isPlayer) {
    lod0Node = mountBranch(srcLod0, 'lod0', true);
  } else if (livery.isGhost) {
    lod2Node = mountBranch(srcLod2, 'lod2', true);
  } else {
    // AI cars mount BOTH real LOD1 and LOD2 scenes and toggle cleanly by distance!
    lod1Node = mountBranch(srcLod1, 'lod1', targetLod === 'lod1');
    lod2Node = mountBranch(srcLod2, 'lod2', targetLod === 'lod2');
  }

  // Collect animated rig nodes for active LOD (plus LOD2 for AI dynamic switching)
  const rig0 = lod0Node ? collectRigNodes(lod0Node, '') : null;
  const rig1 = lod1Node ? collectRigNodes(lod1Node, '_LOD1') : null;
  const rig2 = lod2Node ? collectRigNodes(lod2Node, '_LOD2') : null;
  const primaryRig = targetLod === 'lod0' ? rig0 : targetLod === 'lod1' ? rig1 : rig2;

  const wheels = primaryRig?.wheels ?? [];
  const frontWheelPivots = primaryRig?.frontHubs ?? [];
  const allWheels = [...(rig1?.wheels ?? []), ...(rig2?.wheels ?? [])];
  const allFrontHubs = [...(rig1?.frontHubs ?? []), ...(rig2?.frontHubs ?? [])];

  const tailLightMat = new THREE.MeshStandardMaterial({
    color: 0x3a0202,
    emissive: 0xff0c0a,
    emissiveIntensity: 2.6,
  });
  const brakeStripMat = new THREE.MeshStandardMaterial({
    color: 0x3d0402,
    emissive: 0xff1c0c,
    emissiveIntensity: 2.2,
  });

  // Hide GLB tiny default emissive placeholder balls so our crisp flames/lights take over cleanly
  [rig0, rig1, rig2].forEach((rg) => {
    if (!rg) return;
    if (rg.brakeGlow) rg.brakeGlow.visible = false;
    if (rg.headGlow) rg.headGlow.visible = false;
    rg.nitroNodes.forEach((n) => {
      n.visible = false;
    });
  });

  // Twin blue nitro flames anchored at exact real exhaust positions (flipped to +Z rear!)
  // GLB exhausts: [±0.12, 0.30 + 0.36 chassisY = 0.66, -2.199] -> rotated 180° Y: [∓0.12, 0.66, +2.21]
  const flameGroups: THREE.Group[] = [];
  const flameMats: THREE.MeshBasicMaterial[] = [];
  if (!livery.isGhost) {
    for (const ex of [-0.12, 0.12]) {
      const f = createBlueNitroFlame();
      f.group.position.set(ex, 0.66, 2.22);
      bodyTilt.add(f.group);
      flameGroups.push(f.group);
      flameMats.push(...f.mats);
    }
  }

  // "SOUBHIK 007" licence plate mounted flush on the rear center bumper area
  if (livery.plate && !livery.isGhost) {
    const plateMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.50, 0.115),
      new THREE.MeshStandardMaterial({
        map: textures.plateMap,
        emissive: 0xffffff,
        emissiveMap: textures.plateEmissiveMap,
        emissiveIntensity: 0.68,
        roughness: 0.28,
        metalness: 0.22,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      })
    );
    // Positioned cleanly on the flat central rear bumper face
    plateMesh.position.set(0, 0.56, 2.21);
    bodyTilt.add(plateMesh);
  }

  // Soft feathered oval ground contact shadow (skip for ghost)
  const shadowMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(3.0, 5.65),
    new THREE.MeshBasicMaterial({
      map: textures.carShadowMap,
      transparent: true,
      opacity: livery.isGhost ? 0.0 : 0.78,
      depthWrite: false,
    })
  );
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.set(0, 0.018, 0.0);
  if (!livery.isGhost) root.add(shadowMesh);

  // Subtle crimson wet-asphalt taillight reflection glow behind car
  const tailGlowMat = new THREE.MeshBasicMaterial({
    map: livery.isGhost ? textures.sunFlareMap : textures.tailGlowMap,
    color: livery.isGhost ? 0x24f0ff : 0xffffff,
    transparent: true,
    opacity: livery.isGhost ? 0.26 : livery.isPlayer ? 0.85 : 0.52,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const tailGlowMesh = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 7.6), tailGlowMat);
  tailGlowMesh.rotation.x = -Math.PI / 2;
  tailGlowMesh.position.set(0, 0.032, 4.15);
  root.add(tailGlowMesh);

  // Subtle AnimationMixer for player active wing / idle breathing if needed
  const mixer = livery.isPlayer && gltf.animations.length > 0 && lod0Node
    ? new THREE.AnimationMixer(lod0Node)
    : null;
  const wingBaseRotX = primaryRig?.rearWing ? primaryRig.rearWing.rotation.x : 0;

  let activeLod: 'lod0' | 'lod1' | 'lod2' = targetLod;
  const setLod = (lod: 'lod1' | 'lod2') => {
    if (livery.isPlayer || livery.isGhost || activeLod === lod) return;
    activeLod = lod;
    if (lod1Node) (lod1Node as THREE.Object3D).visible = lod === 'lod1';
    if (lod2Node) (lod2Node as THREE.Object3D).visible = lod === 'lod2';
  };

  let wheelAngle = 0;
  let rearWheelAngle = 0;
  let wingLerp = 0;
  const updateEffects = (
    dt: number,
    speedMs: number,
    steer: number,
    braking: boolean,
    nitro: boolean,
    time: number,
    handbrake = false
  ) => {
    // GLB rotated 180° Y -> positive X rotation rolls forward along -Z (signed speedMs handles reverse!)
    const deltaAngle = speedMs * dt * 2.85;
    wheelAngle += deltaAngle;
    if (!handbrake) rearWheelAngle += deltaAngle;
    if (livery.isPlayer || livery.isGhost) {
      for (const w of wheels) {
        const isRear = w.name.includes('_RL') || w.name.includes('_RR');
        w.rotation.x = isRear ? rearWheelAngle : wheelAngle;
      }
      for (const h of frontWheelPivots) h.rotation.y = -steer * 0.30;
    } else {
      for (const w of allWheels) {
        const isRear = w.name.includes('_RL') || w.name.includes('_RR');
        w.rotation.x = isRear ? rearWheelAngle : wheelAngle;
      }
      for (const h of allFrontHubs) h.rotation.y = -steer * 0.30;
    }

    // Real interior steering wheel turns with steering input
    if (primaryRig?.steeringWheel) {
      primaryRig.steeringWheel.rotation.z = -steer * 0.95;
    }

    // Active rear aero wing pitches slightly upward during hard braking / downforce at high speed
    if (primaryRig?.rearWing) {
      const targetWing = braking ? 0.36 : nitro ? -0.05 : speedMs > 45 ? 0.10 : 0.0;
      wingLerp = THREE.MathUtils.lerp(wingLerp, targetWing, Math.min(1, dt * 8));
      primaryRig.rearWing.rotation.x = wingBaseRotX - wingLerp;
    }

    // Dynamic brake light intensity
    const brakeIntensity = braking ? 5.8 : nitro ? 3.2 : 2.1;
    for (let i = 0; i < brakeMats.length; i++) {
      brakeMats[i].emissiveIntensity = brakeIntensity;
    }

    if (!livery.isGhost) {
      tailGlowMat.opacity = livery.isPlayer ? (braking ? 1.0 : nitro ? 0.90 : 0.72) : braking ? 0.85 : 0.50;
      tailGlowMesh.scale.set(braking ? 1.22 : 1.0, braking ? 1.25 : 1.0, 1);
    }

    // Layered electric blue nitro flames
    for (let i = 0; i < flameGroups.length; i++) {
      const fg = flameGroups[i];
      fg.visible = nitro;
      if (nitro) {
        const flicker = 0.82 + 0.42 * Math.sin(time * 62 + i * 2.3);
        const wide = 0.92 + 0.16 * Math.cos(time * 40 + i);
        fg.scale.set(wide, wide, flicker * (0.95 + Math.abs(speedMs) * 0.008));
      }
    }
  };

  return {
    root,
    bodyTilt,
    wheels,
    frontWheelPivots,
    steeringWheel: primaryRig?.steeringWheel ?? null,
    rearWing: primaryRig?.rearWing ?? null,
    wingBaseRotX,
    tailLightMat,
    brakeStripMat,
    flameGroups,
    flameMats,
    tailGlowMesh,
    tailGlowMat,
    shadowMesh,
    lod1Root: lod1Node,
    lod2Root: lod2Node,
    activeLod,
    setLod,
    mixer,
    updateEffects,
  };
}

/**
 * Builds the 2021 Lamborghini Countach LPI 800-4 from `public/models/countach.glb`.
 * The GLB is already scaled to real length (4.87 m), grounded at Y=0, facing -Z,
 * with front wheels straightened and split into `wheel_pivot_FL/FR` -> `wheel_spin_*`.
 */
export function buildCountachFromGltf(
  gltf: GLTF,
  livery: CarLivery,
  textures: GameTextures,
  maxAniso = 8
): CarVisual {
  const root = new THREE.Group();
  const bodyTilt = new THREE.Group();
  root.add(bodyTilt);

  const branch = gltf.scene.clone(true);
  bodyTilt.add(branch);

  const wheels: THREE.Object3D[] = [];
  const frontWheelPivots: THREE.Object3D[] = [];
  const brakeMats: THREE.MeshStandardMaterial[] = [];
  const matCache = new Map<THREE.Material, THREE.Material>();

  const ghostMat = livery.isGhost
    ? new THREE.MeshBasicMaterial({
        color: 0x24f0ff,
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    : null;

  branch.traverse((obj) => {
    if (obj.name === 'wheel_pivot_FL' || obj.name === 'wheel_pivot_FR') {
      frontWheelPivots.push(obj);
    }
    if (obj.name.startsWith('wheel_spin_')) {
      wheels.push(obj);
    }
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    mesh.castShadow = !livery.isGhost;
    mesh.receiveShadow = !livery.isGhost;

    if (livery.isGhost && ghostMat) {
      mesh.material = ghostMat;
      return;
    }

    const origMat = mesh.material as THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
    if (!origMat) return;
    let cached = matCache.get(origMat);
    if (!cached) {
      const mat = origMat.clone();
      const matName = mat.name || '';
      if (mat instanceof THREE.MeshStandardMaterial) {
        if (mat.map) mat.map.anisotropy = maxAniso;
        if (mat.normalMap) mat.normalMap.anisotropy = maxAniso;
        if (mat.roughnessMap) mat.roughnessMap.anisotropy = maxAniso;
        if (mat.metalnessMap) mat.metalnessMap.anisotropy = maxAniso;
        if (mat.emissiveMap) mat.emissiveMap.anisotropy = maxAniso;

        // Preserve crisp OEM look; separate paint clearcoat vs matte trim cleanly
        const isMainPaint = matName === 'Material.003' || matName === 'Material.010';
        if (isMainPaint) {
          if (livery.bodyHex && livery.bodyHex !== 0xf1f5f9 && !livery.isPlayer) {
            mat.color.setHex(livery.bodyHex);
          }
          mat.roughness = 0.2;
          mat.metalness = 0.42;
          mat.envMapIntensity = 1.35;
          if (mat instanceof THREE.MeshPhysicalMaterial) {
            mat.clearcoat = 1.0;
            mat.clearcoatRoughness = 0.05;
          }
        }
        if (matName === 'Material.009') {
          mat.emissive.setHex(0xff1010);
          mat.emissiveIntensity = 2.0;
          brakeMats.push(mat);
        }
        if (matName === 'Material.005') {
          mat.emissive.setHex(0xeaf6ff);
          mat.emissiveIntensity = 1.6;
        }
      }
      matCache.set(origMat, mat);
      cached = mat;
    }
    mesh.material = cached;
  });

  const tailLightMat = new THREE.MeshStandardMaterial({
    color: 0x3a0202,
    emissive: 0xff0c0a,
    emissiveIntensity: 2.4,
  });
  const brakeStripMat = new THREE.MeshStandardMaterial({
    color: 0x3d0402,
    emissive: 0xff1c0c,
    emissiveIntensity: 2.0,
  });

  // Twin blue nitro flames positioned cleanly behind the Countach rear exhaust diffuser
  const flameGroups: THREE.Group[] = [];
  const flameMats: THREE.MeshBasicMaterial[] = [];
  if (!livery.isGhost) {
    for (const ex of [-0.14, 0.14]) {
      const f = createBlueNitroFlame();
      f.group.position.set(ex, 0.44, 2.38);
      bodyTilt.add(f.group);
      flameGroups.push(f.group);
      flameMats.push(...f.mats);
    }
  }

  const shadowMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(3.1, 5.75),
    new THREE.MeshBasicMaterial({
      map: textures.carShadowMap,
      transparent: true,
      opacity: livery.isGhost ? 0.0 : 0.8,
      depthWrite: false,
    })
  );
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.set(0, 0.018, 0.0);
  if (!livery.isGhost) root.add(shadowMesh);

  const tailGlowMat = new THREE.MeshBasicMaterial({
    map: livery.isGhost ? textures.sunFlareMap : textures.tailGlowMap,
    color: livery.isGhost ? 0x24f0ff : 0xffffff,
    transparent: true,
    opacity: livery.isGhost ? 0.24 : livery.isPlayer ? 0.82 : 0.50,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const tailGlowMesh = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 7.6), tailGlowMat);
  tailGlowMesh.rotation.x = -Math.PI / 2;
  tailGlowMesh.position.set(0, 0.032, 4.25);
  root.add(tailGlowMesh);

  let wheelAngle = 0;
  let rearWheelAngle = 0;
  const updateEffects = (
    dt: number,
    speedMs: number,
    steer: number,
    braking: boolean,
    nitro: boolean,
    time: number,
    handbrake = false
  ) => {
    // Countach faces -Z directly (no 180° flip), so negative X rotation rolls forward along -Z
    const deltaAngle = (speedMs / 0.358) * dt;
    wheelAngle -= deltaAngle;
    if (!handbrake) rearWheelAngle -= deltaAngle;
    for (const w of wheels) {
      const isRear = w.name.includes('_RL') || w.name.includes('_RR');
      w.rotation.x = isRear ? rearWheelAngle : wheelAngle;
    }
    for (const h of frontWheelPivots) h.rotation.y = -steer * 0.32;

    const brakeInt = braking ? 5.6 : 1.9;
    for (const bm of brakeMats) bm.emissiveIntensity = brakeInt;
    tailGlowMat.opacity = livery.isGhost ? 0.24 : braking ? 1.0 : livery.isPlayer ? 0.72 : 0.45;
    tailGlowMesh.scale.set(braking ? 1.24 : 1.0, braking ? 1.25 : 1.0, 1);

    if (flameGroups.length > 0) {
      for (let i = 0; i < flameGroups.length; i++) {
        const fg = flameGroups[i];
        fg.visible = nitro;
        if (!nitro) continue;
        const flicker = 0.84 + 0.40 * Math.sin(time * 64 + i * 2.1);
        const wide = 0.90 + 0.16 * Math.cos(time * 42 + i);
        fg.scale.set(wide, wide, flicker * (0.95 + Math.abs(speedMs) * 0.008));
      }
    }
  };

  return {
    root,
    bodyTilt,
    wheels,
    frontWheelPivots,
    steeringWheel: null,
    rearWing: null,
    wingBaseRotX: 0,
    tailLightMat,
    brakeStripMat,
    flameGroups,
    flameMats,
    tailGlowMesh,
    tailGlowMat,
    shadowMesh,
    lod1Root: null,
    lod2Root: null,
    activeLod: 'lod0',
    setLod: () => undefined,
    mixer: null,
    updateEffects,
  };
}

/**
 * Lightweight supercar silhouette placeholder while the GLB streams in (replaced immediately once loaded).
 */
export function buildPlaceholderCar(livery: CarLivery, textures: GameTextures): CarVisual {
  const root = new THREE.Group();
  const bodyTilt = new THREE.Group();
  root.add(bodyTilt);

  const isGhost = Boolean(livery.isGhost);
  const paintMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x24f0ff : livery.bodyHex,
    transparent: isGhost,
    opacity: isGhost ? 0.3 : 1,
    roughness: 0.24,
    metalness: 0.58,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x24f0ff : 0x101824,
    transparent: isGhost,
    opacity: isGhost ? 0.2 : 1,
    roughness: 0.08,
    metalness: 0.85,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x24f0ff : 0x181b22,
    transparent: isGhost,
    opacity: isGhost ? 0.2 : 1,
    roughness: 0.72,
    metalness: 0.2,
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.52, 4.35), paintMat);
  body.position.y = 0.54;
  bodyTilt.add(body);

  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.44, 2.05), glassMat);
  cabin.position.set(0, 0.96, 0.08);
  bodyTilt.add(cabin);

  const wing = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.08, 0.38), darkMat);
  wing.position.set(0, 1.02, 1.98);
  bodyTilt.add(wing);

  const tailLightMat = new THREE.MeshStandardMaterial({ color: 0x3a0202, emissive: 0xff0c0a, emissiveIntensity: 2.6 });
  const brakeStripMat = new THREE.MeshStandardMaterial({ color: 0x3d0402, emissive: 0xff1c0c, emissiveIntensity: 2.2 });
  const tailBar = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.11, 0.08), tailLightMat);
  tailBar.position.set(0, 0.62, 2.18);
  bodyTilt.add(tailBar);

  // 4 rotating wheels (front 2 mounted in steering pivots)
  const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.28, 14);
  wheelGeo.rotateZ(Math.PI / 2);
  const wheels: THREE.Object3D[] = [];
  const frontWheelPivots: THREE.Object3D[] = [];
  const coords: [number, number, boolean][] = [
    [-0.94, -1.32, true],
    [0.94, -1.32, true],
    [-0.96, 1.32, false],
    [0.96, 1.32, false],
  ];
  for (const [wx, wz, isFront] of coords) {
    const w = new THREE.Mesh(wheelGeo, darkMat);
    if (isFront) {
      const pivot = new THREE.Group();
      pivot.position.set(wx, 0.34, wz);
      pivot.add(w);
      bodyTilt.add(pivot);
      frontWheelPivots.push(pivot);
    } else {
      w.position.set(wx, 0.34, wz);
      bodyTilt.add(w);
    }
    wheels.push(w);
  }

  const tailGlowMat = new THREE.MeshBasicMaterial({
    map: textures.tailGlowMap,
    transparent: true,
    opacity: isGhost ? 0 : 0.68,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const tailGlowMesh = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 6.8), tailGlowMat);
  tailGlowMesh.rotation.x = -Math.PI / 2;
  tailGlowMesh.position.set(0, 0.03, 3.8);
  root.add(tailGlowMesh);

  const shadowMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(3.0, 5.65),
    new THREE.MeshBasicMaterial({
      map: textures.carShadowMap,
      transparent: true,
      opacity: isGhost ? 0 : 0.72,
      depthWrite: false,
    })
  );
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.set(0, 0.018, 0.0);
  if (!isGhost) root.add(shadowMesh);

  let wheelAngle = 0;
  const updateEffects = (dt: number, speedMs: number, steer: number, braking: boolean) => {
    wheelAngle += speedMs * dt * 2.85;
    for (const w of wheels) w.rotation.x = wheelAngle;
    for (const p of frontWheelPivots) p.rotation.y = -steer * 0.30;
    tailLightMat.emissiveIntensity = braking ? 5.2 : 2.4;
    if (!isGhost) tailGlowMat.opacity = braking ? 1.0 : 0.68;
  };

  return {
    root,
    bodyTilt,
    wheels,
    frontWheelPivots,
    steeringWheel: null,
    rearWing: wing,
    wingBaseRotX: 0,
    tailLightMat,
    brakeStripMat,
    flameGroups: [],
    flameMats: [],
    tailGlowMesh,
    tailGlowMat,
    shadowMesh,
    lod1Root: null,
    lod2Root: null,
    activeLod: 'lod2',
    setLod: () => {},
    mixer: null,
    updateEffects,
  };
}
