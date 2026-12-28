import * as THREE from 'three';
import type { GameTextures } from './textures';

export interface CarLivery {
  bodyHex: number;
  stripeHex: number;
  pinStripeHex: number;
  accentHex: number;
  isPlayer?: boolean;
  plate?: boolean;
}

export interface CarVisual {
  root: THREE.Group;
  bodyTilt: THREE.Group;
  wheels: THREE.Object3D[];
  frontWheelPivots: THREE.Object3D[];
  tailLightMat: THREE.MeshStandardMaterial;
  brakeStripMat: THREE.MeshStandardMaterial;
  flameGroups: THREE.Group[];
  flameMats: THREE.MeshBasicMaterial[];
  tailGlowMesh: THREE.Mesh;
  tailGlowMat: THREE.MeshBasicMaterial;
  updateEffects: (dt: number, speedMs: number, steer: number, braking: boolean, nitro: boolean, time: number) => void;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Evaluate sculpted supercar half-width, shoulder height, center height, and bottom clearance at station t in [0..1]
// z goes from -2.26 (front nose tip) to +2.24 (rear fascia)
interface BodyStation {
  z: number;
  halfWidth: number;
  shoulderY: number;
  centerY: number;
  bottomY: number;
  crownY: number;
  cabinWidth: number;
  archCut: number;
}

function evalStation(z: number): BodyStation {
  // Base width: tapered wedge nose -> wide front fender -> pinched waist -> wide muscular rear haunch -> tapered tail
  const noseTaper = smoothstep(-2.28, -1.65, z);
  const frontFlare = Math.exp(-Math.pow((z + 1.32) / 0.56, 2)) * 0.14;
  const waistPinch = Math.exp(-Math.pow((z + 0.10) / 0.62, 2)) * 0.11;
  const rearFlare = Math.exp(-Math.pow((z - 1.24) / 0.68, 2)) * 0.21;
  const tailTaper = 1.0 - smoothstep(1.88, 2.26, z) * 0.085;
  const halfWidth = (0.72 + 0.26 * noseTaper + frontFlare - waistPinch + rearFlare) * tailTaper;

  // Shoulder / fender crown height
  const hoodRise = smoothstep(-2.26, -1.15, z) * 0.34;
  const frontArchBump = Math.exp(-Math.pow((z + 1.32) / 0.48, 2)) * 0.095;
  const rearArchBump = Math.exp(-Math.pow((z - 1.24) / 0.62, 2)) * 0.16;
  const tailEdge = smoothstep(1.65, 2.24, z) * 0.04;
  const shoulderY = 0.36 + hoodRise + frontArchBump + rearArchBump - tailEdge;

  // Centerline deck height (lower between fenders at front hood, rising cleanly across rear deck)
  const centerY =
    z < -0.9
      ? 0.34 + smoothstep(-2.26, -1.0, z) * 0.32
      : 0.66 + Math.exp(-Math.pow((z - 0.55) / 1.15, 2)) * 0.17 + smoothstep(1.3, 2.24, z) * 0.08;

  // Cabin roof profile (only peaks between -0.95 and +1.25)
  const cabFront = smoothstep(-1.02, -0.32, z);
  const cabRear = 1.0 - smoothstep(0.18, 1.38, z);
  const cabinFactor = cabFront * cabRear;
  const crownY = centerY + cabinFactor * 0.44;
  const cabinWidth = 0.46 + cabinFactor * 0.18 + Math.exp(-Math.pow((z + 0.1) / 0.65, 2)) * 0.04;

  // Recessed wheel well cutout clearance on outer flank
  const fArch = Math.max(0, 1.0 - Math.pow((z + 1.36) / 0.42, 2));
  const rArch = Math.max(0, 1.0 - Math.pow((z - 1.28) / 0.45, 2));
  const archCut = Math.max(fArch, rArch);

  const bottomY = 0.21 + smoothstep(1.92, 2.24, z) * 0.08 + (1.0 - noseTaper) * 0.05;
  return { z, halfWidth, shoulderY, centerY, bottomY, crownY, cabinWidth, archCut };
}

/**
 * High-poly parametric lofted supercar lower body shell (smooth curved fenders, doors, waist, rear haunches)
 */
function makeSculptedLowerBody(): THREE.BufferGeometry {
  const stations = 34;
  const zMin = -2.26;
  const zMax = 2.24;
  // Cross-section from right-bottom around over deck to left-bottom (symmetric, 16 segments)
  const ringPts = 18;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= stations; i++) {
    const u = i / stations;
    const z = zMin + (zMax - zMin) * u;
    const st = evalStation(z);

    for (let j = 0; j <= ringPts; j++) {
      // s in [-1..1]: -1 = left bottom, 0 = top center, +1 = right bottom
      const v = j / ringPts;
      const s = v * 2.0 - 1.0;
      const sign = s < 0 ? -1 : 1;
      const ax = Math.abs(s);

      let x = 0;
      let y = 0;
      if (ax < 0.46) {
        // Upper hood / deck crown sloping slightly toward fenders
        const t = ax / 0.46;
        x = sign * t * st.halfWidth * 0.72;
        y = st.centerY + (st.shoulderY - st.centerY) * (t * t * 0.9);
      } else if (ax < 0.74) {
        // Sculpted muscular rounded fender crest rolling into side flank
        const t = (ax - 0.46) / 0.28;
        const ang = t * Math.PI * 0.5;
        x = sign * (st.halfWidth * 0.72 + Math.sin(ang) * st.halfWidth * 0.28);
        const drop = (1.0 - Math.cos(ang)) * 0.16;
        y = st.shoulderY - drop;
      } else {
        // Contoured lower door/haunch tuck-in with sculpted wheel-arch lip raise
        const t = (ax - 0.74) / 0.26;
        const tuck = t * t * 0.095;
        const archIndent = st.archCut * 0.06 * smoothstep(0.15, 0.8, t);
        x = sign * (st.halfWidth - tuck - archIndent);
        const floorY = st.bottomY + st.archCut * 0.22 * (1.0 - Math.max(0, 1 - t * 1.4));
        const flankTop = st.shoulderY - 0.16;
        y = flankTop + (floorY - flankTop) * t;
      }

      positions.push(x, y, z);
      uvs.push(v, u);
    }
  }

  const stride = ringPts + 1;
  for (let i = 0; i < stations; i++) {
    for (let j = 0; j < ringPts; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  // Cap front nose & rear tail cleanly
  const addCap = (stationIdx: number, reverse: boolean) => {
    const base = stationIdx * stride;
    const centerIdx = positions.length / 3;
    const st = evalStation(stationIdx === 0 ? zMin : zMax);
    positions.push(0, (st.centerY + st.bottomY) * 0.5, st.z);
    uvs.push(0.5, stationIdx === 0 ? 0 : 1);
    for (let j = 0; j < ringPts; j++) {
      const a = base + j;
      const b = base + j + 1;
      if (reverse) indices.push(centerIdx, b, a);
      else indices.push(centerIdx, a, b);
    }
  };
  addCap(0, true);
  addCap(stations, false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Flush curved racing stripe ribbon hugging the exact parametric body + canopy curve
 */
function makeContourStripe(
  zStart: number,
  zEnd: number,
  halfW: number,
  xOffset: number,
  useCanopy: boolean,
  yLift = 0.011
): THREE.BufferGeometry {
  const segs = 20;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const z = zStart + (zEnd - zStart) * u;
    const st = evalStation(z);
    const yBase = useCanopy ? st.crownY : st.centerY;
    for (const side of [-1, 1]) {
      const x = xOffset + side * halfW;
      const t = Math.min(1, Math.abs(x) / Math.max(0.2, st.halfWidth * 0.72));
      const yCurve = useCanopy ? -t * t * 0.025 : (st.shoulderY - st.centerY) * (t * t * 0.9);
      positions.push(x, yBase + yCurve + yLift, z);
      uvs.push(side < 0 ? 0 : 1, u);
    }
    if (i < segs) {
      const a = i * 2;
      indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpted teardrop fastback greenhouse / canopy shell
 */
function makeCanopyGeometry(): THREE.BufferGeometry {
  const stations = 20;
  const zMin = -1.04;
  const zMax = 1.44;
  const ringPts = 14;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= stations; i++) {
    const u = i / stations;
    const z = zMin + (zMax - zMin) * u;
    const st = evalStation(z);
    const env = Math.sin(u * Math.PI);
    const hw = 0.24 + st.cabinWidth * Math.pow(env, 0.42) * 0.72;
    const baseY = st.centerY - 0.02;
    const peakY = st.crownY;

    for (let j = 0; j <= ringPts; j++) {
      const v = j / ringPts;
      const theta = v * Math.PI; // 0 = right, PI/2 = top, PI = left
      const x = Math.cos(theta) * hw;
      const h = Math.pow(Math.sin(theta), 0.72);
      const y = baseY + (peakY - baseY) * h;
      positions.push(x, y, z);
      uvs.push(v, u);
    }
  }

  const stride = ringPts + 1;
  for (let i = 0; i < stations; i++) {
    for (let j = 0; j < ringPts; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Real cambered airfoil GT rear wing geometry
 */
function makeAirfoilWing(span: number, chord: number, thickness: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-chord * 0.5, 0.02);
  s.bezierCurveTo(-chord * 0.15, -thickness * 0.75, chord * 0.25, -thickness * 0.4, chord * 0.5, 0.055);
  s.lineTo(chord * 0.5, 0.078);
  s.bezierCurveTo(chord * 0.18, thickness * 0.45, -chord * 0.22, thickness * 0.65, -chord * 0.5, 0.042);
  s.closePath();

  const geo = new THREE.ExtrudeGeometry(s, {
    depth: span,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
    curveSegments: 10,
  });
  geo.translate(0, 0, -span * 0.5);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Rounded beveled 3D OLED taillight ring housing (replaces flat tilted boxes)
 */
function makeOledRingGeometry(w: number, h: number, r: number, thick: number, depth: number): THREE.BufferGeometry {
  const rr = (shape: THREE.Shape | THREE.Path, hw: number, hh: number, rad: number) => {
    shape.moveTo(-hw + rad, -hh);
    shape.lineTo(hw - rad, -hh);
    shape.quadraticCurveTo(hw, -hh, hw, -hh + rad);
    shape.lineTo(hw, hh - rad);
    shape.quadraticCurveTo(hw, hh, hw - rad, hh);
    shape.lineTo(-hw + rad, hh);
    shape.quadraticCurveTo(-hw, hh, -hw, hh - rad);
    shape.lineTo(-hw, -hh + rad);
    shape.quadraticCurveTo(-hw, -hh, -hw + rad, -hh);
  };
  const outer = new THREE.Shape();
  rr(outer, w * 0.5, h * 0.5, r);
  const hole = new THREE.Path();
  rr(hole, w * 0.5 - thick, h * 0.5 - thick, Math.max(0.005, r - thick * 0.5));
  outer.holes.push(hole);

  const geo = new THREE.ExtrudeGeometry(outer, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
    curveSegments: 6,
  });
  geo.center();
  return geo;
}

/**
 * High-poly rounded tire profile via LatheGeometry (subtle shoulder curve + rim seat)
 */
function makeTireGeometry(radius: number, width: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const rInner = radius * 0.68;
  const rShoulder = radius * 0.96;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(rInner, -hw * 0.88),
    new THREE.Vector2(rInner + (rShoulder - rInner) * 0.55, -hw),
    new THREE.Vector2(rShoulder, -hw * 0.96),
    new THREE.Vector2(radius, -hw * 0.80),
    new THREE.Vector2(radius, hw * 0.80),
    new THREE.Vector2(rShoulder, hw * 0.96),
    new THREE.Vector2(rInner + (rShoulder - rInner) * 0.55, hw),
    new THREE.Vector2(rInner, hw * 0.88),
  ];
  const geo = new THREE.LatheGeometry(pts, 28);
  geo.rotateZ(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function makeRoundedBox(w: number, h: number, d: number, r = 0.04): THREE.ExtrudeGeometry {
  const hw = w * 0.5 - r;
  const hh = h * 0.5 - r;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, -hh - r);
  shape.lineTo(hw, -hh - r);
  shape.quadraticCurveTo(hw + r, -hh - r, hw + r, -hh);
  shape.lineTo(hw + r, hh);
  shape.quadraticCurveTo(hw + r, hh + r, hw, hh + r);
  shape.lineTo(-hw, hh + r);
  shape.quadraticCurveTo(-hw - r, hh + r, -hw - r, hh);
  shape.lineTo(-hw - r, -hh);
  shape.quadraticCurveTo(-hw - r, -hh - r, -hw, -hh - r);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: d,
    bevelEnabled: true,
    bevelThickness: r * 0.45,
    bevelSize: r * 0.45,
    bevelSegments: 2,
    curveSegments: 5,
  });
  geo.center();
  return geo;
}

// Cache shared high-poly geometries so all 4 supercars share GPU buffers
let cachedBodyGeo: THREE.BufferGeometry | null = null;
let cachedCanopyGeo: THREE.BufferGeometry | null = null;
let cachedWingGeo: THREE.BufferGeometry | null = null;
let cachedOledGeo: THREE.BufferGeometry | null = null;
let cachedTireFront: THREE.BufferGeometry | null = null;
let cachedTireRear: THREE.BufferGeometry | null = null;

export function buildSupercar(livery: CarLivery, textures: GameTextures): CarVisual {
  const root = new THREE.Group();
  const bodyTilt = new THREE.Group();
  root.add(bodyTilt);

  if (!cachedBodyGeo) cachedBodyGeo = makeSculptedLowerBody();
  if (!cachedCanopyGeo) cachedCanopyGeo = makeCanopyGeometry();
  if (!cachedWingGeo) cachedWingGeo = makeAirfoilWing(2.14, 0.34, 0.042);
  if (!cachedOledGeo) cachedOledGeo = makeOledRingGeometry(0.18, 0.125, 0.032, 0.025, 0.03);
  if (!cachedTireFront) cachedTireFront = makeTireGeometry(0.33, 0.30);
  if (!cachedTireRear) cachedTireRear = makeTireGeometry(0.35, 0.37);

  // ---------- PBR AUTOMOTIVE MATERIALS ----------
  const paintMat = new THREE.MeshPhysicalMaterial({
    color: livery.bodyHex,
    metalness: livery.isPlayer ? 0.68 : 0.56,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.35,
  });

  const stripeMat = new THREE.MeshPhysicalMaterial({
    color: livery.stripeHex,
    metalness: 0.52,
    roughness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.25,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });

  const pinStripeMat = new THREE.MeshPhysicalMaterial({
    color: livery.pinStripeHex,
    metalness: 0.28,
    roughness: 0.2,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });

  const carbonMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: textures.carbonMap,
    normalMap: textures.carbonNormal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: textures.carbonRoughness,
    roughness: 0.9,
    metalness: 0.35,
    clearcoat: 0.85,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.1,
  });

  const darkTrimMat = new THREE.MeshStandardMaterial({
    color: 0x0b0e14,
    metalness: 0.18,
    roughness: 0.68,
  });

  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0a1422,
    metalness: 0.12,
    roughness: 0.03,
    clearcoat: 1.0,
    clearcoatRoughness: 0.015,
    reflectivity: 1.0,
    envMapIntensity: 1.85,
    transparent: true,
    opacity: 0.92,
  });

  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xdce4ee,
    metalness: 0.96,
    roughness: 0.12,
    envMapIntensity: 1.6,
  });

  const heatBlueTiMat = new THREE.MeshStandardMaterial({
    color: 0x5c7aa8,
    metalness: 0.94,
    roughness: 0.18,
  });

  const exhaustInnerMat = new THREE.MeshBasicMaterial({ color: 0x040508 });

  // HDR emissive materials (>1.0 triggers clean UnrealBloomPass halos!)
  const tailLightMat = new THREE.MeshStandardMaterial({
    color: 0x3a0202,
    emissive: 0xff0c0a,
    emissiveIntensity: 2.75,
    roughness: 0.14,
    metalness: 0.08,
  });
  const brakeStripMat = new THREE.MeshStandardMaterial({
    color: 0x3d0402,
    emissive: 0xff1c0c,
    emissiveIntensity: 2.35,
    roughness: 0.14,
  });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xfff0d0,
    emissiveIntensity: 2.9,
    roughness: 0.08,
  });

  // Soft feathered oval ground contact shadow (augments real PCFSoftShadowMap for rich tire contact!)
  const shadowMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(3.05, 5.75),
    new THREE.MeshBasicMaterial({
      map: textures.carShadowMap,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    })
  );
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.set(0, 0.018, 0.04);
  root.add(shadowMesh);

  // Crisp crimson taillight wet-asphalt reflection pool behind car
  const tailGlowMat = new THREE.MeshBasicMaterial({
    map: textures.tailGlowMap,
    transparent: true,
    opacity: livery.isPlayer ? 0.95 : 0.65,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const tailGlowMesh = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 8.2), tailGlowMat);
  tailGlowMesh.rotation.x = -Math.PI / 2;
  tailGlowMesh.position.set(0, 0.032, 4.4);
  root.add(tailGlowMesh);

  // ---------- 1. SCULPTED LOWER BODY ----------
  const bodyMesh = new THREE.Mesh(cachedBodyGeo, paintMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyTilt.add(bodyMesh);

  // ---------- 2. CURVED PANORAMIC GLASS CANOPY + VISIBLE ENGINE BAY ----------
  const canopy = new THREE.Mesh(cachedCanopyGeo, glassMat);
  canopy.castShadow = true;
  canopy.receiveShadow = true;
  bodyTilt.add(canopy);

  // Painted roof spine cap wrapping smoothly across the canopy center
  const roofCap = new THREE.Mesh(makeContourStripe(-0.34, 0.24, 0.36, 0, true, 0.008), paintMat);
  bodyTilt.add(roofCap);

  // Visible twin-intake V10 engine bay hint under rear fastback glass
  const engineBlock = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.72), darkTrimMat);
  engineBlock.position.set(0, 0.84, 0.88);
  engineBlock.rotation.x = 0.22;
  bodyTilt.add(engineBlock);
  for (const side of [-1, 1]) {
    const cover = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.06, 0.66), paintMat);
    cover.position.set(side * 0.24, 0.89, 0.88);
    cover.rotation.x = 0.22;
    bodyTilt.add(cover);
  }

  // ---------- 3. CONTOURED FLUSH RACING STRIPE + PINSTRIPES ----------
  const addStripeRun = (z0: number, z1: number, useCanopy: boolean) => {
    bodyTilt.add(new THREE.Mesh(makeContourStripe(z0, z1, 0.145, 0, useCanopy, 0.012), stripeMat));
    for (const side of [-1, 1]) {
      bodyTilt.add(new THREE.Mesh(makeContourStripe(z0, z1, 0.024, side * 0.195, useCanopy, 0.013), pinStripeMat));
    }
  };
  addStripeRun(-2.14, -1.04, false); // front hood
  addStripeRun(-0.36, 0.28, true);   // roof
  addStripeRun(1.36, 2.20, false);   // rear deck

  // ---------- 4. CARBON AERO (splitter, canards, skirts, intakes, mirrors) ----------
  const splitter = new THREE.Mesh(makeRoundedBox(2.08, 0.048, 0.42, 0.02), carbonMat);
  splitter.position.set(0, 0.185, -2.14);
  splitter.castShadow = true;
  bodyTilt.add(splitter);

  for (const side of [-1, 1]) {
    // Side skirt blade + vertical rear flick
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.055, 2.18), carbonMat);
    skirt.position.set(side * 1.03, 0.20, -0.02);
    skirt.castShadow = true;
    bodyTilt.add(skirt);

    const flick = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.16, 0.28), carbonMat);
    flick.position.set(side * 1.08, 0.27, 0.86);
    bodyTilt.add(flick);

    // Front bumper dive-plane canard
    const canard = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.025, 0.34), carbonMat);
    canard.position.set(side * 0.96, 0.34, -1.96);
    canard.rotation.x = 0.26;
    canard.rotation.z = side * -0.18;
    bodyTilt.add(canard);

    // Sculpted side intake recess
    const intake = new THREE.Mesh(makeRoundedBox(0.10, 0.24, 0.72, 0.03), darkTrimMat);
    intake.position.set(side * 0.94, 0.56, 0.32);
    intake.rotation.y = side * -0.16;
    bodyTilt.add(intake);

    // Teardrop aerodynamic side mirror on tapered stalk
    const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.035, 0.065), carbonMat);
    stalk.position.set(side * 0.86, 0.84, -0.68);
    stalk.rotation.z = side * 0.18;
    bodyTilt.add(stalk);

    const mirrorCap = new THREE.Mesh(new THREE.SphereGeometry(0.095, 14, 10), carbonMat);
    mirrorCap.scale.set(1.22, 0.52, 0.76);
    mirrorCap.position.set(side * 1.01, 0.87, -0.64);
    mirrorCap.castShadow = true;
    bodyTilt.add(mirrorCap);

    // Sculpted DRL LED projector headlights
    const hlBack = new THREE.Mesh(makeRoundedBox(0.38, 0.09, 0.26, 0.025), darkTrimMat);
    hlBack.position.set(side * 0.68, 0.49, -2.06);
    hlBack.rotation.y = side * -0.28;
    hlBack.rotation.x = 0.22;
    bodyTilt.add(hlBack);

    const drl = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.032, 0.06), headlightMat);
    drl.position.set(side * 0.68, 0.495, -2.18);
    drl.rotation.y = side * -0.28;
    bodyTilt.add(drl);
  }

  // ---------- 5. SIGNATURE REAR FASCIA, 3D OLED TAILLIGHTS, DIFFUSER & PLATE ----------
  const rearFascia = new THREE.Mesh(makeRoundedBox(2.02, 0.38, 0.16, 0.035), darkTrimMat);
  rearFascia.position.set(0, 0.58, 2.20);
  bodyTilt.add(rearFascia);

  // Thin vertical rear bumper center stripe lip
  const rearLipStripe = new THREE.Mesh(new THREE.BoxGeometry(0.29, 0.09, 0.035), stripeMat);
  rearLipStripe.position.set(0, 0.785, 2.285);
  bodyTilt.add(rearLipStripe);
  for (const side of [-1, 1]) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.09, 0.036), pinStripeMat);
    p.position.set(side * 0.195, 0.785, 2.285);
    bodyTilt.add(p);
  }

  // Full-width HDR glowing LED signature light bar
  const ledBar = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.030, 0.042), tailLightMat);
  ledBar.position.set(0, 0.705, 2.285);
  bodyTilt.add(ledBar);

  // Additive rear lens bloom halo
  const haloMat = new THREE.SpriteMaterial({
    map: textures.tailGlowMap,
    color: 0xff2218,
    transparent: true,
    opacity: 0.48,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  // 6 beveled 3D rounded OLED taillight rings (3 left, 3 right)
  for (const side of [-1, 1]) {
    const halo = new THREE.Sprite(haloMat);
    halo.position.set(side * 0.68, 0.60, 2.39);
    halo.scale.set(1.05, 0.46, 1);
    bodyTilt.add(halo);

    for (let i = 0; i < 3; i++) {
      const segGroup = new THREE.Group();
      segGroup.position.set(side * (0.43 + i * 0.225), 0.585 + i * 0.012, 2.29);
      segGroup.rotation.z = side * -0.14;
      segGroup.rotation.y = side * -0.06;

      const ring = new THREE.Mesh(cachedOledGeo, tailLightMat);
      segGroup.add(ring);

      const innerLens = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.065, 0.025), darkTrimMat);
      innerLens.position.z = -0.005;
      segGroup.add(innerLens);
      bodyTilt.add(segGroup);
    }

    // Rear lower vent reflector blade
    const vent = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.028, 0.036), brakeStripMat);
    vent.position.set(side * 0.87, 0.40, 2.26);
    vent.rotation.z = side * 0.2;
    bodyTilt.add(vent);
  }

  // Sculpted carbon rear diffuser + 7 tapered aero strakes
  const diffuserBase = new THREE.Mesh(makeRoundedBox(2.04, 0.25, 0.28, 0.03), carbonMat);
  diffuserBase.position.set(0, 0.28, 2.16);
  diffuserBase.castShadow = true;
  bodyTilt.add(diffuserBase);

  for (let i = -3; i <= 3; i++) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.22, 0.34), carbonMat);
    fin.position.set(i * 0.255, 0.23, 2.21);
    fin.rotation.x = -0.16;
    bodyTilt.add(fin);
  }

  // Central F1 pulsing-style rain light
  const rainLight = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.052, 0.042), brakeStripMat);
  rainLight.position.set(0, 0.225, 2.31);
  bodyTilt.add(rainLight);

  // License plate: SOUBHIK 007 with subtle emissive plate illumination
  if (livery.plate) {
    const plateMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.58, 0.145),
      new THREE.MeshStandardMaterial({
        map: textures.plateMap,
        emissive: 0xffffff,
        emissiveMap: textures.plateEmissiveMap,
        emissiveIntensity: 0.72,
        roughness: 0.3,
        metalness: 0.2,
      })
    );
    plateMesh.position.set(0, 0.37, 2.295);
    bodyTilt.add(plateMesh);
  }

  // ---------- 6. QUAD TITANIUM EXHAUSTS + PLASMA NITRO FLAMES ----------
  const flameGroups: THREE.Group[] = [];
  const flameMats: THREE.MeshBasicMaterial[] = [];
  for (const ex of [-0.64, -0.44, 0.44, 0.64]) {
    const tipGroup = new THREE.Group();
    tipGroup.position.set(ex, 0.34, 2.26);

    // Outer double-walled chrome bevelled cylinder
    const outerPipe = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.092, 0.18, 22, 1, true), chromeMat);
    outerPipe.rotation.x = Math.PI / 2;
    outerPipe.material.side = THREE.DoubleSide;
    tipGroup.add(outerPipe);

    // Heat-blued titanium exhaust lip ring
    const lip = new THREE.Mesh(new THREE.TorusGeometry(0.082, 0.011, 10, 22), heatBlueTiMat);
    lip.position.z = 0.088;
    tipGroup.add(lip);

    // Dark soot throat
    const throat = new THREE.Mesh(new THREE.CircleGeometry(0.072, 18), exhaustInnerMat);
    throat.position.z = 0.068;
    tipGroup.add(throat);

    // Multi-cone plasma nitro jet flame
    const fGroup = new THREE.Group();
    fGroup.position.set(0, 0, 0.09);
    fGroup.visible = false;

    const outerMat = new THREE.MeshBasicMaterial({
      color: 0x0c88ff,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xdff8ff,
      transparent: true,
      opacity: 1.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    flameMats.push(outerMat, innerMat);

    const outerCone = new THREE.Mesh(new THREE.ConeGeometry(0.098, 1.15, 14, 1, true), outerMat);
    outerCone.rotation.x = Math.PI / 2;
    outerCone.position.z = 0.56;
    const innerCone = new THREE.Mesh(new THREE.ConeGeometry(0.052, 0.68, 10, 1, true), innerMat);
    innerCone.rotation.x = Math.PI / 2;
    innerCone.position.z = 0.34;
    fGroup.add(outerCone, innerCone);

    tipGroup.add(fGroup);
    bodyTilt.add(tipGroup);
    flameGroups.push(fGroup);
  }

  // ---------- 7. SWAN-NECK CAMBERED AIRFOIL GT REAR WING ----------
  const wingGroup = new THREE.Group();
  const wingBlade = new THREE.Mesh(cachedWingGeo, carbonMat);
  wingBlade.position.set(0, 1.06, 2.13);
  wingBlade.castShadow = true;
  wingBlade.receiveShadow = true;
  wingGroup.add(wingBlade);

  const wingCenterLight = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.022, 0.026), brakeStripMat);
  wingCenterLight.position.set(0, 1.115, 2.295);
  wingGroup.add(wingCenterLight);

  for (const side of [-1, 1]) {
    // Sculpted swan-neck upright pylon
    const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.35, 0.19), carbonMat);
    pylon.position.set(side * 0.45, 0.94, 2.04);
    pylon.rotation.x = -0.26;
    pylon.castShadow = true;
    wingGroup.add(pylon);

    // Beveled endplate with painted accent strip
    const endplate = new THREE.Mesh(makeRoundedBox(0.032, 0.23, 0.44, 0.012), carbonMat);
    endplate.position.set(side * 1.08, 1.08, 2.14);
    endplate.rotation.z = side * -0.04;
    endplate.castShadow = true;
    wingGroup.add(endplate);

    const accentEdge = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.028, 0.38), paintMat);
    accentEdge.position.set(side * 1.082, 1.165, 2.14);
    wingGroup.add(accentEdge);
  }
  bodyTilt.add(wingGroup);

  // ---------- 8. HIGH-POLY FORGED WHEELS, BRAKE DISCS & PAINTED CALIPERS ----------
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x101318, roughness: 0.86, metalness: 0.04 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xbdc8d6, metalness: 0.94, roughness: 0.18, envMapIntensity: 1.5 });
  const discMat = new THREE.MeshStandardMaterial({ color: 0x4b515c, metalness: 0.82, roughness: 0.36 });
  const caliperMat = new THREE.MeshPhysicalMaterial({
    color: livery.accentHex,
    metalness: 0.35,
    roughness: 0.26,
    clearcoat: 0.9,
  });

  const wheels: THREE.Object3D[] = [];
  const frontWheelPivots: THREE.Object3D[] = [];

  for (const wd of [
    { x: -0.97, y: 0.33, z: -1.36, front: true, width: 0.30, radius: 0.33 },
    { x: 0.97, y: 0.33, z: -1.36, front: true, width: 0.30, radius: 0.33 },
    { x: -1.00, y: 0.35, z: 1.28, front: false, width: 0.37, radius: 0.35 },
    { x: 1.00, y: 0.35, z: 1.28, front: false, width: 0.37, radius: 0.35 },
  ]) {
    const pivot = new THREE.Group();
    pivot.position.set(wd.x, wd.y, wd.z);
    const sign = Math.sign(wd.x);

    // Non-spinning painted 6-piston brake caliper
    const caliper = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.17, 0.09), caliperMat);
    caliper.position.set(sign * 0.02, 0.04, wd.front ? -0.15 : 0.16);
    pivot.add(caliper);

    const spinGroup = new THREE.Group();
    const tireGeo = wd.front ? cachedTireFront! : cachedTireRear!;
    const tire = new THREE.Mesh(tireGeo, tireMat);
    tire.castShadow = true;
    tire.receiveShadow = true;
    spinGroup.add(tire);

    // Perforated brake rotor disc
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(wd.radius * 0.56, wd.radius * 0.56, wd.width * 0.35, 22), discMat);
    disc.rotation.z = Math.PI / 2;
    spinGroup.add(disc);

    // Outer forged rim barrel lip
    const barrel = new THREE.Mesh(
      new THREE.TorusGeometry(wd.radius * 0.68, 0.018, 10, 26),
      rimMat
    );
    barrel.rotation.y = Math.PI / 2;
    barrel.position.x = sign * (wd.width * 0.42);
    spinGroup.add(barrel);

    // Center locknut hub
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, wd.width + 0.02, 12), darkTrimMat);
    hub.rotation.z = Math.PI / 2;
    spinGroup.add(hub);

    // 10 Y-split forged spokes
    for (let s = 0; s < 5; s++) {
      const baseAngle = (s * Math.PI * 2) / 5;
      for (const delta of [-0.14, 0.14]) {
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.032, wd.radius * 0.64, 0.024), rimMat);
        const ang = baseAngle + delta;
        spoke.position.set(
          sign * (wd.width * 0.35),
          Math.cos(ang) * wd.radius * 0.34,
          Math.sin(ang) * wd.radius * 0.34
        );
        spoke.rotation.x = ang - delta * 0.65;
        spinGroup.add(spoke);
      }
    }

    pivot.add(spinGroup);
    root.add(pivot);
    wheels.push(spinGroup);
    if (wd.front) frontWheelPivots.push(pivot);
  }

  let wheelAngle = 0;
  const updateEffects = (
    dt: number,
    speedMs: number,
    steer: number,
    braking: boolean,
    nitro: boolean,
    time: number
  ) => {
    wheelAngle -= speedMs * dt * 2.8;
    for (const w of wheels) w.rotation.x = wheelAngle;
    for (const fp of frontWheelPivots) fp.rotation.y = -steer * 0.28;

    tailLightMat.emissiveIntensity = braking ? 6.2 : nitro ? 4.4 : 3.2;
    brakeStripMat.emissiveIntensity = braking ? 6.5 : 2.4;
    tailGlowMat.opacity = livery.isPlayer ? (braking ? 1.0 : nitro ? 0.92 : 0.78) : braking ? 0.9 : 0.56;
    tailGlowMesh.scale.set(braking ? 1.25 : 1.0, braking ? 1.28 : 1.0, 1);

    for (let i = 0; i < flameGroups.length; i++) {
      const fg = flameGroups[i];
      fg.visible = nitro;
      if (nitro) {
        const flicker = 0.78 + 0.48 * Math.sin(time * 58 + i * 2.1);
        const wide = 0.92 + 0.20 * Math.cos(time * 42 + i);
        fg.scale.set(wide, wide, flicker * (1.0 + speedMs * 0.008));
      }
    }
  };

  return {
    root,
    bodyTilt,
    wheels,
    frontWheelPivots,
    tailLightMat,
    brakeStripMat,
    flameGroups,
    flameMats,
    tailGlowMesh,
    tailGlowMat,
    updateEffects,
  };
}
