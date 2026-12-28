import * as THREE from 'three';
import {
  BAY_END_S,
  BAY_START_S,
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
  waterMat: THREE.MeshStandardMaterial;
  fanRotors: THREE.Object3D[];
  balloons: { group: THREE.Group; baseY: number; phase: number; drift: number }[];
  flags: { mesh: THREE.Object3D; phase: number }[];
  sunFlare: THREE.Sprite;
  update: (time: number, dt: number, camPos: THREE.Vector3) => void;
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

export function buildWorld(scene: THREE.Scene, track: Track, textures: GameTextures): WorldHandles {
  const worldGroup = new THREE.Group();
  scene.add(worldGroup);

  const fanRotors: THREE.Object3D[] = [];
  const balloons: { group: THREE.Group; baseY: number; phase: number; drift: number }[] = [];
  const flags: { mesh: THREE.Object3D; phase: number }[] = [];

  // Shared materials
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0xb9c3ce,
    metalness: 0.72,
    roughness: 0.34,
  });
  const darkSteelMat = new THREE.MeshStandardMaterial({
    color: 0x263140,
    metalness: 0.58,
    roughness: 0.45,
  });
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x626c79,
    roughness: 0.85,
    metalness: 0.05,
  });
  const bridgeRedMat = new THREE.MeshStandardMaterial({
    color: 0xc2462d,
    metalness: 0.32,
    roughness: 0.48,
  });
  const cyanNeonMat = new THREE.MeshBasicMaterial({ color: 0x2ef2ff, side: THREE.DoubleSide });
  const orangeNeonMat = new THREE.MeshBasicMaterial({ color: 0xff7b24, side: THREE.DoubleSide });
  const warmLightMat = new THREE.MeshBasicMaterial({ color: 0xfff0cc, side: THREE.DoubleSide });
  const greenExitMat = new THREE.MeshBasicMaterial({ color: 0x26e88f });

  // ---------- 1. SKY, SUN GLARE & ATMOSPHERIC WATER ----------
  const sunDist = 1400;
  const sunSpriteMat = new THREE.SpriteMaterial({
    map: textures.sunFlareMap,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const sunFlare = new THREE.Sprite(sunSpriteMat);
  sunFlare.scale.set(620, 620, 1);
  sunFlare.position.copy(track.sunDir).multiplyScalar(sunDist);
  worldGroup.add(sunFlare);

  // Shimmering ocean / bay water plane
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x1d4d63,
    metalness: 0.68,
    roughness: 0.22,
    envMapIntensity: 1.4,
  });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(5200, 5600), waterMat);
  water.rotation.x = -Math.PI / 2;
  water.position.set(100, -10, -1600);
  worldGroup.add(water);

  // ---------- 2. WET REFLECTIVE ROAD, KERBS, DECK & GUARDRAILS ----------
  const roadMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.asphaltMap,
    roughnessMap: textures.asphaltRoughness,
    roughness: 0.48,
    metalness: 0.12,
    envMapIntensity: 0.28,
  });
  const roadGeo = buildRibbonGeometry(
    track,
    0,
    track.totalLength,
    4.0,
    -HALF_ROAD,
    HALF_ROAD,
    0,
    0,
    1,
    1 / 16
  );
  // Override texture repeat since UVs use vPerMeter directly
  textures.asphaltMap.repeat.set(1, 1);
  textures.asphaltRoughness.repeat.set(1, 1);
  worldGroup.add(new THREE.Mesh(roadGeo, roadMat));

  // Red and white kerbs along both edges
  textures.kerbMap.repeat.set(1, 1);
  const kerbMat = new THREE.MeshStandardMaterial({
    map: textures.kerbMap,
    roughness: 0.45,
    metalness: 0.08,
  });
  for (const side of [-1, 1]) {
    const inner = side * (HALF_ROAD - 0.15);
    const outer = side * (HALF_ROAD + 0.95);
    const l = side < 0 ? outer : inner;
    const r = side < 0 ? inner : outer;
    const kGeo = buildRibbonGeometry(track, 0, track.totalLength, 4.0, l, r, 0.06, 0.06, 1, 1 / 4.2);
    worldGroup.add(new THREE.Mesh(kGeo, kerbMat));

    // Raised concrete highway slab skirt underneath
    const sGeo = buildRibbonGeometry(track, 0, track.totalLength, 6.0, l, r, 0.04, -2.4, 1, 1 / 10, side < 0);
    worldGroup.add(new THREE.Mesh(sGeo, concreteMat));

    // Double-rail steel guardrail ribbon
    const gx = side * (HALF_ROAD + 0.92);
    const railLow = buildRibbonGeometry(track, 0, track.totalLength, 5.0, gx, gx, 0.48, 0.80, 1, 1 / 8, side > 0);
    const railHigh = buildRibbonGeometry(track, 0, track.totalLength, 5.0, gx, gx, 0.84, 1.18, 1, 1 / 8, side > 0);
    const railLowMat = new THREE.MeshStandardMaterial({
      color: 0xc2cbd4,
      metalness: 0.65,
      roughness: 0.35,
      side: THREE.DoubleSide,
    });
    worldGroup.add(new THREE.Mesh(railLow, railLowMat));
    worldGroup.add(new THREE.Mesh(railHigh, railLowMat));
  }

  // Underside bridge deck beam along whole elevated highway
  const underDeckGeo = buildRibbonGeometry(
    track,
    0,
    track.totalLength,
    10.0,
    -(HALF_ROAD + 0.9),
    HALF_ROAD + 0.9,
    -2.4,
    -2.4,
    1,
    1 / 12,
    true
  );
  worldGroup.add(new THREE.Mesh(underDeckGeo, concreteMat));

  // ---------- 3. START / FINISH LINE & CHECKPOINT GATES ----------
  const addStartLine = () => {
    const f = track.getFrameAt(6);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8 });
    const line = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_WIDTH - 1, 1.3), mat);
    line.rotation.x = -Math.PI / 2;
    const holder = new THREE.Group();
    holder.position.copy(f.pos).addScaledVector(f.up, 0.03);
    const m = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
    holder.quaternion.setFromRotationMatrix(m);
    holder.add(line);
    worldGroup.add(holder);
  };
  addStartLine();

  const buildGate = (s: number, text: string, isFinish = false) => {
    const f = track.getFrameAt(s);
    const gate = new THREE.Group();
    gate.position.copy(f.pos);
    const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
    gate.quaternion.setFromRotationMatrix(basis);

    const span = ROAD_WIDTH + 3.2;
    const height = 8.4;

    // Left & right steel gantry pillars
    for (const side of [-1, 1]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.95, height, 1.1), darkSteelMat);
      pillar.position.set(side * (span * 0.5), height * 0.5, 0);
      gate.add(pillar);

      // Glowing vertical orange edge strip on pillar (matches Screenshot 1!)
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.16, height - 0.6, 0.16), isFinish ? cyanNeonMat : orangeNeonMat);
      strip.position.set(side * (span * 0.5 - 0.48), height * 0.5, 0.58);
      gate.add(strip);
    }

    // Overhead dark steel sign housing
    const beam = new THREE.Mesh(new THREE.BoxGeometry(span + 1.0, 2.35, 1.15), darkSteelMat);
    beam.position.set(0, height - 0.4, 0);
    gate.add(beam);

    // Front glowing banner face
    const tex = isFinish ? textures.finishBannerMap : textures.createGateBanner(text, false);
    const faceMat = new THREE.MeshBasicMaterial({ map: tex });
    const faceFront = new THREE.Mesh(new THREE.PlaneGeometry(span - 0.3, 2.05), faceMat);
    faceFront.position.set(0, height - 0.4, 0.60);
    gate.add(faceFront);

    const faceBack = new THREE.Mesh(new THREE.PlaneGeometry(span - 0.3, 2.05), faceMat);
    faceBack.position.set(0, height - 0.4, -0.60);
    faceBack.rotation.y = Math.PI;
    gate.add(faceBack);

    worldGroup.add(gate);
  };

  for (const cp of track.checkpoints) {
    buildGate(cp.s, cp.label, false);
  }
  buildGate(track.finishS, 'FINISH', true);

  // ---------- 4. NEON-LIT TUNNEL (curved ribbed concrete + cyan arch + orange/cyan strips + spinning fans!) ----------
  const tunnelGroup = new THREE.Group();
  worldGroup.add(tunnelGroup);

  const buildTunnel = () => {
    const segStep = 6;
    const steps = Math.ceil((TUNNEL_END_S - TUNNEL_START_S) / segStep);
    const arcSegs = 12;
    const radiusX = HALF_ROAD + 1.4;
    const radiusY = 8.6;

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
        const theta = (j / arcSegs) * Math.PI; // 0 (right) -> PI (left)
        const lx = Math.cos(theta) * radiusX;
        const ly = Math.sin(theta) * radiusY;
        const wx = p.x + r.x * lx + u.x * ly;
        const wy = p.y + r.y * lx + u.y * ly;
        const wz = p.z + r.z * lx + u.z * ly;
        positions.push(wx, wy, wz);
        uvs.push((s - TUNNEL_START_S) / 28, j / arcSegs);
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

    const shellMat = new THREE.MeshStandardMaterial({
      color: 0x526278,
      map: textures.tunnelWallMap,
      roughness: 0.62,
      metalness: 0.22,
      side: THREE.DoubleSide,
    });
    tunnelGroup.add(new THREE.Mesh(shellGeo, shellMat));

    // Continuous glowing cyan ceiling strip clearly visible inside the tunnel vault
    const cyanCeilGeo = buildRibbonGeometry(
      track,
      TUNNEL_START_S,
      TUNNEL_END_S,
      6,
      -HALF_ROAD + 3.4,
      -HALF_ROAD + 3.85,
      radiusY - 1.15,
      radiusY - 1.15,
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
        6,
        side * (radiusX - 1.05),
        side * (radiusX - 1.05),
        2.35,
        2.68,
        1,
        1,
        side > 0
      );
      tunnelGroup.add(new THREE.Mesh(wallOrange, orangeNeonMat));

      const kerbCyan = buildRibbonGeometry(
        track,
        TUNNEL_START_S,
        TUNNEL_END_S,
        6,
        side * (radiusX - 0.92),
        side * (radiusX - 0.92),
        0.92,
        1.22,
        1,
        1,
        side > 0
      );
      tunnelGroup.add(new THREE.Mesh(kerbCyan, cyanNeonMat));
    }

    // Tunnel corrugated blue-grey rectangular portals with glowing cyan arch!
    const buildPortal = (s: number, facingFront: boolean) => {
      const f = track.getFrameAt(s);
      const portal = new THREE.Group();
      portal.position.copy(f.pos);
      const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
      portal.quaternion.setFromRotationMatrix(basis);

      const portalMat = new THREE.MeshStandardMaterial({
        color: 0x3b4d63,
        metalness: 0.48,
        roughness: 0.52,
      });

      // Outer header beam & thick side towers framing the curved arch opening
      const topWall = new THREE.Mesh(new THREE.BoxGeometry(ROAD_WIDTH + 10.5, 4.2, 4.0), portalMat);
      topWall.position.set(0, 10.2, 0);
      portal.add(topWall);

      for (const side of [-1, 1]) {
        const sideWall = new THREE.Mesh(new THREE.BoxGeometry(3.8, 12.2, 4.0), portalMat);
        sideWall.position.set(side * (HALF_ROAD + 3.4), 6.1, 0);
        portal.add(sideWall);
      }

      // Glowing cyan neon arch lining the tunnel opening
      const archCurve = new THREE.EllipseCurve(0, 0.2, radiusX - 0.15, radiusY - 0.2, 0, Math.PI, false, 0);
      const archPts = archCurve.getPoints(28).map((pt) => new THREE.Vector3(pt.x, pt.y, facingFront ? 2.08 : -2.08));
      const archGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(archPts), 28, 0.22, 6, false);
      portal.add(new THREE.Mesh(archGeo, cyanNeonMat));

      tunnelGroup.add(portal);
    };
    buildPortal(TUNNEL_START_S, true);
    buildPortal(TUNNEL_END_S, false);

    // Instanced ceiling warm light bars + side wall vertical lights + spinning ceiling fans
    const ceilLightPositions: THREE.Matrix4[] = [];
    const wallLightPositions: THREE.Matrix4[] = [];
    const tmpM = new THREE.Matrix4();
    const tmpQ = new THREE.Quaternion();
    const tmpS = new THREE.Vector3(1, 1, 1);
    const tmpP = new THREE.Vector3();

    for (let s = TUNNEL_START_S + 16; s < TUNNEL_END_S - 12; s += 20) {
      const f = track.getFrameAt(s);
      const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
      tmpQ.setFromRotationMatrix(basis);

      // Left & right overhead warm light bars
      for (const xOff of [-3.6, 3.6]) {
        tmpP.copy(f.pos).addScaledVector(f.right, xOff).addScaledVector(f.up, radiusY - 0.68);
        tmpM.compose(tmpP, tmpQ, tmpS);
        ceilLightPositions.push(tmpM.clone());
      }

      // Vertical wall strip lights
      for (const side of [-1, 1]) {
        tmpP.copy(f.pos).addScaledVector(f.right, side * (radiusX - 0.52)).addScaledVector(f.up, 4.3);
        tmpM.compose(tmpP, tmpQ, tmpS);
        wallLightPositions.push(tmpM.clone());
      }

      // Emergency green exit sign every 80m
      if (Math.floor((s - TUNNEL_START_S) / 20) % 4 === 2) {
        const sign = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.45, 0.9), greenExitMat);
        sign.position.copy(f.pos).addScaledVector(f.right, -(radiusX - 0.6)).addScaledVector(f.up, 3.8);
        sign.quaternion.copy(tmpQ);
        tunnelGroup.add(sign);
      }

      // Twin spinning ceiling ventilation fans every 60m (exact Screenshot 4 detail!)
      if (Math.floor((s - TUNNEL_START_S) / 20) % 3 === 1) {
        for (const fx of [-2.2, 2.2]) {
          const fanHousing = new THREE.Group();
          fanHousing.position.copy(f.pos).addScaledVector(f.right, fx).addScaledVector(f.up, radiusY - 1.55);
          fanHousing.quaternion.copy(tmpQ);

          const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.68, 1.5, 14, 1, true), darkSteelMat);
          drum.rotation.x = Math.PI / 2;
          drum.material.side = THREE.DoubleSide;
          fanHousing.add(drum);

          const rotor = new THREE.Group();
          const bladeMat = new THREE.MeshBasicMaterial({ color: 0xaab8c9 });
          for (let b = 0; b < 4; b++) {
            const blade = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.14, 0.08), bladeMat);
            blade.rotation.z = (b * Math.PI) / 4;
            rotor.add(blade);
          }
          fanHousing.add(rotor);
          fanRotors.push(rotor);
          tunnelGroup.add(fanHousing);
        }
      }
    }

    const ceilBarGeo = new THREE.BoxGeometry(0.65, 0.18, 5.4);
    const ceilInst = new THREE.InstancedMesh(ceilBarGeo, warmLightMat, ceilLightPositions.length);
    ceilLightPositions.forEach((mat, i) => ceilInst.setMatrixAt(i, mat));
    tunnelGroup.add(ceilInst);

    const wallBarGeo = new THREE.BoxGeometry(0.16, 2.9, 0.36);
    const wallInst = new THREE.InstancedMesh(wallBarGeo, warmLightMat, wallLightPositions.length);
    wallLightPositions.forEach((mat, i) => wallInst.setMatrixAt(i, mat));
    tunnelGroup.add(wallInst);
  };
  buildTunnel();

  // ---------- 5. RED SUSPENSION BRIDGE ("SKYWAY") ----------
  const buildSuspensionBridge = () => {
    const towerSList = [BRIDGE_START_S + 140, BRIDGE_END_S - 130];
    const towerWidth = HALF_ROAD + 2.6;
    const towerTopY = 58;
    const cablePtsLeft: THREE.Vector3[] = [];
    const cablePtsRight: THREE.Vector3[] = [];

    const towerTopWorld: { left: THREE.Vector3; right: THREE.Vector3 }[] = [];

    for (const ts of towerSList) {
      const f = track.getFrameAt(ts);
      const tGroup = new THREE.Group();
      tGroup.position.copy(f.pos);
      const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
      tGroup.quaternion.setFromRotationMatrix(basis);

      for (const side of [-1, 1]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(2.8, towerTopY + 30, 3.2), bridgeRedMat);
        leg.position.set(side * towerWidth, (towerTopY - 30) * 0.5, 0);
        tGroup.add(leg);
      }
      // Signature red horizontal cross-braces
      for (const by of [20, 38, 54]) {
        const cross = new THREE.Mesh(new THREE.BoxGeometry(towerWidth * 2 + 1.8, 2.8, 2.4), bridgeRedMat);
        cross.position.set(0, by, 0);
        tGroup.add(cross);
      }
      // Diagonal X brace between mid and upper beam
      const diagLen = Math.hypot(towerWidth * 2, 16);
      const diagAng = Math.atan2(16, towerWidth * 2);
      for (const dir of [-1, 1]) {
        const d = new THREE.Mesh(new THREE.BoxGeometry(diagLen, 1.0, 1.2), bridgeRedMat);
        d.position.set(0, 29, 0);
        d.rotation.z = dir * diagAng;
        tGroup.add(d);
      }

      worldGroup.add(tGroup);

      towerTopWorld.push({
        left: f.pos.clone().addScaledVector(f.right, -towerWidth).addScaledVector(f.up, towerTopY),
        right: f.pos.clone().addScaledVector(f.right, towerWidth).addScaledVector(f.up, towerTopY),
      });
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
    const tmpM = new THREE.Matrix4();
    const tmpQ = new THREE.Quaternion();
    const tmpPos = new THREE.Vector3();
    const tmpScale = new THREE.Vector3();

    for (let s = BRIDGE_START_S; s <= BRIDGE_END_S; s += 16) {
      const f = track.getFrameAt(s);
      const h = spanSample(s);
      const pL = f.pos.clone().addScaledVector(f.right, -towerWidth).addScaledVector(f.up, h);
      const pR = f.pos.clone().addScaledVector(f.right, towerWidth).addScaledVector(f.up, h);
      cablePtsLeft.push(pL);
      cablePtsRight.push(pR);

      // Vertical suspender cables
      if (h > 4) {
        for (const side of [-1, 1]) {
          tmpPos.copy(f.pos).addScaledVector(f.right, side * towerWidth).addScaledVector(f.up, h * 0.5);
          tmpScale.set(1, h, 1);
          tmpM.compose(tmpPos, tmpQ, tmpScale);
          suspenderMats.push(tmpM.clone());
        }
      }
    }

    // Ensure anchors connect cleanly
    cablePtsLeft[0].copy(sL);
    cablePtsRight[0].copy(sR);
    cablePtsLeft[cablePtsLeft.length - 1].copy(eL);
    cablePtsRight[cablePtsRight.length - 1].copy(eR);
    void towerTopWorld;

    const cableMat = new THREE.MeshStandardMaterial({ color: 0xd0cfd2, metalness: 0.55, roughness: 0.45 });
    worldGroup.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cablePtsLeft), 42, 0.55, 6, false), cableMat));
    worldGroup.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cablePtsRight), 42, 0.55, 6, false), cableMat));

    const suspGeo = new THREE.CylinderGeometry(0.11, 0.11, 1, 5);
    const suspInst = new THREE.InstancedMesh(suspGeo, cableMat, suspenderMats.length);
    suspenderMats.forEach((m, i) => suspInst.setMatrixAt(i, m));
    worldGroup.add(suspInst);
  };
  buildSuspensionBridge();

  // ---------- 6. CONCRETE BRIDGE PIERS (harbour + bay + approach) ----------
  const pierMats: THREE.Matrix4[] = [];
  const tmpM = new THREE.Matrix4();
  const tmpQ = new THREE.Quaternion();
  const tmpS = new THREE.Vector3();
  const tmpP = new THREE.Vector3();
  for (let s = 20; s < MOUNTAIN_START_S - 20; s += 56) {
    const f = track.getFrameAt(s);
    const h = Math.max(10, f.pos.y + 12);
    for (const side of [-1, 1]) {
      tmpP.set(f.pos.x + f.right.x * side * 6.0, f.pos.y - 2 - h * 0.5, f.pos.z + f.right.z * side * 6.0);
      tmpS.set(1, h, 1);
      tmpM.compose(tmpP, tmpQ, tmpS);
      pierMats.push(tmpM.clone());
    }
  }
  const pierGeo = new THREE.BoxGeometry(2.6, 1, 3.2);
  const pierInst = new THREE.InstancedMesh(pierGeo, concreteMat, pierMats.length);
  pierMats.forEach((m, i) => pierInst.setMatrixAt(i, m));
  worldGroup.add(pierInst);

  // ---------- 7. STREET LAMPS, YELLOW CHEVRONS, BANNER FLAGS & HARBOUR CRANES ----------
  const lampPoleMats: THREE.Matrix4[] = [];
  const lampHeadMats: THREE.Matrix4[] = [];
  const chevronRightMats: THREE.Matrix4[] = [];
  const chevronLeftMats: THREE.Matrix4[] = [];
  const orangeFlagMat = new THREE.MeshBasicMaterial({ color: 0xe8532a, side: THREE.DoubleSide });
  const tealFlagMat = new THREE.MeshBasicMaterial({ color: 0x168f7f, side: THREE.DoubleSide });

  for (let s = 28; s < track.totalLength - 35; s += 38) {
    if (s > TUNNEL_START_S - 18 && s < TUNNEL_END_S + 18) continue;
    const f = track.getFrameAt(s);
    const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
    const q = new THREE.Quaternion().setFromRotationMatrix(basis);

    for (const side of [-1, 1]) {
      const poleP = f.pos.clone().addScaledVector(f.right, side * (HALF_ROAD + 1.35));
      const poleQ = q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), side < 0 ? 0 : Math.PI));
      tmpM.compose(poleP, poleQ, new THREE.Vector3(1, 1, 1));
      lampPoleMats.push(tmpM.clone());

      const headP = poleP.clone().addScaledVector(f.right, -side * 1.9).addScaledVector(f.up, 9.5);
      tmpM.compose(headP, q, new THREE.Vector3(1, 1, 1));
      lampHeadMats.push(tmpM.clone());
    }

    // Banner flags in Harbour, Bridge approaches, and Bay
    if ((s < TUNNEL_START_S - 30 || (s > BRIDGE_END_S - 30 && s < BAY_END_S + 80)) && Math.floor(s / 38) % 2 === 0) {
      for (const side of [-1, 1]) {
        const fp = f.pos.clone().addScaledVector(f.right, side * (HALF_ROAD + 2.4));
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 7.2, 5), steelMat);
        pole.position.set(fp.x, fp.y + 3.6, fp.z);
        worldGroup.add(pole);

        const banner = new THREE.Mesh(
          new THREE.PlaneGeometry(1.15, 4.4),
          (Math.floor(s / 38) + (side > 0 ? 1 : 0)) % 2 === 0 ? orangeFlagMat : tealFlagMat
        );
        banner.position.set(fp.x + f.right.x * -side * 0.65, fp.y + 4.9, fp.z + f.right.z * -side * 0.65);
        banner.quaternion.copy(q);
        worldGroup.add(banner);
        flags.push({ mesh: banner, phase: s * 0.13 + side });
      }
    }
  }

  // Build composite curved lamp post geometry (pole + arm)
  const lampPostGeo = new THREE.BoxGeometry(0.24, 9.6, 0.24);
  lampPostGeo.translate(0, 4.8, 0);
  const lampArmGeo = new THREE.BoxGeometry(2.1, 0.20, 0.20);
  lampArmGeo.translate(1.0, 9.6, 0);
  const lampPoleInst = new THREE.InstancedMesh(lampPostGeo, darkSteelMat, lampPoleMats.length);
  const lampArmInst = new THREE.InstancedMesh(lampArmGeo, darkSteelMat, lampPoleMats.length);
  const lampHeadInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1.05, 0.16, 0.42), warmLightMat, lampHeadMats.length);
  lampPoleMats.forEach((m, i) => {
    lampPoleInst.setMatrixAt(i, m);
    lampArmInst.setMatrixAt(i, m);
  });
  lampHeadMats.forEach((m, i) => lampHeadInst.setMatrixAt(i, m));
  worldGroup.add(lampPoleInst, lampArmInst, lampHeadInst);

  // Yellow chevron signs on curve outsides (just like Screenshots 1, 2, 6, 7, 8, 9!)
  for (let s = 40; s < track.totalLength - 40; s += 18) {
    if (s > TUNNEL_START_S && s < TUNNEL_END_S) continue;
    const f = track.getFrameAt(s);
    if (Math.abs(f.curvature) < 0.0014) continue;
    const outside = f.curvature > 0 ? -1 : 1; // turning right -> outside is left
    const pos = f.pos.clone().addScaledVector(f.right, outside * (HALF_ROAD + 1.45)).addScaledVector(f.up, 2.2);
    const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.tangent.clone().negate());
    const q = new THREE.Quaternion().setFromRotationMatrix(basis);
    tmpM.compose(pos, q, new THREE.Vector3(1, 1, 1));
    if (f.curvature > 0) {
      chevronRightMats.push(tmpM.clone());
    } else {
      chevronLeftMats.push(tmpM.clone());
    }
  }
  const chevGeo = new THREE.BoxGeometry(1.45, 1.45, 0.14);
  if (chevronRightMats.length > 0) {
    const mat = new THREE.MeshBasicMaterial({ map: textures.chevronMap });
    const inst = new THREE.InstancedMesh(chevGeo, mat, chevronRightMats.length);
    chevronRightMats.forEach((m, i) => inst.setMatrixAt(i, m));
    worldGroup.add(inst);
  }
  if (chevronLeftMats.length > 0) {
    const mat = new THREE.MeshBasicMaterial({ map: textures.chevronFlipMap });
    const inst = new THREE.InstancedMesh(chevGeo, mat, chevronLeftMats.length);
    chevronLeftMats.forEach((m, i) => inst.setMatrixAt(i, m));
    worldGroup.add(inst);
  }

  // Harbour shipping containers & cranes near the start (0..340m)
  const containerColors = [0xd9482c, 0x1e6ea8, 0xe8b525, 0x1f8c7a];
  for (let i = 0; i < 12; i++) {
    const s = 40 + i * 26;
    const side = i % 3 === 0 ? 1 : -1;
    const f = track.getFrameAt(s);
    const cMat = new THREE.MeshStandardMaterial({
      color: containerColors[i % containerColors.length],
      roughness: 0.6,
      metalness: 0.25,
    });
    const box = new THREE.Mesh(new THREE.BoxGeometry(6.5, 4.4, 15.0), cMat);
    box.position.copy(f.pos).addScaledVector(f.right, side * 26);
    box.position.y = -3 + (i % 2) * 4.5;
    worldGroup.add(box);
  }
  // Harbour cranes cleanly positioned far left over the waterfront
  for (const s of [160, 290]) {
    const f = track.getFrameAt(s);
    const crane = new THREE.Group();
    crane.position.set(f.pos.x - 95, -10, f.pos.z);
    const mast = new THREE.Mesh(new THREE.BoxGeometry(2.6, 44, 2.6), bridgeRedMat);
    mast.position.y = 22;
    const boom = new THREE.Mesh(new THREE.BoxGeometry(34, 2.2, 2.2), bridgeRedMat);
    boom.position.set(12, 42, 0);
    boom.rotation.z = 0.2;
    crane.add(mast, boom);
    worldGroup.add(crane);
  }

  // ---------- 8. MOUNTAINS, ROCK WALLS & INSTANCED PINE FOREST ----------
  const rockMat = new THREE.MeshStandardMaterial({
    color: 0x45544e,
    roughness: 0.94,
    metalness: 0.02,
  });
  const mtnPeakMat = new THREE.MeshStandardMaterial({
    color: 0x3a4b4a,
    roughness: 0.96,
    metalness: 0.02,
  });

  const pineTrunkGeo = new THREE.CylinderGeometry(0.35, 0.55, 4.5, 5);
  pineTrunkGeo.translate(0, 2.25, 0);
  const pineLowGeo = new THREE.ConeGeometry(3.5, 9.2, 6);
  pineLowGeo.translate(0, 6.2, 0);
  const pineTopGeo = new THREE.ConeGeometry(2.5, 7.8, 6);
  pineTopGeo.translate(0, 11.2, 0);

  const pineTrunkMat = new THREE.MeshStandardMaterial({ color: 0x3d2e22, roughness: 0.95 });
  const pineMat = new THREE.MeshStandardMaterial({ color: 0x2a4d3c, roughness: 0.9 });

  const treeMatrices: THREE.Matrix4[] = [];

  // Deterministic RNG
  let seed = 42;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Sculpted natural rounded mountain hills (no sharp low-poly pyramids!)
  const addMountain = (x: number, yBase: number, z: number, radius: number, height: number, addTrees: boolean) => {
    const geo = new THREE.SphereGeometry(1, 14, 9, 0, Math.PI * 2, 0, Math.PI * 0.55);
    const posAttr = geo.attributes.position;
    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      const vz = posAttr.getZ(i);
      const ridge = 0.88 + 0.22 * Math.sin(vx * 3.1 + vz * 2.4 + x * 0.05);
      posAttr.setXYZ(i, vx * radius * ridge, vy * height * (0.85 + 0.15 * ridge), vz * radius * (0.9 + 0.2 * Math.cos(vx * 2.2)));
    }
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, rand() > 0.45 ? mtnPeakMat : rockMat);
    m.position.set(x, yBase, z);
    worldGroup.add(m);

    if (addTrees) {
      const count = 32;
      for (let i = 0; i < count; i++) {
        const ang = rand() * Math.PI * 2;
        const frac = 0.22 + rand() * 0.58;
        const rLocal = radius * frac;
        const tx = x + Math.cos(ang) * rLocal;
        const tz = z + Math.sin(ang) * rLocal;
        const hillY = Math.sqrt(Math.max(0.01, 1 - frac * frac)) * height;
        const ty = yBase + hillY - 5.8;
        const sc = 0.78 + rand() * 0.95;
        tmpM.compose(new THREE.Vector3(tx, ty, tz), tmpQ, new THREE.Vector3(sc, sc, sc));
        treeMatrices.push(tmpM.clone());
      }
    }
  };

  // Dramatic left & right mountain backdrop framing tunnel, bay, and summit!
  for (let s = 480; s < track.totalLength + 240; s += 190) {
    const f = track.getFrameAt(Math.min(s, track.totalLength - 10));
    const inMountain = s >= MOUNTAIN_START_S - 180 && s <= MOUNTAIN_END_S + 200;

    // Left forested mountain range
    if (s < BRIDGE_START_S + 80 || s > BAY_START_S - 120) {
      const dist = inMountain ? 105 + rand() * 35 : 220 + rand() * 85;
      const rad = inMountain ? 92 + rand() * 25 : 145 + rand() * 50;
      const h = inMountain ? 82 + rand() * 42 : 112 + rand() * 58;
      addMountain(f.pos.x - f.right.x * dist, -14, f.pos.z - f.right.z * dist, rad, h, true);
    }

    // Right mountain cliffs in tunnel & summit section (keeps ocean open on bay!)
    if (inMountain || (s >= TUNNEL_START_S - 20 && s <= TUNNEL_END_S + 80)) {
      const dist = inMountain ? 98 + rand() * 30 : 140 + rand() * 40;
      const rad = inMountain ? 88 + rand() * 24 : 120 + rand() * 35;
      const h = inMountain ? 88 + rand() * 40 : 98 + rand() * 45;
      addMountain(f.pos.x + f.right.x * dist, -14, f.pos.z + f.right.z * dist, rad, h, true);
    }
  }

  // Dense roadside pines along mountain pass
  for (let s = MOUNTAIN_START_S - 120; s < track.totalLength - 20; s += 14) {
    const f = track.getFrameAt(s);
    for (const side of [-1, 1]) {
      for (let k = 0; k < 2; k++) {
        const d = HALF_ROAD + 8 + k * 9 + rand() * 8;
        const px = f.pos.x + f.right.x * side * d;
        const pz = f.pos.z + f.right.z * side * d;
        const py = f.pos.y - 1.5 + k * 2.5 + rand() * 1.5;
        const sc = 0.78 + rand() * 0.75;
        tmpM.compose(new THREE.Vector3(px, py, pz), tmpQ, new THREE.Vector3(sc, sc, sc));
        treeMatrices.push(tmpM.clone());
      }
    }
  }

  const trunkInst = new THREE.InstancedMesh(pineTrunkGeo, pineTrunkMat, treeMatrices.length);
  const lowInst = new THREE.InstancedMesh(pineLowGeo, pineMat, treeMatrices.length);
  const topInst = new THREE.InstancedMesh(pineTopGeo, pineMat, treeMatrices.length);
  treeMatrices.forEach((m, i) => {
    trunkInst.setMatrixAt(i, m);
    lowInst.setMatrixAt(i, m);
    topInst.setMatrixAt(i, m);
  });
  worldGroup.add(trunkInst, lowInst, topInst);

  // ---------- 9. FAR-OFF SUNLIT CITY SKYLINE ----------
  const cityMat = new THREE.MeshStandardMaterial({
    color: 0xd6bfa2,
    roughness: 0.7,
    metalness: 0.15,
  });
  const cityLocations = [
    { x: 340, z: -680 },
    { x: 360, z: -1650 },
    { x: -160, z: -2220 },
    { x: 310, z: -2520 },
  ];
  for (const cluster of cityLocations) {
    for (let i = 0; i < 10; i++) {
      const w = 18 + rand() * 26;
      const h = 45 + rand() * 95;
      const d = 18 + rand() * 26;
      const bldg = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), cityMat);
      bldg.position.set(
        cluster.x + (rand() - 0.5) * 140,
        h * 0.45 - 8,
        cluster.z + (rand() - 0.5) * 140
      );
      worldGroup.add(bldg);
    }
  }

  // ---------- 10. FLOATING HOT AIR BALLOONS ----------
  const balloonDefs = [
    { x: -65, y: 88, z: -560, colorA: 0xe8643a, colorB: 0xf4eee6 },
    { x: 255, y: 102, z: -1160, colorA: 0x3b86a8, colorB: 0xf5d48a },
    { x: 38, y: 95, z: -1780, colorA: 0xd87a4a, colorB: 0xefe7dd },
    { x: -110, y: 112, z: -2340, colorA: 0x2da192, colorB: 0xf8e7c5 },
    { x: 235, y: 96, z: -2720, colorA: 0xe55d34, colorB: 0x7cb7d4 },
  ];

  for (let i = 0; i < balloonDefs.length; i++) {
    const bd = balloonDefs[i];
    const g = new THREE.Group();
    const envGeo = new THREE.SphereGeometry(12, 16, 12);
    envGeo.scale(1, 1.24, 1);

    // Striped vertex colors for iconic striped balloon look!
    const pos = envGeo.attributes.position;
    const colA = new THREE.Color(bd.colorA);
    const colB = new THREE.Color(bd.colorB);
    const colors: number[] = [];
    for (let v = 0; v < pos.count; v++) {
      const ang = Math.atan2(pos.getZ(v), pos.getX(v));
      const stripe = Math.floor(((ang + Math.PI) / (Math.PI * 2)) * 8) % 2 === 0;
      const c = stripe ? colA : colB;
      colors.push(c.r, c.g, c.b);
    }
    envGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));

    const env = new THREE.Mesh(
      envGeo,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.0 })
    );
    const basket = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 2.8, 3.2),
      new THREE.MeshStandardMaterial({ color: 0x4b3b2e, roughness: 0.9 })
    );
    basket.position.y = -19;
    g.add(env, basket);
    g.position.set(bd.x, bd.y, bd.z);
    worldGroup.add(g);
    balloons.push({ group: g, baseY: bd.y, phase: i * 1.7, drift: 0.4 + i * 0.08 });
  }

  const update = (time: number, dt: number, camPos: THREE.Vector3) => {
    // Keep sun locked relative to camera far plane so it feels infinitely distant
    sunFlare.position.copy(camPos).addScaledVector(track.sunDir, 1200);

    // Spin tunnel ceiling fans
    for (let i = 0; i < fanRotors.length; i++) {
      fanRotors[i].rotation.z += dt * (8.5 + (i % 3) * 1.2);
    }

    // Gentle hot air balloon bobbing
    for (const b of balloons) {
      b.group.position.y = b.baseY + Math.sin(time * b.drift + b.phase) * 3.8;
      b.group.rotation.y = Math.sin(time * 0.15 + b.phase) * 0.25;
    }

    // Fluttering coastal banner flags
    for (const fl of flags) {
      fl.mesh.rotation.y += Math.sin(time * 4.5 + fl.phase) * 0.002;
      fl.mesh.scale.x = 0.92 + 0.12 * Math.sin(time * 5.2 + fl.phase);
    }

    // Subtle ocean ripple shimmer
    waterMat.roughness = 0.20 + 0.04 * Math.sin(time * 1.1);
  };

  return {
    waterMat,
    fanRotors,
    balloons,
    flags,
    sunFlare,
    update,
  };
}
