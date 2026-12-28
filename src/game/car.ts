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
  tailLightMat: THREE.MeshBasicMaterial;
  brakeStripMat: THREE.MeshBasicMaterial;
  flameGroups: THREE.Group[];
  flameMats: THREE.MeshBasicMaterial[];
  tailGlowMesh: THREE.Mesh;
  tailGlowMat: THREE.MeshBasicMaterial;
  updateEffects: (dt: number, speedMs: number, steer: number, braking: boolean, nitro: boolean, time: number) => void;
}

function makeRoundedBox(w: number, h: number, d: number, r = 0.08): THREE.ExtrudeGeometry {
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
    bevelThickness: r * 0.55,
    bevelSize: r * 0.48,
    bevelSegments: 2,
    curveSegments: 4,
  });
  geo.center();
  return geo;
}

/**
 * Smooth low-wide fastback supercar side profile extruded along X.
 * In shape coordinates: X maps to car forward/back (-Z = front, +Z = rear), Y maps to height.
 */
function makeFastbackBodyGeometry(width: number, heightScale = 1, bevel = 0.09): THREE.BufferGeometry {
  const s = new THREE.Shape();
  // Bottom edge (front splitter -> rear diffuser)
  s.moveTo(-2.22, 0.22);
  s.lineTo(2.14, 0.22);
  // Rear vertical tail fascia curve
  s.quadraticCurveTo(2.26, 0.45, 2.22, 0.72 * heightScale);
  // Rear deck edge curving up smoothly into fastback rear glass
  s.lineTo(1.75, 0.80 * heightScale);
  s.bezierCurveTo(1.22, 0.94 * heightScale, 0.62, 1.09 * heightScale, 0.08, 1.12 * heightScale);
  // Sleek low roof apex
  s.lineTo(-0.36, 1.10 * heightScale);
  // Sweeping windshield slope down to low wedge hood
  s.bezierCurveTo(-0.78, 1.05 * heightScale, -1.08, 0.78 * heightScale, -1.32, 0.64 * heightScale);
  // Tapered front nose
  s.quadraticCurveTo(-1.82, 0.54 * heightScale, -2.18, 0.40 * heightScale);
  s.quadraticCurveTo(-2.28, 0.31, -2.22, 0.22);

  const geo = new THREE.ExtrudeGeometry(s, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel * 0.65,
    bevelSegments: 3,
    curveSegments: 10,
  });
  // Rotate so shape X runs along +Z (front=-Z, rear=+Z) and extrusion depth centers on X=0
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

export function buildSupercar(livery: CarLivery, textures: GameTextures): CarVisual {
  const root = new THREE.Group();
  const bodyTilt = new THREE.Group();
  root.add(bodyTilt);

  // Glossy metallic clearcoat paint
  const paintMat = new THREE.MeshPhysicalMaterial({
    color: livery.bodyHex,
    metalness: livery.isPlayer ? 0.55 : 0.40,
    roughness: 0.20,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.55,
  });

  const stripeMat = new THREE.MeshPhysicalMaterial({
    color: livery.stripeHex,
    metalness: 0.42,
    roughness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.35,
  });

  const pinStripeMat = new THREE.MeshStandardMaterial({
    color: livery.pinStripeHex,
    metalness: 0.2,
    roughness: 0.24,
  });

  const carbonMat = new THREE.MeshStandardMaterial({
    color: 0x10141c,
    metalness: 0.42,
    roughness: 0.38,
  });

  const darkTrimMat = new THREE.MeshStandardMaterial({
    color: 0x090c12,
    metalness: 0.18,
    roughness: 0.62,
  });

  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x152233,
    metalness: 0.15,
    roughness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    reflectivity: 1.0,
    envMapIntensity: 2.1,
  });

  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xe2eaf2,
    metalness: 0.94,
    roughness: 0.16,
  });

  const exhaustInnerMat = new THREE.MeshBasicMaterial({ color: 0x05070a });
  const tailLightMat = new THREE.MeshBasicMaterial({ color: 0xff1e16 });
  const brakeStripMat = new THREE.MeshBasicMaterial({ color: 0xff3624 });
  const headlightMat = new THREE.MeshBasicMaterial({ color: 0xfff8e6 });

  // Soft feathered oval ground contact shadow (no hard rectangular carpet!)
  const shadowMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2.95, 5.65),
    new THREE.MeshBasicMaterial({
      map: textures.carShadowMap,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    })
  );
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.set(0, 0.025, 0.05);
  root.add(shadowMesh);

  // Intense soft crimson tail-light wet asphalt reflection pool behind car
  const tailGlowMat = new THREE.MeshBasicMaterial({
    map: textures.tailGlowMap,
    transparent: true,
    opacity: livery.isPlayer ? 1.0 : 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const tailGlowMesh = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 6.4), tailGlowMat);
  tailGlowMesh.rotation.x = -Math.PI / 2;
  tailGlowMesh.position.set(0, 0.045, 3.85);
  root.add(tailGlowMesh);

  // ---------- SLEEK FASTBACK MAIN BODY SHELL ----------
  const centerBody = new THREE.Mesh(makeFastbackBodyGeometry(1.46, 1.0, 0.10), paintMat);
  bodyTilt.add(centerBody);

  // Sculpted wide low-slung rear haunches & front fenders
  for (const side of [-1, 1]) {
    const lowerSide = new THREE.Mesh(makeRoundedBox(0.56, 0.42, 4.18, 0.13), paintMat);
    lowerSide.position.set(side * 0.78, 0.47, 0.06);
    bodyTilt.add(lowerSide);

    // Muscular curved rear shoulder arch over rear wheel
    const rearArch = new THREE.Mesh(makeRoundedBox(0.62, 0.34, 1.98, 0.14), paintMat);
    rearArch.position.set(side * 0.76, 0.65, 1.04);
    rearArch.rotation.x = -0.07;
    bodyTilt.add(rearArch);

    // Front wheel arch flare
    const frontArch = new THREE.Mesh(makeRoundedBox(0.48, 0.28, 1.38, 0.12), paintMat);
    frontArch.position.set(side * 0.78, 0.50, -1.28);
    frontArch.rotation.x = 0.09;
    bodyTilt.add(frontArch);

    // Lower carbon side skirt
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.09, 2.24), carbonMat);
    skirt.position.set(side * 1.03, 0.22, -0.02);
    bodyTilt.add(skirt);

    // Sculpted side air intake recess
    const intake = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.24, 0.78), darkTrimMat);
    intake.position.set(side * 1.00, 0.52, 0.30);
    bodyTilt.add(intake);

    // Twin aerodynamic side mirrors
    const mStem = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.04, 0.06), carbonMat);
    mStem.position.set(side * 0.90, 0.80, -0.66);
    bodyTilt.add(mStem);
    const mCap = new THREE.Mesh(makeRoundedBox(0.22, 0.085, 0.15, 0.03), carbonMat);
    mCap.position.set(side * 1.02, 0.83, -0.62);
    bodyTilt.add(mCap);

    // Headlights
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.08, 0.22), headlightMat);
    hl.position.set(side * 0.68, 0.49, -2.14);
    hl.rotation.y = side * -0.24;
    hl.rotation.x = 0.18;
    bodyTilt.add(hl);
  }

  // Front carbon splitter
  const frontSplitter = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.055, 0.48), carbonMat);
  frontSplitter.position.set(0, 0.19, -2.16);
  bodyTilt.add(frontSplitter);

  // Sloped tinted glass canopy (flush over the smooth fastback!)
  const rearEngineGlass = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.04, 1.38), glassMat);
  rearEngineGlass.position.set(0, 1.04, 0.72);
  rearEngineGlass.rotation.x = 0.25;
  bodyTilt.add(rearEngineGlass);

  const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.28, 0.04, 1.05), glassMat);
  windshield.position.set(0, 0.94, -0.82);
  windshield.rotation.x = -0.52;
  bodyTilt.add(windshield);

  // ---------- CRISP CENTRE BLUE & WHITE RACING STRIPE (always visible on top!) ----------
  // Raised cleanly above the curved fastback bevels so zero z-fighting
  const stripeSegments = [
    { w: 0.30, l: 1.05, y: 0.56, z: -1.62, rx: 0.24 },
    { w: 0.30, l: 0.78, y: 1.21, z: -0.14, rx: -0.02 },
    { w: 0.30, l: 0.90, y: 1.08, z: 0.66, rx: 0.25 },
    { w: 0.32, l: 0.92, y: 0.87, z: 1.80, rx: 0.14 },
  ];
  for (const seg of stripeSegments) {
    const main = new THREE.Mesh(new THREE.BoxGeometry(seg.w, 0.032, seg.l), stripeMat);
    main.position.set(0, seg.y, seg.z);
    main.rotation.x = seg.rx;
    bodyTilt.add(main);

    for (const side of [-1, 1]) {
      const pin = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.034, seg.l), pinStripeMat);
      pin.position.set(side * (seg.w * 0.5 + 0.042), seg.y, seg.z);
      pin.rotation.x = seg.rx;
      bodyTilt.add(pin);
    }
  }

  // Painted rear bumper apron framing the fascia cleanly
  const rearDeckLip = new THREE.Mesh(makeRoundedBox(1.98, 0.12, 0.55, 0.04), paintMat);
  rearDeckLip.position.set(0, 0.78, 2.02);
  bodyTilt.add(rearDeckLip);

  // Crisp vertical centre blue/white stripe continuing down upper tail lip
  const tailStripe = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.13, 0.04), stripeMat);
  tailStripe.position.set(0, 0.78, 2.30);
  bodyTilt.add(tailStripe);
  for (const side of [-1, 1]) {
    const tPin = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.13, 0.042), pinStripeMat);
    tPin.position.set(side * 0.202, 0.78, 2.30);
    bodyTilt.add(tPin);
  }

  // ---------- SIGNATURE REAR FASCIA ----------
  const rearFascia = new THREE.Mesh(new THREE.BoxGeometry(1.98, 0.37, 0.16), darkTrimMat);
  rearFascia.position.set(0, 0.58, 2.24);
  bodyTilt.add(rearFascia);

  // Glowing thin red LED light bar linking all 6 segments across the fascia
  const ledBar = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.032, 0.045), tailLightMat);
  ledBar.position.set(0, 0.71, 2.33);
  bodyTilt.add(ledBar);

  // Subtle additive halo behind tail lights so they POP like real OLED taillights
  const haloMat = new THREE.SpriteMaterial({
    map: textures.tailGlowMap,
    color: 0xff281c,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  // Six-segment glowing red tail lights (3 angled hollow rings left, 3 right!)
  for (const side of [-1, 1]) {
    const halo = new THREE.Sprite(haloMat);
    halo.position.set(side * 0.66, 0.60, 2.42);
    halo.scale.set(0.95, 0.45, 1);
    bodyTilt.add(halo);

    for (let i = 0; i < 3; i++) {
      const segGroup = new THREE.Group();
      const xPos = side * (0.42 + i * 0.22);
      const yPos = 0.59 + i * 0.014;
      segGroup.position.set(xPos, yPos, 2.335);
      segGroup.rotation.z = side * -0.18;

      const outer = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.135, 0.035), tailLightMat);
      const inner = new THREE.Mesh(new THREE.BoxGeometry(0.105, 0.072, 0.042), darkTrimMat);
      inner.position.z = 0.004;
      segGroup.add(outer, inner);
      bodyTilt.add(segGroup);
    }

    // Corner red lower vent reflectors
    const vent = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.034, 0.04), brakeStripMat);
    vent.position.set(side * 0.85, 0.41, 2.30);
    vent.rotation.z = side * 0.22;
    bodyTilt.add(vent);
  }

  // Lower sculpted rear diffuser apron
  const diffuserBase = new THREE.Mesh(new THREE.BoxGeometry(2.02, 0.26, 0.26), carbonMat);
  diffuserBase.position.set(0, 0.28, 2.20);
  bodyTilt.add(diffuserBase);

  // 7 sharp vertical rear diffuser fins
  for (let i = -3; i <= 3; i++) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.22, 0.34), darkTrimMat);
    fin.position.set(i * 0.25, 0.24, 2.25);
    fin.rotation.x = -0.12;
    bodyTilt.add(fin);
  }

  // Central F1 rain light inside diffuser
  const rainLight = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.055, 0.04), brakeStripMat);
  rainLight.position.set(0, 0.23, 2.35);
  bodyTilt.add(rainLight);

  // Licence plate: "SOUBHIK 007"
  if (livery.plate) {
    const plateMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.58, 0.15),
      new THREE.MeshBasicMaterial({ map: textures.plateMap })
    );
    plateMesh.position.set(0, 0.37, 2.345);
    bodyTilt.add(plateMesh);
  }

  // Four round chrome exhausts + animated blue Nitro flames!
  const flameGroups: THREE.Group[] = [];
  const flameMats: THREE.MeshBasicMaterial[] = [];
  for (const ex of [-0.64, -0.44, 0.44, 0.64]) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.092, 0.18, 16), chromeMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(ex, 0.34, 2.29);
    bodyTilt.add(pipe);

    const throat = new THREE.Mesh(new THREE.CircleGeometry(0.072, 12), exhaustInnerMat);
    throat.position.set(ex, 0.34, 2.382);
    bodyTilt.add(throat);

    const fGroup = new THREE.Group();
    fGroup.position.set(ex, 0.34, 2.37);
    fGroup.visible = false;

    const outerMat = new THREE.MeshBasicMaterial({
      color: 0x1ea8ff,
      transparent: true,
      opacity: 0.90,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xdaf8ff,
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    flameMats.push(outerMat, innerMat);

    const outerCone = new THREE.Mesh(new THREE.ConeGeometry(0.095, 0.98, 10, 1, true), outerMat);
    outerCone.rotation.x = Math.PI / 2;
    outerCone.position.z = 0.49;
    const innerCone = new THREE.Mesh(new THREE.ConeGeometry(0.052, 0.58, 8, 1, true), innerMat);
    innerCone.rotation.x = Math.PI / 2;
    innerCone.position.z = 0.29;
    fGroup.add(outerCone, innerCone);
    bodyTilt.add(fGroup);
    flameGroups.push(fGroup);
  }

  // ---------- LARGE GT REAR WING ----------
  const wingGroup = new THREE.Group();
  const wingBlade = new THREE.Mesh(makeRoundedBox(2.12, 0.05, 0.30, 0.018), carbonMat);
  wingBlade.position.set(0, 1.07, 2.15);
  wingBlade.rotation.x = 0.14;
  wingGroup.add(wingBlade);

  const wingCenterLight = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.026, 0.03), brakeStripMat);
  wingCenterLight.position.set(0, 1.08, 2.30);
  wingGroup.add(wingCenterLight);

  for (const side of [-1, 1]) {
    const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.34, 0.18), carbonMat);
    pylon.position.set(side * 0.46, 0.91, 2.10);
    pylon.rotation.x = -0.18;
    wingGroup.add(pylon);

    const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.22, 0.42), carbonMat);
    endplate.position.set(side * 1.07, 1.05, 2.16);
    endplate.rotation.z = side * -0.05;
    wingGroup.add(endplate);

    // Sleek deck edge glowing red accent strips under wing
    const deckTail = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.032, 0.04), tailLightMat);
    deckTail.position.set(side * 0.44, 0.85, 2.24);
    wingGroup.add(deckTail);
  }
  bodyTilt.add(wingGroup);

  // ---------- WHEELS & ALLOY RIMS ----------
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x12151a, roughness: 0.84, metalness: 0.05 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xb0bccb, metalness: 0.88, roughness: 0.22 });

  const wheels: THREE.Object3D[] = [];
  const frontWheelPivots: THREE.Object3D[] = [];

  for (const wd of [
    { x: -0.97, y: 0.33, z: -1.36, front: true, width: 0.30 },
    { x: 0.97, y: 0.33, z: -1.36, front: true, width: 0.30 },
    { x: -1.00, y: 0.35, z: 1.28, front: false, width: 0.36 },
    { x: 1.00, y: 0.35, z: 1.28, front: false, width: 0.36 },
  ]) {
    const pivot = new THREE.Group();
    pivot.position.set(wd.x, wd.y, wd.z);

    const spinGroup = new THREE.Group();
    const radius = wd.front ? 0.33 : 0.35;

    const tire = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, wd.width, 18), tireMat);
    tire.rotation.z = Math.PI / 2;
    spinGroup.add(tire);

    const rim = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.70, radius * 0.70, wd.width + 0.02, 12), rimMat);
    rim.rotation.z = Math.PI / 2;
    spinGroup.add(rim);

    for (let s = 0; s < 5; s++) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(wd.width + 0.04, 0.045, radius * 1.18), darkTrimMat);
      spoke.rotation.x = (s * Math.PI) / 5;
      spinGroup.add(spoke);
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

    tailLightMat.color.setHex(braking ? 0xff5a45 : 0xff1e16);
    brakeStripMat.color.setHex(braking ? 0xff7859 : 0xff3624);
    tailGlowMat.opacity = livery.isPlayer ? (braking ? 1.0 : nitro ? 0.92 : 0.85) : braking ? 0.9 : 0.6;
    tailGlowMesh.scale.set(braking ? 1.2 : 1.0, braking ? 1.25 : 1.0, 1);

    for (let i = 0; i < flameGroups.length; i++) {
      const fg = flameGroups[i];
      fg.visible = nitro;
      if (nitro) {
        const flicker = 0.78 + 0.44 * Math.sin(time * 54 + i * 2.1);
        const wide = 0.92 + 0.18 * Math.cos(time * 38 + i);
        fg.scale.set(wide, wide, flicker * (0.95 + speedMs * 0.008));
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
