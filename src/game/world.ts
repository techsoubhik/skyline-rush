import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import {
  BAY_END_S,
  BRIDGE_END_S,
  BRIDGE_START_S,
  HALF_ROAD,
  MOUNTAIN_END_S,
  MOUNTAIN_START_S,
  ROAD_WIDTH,
  TUNNEL_END_S,
  TUNNEL_START_S,
  Track,
} from './track';
import type { GameTextures } from './textures';

export interface WorldHandles {
  roadMat: THREE.MeshStandardMaterial;
  fanRotors: THREE.Object3D[];
  balloons: { group: THREE.Group; baseY: number; phase: number; drift: number }[];
  flags: { mesh: THREE.Object3D; baseQuat: THREE.Quaternion; phase: number }[];
  sunFlare: THREE.Sprite;
  beacons: THREE.MeshStandardMaterial;
  setTunnelMix: (mix: number) => void;
  setReflectorVisible: (visible: boolean) => void;
  update: (time: number, dt: number, camPos: THREE.Vector3) => void;
}

// Fast deterministic 3D hash + value noise + Ridged fBm for existing mountains/hills
function hash3(x: number, y: number, z: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3(ix, iy, iz);
  const n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz);
  const n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1);
  const n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1);
  const n111 = hash3(ix + 1, iy + 1, iz + 1);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;

  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;

  return nxy0 + (nxy1 - nxy0) * uz;
}

function ridgedFbm3(x: number, y: number, z: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.52;
  let freq = 1.0;
  let weight = 1.0;
  for (let i = 0; i < octaves; i++) {
    let n = 1.0 - Math.abs(noise3(x * freq, y * freq, z * freq) * 2.0 - 1.0);
    n = n * n * weight;
    weight = Math.max(0.25, Math.min(1.0, n * 1.65));
    sum += n * amp;
    freq *= 2.08;
    amp *= 0.48;
  }
  return sum;
}

function buildRibbonGeometry(
  track: Track,
  sStart: number,
  sEnd: number,
  step: number,
  offsetLeft: number,
  offsetRight: number,
  yLeft: number,
  yRight: number,
  uScale: number,
  vPerMeter: number,
  flipNormal = false
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const steps = Math.max(2, Math.ceil((sEnd - sStart) / step));
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  const r = new THREE.Vector3();
  const u = new THREE.Vector3();

  for (let i = 0; i <= steps; i++) {
    const s = sStart + ((sEnd - sStart) * i) / steps;
    track.getFrameAt(s, p, t, r, u);

    const lx = p.x + r.x * offsetLeft + u.x * yLeft;
    const ly = p.y + r.y * offsetLeft + u.y * yLeft;
    const lz = p.z + r.z * offsetLeft + u.z * yLeft;

    const rx = p.x + r.x * offsetRight + u.x * yRight;
    const ry = p.y + r.y * offsetRight + u.y * yRight;
    const rz = p.z + r.z * offsetRight + u.z * yRight;

    positions.push(lx, ly, lz, rx, ry, rz);
    const v = s * vPerMeter;
    uvs.push(0, v, uScale, v);

    if (i < steps) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      if (flipNormal) {
        indices.push(a, c, b, b, c, d);
      } else {
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Create a soft Fresnel-faded additive light-cone geometry for volumetric street lamp / tunnel beams
function createVolumetricConeGeo(topR: number, botR: number, height: number): THREE.CylinderGeometry {
  const geo = new THREE.CylinderGeometry(topR, botR, height, 14, 1, true);
  geo.translate(0, -height * 0.5, 0);
  return geo;
}

export function buildWorld(scene: THREE.Scene, track: Track, textures: GameTextures): WorldHandles {
  const worldGroup = new THREE.Group();
  scene.add(worldGroup);

  const fanRotors: THREE.Object3D[] = [];
  const balloons: { group: THREE.Group; baseY: number; phase: number; drift: number }[] = [];
  const flags: { mesh: THREE.Object3D; baseQuat: THREE.Quaternion; phase: number }[] = [];

  // Shared PBR materials
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0xbac4cf,
    metalness: 0.78,
    roughness: 0.34,
    normalMap: textures.concreteNormal,
    normalScale: new THREE.Vector2(0.15, 0.15),
    envMapIntensity: 1.1,
  });

  const darkSteelMat = new THREE.MeshStandardMaterial({
    color: 0x202833,
    metalness: 0.68,
    roughness: 0.44,
    envMapIntensity: 0.9,
  });

  const fanDrumMat = new THREE.MeshStandardMaterial({
    color: 0x222b38,
    metalness: 0.65,
    roughness: 0.42,
    side: THREE.DoubleSide,
  });

  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x9aa2ab,
    map: textures.concreteMap,
    normalMap: textures.concreteNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: textures.concreteRoughness,
    roughness: 1.0,
    metalness: 0.04,
    envMapIntensity: 0.45,
  });

  const bridgeRedMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.bridgeSteelMap,
    normalMap: textures.bridgeSteelNormal,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughnessMap: textures.bridgeSteelRoughness,
    roughness: 1.0,
    metalness: 0.48,
    envMapIntensity: 0.85,
  });

  // HDR emissive neon & signal materials (>1.0 triggers clean selective UnrealBloomPass glow!)
  const cyanNeonMat = new THREE.MeshStandardMaterial({
    color: 0x09353c,
    emissive: 0x1eeeff,
    emissiveIntensity: 3.4,
    roughness: 0.15,
    side: THREE.DoubleSide,
  });
  const orangeNeonMat = new THREE.MeshStandardMaterial({
    color: 0x421808,
    emissive: 0xff701c,
    emissiveIntensity: 3.2,
    roughness: 0.15,
    side: THREE.DoubleSide,
  });
  const warmLightMat = new THREE.MeshStandardMaterial({
    color: 0xfff8e6,
    emissive: 0xffdca0,
    emissiveIntensity: 3.6,
    roughness: 0.12,
    side: THREE.DoubleSide,
  });
  const greenExitMat = new THREE.MeshStandardMaterial({
    color: 0x0e3b25,
    emissive: 0x24ff92,
    emissiveIntensity: 2.8,
    roughness: 0.2,
  });
  const beacons = new THREE.MeshStandardMaterial({
    color: 0x420604,
    emissive: 0xff2416,
    emissiveIntensity: 4.5,
    roughness: 0.2,
  });

  // Volumetric additive light-cone shader material
  const makeVolumetricBeamMat = (colorHex: number, opacity: number) =>
    new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(colorHex) },
        uOpacity: { value: opacity },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mv.xyz;
          vNormalView = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        void main() {
          float fadeY = smoothstep(0.0, 0.85, vUv.y);
          float edge = pow(abs(dot(normalize(vNormalView), normalize(vViewPos))), 1.6);
          float a = fadeY * edge * uOpacity;
          gl_FragColor = vec4(uColor * a, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

  // ---------- 1. GOLDEN-HOUR SUN GLARE, VOLUMETRIC GOD-RAYS & PLANAR REFLECTIVE BAY WATER ----------
  const sunSpriteMat = new THREE.SpriteMaterial({
    map: textures.sunFlareMap,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const sunFlare = new THREE.Sprite(sunSpriteMat);
  sunFlare.scale.set(420, 420, 1);
  sunFlare.position.copy(track.sunDir).multiplyScalar(1400);
  worldGroup.add(sunFlare);

  // Subtle volumetric crepuscular sun shafts near horizon
  const rayMat = makeVolumetricBeamMat(0xffcf88, 0.032);
  const rayGroup = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const shaft = new THREE.Mesh(new THREE.PlaneGeometry(160 + i * 55, 780), rayMat);
    shaft.position.set(-140 + i * 95, -180, -30);
    shaft.rotation.z = -0.35 + i * 0.22;
    rayGroup.add(shaft);
  }
  sunFlare.add(rayGroup);

  // True planar Reflector water with ripple-perturbed Fresnel golden reflections!
  textures.waterNormalMap.repeat.set(42, 46);
  const waterShader = {
    name: 'GoldenBayWaterReflector',
    uniforms: {
      color: { value: new THREE.Color(0x092636) },
      tDiffuse: { value: null },
      textureMatrix: { value: new THREE.Matrix4() },
      tNormal: { value: textures.waterNormalMap },
      uTime: { value: 0 },
      uSunDir: { value: track.sunDir.clone() },
      uSunColor: { value: new THREE.Color(0xffd28a) },
      uFogColor: { value: new THREE.Color(0xcab69b) },
      uFogDensity: { value: 0.00072 },
    },
    vertexShader: /* glsl */ `
      uniform mat4 textureMatrix;
      varying vec4 vReflUv;
      varying vec3 vWorldPos;
      varying vec2 vTileUv;
      void main() {
        vTileUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vReflUv = textureMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      uniform sampler2D tDiffuse;
      uniform sampler2D tNormal;
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec4 vReflUv;
      varying vec3 vWorldPos;
      varying vec2 vTileUv;
      void main() {
        vec2 uv1 = vWorldPos.xz * 0.011 + vec2(uTime * 0.018, uTime * 0.011);
        vec2 uv2 = vWorldPos.xz * 0.023 - vec2(uTime * 0.013, -uTime * 0.016);
        vec3 n1 = texture2D(tNormal, uv1).rgb * 2.0 - 1.0;
        vec3 n2 = texture2D(tNormal, uv2).rgb * 2.0 - 1.0;
        vec3 ripple = normalize(vec3((n1.x + n2.x) * 0.35, 1.0, (n1.y + n2.y) * 0.35));

        vec4 projUv = vReflUv;
        projUv.xy += ripple.xz * projUv.w * 0.028;
        vec3 refl = texture2DProj(tDiffuse, projUv).rgb;

        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndv = max(0.0, dot(ripple, viewDir));
        float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 4.2);

        // Sparkling golden sun specular path across the bay ripples
        vec3 halfVec = normalize(uSunDir + viewDir);
        float spec = pow(max(0.0, dot(ripple, halfVec)), 140.0) * 3.8;
        float specBroad = pow(max(0.0, dot(ripple, halfVec)), 16.0) * 0.42;

        vec3 waterCol = mix(color, refl * 0.92, clamp(fresnel * 1.15, 0.14, 0.94));
        waterCol += uSunColor * (spec + specBroad);

        // Exponential distance fog (linear HDR, OutputPass applies ACES + sRGB once!)
        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        waterCol = mix(waterCol, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(waterCol, 1.0);
      }
    `,
  };

  const waterGeo = new THREE.PlaneGeometry(5200, 5600);
  const waterReflector = new Reflector(waterGeo, {
    clipBias: 0.005,
    textureWidth: 512,
    textureHeight: 512,
    color: 0x092636,
    shader: waterShader,
    multisample: 0,
  });
  waterReflector.rotation.x = -Math.PI / 2;
  waterReflector.position.set(100, -10, -1600);
  worldGroup.add(waterReflector);

  // Lightweight single-pass ocean shader shown on Medium/Low quality when planar Reflector is disabled.
  // Eliminates expensive PMREM + 16x normal taps across the ocean plane while giving rich coastal blue water
  // and keeping bridges, cranes, mountains, and city clusters grounded in the bay.
  const fallbackWaterMat = new THREE.ShaderMaterial({
    uniforms: {
      uDeepColor: { value: new THREE.Color(0x051a2e) },
      uShallowColor: { value: new THREE.Color(0x0d3b5c) },
      uHorizonColor: { value: new THREE.Color(0x6e8599) },
      uSunDir: { value: track.sunDir.clone() },
      uSunColor: { value: new THREE.Color(0xffcf82) },
      uFogColor: { value: new THREE.Color(0xc9b8a3) },
      uFogDensity: { value: 0.00048 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uTime;
      varying vec3 vWorldPos;
      void main() {
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndv = clamp(viewDir.y, 0.0, 1.0);
        float fresnel = pow(1.0 - ndv, 3.0);

        // Subtle procedural wave shimmer (zero texture fetches!)
        float wave =
          sin(vWorldPos.x * 0.045 + uTime * 1.1) * cos(vWorldPos.z * 0.038 - uTime * 0.85) * 0.5 +
          sin(vWorldPos.x * 0.11 - vWorldPos.z * 0.09 + uTime * 1.6) * 0.25;
        vec3 nrm = normalize(vec3(wave * 0.045, 1.0, wave * 0.035));

        vec3 baseWater = mix(uDeepColor, uShallowColor, 0.35 + wave * 0.18);
        vec3 col = mix(baseWater, uHorizonColor, fresnel * 0.52);

        // Golden sunset specular path on bay water
        vec3 halfVec = normalize(uSunDir + viewDir);
        float specTight = pow(max(0.0, dot(nrm, halfVec)), 90.0) * 1.8;
        float specBroad = pow(max(0.0, dot(nrm, halfVec)), 12.0) * 0.22;
        col += uSunColor * (specTight + specBroad);

        // Gentle atmospheric distance blend (clamped below 0.72 so ocean stays visibly blue toward horizon)
        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = clamp(1.0 - exp(-uFogDensity * uFogDensity * dist * dist), 0.0, 0.72);
        col = mix(col, uFogColor, fogFactor);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.FrontSide,
    fog: false,
  });
  const fallbackWater = new THREE.Mesh(new THREE.PlaneGeometry(5200, 5600), fallbackWaterMat);
  fallbackWater.rotation.x = -Math.PI / 2;
  fallbackWater.position.set(100, -10.05, -1600);
  fallbackWater.visible = false;
  worldGroup.add(fallbackWater);

  // ---------- 2. PHOTOREALISTIC WET REFLECTIVE ROAD, KERBS, DECK & W-BEAM GUARDRAILS ----------
  const roadMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.asphaltMap,
    normalMap: textures.asphaltNormal,
    normalScale: new THREE.Vector2(0.22, 0.22),
    roughnessMap: textures.asphaltRoughness,
    roughness: 1.0,
    metalness: 0.06,
    envMapIntensity: 0.28,
  });
  textures.asphaltMap.repeat.set(1, 1);
  textures.asphaltNormal.repeat.set(1, 1);
  textures.asphaltRoughness.repeat.set(1, 1);

  const roadGeo = buildRibbonGeometry(
    track,
    0,
    track.totalLength,
    2.6,
    -HALF_ROAD,
    HALF_ROAD,
    0,
    0,
    1,
    1 / 16
  );
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = true;
  worldGroup.add(roadMesh);

  // Scuffed red and white kerbs along both edges
  textures.kerbMap.repeat.set(1, 1);
  textures.kerbNormal.repeat.set(1, 1);
  const kerbMat = new THREE.MeshStandardMaterial({
    map: textures.kerbMap,
    normalMap: textures.kerbNormal,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughness: 0.56,
    metalness: 0.04,
    envMapIntensity: 0.45,
  });

  const railMat = new THREE.MeshStandardMaterial({
    color: 0xb5bfc9,
    metalness: 0.82,
    roughness: 0.34,
    normalMap: textures.bridgeSteelNormal,
    normalScale: new THREE.Vector2(0.35, 0.35),
    side: THREE.DoubleSide,
    envMapIntensity: 0.95,
  });

  const postMats: THREE.Matrix4[] = [];
  const reflRedMats: THREE.Matrix4[] = [];
  const tmpM = new THREE.Matrix4();
  const tmpQ = new THREE.Quaternion();
  const tmpS = new THREE.Vector3(1, 1, 1);
  const tmpP = new THREE.Vector3();

  for (const side of [-1, 1]) {
    const inner = side * (HALF_ROAD - 0.15);
    const outer = side * (HALF_ROAD + 0.95);
    const l = side < 0 ? outer : inner;
    const r = side < 0 ? inner : outer;
    const kGeo = buildRibbonGeometry(track, 0, track.totalLength, 3.0, l, r, 0.06, 0.06, 1, 1 / 4.2);
    const kMesh = new THREE.Mesh(kGeo, kerbMat);
    kMesh.receiveShadow = true;
    worldGroup.add(kMesh);

    // Raised weathered concrete highway slab skirt underneath
    const sGeo = buildRibbonGeometry(track, 0, track.totalLength, 5.0, l, r, 0.04, -2.5, 1, 1 / 10, side < 0);
    const sMesh = new THREE.Mesh(sGeo, concreteMat);
    sMesh.castShadow = true;
    sMesh.receiveShadow = true;
    worldGroup.add(sMesh);

    // Double-rail corrugated steel guardrail ribbon
    const gx = side * (HALF_ROAD + 0.92);
    const railLow = buildRibbonGeometry(track, 0, track.totalLength, 4.0, gx, gx, 0.44, 0.78, 1, 1 / 6, side > 0);
    const railHigh = buildRibbonGeometry(track, 0, track.totalLength, 4.0, gx, gx, 0.84, 1.18, 1, 1 / 6, side > 0);
    const rLowM = new THREE.Mesh(railLow, railMat);
    const rHighM = new THREE.Mesh(railHigh, railMat);
    rLowM.castShadow = true;
    rHighM.castShadow = true;
    rLowM.receiveShadow = true;
    rHighM.receiveShadow = true;
    worldGroup.add(rLowM, rHighM);

    // Instanced guardrail steel I-beam support posts + glowing reflector tabs
    for (let s = 8; s < track.totalLength - 16; s += 8) {
      const f = track.getFrameAt(s);
      const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
      tmpQ.setFromRotationMatrix(basis);
      tmpP.copy(f.pos).addScaledVector(f.right, side * (HALF_ROAD + 1.06)).addScaledVector(f.up, 0.56);
      tmpM.compose(tmpP, tmpQ, tmpS);
      postMats.push(tmpM.clone());

      if (Math.floor(s / 8) % 2 === 0) {
        tmpP.copy(f.pos).addScaledVector(f.right, side * (HALF_ROAD + 0.84)).addScaledVector(f.up, 0.96);
        tmpM.compose(tmpP, tmpQ, tmpS);
        reflRedMats.push(tmpM.clone());
      }
    }
  }

  const postInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.16, 1.26, 0.14), darkSteelMat, postMats.length);
  postMats.forEach((m, i) => postInst.setMatrixAt(i, m));
  worldGroup.add(postInst);

  const reflTabMat = new THREE.MeshStandardMaterial({
    color: 0xffd6a0,
    emissive: 0xff7b24,
    emissiveIntensity: 2.2,
    roughness: 0.2,
  });
  const reflInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.06, 0.12, 0.22), reflTabMat, reflRedMats.length);
  reflRedMats.forEach((m, i) => reflInst.setMatrixAt(i, m));
  worldGroup.add(reflInst);

  // Underside bridge deck beam along whole elevated highway
  const underDeckGeo = buildRibbonGeometry(
    track,
    0,
    track.totalLength,
    8.0,
    -(HALF_ROAD + 0.95),
    HALF_ROAD + 0.95,
    -2.5,
    -2.5,
    1,
    1 / 12,
    true
  );
  worldGroup.add(new THREE.Mesh(underDeckGeo, concreteMat));

  // ---------- 3. START / FINISH PAINTED ASPHALT LINES & SPACE-FRAME CHECKPOINT GATES ----------
  const addStartLine = () => {
    const f = track.getFrameAt(6);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xdfe6ee,
      roughness: 0.55,
      metalness: 0.04,
      transparent: true,
      opacity: 0.88,
    });
    const line = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_WIDTH - 1.2, 1.25), mat);
    line.rotation.x = -Math.PI / 2;
    line.receiveShadow = true;
    const holder = new THREE.Group();
    holder.position.copy(f.pos).addScaledVector(f.up, 0.025);
    const m = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
    holder.quaternion.setFromRotationMatrix(m);
    holder.add(line);
    worldGroup.add(holder);
  };
  addStartLine();

  // Checkered asphalt stripe right under FINISH gantry
  const addFinishRoadLine = () => {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const sq = 32;
    for (let y = 0; y < 64; y += sq) {
      for (let x = 0; x < 512; x += sq) {
        ctx.fillStyle = ((x / sq + y / sq) % 2 === 0) ? '#eceff5' : '#11151d';
        ctx.fillRect(x, y, sq, sq);
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const f = track.getFrameAt(track.finishS);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(ROAD_WIDTH - 0.8, 2.2),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.48, polygonOffset: true, polygonOffsetFactor: -1 })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.receiveShadow = true;
    const holder = new THREE.Group();
    holder.position.copy(f.pos).addScaledVector(f.up, 0.028);
    const m = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
    holder.quaternion.setFromRotationMatrix(m);
    holder.add(mesh);
    worldGroup.add(holder);
  };
  addFinishRoadLine();

  const buildGate = (s: number, text: string, isFinish = false) => {
    const f = track.getFrameAt(s);
    const gate = new THREE.Group();
    gate.position.copy(f.pos);
    const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
    gate.quaternion.setFromRotationMatrix(basis);

    const span = ROAD_WIDTH + 3.4;
    const height = 8.6;

    // Left & right bolted truss gantry towers
    for (const side of [-1, 1]) {
      const px = side * (span * 0.5);
      // Concrete plinth footing
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.85, 1.55), concreteMat);
      base.position.set(px, 0.35, 0);
      gate.add(base);

      // Twin steel column chords + horizontal rungs
      for (const zOff of [-0.42, 0.42]) {
        const col = new THREE.Mesh(new THREE.BoxGeometry(0.45, height, 0.32), darkSteelMat);
        col.position.set(px, height * 0.5, zOff);
        col.castShadow = true;
        gate.add(col);
      }
      for (let ry = 1.6; ry < height - 1.2; ry += 1.6) {
        const rung = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.14, 0.96), darkSteelMat);
        rung.position.set(px, ry, 0);
        gate.add(rung);
      }

      // Glowing vertical HDR edge strip on pillar
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.14, height - 0.8, 0.14), isFinish ? cyanNeonMat : orangeNeonMat);
      strip.position.set(side * (span * 0.5 - 0.48), height * 0.5, 0.62);
      gate.add(strip);
    }

    // Overhead dark steel space-frame sign housing
    const beam = new THREE.Mesh(new THREE.BoxGeometry(span + 1.1, 2.35, 1.12), darkSteelMat);
    beam.position.set(0, height - 0.35, 0);
    beam.castShadow = true;
    gate.add(beam);

    // HDR Emissive LED billboard faces (bloom cleanly!)
    const bannerSet = isFinish
      ? { map: textures.finishBannerMap, emissiveMap: textures.finishBannerEmissive }
      : textures.createGateBannerSet(text, false);
    const faceMat = new THREE.MeshStandardMaterial({
      map: bannerSet.map,
      emissive: 0xffffff,
      emissiveMap: bannerSet.emissiveMap,
      emissiveIntensity: 1.55,
      roughness: 0.25,
      metalness: 0.1,
    });
    const faceFront = new THREE.Mesh(new THREE.PlaneGeometry(span - 0.2, 2.05), faceMat);
    faceFront.position.set(0, height - 0.35, 0.59);
    gate.add(faceFront);

    const faceBack = new THREE.Mesh(new THREE.PlaneGeometry(span - 0.2, 2.05), faceMat);
    faceBack.position.set(0, height - 0.35, -0.59);
    faceBack.rotation.y = Math.PI;
    gate.add(faceBack);

    worldGroup.add(gate);
  };

  for (const cp of track.checkpoints) {
    buildGate(cp.s, cp.label, false);
  }
  buildGate(track.finishS, 'FINISH', true);

  // ---------- 4. PHOTOREALISTIC NEON TUNNEL (fixed UVs, concrete ribs, cat-eyes, volumetric light cones, spinning fans!) ----------
  const tunnelGroup = new THREE.Group();
  worldGroup.add(tunnelGroup);

  const buildTunnel = () => {
    const segStep = 5;
    const steps = Math.ceil((TUNNEL_END_S - TUNNEL_START_S) / segStep);
    const arcSegs = 22;
    const radiusX = HALF_ROAD + 1.45;
    const radiusY = 8.65;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const p = new THREE.Vector3();
    const t = new THREE.Vector3();
    const r = new THREE.Vector3();
    const u = new THREE.Vector3();

    for (let i = 0; i <= steps; i++) {
      const s = TUNNEL_START_S + ((TUNNEL_END_S - TUNNEL_START_S) * i) / steps;
      track.getFrameAt(s, p, t, r, u);

      for (let j = 0; j <= arcSegs; j++) {
        const theta = (j / arcSegs) * Math.PI;
        const lx = Math.cos(theta) * radiusX;
        const ly = Math.sin(theta) * radiusY;
        const wx = p.x + r.x * lx + u.x * ly;
        const wy = p.y + r.y * lx + u.y * ly;
        const wz = p.z + r.z * lx + u.z * ly;
        positions.push(wx, wy, wz);
        // Fixed realistic panel scale (1 repeat every 18m!)
        uvs.push((s - TUNNEL_START_S) / 18, j / arcSegs);
      }

      if (i < steps) {
        for (let j = 0; j < arcSegs; j++) {
          const a = i * (arcSegs + 1) + j;
          const b = a + 1;
          const c = a + (arcSegs + 1);
          const d = c + 1;
          indices.push(a, c, b, b, c, d);
        }
      }
    }

    const shellGeo = new THREE.BufferGeometry();
    shellGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    shellGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    shellGeo.setIndex(indices);
    shellGeo.computeVertexNormals();

    textures.tunnelWallMap.repeat.set(1, 1);
    textures.tunnelWallNormal.repeat.set(1, 1);
    textures.tunnelWallRoughness.repeat.set(1, 1);

    const shellMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.tunnelWallMap,
      normalMap: textures.tunnelWallNormal,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: textures.tunnelWallRoughness,
      roughness: 1.0,
      metalness: 0.14,
      envMapIntensity: 0.25,
      side: THREE.DoubleSide,
    });
    tunnelGroup.add(new THREE.Mesh(shellGeo, shellMat));

    // Continuous glowing cyan & orange neon ceiling/wall tubes
    const cyanCeilGeo = buildRibbonGeometry(
      track,
      TUNNEL_START_S,
      TUNNEL_END_S,
      5,
      -HALF_ROAD + 3.4,
      -HALF_ROAD + 3.85,
      radiusY - 1.1,
      radiusY - 1.1,
      1,
      1,
      true
    );
    tunnelGroup.add(new THREE.Mesh(cyanCeilGeo, cyanNeonMat));

    for (const side of [-1, 1]) {
      const wallOrange = buildRibbonGeometry(
        track,
        TUNNEL_START_S,
        TUNNEL_END_S,
        5,
        side * (radiusX - 0.98),
        side * (radiusX - 0.98),
        2.35,
        2.66,
        1,
        1,
        side > 0
      );
      tunnelGroup.add(new THREE.Mesh(wallOrange, orangeNeonMat));

      const kerbCyan = buildRibbonGeometry(
        track,
        TUNNEL_START_S,
        TUNNEL_END_S,
        5,
        side * (radiusX - 0.88),
        side * (radiusX - 0.88),
        0.92,
        1.18,
        1,
        1,
        side > 0
      );
      tunnelGroup.add(new THREE.Mesh(kerbCyan, cyanNeonMat));
    }

    // Tunnel architectural concrete portals with glowing cyan LED arch
    const buildPortal = (s: number, facingFront: boolean) => {
      const f = track.getFrameAt(s);
      const portal = new THREE.Group();
      portal.position.copy(f.pos);
      const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
      portal.quaternion.setFromRotationMatrix(basis);

      const portalMat = new THREE.MeshStandardMaterial({
        color: 0x5c6d80,
        map: textures.concreteMap,
        normalMap: textures.concreteNormal,
        normalScale: new THREE.Vector2(1.0, 1.0),
        roughness: 0.78,
        metalness: 0.18,
      });

      const topWall = new THREE.Mesh(new THREE.BoxGeometry(ROAD_WIDTH + 11.2, 4.4, 4.2), portalMat);
      topWall.position.set(0, 10.3, 0);
      topWall.castShadow = true;
      topWall.receiveShadow = true;
      portal.add(topWall);

      for (const side of [-1, 1]) {
        const sideWall = new THREE.Mesh(new THREE.BoxGeometry(4.0, 12.6, 4.2), portalMat);
        sideWall.position.set(side * (HALF_ROAD + 3.5), 6.2, 0);
        sideWall.castShadow = true;
        portal.add(sideWall);
      }

      const archCurve = new THREE.EllipseCurve(0, 0.2, radiusX - 0.12, radiusY - 0.18, 0, Math.PI, false, 0);
      const archPts = archCurve.getPoints(36).map((pt) => new THREE.Vector3(pt.x, pt.y, facingFront ? 2.12 : -2.12));
      const archGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(archPts), 36, 0.22, 8, false);
      portal.add(new THREE.Mesh(archGeo, cyanNeonMat));

      tunnelGroup.add(portal);
    };
    buildPortal(TUNNEL_START_S, true);
    buildPortal(TUNNEL_END_S, false);

    // Instanced structural arch ribs, ceiling warm lights, volumetric shafts, kerb cat-eyes, fans
    const ceilLightMats: THREE.Matrix4[] = [];
    const wallLightMats: THREE.Matrix4[] = [];
    const coneMats: THREE.Matrix4[] = [];
    const studMats: THREE.Matrix4[] = [];
    const ribMatrices: THREE.Matrix4[] = [];

    for (let s = TUNNEL_START_S + 14; s < TUNNEL_END_S - 10; s += 16) {
      const f = track.getFrameAt(s);
      const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
      tmpQ.setFromRotationMatrix(basis);

      // Structural concrete vault rib
      tmpM.compose(f.pos, tmpQ, tmpS);
      ribMatrices.push(tmpM.clone());

      // Floor kerb glowing cat-eye studs
      for (const side of [-1, 1]) {
        tmpP.copy(f.pos).addScaledVector(f.right, side * (HALF_ROAD - 0.35)).addScaledVector(f.up, 0.05);
        tmpM.compose(tmpP, tmpQ, tmpS);
        studMats.push(tmpM.clone());
      }
    }

    for (let s = TUNNEL_START_S + 16; s < TUNNEL_END_S - 12; s += 20) {
      const f = track.getFrameAt(s);
      const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
      tmpQ.setFromRotationMatrix(basis);

      for (const xOff of [-3.6, 3.6]) {
        tmpP.copy(f.pos).addScaledVector(f.right, xOff).addScaledVector(f.up, radiusY - 0.65);
        tmpM.compose(tmpP, tmpQ, tmpS);
        ceilLightMats.push(tmpM.clone());
        coneMats.push(tmpM.clone());
      }

      for (const side of [-1, 1]) {
        tmpP.copy(f.pos).addScaledVector(f.right, side * (radiusX - 0.50)).addScaledVector(f.up, 4.3);
        tmpM.compose(tmpP, tmpQ, tmpS);
        wallLightMats.push(tmpM.clone());
      }

      if (Math.floor((s - TUNNEL_START_S) / 20) % 4 === 2) {
        const sign = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.45, 0.92), greenExitMat);
        sign.position.copy(f.pos).addScaledVector(f.right, -(radiusX - 0.58)).addScaledVector(f.up, 3.8);
        sign.quaternion.copy(tmpQ);
        tunnelGroup.add(sign);
      }

      // Detailed twin spinning jet ventilation fans
      if (Math.floor((s - TUNNEL_START_S) / 20) % 3 === 1) {
        for (const fx of [-2.2, 2.2]) {
          const fanHousing = new THREE.Group();
          fanHousing.position.copy(f.pos).addScaledVector(f.right, fx).addScaledVector(f.up, radiusY - 1.55);
          fanHousing.quaternion.copy(tmpQ);

          const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.72, 1.65, 18, 1, true), fanDrumMat);
          drum.rotation.x = Math.PI / 2;
          fanHousing.add(drum);

          const rimFront = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.045, 8, 20), steelMat);
          rimFront.position.z = 0.82;
          fanHousing.add(rimFront);

          const rotor = new THREE.Group();
          const hub = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), steelMat);
          hub.scale.set(1, 1, 1.6);
          rotor.add(hub);
          const bladeMat = new THREE.MeshStandardMaterial({ color: 0xaab8c9, metalness: 0.7, roughness: 0.35 });
          for (let b = 0; b < 6; b++) {
            const blade = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.14, 0.03), bladeMat);
            const ang = (b * Math.PI * 2) / 6;
            blade.position.set(Math.cos(ang) * 0.35, Math.sin(ang) * 0.35, 0);
            blade.rotation.z = ang;
            blade.rotation.x = 0.38;
            rotor.add(blade);
          }
          fanHousing.add(rotor);
          fanRotors.push(rotor);
          tunnelGroup.add(fanHousing);
        }
      }
    }

    // Arch rib tube geometry
    const ribCurve = new THREE.EllipseCurve(0, 0, radiusX - 0.18, radiusY - 0.18, 0, Math.PI, false, 0);
    const ribPts = ribCurve.getPoints(20).map((pt) => new THREE.Vector3(pt.x, pt.y, 0));
    const ribGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ribPts), 20, 0.28, 6, false);
    const ribInst = new THREE.InstancedMesh(ribGeo, darkSteelMat, ribMatrices.length);
    ribMatrices.forEach((m, i) => ribInst.setMatrixAt(i, m));
    tunnelGroup.add(ribInst);

    const ceilInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.62, 0.16, 5.2), warmLightMat, ceilLightMats.length);
    ceilLightMats.forEach((m, i) => ceilInst.setMatrixAt(i, m));
    tunnelGroup.add(ceilInst);

    const wallInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.16, 2.9, 0.34), warmLightMat, wallLightMats.length);
    wallLightMats.forEach((m, i) => wallInst.setMatrixAt(i, m));
    tunnelGroup.add(wallInst);

    // Volumetric soft light cones hanging beneath tunnel lights!
    const tConeGeo = createVolumetricConeGeo(0.55, 3.8, 7.6);
    const tConeMat = makeVolumetricBeamMat(0xffe0b0, 0.055);
    const tConeInst = new THREE.InstancedMesh(tConeGeo, tConeMat, coneMats.length);
    coneMats.forEach((m, i) => tConeInst.setMatrixAt(i, m));
    tunnelGroup.add(tConeInst);

    const studInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.06, 0.24), cyanNeonMat, studMats.length);
    studMats.forEach((m, i) => studInst.setMatrixAt(i, m));
    tunnelGroup.add(studInst);
  };
  buildTunnel();

  // ---------- 5. WEATHERED RED SUSPENSION BRIDGE ("SKYWAY") ----------
  const buildSuspensionBridge = () => {
    const towerSList = [BRIDGE_START_S + 140, BRIDGE_END_S - 130];
    const towerWidth = HALF_ROAD + 2.7;
    const towerTopY = 58;
    const cablePtsLeft: THREE.Vector3[] = [];
    const cablePtsRight: THREE.Vector3[] = [];

    for (const ts of towerSList) {
      const f = track.getFrameAt(ts);
      const tGroup = new THREE.Group();
      tGroup.position.copy(f.pos);
      const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
      tGroup.quaternion.setFromRotationMatrix(basis);

      for (const side of [-1, 1]) {
        const legX = side * towerWidth;
        // Concrete marine caisson base resting firmly in ocean
        const footing = new THREE.Mesh(new THREE.BoxGeometry(5.8, 16, 6.2), concreteMat);
        footing.position.set(legX, -22, 0);
        tGroup.add(footing);

        // Stepped Art-Deco steel tower legs
        const legLow = new THREE.Mesh(new THREE.BoxGeometry(3.4, 44, 3.8), bridgeRedMat);
        legLow.position.set(legX, 6, 0);
        legLow.castShadow = true;
        legLow.receiveShadow = true;
        tGroup.add(legLow);

        const legHigh = new THREE.Mesh(new THREE.BoxGeometry(2.7, 32, 3.1), bridgeRedMat);
        legHigh.position.set(legX, 42, 0);
        legHigh.castShadow = true;
        tGroup.add(legHigh);

        // Cable saddle cap + blinking red aviation beacon
        const saddle = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.2, 4.2), darkSteelMat);
        saddle.position.set(legX, towerTopY + 1.0, 0);
        tGroup.add(saddle);

        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), beacons);
        beacon.position.set(legX, towerTopY + 2.8, 0);
        tGroup.add(beacon);

        // Stepped flange collar bands
        for (const cy of [12, 28, 44]) {
          const collar = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.9, 4.2), bridgeRedMat);
          collar.position.set(legX, cy, 0);
          tGroup.add(collar);
        }
      }

      // Red horizontal portal cross-braces
      for (const by of [20, 38, 54]) {
        const cross = new THREE.Mesh(new THREE.BoxGeometry(towerWidth * 2 + 2.2, 3.0, 2.6), bridgeRedMat);
        cross.position.set(0, by, 0);
        cross.castShadow = true;
        tGroup.add(cross);
      }

      // Diagonal truss X-bracing between struts
      const diagLen = Math.hypot(towerWidth * 2, 16);
      const diagAng = Math.atan2(16, towerWidth * 2);
      for (const dir of [-1, 1]) {
        const d = new THREE.Mesh(new THREE.BoxGeometry(diagLen, 1.05, 1.25), bridgeRedMat);
        d.position.set(0, 29, 0);
        d.rotation.z = dir * diagAng;
        d.castShadow = true;
        tGroup.add(d);

        const d2 = new THREE.Mesh(new THREE.BoxGeometry(diagLen * 0.92, 0.85, 1.1), bridgeRedMat);
        d2.position.set(0, 46, 0);
        d2.rotation.z = dir * diagAng * 0.88;
        tGroup.add(d2);
      }

      worldGroup.add(tGroup);
    }

    const startAnchor = track.getFrameAt(BRIDGE_START_S);
    const endAnchor = track.getFrameAt(BRIDGE_END_S);
    const sL = startAnchor.pos.clone().addScaledVector(startAnchor.right, -towerWidth).addScaledVector(startAnchor.up, 2);
    const sR = startAnchor.pos.clone().addScaledVector(startAnchor.right, towerWidth).addScaledVector(startAnchor.up, 2);
    const eL = endAnchor.pos.clone().addScaledVector(endAnchor.right, -towerWidth).addScaledVector(endAnchor.up, 2);
    const eR = endAnchor.pos.clone().addScaledVector(endAnchor.right, towerWidth).addScaledVector(endAnchor.up, 2);

    const spanSample = (s: number): number => {
      const t1 = towerSList[0];
      const t2 = towerSList[1];
      if (s <= t1) {
        const u = THREE.MathUtils.clamp((s - BRIDGE_START_S) / (t1 - BRIDGE_START_S), 0, 1);
        return 2 + (towerTopY - 2) * (u * u * 0.65 + u * 0.35);
      }
      if (s >= t2) {
        const u = THREE.MathUtils.clamp((BRIDGE_END_S - s) / (BRIDGE_END_S - t2), 0, 1);
        return 2 + (towerTopY - 2) * (u * u * 0.65 + u * 0.35);
      }
      const mid = (t1 + t2) * 0.5;
      const half = (t2 - t1) * 0.5;
      const d = (s - mid) / half;
      return 12 + (towerTopY - 12) * d * d;
    };

    const suspenderMats: THREE.Matrix4[] = [];
    const sPos = new THREE.Vector3();
    const sScale = new THREE.Vector3();
    const sQuat = new THREE.Quaternion();

    for (let s = BRIDGE_START_S; s <= BRIDGE_END_S; s += 14) {
      const f = track.getFrameAt(s);
      const h = spanSample(s);
      cablePtsLeft.push(f.pos.clone().addScaledVector(f.right, -towerWidth).addScaledVector(f.up, h));
      cablePtsRight.push(f.pos.clone().addScaledVector(f.right, towerWidth).addScaledVector(f.up, h));

      if (h > 4) {
        for (const side of [-1, 1]) {
          sPos.copy(f.pos).addScaledVector(f.right, side * towerWidth).addScaledVector(f.up, h * 0.5);
          sScale.set(1, h, 1);
          tmpM.compose(sPos, sQuat, sScale);
          suspenderMats.push(tmpM.clone());
        }
      }
    }

    cablePtsLeft[0].copy(sL);
    cablePtsRight[0].copy(sR);
    cablePtsLeft[cablePtsLeft.length - 1].copy(eL);
    cablePtsRight[cablePtsRight.length - 1].copy(eR);

    const cableMat = new THREE.MeshStandardMaterial({ color: 0xc2c6cc, metalness: 0.72, roughness: 0.38 });
    const cLeft = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cablePtsLeft), 56, 0.58, 10, false), cableMat);
    const cRight = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cablePtsRight), 56, 0.58, 10, false), cableMat);
    cLeft.castShadow = true;
    cRight.castShadow = true;
    worldGroup.add(cLeft, cRight);

    const suspInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.11, 0.11, 1, 6), cableMat, suspenderMats.length);
    suspenderMats.forEach((m, i) => suspInst.setMatrixAt(i, m));
    worldGroup.add(suspInst);
  };
  buildSuspensionBridge();

  // ---------- 6. WEATHERED CONCRETE BRIDGE PIERS ----------
  const pierMats: THREE.Matrix4[] = [];
  const pScale = new THREE.Vector3();
  const pPos = new THREE.Vector3();
  for (let s = 20; s < track.totalLength - 20; s += 56) {
    const f = track.getFrameAt(s);
    const h = Math.max(10, f.pos.y + 12);
    for (const side of [-1, 1]) {
      pPos.set(f.pos.x + f.right.x * side * 6.0, f.pos.y - 2 - h * 0.5, f.pos.z + f.right.z * side * 6.0);
      pScale.set(1, h, 1);
      tmpM.compose(pPos, new THREE.Quaternion(), pScale);
      pierMats.push(tmpM.clone());
    }
  }
  const pierInst = new THREE.InstancedMesh(new THREE.BoxGeometry(2.7, 1, 3.3), concreteMat, pierMats.length);
  pierInst.receiveShadow = true;
  pierMats.forEach((m, i) => pierInst.setMatrixAt(i, m));
  worldGroup.add(pierInst);

  // ---------- 7. STREET LAMPS (+ VOLUMETRIC BEAMS), CHEVRONS, FLAGS, CONTAINERS & LATTICE CRANES ----------
  const lampPoleMats: THREE.Matrix4[] = [];
  const lampHeadMats: THREE.Matrix4[] = [];
  const lampBeamMats: THREE.Matrix4[] = [];
  const chevronRightMats: THREE.Matrix4[] = [];
  const chevronLeftMats: THREE.Matrix4[] = [];
  const orangeFlagMat = new THREE.MeshStandardMaterial({ color: 0xe0502a, roughness: 0.78, side: THREE.DoubleSide });
  const tealFlagMat = new THREE.MeshStandardMaterial({ color: 0x168a7c, roughness: 0.78, side: THREE.DoubleSide });

  for (let s = 28; s < track.totalLength - 35; s += 38) {
    if (s > TUNNEL_START_S - 18 && s < TUNNEL_END_S + 18) continue;
    const f = track.getFrameAt(s);
    const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
    const q = new THREE.Quaternion().setFromRotationMatrix(basis);

    for (const side of [-1, 1]) {
      const poleP = f.pos.clone().addScaledVector(f.right, side * (HALF_ROAD + 1.35));
      const poleQ = q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), side < 0 ? 0 : Math.PI));
      tmpM.compose(poleP, poleQ, tmpS);
      lampPoleMats.push(tmpM.clone());

      const headP = poleP.clone().addScaledVector(f.right, -side * 1.9).addScaledVector(f.up, 9.5);
      tmpM.compose(headP, q, tmpS);
      lampHeadMats.push(tmpM.clone());
      lampBeamMats.push(tmpM.clone());
    }

    if ((s < TUNNEL_START_S - 30 || (s > BRIDGE_END_S - 30 && s < BAY_END_S + 80)) && Math.floor(s / 38) % 2 === 0) {
      for (const side of [-1, 1]) {
        const fp = f.pos.clone().addScaledVector(f.right, side * (HALF_ROAD + 2.4));
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.105, 7.2, 8), steelMat);
        pole.position.set(fp.x, fp.y + 3.6, fp.z);
        worldGroup.add(pole);

        const banner = new THREE.Mesh(
          new THREE.PlaneGeometry(1.15, 4.4),
          (Math.floor(s / 38) + (side > 0 ? 1 : 0)) % 2 === 0 ? orangeFlagMat : tealFlagMat
        );
        banner.position.set(fp.x + f.right.x * -side * 0.65, fp.y + 4.9, fp.z + f.right.z * -side * 0.65);
        banner.quaternion.copy(q);
        worldGroup.add(banner);
        flags.push({ mesh: banner, baseQuat: q.clone(), phase: s * 0.13 + side });
      }
    }
  }

  const lampPostGeo = new THREE.BoxGeometry(0.22, 9.6, 0.22);
  lampPostGeo.translate(0, 4.8, 0);
  const lampArmGeo = new THREE.BoxGeometry(2.1, 0.18, 0.18);
  lampArmGeo.translate(1.0, 9.6, 0);
  const lampPoleInst = new THREE.InstancedMesh(lampPostGeo, darkSteelMat, lampPoleMats.length);
  const lampArmInst = new THREE.InstancedMesh(lampArmGeo, darkSteelMat, lampPoleMats.length);
  const lampHeadInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1.08, 0.16, 0.44), warmLightMat, lampHeadMats.length);
  const lConeGeo = createVolumetricConeGeo(0.45, 3.6, 9.2);
  const lConeMat = makeVolumetricBeamMat(0xffd796, 0.042);
  const lConeInst = new THREE.InstancedMesh(lConeGeo, lConeMat, lampBeamMats.length);

  lampPoleMats.forEach((m, i) => {
    lampPoleInst.setMatrixAt(i, m);
    lampArmInst.setMatrixAt(i, m);
  });
  lampHeadMats.forEach((m, i) => lampHeadInst.setMatrixAt(i, m));
  lampBeamMats.forEach((m, i) => lConeInst.setMatrixAt(i, m));
  worldGroup.add(lampPoleInst, lampArmInst, lampHeadInst, lConeInst);

  // Reflective HDR-emissive yellow chevron signs on curve outsides
  for (let s = 40; s < track.totalLength - 40; s += 18) {
    if (s > TUNNEL_START_S && s < TUNNEL_END_S) continue;
    const f = track.getFrameAt(s);
    if (Math.abs(f.curvature) < 0.0014) continue;
    const outside = f.curvature > 0 ? -1 : 1;
    const pos = f.pos.clone().addScaledVector(f.right, outside * (HALF_ROAD + 1.45)).addScaledVector(f.up, 2.2);
    const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
    const q = new THREE.Quaternion().setFromRotationMatrix(basis);
    tmpM.compose(pos, q, tmpS);
    if (f.curvature > 0) chevronRightMats.push(tmpM.clone());
    else chevronLeftMats.push(tmpM.clone());
  }
  const chevGeo = new THREE.BoxGeometry(1.48, 1.48, 0.14);
  if (chevronRightMats.length > 0) {
    const mat = new THREE.MeshStandardMaterial({
      map: textures.chevronMap,
      emissive: 0xffd020,
      emissiveMap: textures.chevronEmissiveMap,
      emissiveIntensity: 1.15,
      roughness: 0.35,
    });
    const inst = new THREE.InstancedMesh(chevGeo, mat, chevronRightMats.length);
    chevronRightMats.forEach((m, i) => inst.setMatrixAt(i, m));
    worldGroup.add(inst);
  }
  if (chevronLeftMats.length > 0) {
    const mat = new THREE.MeshStandardMaterial({
      map: textures.chevronFlipMap,
      emissive: 0xffd020,
      emissiveMap: textures.chevronEmissiveFlipMap,
      emissiveIntensity: 1.15,
      roughness: 0.35,
    });
    const inst = new THREE.InstancedMesh(chevGeo, mat, chevronLeftMats.length);
    chevronLeftMats.forEach((m, i) => inst.setMatrixAt(i, m));
    worldGroup.add(inst);
  }

  // Helper: exact minimum horizontal distance from any world (x, z) to the full track centerline
  const minDistToTrack = (wx: number, wz: number): number => {
    let bestSq = Infinity;
    for (let i = 0; i < track.samples.length; i += 2) {
      const p = track.samples[i].pos;
      const dx = wx - p.x;
      const dz = wz - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestSq) bestSq = dSq;
    }
    return Math.sqrt(bestSq);
  };

  // Corrugated weathered shipping containers (strictly >= 26m clear of road)
  const containerColors = [0xb83c24, 0x1a5682, 0xc7991e, 0x1b6e60];
  for (let i = 0; i < 12; i++) {
    const s = 40 + i * 26;
    const side = i % 3 === 0 ? 1 : -1;
    const f = track.getFrameAt(s);
    const bx = f.pos.x + f.right.x * side * 30;
    const bz = f.pos.z + f.right.z * side * 30;
    if (minDistToTrack(bx, bz) < 26) continue;
    const cMat = new THREE.MeshStandardMaterial({
      color: containerColors[i % containerColors.length],
      normalMap: textures.containerNormal,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughnessMap: textures.containerRoughness,
      roughness: 0.9,
      metalness: 0.32,
    });
    const box = new THREE.Mesh(new THREE.BoxGeometry(6.5, 4.4, 15.0), cMat);
    box.position.set(bx, -3 + (i % 2) * 4.5, bz);
    box.receiveShadow = true;
    worldGroup.add(box);
  }

  // Skeletal lattice-boom harbour cranes (strictly >= 70m clear of road, grounded on concrete pier plinths)
  for (const s of [160, 290]) {
    const f = track.getFrameAt(s);
    const cx = f.pos.x - 105;
    const cz = f.pos.z;
    if (minDistToTrack(cx, cz) < 70) continue;
    const crane = new THREE.Group();
    crane.position.set(cx, -10, cz);
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(10, 6, 10), concreteMat);
    plinth.position.set(0, -1, 0);
    crane.add(plinth);

    // 4-chord lattice mast
    for (const dx of [-1.2, 1.2]) {
      for (const dz of [-1.2, 1.2]) {
        const chord = new THREE.Mesh(new THREE.BoxGeometry(0.45, 44, 0.45), bridgeRedMat);
        chord.position.set(dx, 22, dz);
        crane.add(chord);
      }
    }
    for (let y = 4; y < 44; y += 6) {
      const collar = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.35, 2.8), bridgeRedMat);
      collar.position.y = y;
      crane.add(collar);
    }
    // Boom girder chords
    const boomGroup = new THREE.Group();
    boomGroup.position.set(12, 42, 0);
    boomGroup.rotation.z = 0.2;
    for (const by of [-0.9, 0.9]) {
      for (const bz of [-0.9, 0.9]) {
        const bChord = new THREE.Mesh(new THREE.BoxGeometry(36, 0.38, 0.38), bridgeRedMat);
        bChord.position.set(0, by, bz);
        boomGroup.add(bChord);
      }
    }
    const craneBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 8, 8), beacons);
    craneBeacon.position.set(18, 1.4, 0);
    boomGroup.add(craneBeacon);
    crane.add(boomGroup);
    worldGroup.add(crane);
  }

  // ---------- 8. RIDGED-NOISE ALPINE MOUNTAINS & GROUNDED 3-TIER PINE FOREST (ZERO TRACK OVERLAP!) ----------
  const rockMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.rockMap,
    normalMap: textures.rockNormal,
    normalScale: new THREE.Vector2(0.60, 0.60),
    roughnessMap: textures.rockRoughness,
    roughness: 1.0,
    metalness: 0.02,
    vertexColors: true,
    envMapIntensity: 0.32,
  });

  const pineTrunkGeo = new THREE.CylinderGeometry(0.28, 0.56, 5.2, 6);
  pineTrunkGeo.translate(0, 2.4, 0);
  const pineLowGeo = new THREE.ConeGeometry(3.8, 7.6, 8);
  pineLowGeo.translate(0, 5.6, 0);
  const pineMidGeo = new THREE.ConeGeometry(2.9, 6.8, 8);
  pineMidGeo.translate(0, 9.2, 0);
  const pineTopGeo = new THREE.ConeGeometry(1.9, 6.0, 8);
  pineTopGeo.translate(0, 12.6, 0);

  const pineTrunkMat = new THREE.MeshStandardMaterial({ color: 0x3a2b1e, roughness: 0.94 });
  const pineLowMat = new THREE.MeshStandardMaterial({ color: 0x1c3629, roughness: 0.88, envMapIntensity: 0.3 });
  const pineTopMat = new THREE.MeshStandardMaterial({ color: 0x264836, roughness: 0.86, envMapIntensity: 0.35 });

  const treeMatrices: THREE.Matrix4[] = [];
  const placedMountains: { x: number; z: number; maxR: number }[] = [];

  let seed = 42;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Multi-octave Ridged Noise sculpted mountains kept STRICTLY far in the background (>= 72m outside track!)
  const addMountain = (x: number, yBase: number, z: number, radius: number, height: number, addTrees: boolean) => {
    const maxOuterR = radius * 1.18;
    // Reject any mountain whose skirt would come closer than 72m to ANY point on the circuit
    if (minDistToTrack(x, z) - maxOuterR < 72) return;

    placedMountains.push({ x, z, maxR: maxOuterR });
    const geo = new THREE.SphereGeometry(1, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.56);
    const posAttr = geo.attributes.position;
    const colors: number[] = [];

    const evalDisplaced = (ux: number, uy: number, uz: number): { px: number; py: number; pz: number; ridge: number } => {
      const rNoise = ridgedFbm3(ux * 1.65 + x * 0.013, uy * 1.4, uz * 1.65 + z * 0.013, 4);
      const radial = Math.hypot(ux, uz);
      const ridgeShape = 0.72 + rNoise * 0.58;
      const peakLift = Math.pow(Math.max(0, uy), 1.35) * rNoise * 0.55;
      const px = ux * radius * (0.86 + rNoise * 0.24);
      const pz = uz * radius * (0.86 + rNoise * 0.24);
      const py = uy * height * (ridgeShape * 0.78 + peakLift) * Math.max(0.25, 1.0 - Math.max(0, radial - 0.85) * 0.4);
      return { px, py, pz, ridge: rNoise };
    };

    const colRock = new THREE.Color(0x3a3f42);
    const colMoss = new THREE.Color(0x2a4030);
    const colAlpine = new THREE.Color(0x4c5450);
    const colSunTip = new THREE.Color(0x6d6152);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < posAttr.count; i++) {
      const ux = posAttr.getX(i);
      const uy = posAttr.getY(i);
      const uz = posAttr.getZ(i);
      const d = evalDisplaced(ux, uy, uz);
      posAttr.setXYZ(i, d.px, d.py, d.pz);

      const hNorm = Math.min(1, d.py / Math.max(1, height));
      tmpCol.copy(colRock).lerp(colMoss, THREE.MathUtils.clamp((1 - hNorm) * 1.15 - d.ridge * 0.3, 0, 1));
      if (hNorm > 0.45) tmpCol.lerp(colAlpine, THREE.MathUtils.clamp((hNorm - 0.45) * 1.6, 0, 0.75));
      if (hNorm > 0.78) tmpCol.lerp(colSunTip, THREE.MathUtils.clamp((hNorm - 0.78) * 2.4, 0, 0.55));
      colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
    }

    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, rockMat);
    m.position.set(x, yBase, z);
    m.receiveShadow = true;
    worldGroup.add(m);

    if (addTrees) {
      const count = 34;
      for (let i = 0; i < count; i++) {
        const ang = rand() * Math.PI * 2;
        const frac = 0.24 + rand() * 0.54;
        const ux = Math.cos(ang) * frac;
        const uz = Math.sin(ang) * frac;
        const uy = Math.sqrt(Math.max(0.01, 1 - frac * frac));
        const d = evalDisplaced(ux, uy, uz);
        const tx = x + d.px;
        const tz = z + d.pz;
        if (minDistToTrack(tx, tz) < HALF_ROAD + 22) continue;
        const sc = 0.78 + rand() * 0.92;
        tmpM.compose(
          new THREE.Vector3(tx, yBase + d.py - 1.8, tz),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * Math.PI * 2),
          new THREE.Vector3(sc, sc, sc)
        );
        treeMatrices.push(tmpM.clone());
      }
    }
  };

  // Push mountains cleanly outward to frame the horizon (zero road overlaps, opens up Bay planar water!)
  for (let s = 480; s < track.totalLength + 240; s += 210) {
    const f = track.getFrameAt(Math.min(s, track.totalLength - 10));
    const inMountain = s >= MOUNTAIN_START_S - 120 && s <= MOUNTAIN_END_S + 200;

    if (s < BRIDGE_START_S - 40 || s > BAY_END_S - 80) {
      const dist = inMountain ? 245 + rand() * 45 : 310 + rand() * 85;
      const rad = inMountain ? 105 + rand() * 28 : 135 + rand() * 42;
      const h = inMountain ? 92 + rand() * 48 : 112 + rand() * 54;
      addMountain(f.pos.x - f.right.x * dist, -14, f.pos.z - f.right.z * dist, rad, h, true);
    }

    if (inMountain) {
      const dist = 250 + rand() * 50;
      const rad = 102 + rand() * 28;
      const h = 95 + rand() * 45;
      addMountain(f.pos.x + f.right.x * dist, -14, f.pos.z + f.right.z * dist, rad, h, true);
    }
  }

  const trunkInst = new THREE.InstancedMesh(pineTrunkGeo, pineTrunkMat, treeMatrices.length);
  const lowInst = new THREE.InstancedMesh(pineLowGeo, pineLowMat, treeMatrices.length);
  const midInst = new THREE.InstancedMesh(pineMidGeo, pineTopMat, treeMatrices.length);
  const topInst = new THREE.InstancedMesh(pineTopGeo, pineTopMat, treeMatrices.length);
  treeMatrices.forEach((m, i) => {
    trunkInst.setMatrixAt(i, m);
    lowInst.setMatrixAt(i, m);
    midInst.setMatrixAt(i, m);
    topInst.setMatrixAt(i, m);
  });
  worldGroup.add(trunkInst, lowInst, midInst, topInst);

  // ---------- 9. SKYSCRAPER CITY SKYLINE (far in background, grounded on concrete seawall plinths) ----------
  const cityMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.buildingMap,
    emissive: 0xffffff,
    emissiveMap: textures.buildingEmissive,
    emissiveIntensity: 0.42,
    roughnessMap: textures.buildingRoughness,
    roughness: 0.85,
    metalness: 0.48,
    envMapIntensity: 0.85,
  });
  const cityLocations = [
    { x: 460, z: -720 },
    { x: 490, z: -1620 },
    { x: -340, z: -2220 },
    { x: 430, z: -2580 },
  ];
  for (const cluster of cityLocations) {
    let placedAny = false;
    for (let i = 0; i < 10; i++) {
      const w = 18 + rand() * 26;
      const h = 48 + rand() * 98;
      const d = 18 + rand() * 26;
      const bx = cluster.x + (rand() - 0.5) * 140;
      const bz = cluster.z + (rand() - 0.5) * 140;

      // Ensure every skyscraper stays strictly far from the track AND outside every mountain!
      if (minDistToTrack(bx, bz) < 220) continue;
      const footR = Math.max(w, d) * 0.85;
      if (placedMountains.some((m) => Math.hypot(bx - m.x, bz - m.z) < m.maxR + footR)) continue;

      const bldg = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), cityMat);
      bldg.position.set(bx, h * 0.5 - 10.5, bz);
      worldGroup.add(bldg);
      placedAny = true;

      // Stepped architectural crown / mechanical penthouse
      const crown = new THREE.Mesh(new THREE.BoxGeometry(w * 0.62, 6 + rand() * 8, d * 0.62), darkSteelMat);
      crown.position.set(bx, h - 7.5, bz);
      worldGroup.add(crown);

      if (h > 105) {
        const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.55, 22, 6), steelMat);
        spire.position.set(bx, h + 5.5, bz);
        worldGroup.add(spire);
        const topBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.85, 8, 6), beacons);
        topBeacon.position.set(bx, h + 16.5, bz);
        worldGroup.add(topBeacon);
      }
    }
    if (placedAny) {
      const island = new THREE.Mesh(new THREE.BoxGeometry(205, 18, 205), concreteMat);
      island.position.set(cluster.x, -17.5, cluster.z);
      worldGroup.add(island);
    }
  }

  // ---------- 10. TEARDROP HOT AIR BALLOONS (Lathe envelope + burner glow + rigging) ----------
  const balloonDefs = [
    { x: -65, y: 88, z: -560, colorA: 0xe8643a, colorB: 0xf4eee6 },
    { x: 255, y: 102, z: -1160, colorA: 0x3b86a8, colorB: 0xf5d48a },
    { x: 38, y: 95, z: -1780, colorA: 0xd87a4a, colorB: 0xefe7dd },
    { x: -110, y: 112, z: -2340, colorA: 0x2da192, colorB: 0xf8e7c5 },
    { x: 235, y: 96, z: -2720, colorA: 0xe55d34, colorB: 0x7cb7d4 },
  ];

  // Classic teardrop hot-air balloon Lathe profile
  const envProfile = [
    new THREE.Vector2(2.1, -13.5),
    new THREE.Vector2(5.2, -9.5),
    new THREE.Vector2(9.8, -3.5),
    new THREE.Vector2(12.2, 2.5),
    new THREE.Vector2(11.6, 8.2),
    new THREE.Vector2(8.0, 12.8),
    new THREE.Vector2(3.4, 15.2),
    new THREE.Vector2(0.01, 15.8),
  ];

  for (let i = 0; i < balloonDefs.length; i++) {
    const bd = balloonDefs[i];
    const g = new THREE.Group();
    const envGeo = new THREE.LatheGeometry(envProfile, 24);
    const pos = envGeo.attributes.position;
    const colA = new THREE.Color(bd.colorA);
    const colB = new THREE.Color(bd.colorB);
    const colors: number[] = [];
    for (let v = 0; v < pos.count; v++) {
      const ang = Math.atan2(pos.getZ(v), pos.getX(v));
      const stripe = Math.floor(((ang + Math.PI) / (Math.PI * 2)) * 10) % 2 === 0;
      const c = stripe ? colA : colB;
      colors.push(c.r, c.g, c.b);
    }
    envGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    envGeo.computeVertexNormals();

    const env = new THREE.Mesh(
      envGeo,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.0 })
    );
    const burner = new THREE.Mesh(new THREE.SphereGeometry(1.1, 8, 8), warmLightMat);
    burner.position.y = -13.2;
    const basket = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 2.8, 3.2),
      new THREE.MeshStandardMaterial({ color: 0x4b3b2e, roughness: 0.92 })
    );
    basket.position.y = -18.5;
    g.add(env, burner, basket);
    for (const cx of [-1.4, 1.4]) {
      for (const cz of [-1.4, 1.4]) {
        const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 5.2, 4), darkSteelMat);
        rope.position.set(cx, -15.6, cz);
        g.add(rope);
      }
    }

    g.position.set(bd.x, bd.y, bd.z);
    worldGroup.add(g);
    balloons.push({ group: g, baseY: bd.y, phase: i * 1.7, drift: 0.4 + i * 0.08 });
  }

  const waterUniforms = (waterReflector.material as THREE.ShaderMaterial).uniforms;

  const setTunnelMix = (mix: number) => {
    // Rich dark wet tarmac inside tunnel reflecting neon instead of daylight sky!
    roadMat.envMapIntensity = 0.28 * (1 - mix) + 0.08 * mix;
    waterUniforms.uFogDensity.value = 0.00048 + mix * 0.0021;
    fallbackWaterMat.uniforms.uFogDensity.value = 0.00048 + mix * 0.0021;
  };

  const setReflectorVisible = (visible: boolean) => {
    waterReflector.visible = visible;
    fallbackWater.visible = !visible;
  };

  const flagTmpQ = new THREE.Quaternion();
  const yAxis = new THREE.Vector3(0, 1, 0);

  const update = (time: number, dt: number, camPos: THREE.Vector3) => {
    sunFlare.position.copy(camPos).addScaledVector(track.sunDir, 1200);
    waterUniforms.uTime.value = time;
    if (fallbackWater.visible) {
      fallbackWaterMat.uniforms.uTime.value = time;
    }

    // Pulse red aviation warning beacons smoothly
    beacons.emissiveIntensity = 1.6 + Math.pow(Math.sin(time * 2.8) * 0.5 + 0.5, 4.0) * 5.2;

    for (let i = 0; i < fanRotors.length; i++) {
      fanRotors[i].rotation.z += dt * (8.5 + (i % 3) * 1.2);
    }

    for (const b of balloons) {
      b.group.position.y = b.baseY + Math.sin(time * b.drift + b.phase) * 3.8;
      b.group.rotation.y = Math.sin(time * 0.15 + b.phase) * 0.25;
    }

    // Fixed flag flutter (no accumulated rotation drift!)
    for (const fl of flags) {
      flagTmpQ.setFromAxisAngle(yAxis, Math.sin(time * 4.6 + fl.phase) * 0.12);
      fl.mesh.quaternion.copy(fl.baseQuat).multiply(flagTmpQ);
      fl.mesh.scale.x = 0.92 + 0.12 * Math.sin(time * 5.4 + fl.phase);
    }
  };

  return {
    roadMat,
    fanRotors,
    balloons,
    flags,
    sunFlare,
    beacons,
    setTunnelMix,
    setReflectorVisible,
    update,
  };
}
