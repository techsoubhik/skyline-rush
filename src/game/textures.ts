import * as THREE from 'three';

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

// Fast deterministic PRNG (Mulberry32) so textures look consistent every load
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Tileable 2D value noise for seamless photogrammetric-style PBR maps
function makeTileableNoise(gridSize: number, seed: number) {
  const rng = makeRng(seed);
  const grid = new Float32Array(gridSize * gridSize);
  for (let i = 0; i < grid.length; i++) grid[i] = rng();
  const sample = (u: number, v: number): number => {
    const x = ((u % 1) + 1) % 1 * gridSize;
    const y = ((v % 1) + 1) % 1 * gridSize;
    const x0 = Math.floor(x) % gridSize;
    const y0 = Math.floor(y) % gridSize;
    const x1 = (x0 + 1) % gridSize;
    const y1 = (y0 + 1) % gridSize;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const n00 = grid[y0 * gridSize + x0];
    const n10 = grid[y0 * gridSize + x1];
    const n01 = grid[y1 * gridSize + x0];
    const n11 = grid[y1 * gridSize + x1];
    const nx0 = n00 + (n10 - n00) * sx;
    const nx1 = n01 + (n11 - n01) * sx;
    return nx0 + (nx1 - nx0) * sy;
  };
  return sample;
}

function makeFbm2D(baseFreq: number, octaves: number, seed: number) {
  const layers = Array.from({ length: octaves }, (_, i) => ({
    fn: makeTileableNoise(baseFreq * (1 << i), seed + i * 97),
    amp: Math.pow(0.5, i),
  }));
  const norm = layers.reduce((acc, l) => acc + l.amp, 0);
  return (u: number, v: number): number => {
    let sum = 0;
    for (let i = 0; i < layers.length; i++) {
      sum += layers[i].fn(u, v) * layers[i].amp;
    }
    return sum / norm;
  };
}

// Sobel filter converting a scalar height buffer [0..1] into a tangent-space normal CanvasTexture
function heightToNormalTexture(
  heights: Float32Array,
  w: number,
  h: number,
  strength: number,
  wrapX = true,
  wrapY = true
): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const data = img.data;

  const at = (x: number, y: number): number => {
    const cx = wrapX ? ((x % w) + w) % w : Math.max(0, Math.min(w - 1, x));
    const cy = wrapY ? ((y % h) + h) % h : Math.max(0, Math.min(h - 1, y));
    return heights[cy * w + cx];
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = at(x - 1, y - 1);
      const t = at(x, y - 1);
      const tr = at(x + 1, y - 1);
      const l = at(x - 1, y);
      const r = at(x + 1, y);
      const bl = at(x - 1, y + 1);
      const b = at(x, y + 1);
      const br = at(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const nx = -dx;
      const ny = dy; // OpenGL normal Y-up convention
      const nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);

      const idx = (y * w + x) * 4;
      data[idx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = wrapX ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = wrapY ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  return tex;
}

export interface BannerTextures {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

export interface GameTextures {
  asphaltMap: THREE.CanvasTexture;
  asphaltNormal: THREE.CanvasTexture;
  asphaltRoughness: THREE.CanvasTexture;
  kerbMap: THREE.CanvasTexture;
  kerbNormal: THREE.CanvasTexture;
  concreteMap: THREE.CanvasTexture;
  concreteNormal: THREE.CanvasTexture;
  concreteRoughness: THREE.CanvasTexture;
  bridgeSteelMap: THREE.CanvasTexture;
  bridgeSteelNormal: THREE.CanvasTexture;
  bridgeSteelRoughness: THREE.CanvasTexture;
  carbonMap: THREE.CanvasTexture;
  carbonNormal: THREE.CanvasTexture;
  carbonRoughness: THREE.CanvasTexture;
  rockMap: THREE.CanvasTexture;
  rockNormal: THREE.CanvasTexture;
  rockRoughness: THREE.CanvasTexture;
  buildingMap: THREE.CanvasTexture;
  buildingEmissive: THREE.CanvasTexture;
  buildingRoughness: THREE.CanvasTexture;
  containerNormal: THREE.CanvasTexture;
  containerRoughness: THREE.CanvasTexture;
  chevronMap: THREE.CanvasTexture;
  chevronFlipMap: THREE.CanvasTexture;
  chevronEmissiveMap: THREE.CanvasTexture;
  chevronEmissiveFlipMap: THREE.CanvasTexture;
  plateMap: THREE.CanvasTexture;
  plateEmissiveMap: THREE.CanvasTexture;
  tunnelWallMap: THREE.CanvasTexture;
  tunnelWallNormal: THREE.CanvasTexture;
  tunnelWallRoughness: THREE.CanvasTexture;
  skyMap: THREE.DataTexture;
  envMap: THREE.Texture;
  tailGlowMap: THREE.CanvasTexture;
  carShadowMap: THREE.CanvasTexture;
  sunFlareMap: THREE.CanvasTexture;
  smokeMap: THREE.CanvasTexture;
  waterNormalMap: THREE.CanvasTexture;
  finishBannerMap: THREE.CanvasTexture;
  finishBannerEmissive: THREE.CanvasTexture;
  createGateBanner: (text: string, isFinish?: boolean) => THREE.CanvasTexture;
  createGateBannerSet: (text: string, isFinish?: boolean) => BannerTextures;
}

export function buildGameTextures(renderer: THREE.WebGLRenderer): GameTextures {
  const maxAniso = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  const rng = makeRng(202607);

  // ---------- 1. PHOTOGRAMMETRIC WET ASPHALT (1024x1024 albedo + Sobel normal + puddle roughness) ----------
  const aSize = 512;
  const [aCanvas, actx] = createCanvas(aSize, aSize);
  const [rCanvas, rctx] = createCanvas(aSize, aSize);
  const aImg = actx.createImageData(aSize, aSize);
  const rImg = rctx.createImageData(aSize, aSize);
  const aHeight = new Float32Array(aSize * aSize);

  const fbmMacro = makeFbm2D(4, 4, 101);
  const fbmGrain = makeFbm2D(24, 3, 202);
  const fbmPuddle = makeFbm2D(3, 4, 303);
  const fbmCrack = makeFbm2D(8, 3, 404);

  for (let y = 0; y < aSize; y++) {
    const v = y / aSize;
    for (let x = 0; x < aSize; x++) {
      const u = x / aSize;
      const macro = fbmMacro(u, v);
      const grain = fbmGrain(u, v);
      const fine = rng();
      const puddleNoise = fbmPuddle(u * 1.5, v * 0.75);
      const crackRaw = Math.abs(fbmCrack(u, v) - 0.5);
      const crack = crackRaw < 0.011 ? 1.0 - crackRaw / 0.011 : 0.0;

      // Subtle tire wear ruts across 3 arcade lanes
      const rut =
        Math.exp(-Math.pow((u - 0.19) / 0.055, 2)) +
        Math.exp(-Math.pow((u - 0.28) / 0.055, 2)) +
        Math.exp(-Math.pow((u - 0.46) / 0.055, 2)) +
        Math.exp(-Math.pow((u - 0.55) / 0.055, 2)) +
        Math.exp(-Math.pow((u - 0.73) / 0.055, 2)) +
        Math.exp(-Math.pow((u - 0.82) / 0.055, 2));

      // Edge dirt & brake grime near shoulders
      const edgeDist = Math.min(u, 1 - u);
      const shoulderDirt = Math.max(0, 1 - edgeDist / 0.09);

      // Soft wet puddle mask (stronger in tire ruts; broad transition avoids sharp plastic contour rings)
      const puddle = Math.max(0, Math.min(1, (puddleNoise + rut * 0.16 - 0.50) * 1.65));

      // Dark crushed basalt tarmac — smooth silky wet asphalt without harsh gravel sparkle or puddle step creases
      const h = macro * 0.48 + grain * 0.36 + fine * 0.06 - crack * 0.25;
      const puddleSmooth = puddle * puddle * (3 - 2 * puddle);
      aHeight[y * aSize + x] = h * (1 - puddleSmooth * 0.55) + 0.5 * (puddleSmooth * 0.55);

      let base = 22 + macro * 11 + grain * 8 + fine * 3 - rut * 4.5 - crack * 8;
      base *= 1 - puddleSmooth * 0.20; // gentle darkening for damp lanes
      // Subtle brown-ochre road dust at kerb edges
      const rCol = Math.max(8, Math.min(255, base + shoulderDirt * 14));
      const gCol = Math.max(9, Math.min(255, base + 1 + shoulderDirt * 11));
      const bCol = Math.max(11, Math.min(255, base + 4 + shoulderDirt * 6));

      // Roughness: natural damp asphalt (0.38), worn ruts (0.48), dry aggregate (0.68-0.82)
      let rough = 0.70 + (grain - 0.5) * 0.10 - rut * 0.12 + shoulderDirt * 0.12;
      rough = rough * (1 - puddleSmooth * 0.75) + 0.38 * (puddleSmooth * 0.75);
      const rByte = Math.round(Math.max(0.32, Math.min(0.95, rough)) * 255);

      const idx = (y * aSize + x) * 4;
      aImg.data[idx] = rCol;
      aImg.data[idx + 1] = gCol;
      aImg.data[idx + 2] = bCol;
      aImg.data[idx + 3] = 255;

      rImg.data[idx] = rByte;
      rImg.data[idx + 1] = rByte;
      rImg.data[idx + 2] = rByte;
      rImg.data[idx + 3] = 255;
    }
  }
  actx.putImageData(aImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);

  // Upscale 512px procedural basalt/puddle base to crisp 1024x1024 so lane markings stay razor-sharp
  // right in front of the bumper with zero extra fBm CPU cost at startup!
  const aHiSize = 1024;
  const [aHiCanvas, aHiCtx] = createCanvas(aHiSize, aHiSize);
  const [rHiCanvas, rHiCtx] = createCanvas(aHiSize, aHiSize);
  aHiCtx.imageSmoothingEnabled = true;
  aHiCtx.imageSmoothingQuality = 'high';
  rHiCtx.imageSmoothingEnabled = true;
  rHiCtx.imageSmoothingQuality = 'high';
  aHiCtx.drawImage(aCanvas, 0, 0, aHiSize, aHiSize);
  rHiCtx.drawImage(rCanvas, 0, 0, aHiSize, aHiSize);

  // Weathered crisp yellow edge & white shoulder + dashed lane dividers (with subtle tire scuff wear)
  const paintLine = (x: number, y: number, w: number, h: number, color: string) => {
    aHiCtx.fillStyle = color;
    aHiCtx.fillRect(x, y, w, h);
    // Slightly higher roughness on reflective thermoplastic paint, chipped by tire noise
    rHiCtx.fillStyle = 'rgba(138, 138, 138, 0.72)';
    rHiCtx.fillRect(x, y, w, h);
    // Micro tire wear specks on painted lines
    for (let i = 0; i < Math.floor((w * h) / 140); i++) {
      const px = x + rng() * w;
      const py = y + rng() * h;
      aHiCtx.fillStyle = `rgba(22, 24, 28, ${0.06 + rng() * 0.16})`;
      aHiCtx.fillRect(px, py, 2, 4 + rng() * 6);
    }
  };
  paintLine(44, 0, 20, aHiSize, '#f0b624');
  paintLine(aHiSize - 64, 0, 20, aHiSize, '#f0b624');
  paintLine(76, 0, 12, aHiSize, '#e6ecf4');
  paintLine(aHiSize - 88, 0, 12, aHiSize, '#e6ecf4');
  for (let y = 0; y < aHiSize; y += 256) {
    paintLine(342, y + 28, 22, 148, '#edf2f8');
    paintLine(660, y + 28, 22, 148, '#edf2f8');
  }

  const asphaltMap = new THREE.CanvasTexture(aHiCanvas);
  asphaltMap.wrapS = THREE.RepeatWrapping;
  asphaltMap.wrapT = THREE.RepeatWrapping;
  asphaltMap.anisotropy = maxAniso;
  asphaltMap.colorSpace = THREE.SRGBColorSpace;

  const asphaltNormal = heightToNormalTexture(aHeight, aSize, aSize, 1.45, true, true);
  asphaltNormal.anisotropy = maxAniso;

  const asphaltRoughness = new THREE.CanvasTexture(rHiCanvas);
  asphaltRoughness.wrapS = THREE.RepeatWrapping;
  asphaltRoughness.wrapT = THREE.RepeatWrapping;
  asphaltRoughness.anisotropy = maxAniso;

  // ---------- 2. SCUFFED RED & WHITE KERB (albedo + normal) ----------
  const [kCanvas, kctx] = createCanvas(128, 256);
  const kH = new Float32Array(128 * 256);
  const kNoise = makeFbm2D(8, 3, 505);
  for (let y = 0; y < 256; y++) {
    const isRed = y < 128;
    for (let x = 0; x < 128; x++) {
      const n = kNoise(x / 128, y / 256);
      const chip = n > 0.72 ? (n - 0.72) * 3.0 : 0;
      const scuff = x < 42 && (y % 64 > 14 && y % 64 < 48) ? 0.25 * n : 0;
      const bevel = Math.sin((y % 128) / 128 * Math.PI);
      kH[y * 128 + x] = 0.5 + bevel * 0.25 + n * 0.16 - chip * 0.2;
      const baseR = isRed ? 196 : 220;
      const baseG = isRed ? 42 : 222;
      const baseB = isRed ? 34 : 224;
      const darken = 1 - scuff - chip * 0.28 - (x < 10 ? 0.28 : 0);
      kctx.fillStyle = `rgb(${Math.round((baseR * (1 - chip * 0.35) + 125 * chip * 0.35) * darken)},${Math.round(
        (baseG * (1 - chip * 0.35) + 125 * chip * 0.35) * darken
      )},${Math.round((baseB * (1 - chip * 0.35) + 125 * chip * 0.35) * darken)})`;
      kctx.fillRect(x, y, 1, 1);
    }
  }
  const kerbMap = new THREE.CanvasTexture(kCanvas);
  kerbMap.wrapS = THREE.RepeatWrapping;
  kerbMap.wrapT = THREE.RepeatWrapping;
  kerbMap.anisotropy = maxAniso;
  kerbMap.colorSpace = THREE.SRGBColorSpace;
  const kerbNormal = heightToNormalTexture(kH, 128, 256, 3.2, true, true);

  // ---------- 3. WEATHERED POURED CONCRETE + EDGE WEAR (albedo + normal + roughness) ----------
  const cSize = 256;
  const [cCanvas, cctx] = createCanvas(cSize, cSize);
  const [crCanvas, crctx] = createCanvas(cSize, cSize);
  const cImg = cctx.createImageData(cSize, cSize);
  const crImg = crctx.createImageData(cSize, cSize);
  const cH = new Float32Array(cSize * cSize);
  const cNoise = makeFbm2D(5, 4, 606);
  const cFine = makeFbm2D(20, 2, 707);

  for (let y = 0; y < cSize; y++) {
    const v = y / cSize;
    for (let x = 0; x < cSize; x++) {
      const u = x / cSize;
      const n = cNoise(u, v);
      const f = cFine(u, v);
      // Formwork seam lines & vertical rain streaks
      const seamX = x % 64 < 3 ? 0.65 : 0;
      const seamY = y % 128 < 2 ? 0.55 : 0;
      const streak = Math.max(0, cNoise(u * 4.0, 0.1) - 0.55) * (1 - v) * 1.4;
      const bottomGrime = Math.pow(v, 2.2) * 0.35;
      const moss = bottomGrime * Math.max(0, n - 0.48) * 1.8;

      const shade = 0.68 + n * 0.30 + f * 0.14 - seamX * 0.25 - seamY * 0.2 - streak * 0.22 - bottomGrime * 0.38;
      const r = Math.max(18, Math.min(255, Math.round(118 * shade - moss * 14)));
      const g = Math.max(20, Math.min(255, Math.round(122 * shade + moss * 10)));
      const b = Math.max(22, Math.min(255, Math.round(128 * shade - moss * 16)));
      const rough = Math.round(Math.max(0.65, Math.min(0.98, 0.84 + f * 0.14 - streak * 0.18)) * 255);

      cH[y * cSize + x] = n * 0.5 + f * 0.35 - seamX * 0.38 - seamY * 0.32;
      const idx = (y * cSize + x) * 4;
      cImg.data[idx] = r;
      cImg.data[idx + 1] = g;
      cImg.data[idx + 2] = b;
      cImg.data[idx + 3] = 255;
      crImg.data[idx] = rough;
      crImg.data[idx + 1] = rough;
      crImg.data[idx + 2] = rough;
      crImg.data[idx + 3] = 255;
    }
  }
  cctx.putImageData(cImg, 0, 0);
  crctx.putImageData(crImg, 0, 0);
  // Subtle formwork tie-rod holes
  cctx.fillStyle = 'rgba(20, 22, 26, 0.58)';
  for (let py = 32; py < cSize; py += 64) {
    for (let px = 32; px < cSize; px += 64) {
      cctx.beginPath();
      cctx.arc(px, py, 2.2, 0, Math.PI * 2);
      cctx.fill();
    }
  }

  const concreteMap = new THREE.CanvasTexture(cCanvas);
  concreteMap.wrapS = THREE.RepeatWrapping;
  concreteMap.wrapT = THREE.RepeatWrapping;
  concreteMap.anisotropy = maxAniso;
  concreteMap.colorSpace = THREE.SRGBColorSpace;
  const concreteNormal = heightToNormalTexture(cH, cSize, cSize, 3.0, true, true);
  concreteNormal.anisotropy = maxAniso;
  const concreteRoughness = new THREE.CanvasTexture(crCanvas);
  concreteRoughness.wrapS = THREE.RepeatWrapping;
  concreteRoughness.wrapT = THREE.RepeatWrapping;
  concreteRoughness.anisotropy = maxAniso;

  // ---------- 4. WEATHERED BRIDGE STEEL (rivets + rust edge wear + chipped paint) ----------
  const [bsCanvas, bsctx] = createCanvas(256, 256);
  const [bsrCanvas, bsrctx] = createCanvas(256, 256);
  const bsImg = bsctx.createImageData(256, 256);
  const bsrImg = bsrctx.createImageData(256, 256);
  const bsH = new Float32Array(256 * 256);
  const bsNoise = makeFbm2D(6, 4, 808);

  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const n = bsNoise(x / 256, y / 256);
      const px = x % 64;
      const py = y % 64;
      const edge = Math.min(px, 64 - px, py, 64 - py);
      const isSeam = edge < 2;
      const rustMask = Math.max(0, Math.min(1, (1 - edge / 9) * n * 1.45 + Math.max(0, n - 0.68) * 2.1));
      const baseR = 178 + (n - 0.5) * 26;
      const baseG = 56 + (n - 0.5) * 18;
      const baseB = 34 + (n - 0.5) * 14;
      // Blend toward dark oxidized rust (96, 42, 22)
      const r = baseR * (1 - rustMask) + 92 * rustMask - (isSeam ? 38 : 0);
      const g = baseG * (1 - rustMask) + 38 * rustMask - (isSeam ? 18 : 0);
      const b = baseB * (1 - rustMask) + 20 * rustMask - (isSeam ? 12 : 0);
      const rough = 0.40 + rustMask * 0.48 + (isSeam ? 0.12 : 0);

      // Rivets along panel borders
      let rivetH = 0;
      if ((px === 6 || px === 58) && py % 16 === 8) rivetH = 0.65;
      if ((py === 6 || py === 58) && px % 16 === 8) rivetH = 0.65;
      bsH[y * 256 + x] = 0.5 + n * 0.16 - (isSeam ? 0.35 : 0) + rivetH;

      const idx = (y * 256 + x) * 4;
      bsImg.data[idx] = Math.max(12, Math.min(255, Math.round(r)));
      bsImg.data[idx + 1] = Math.max(8, Math.min(255, Math.round(g)));
      bsImg.data[idx + 2] = Math.max(6, Math.min(255, Math.round(b)));
      bsImg.data[idx + 3] = 255;
      const rb = Math.round(Math.min(0.96, rough) * 255);
      bsrImg.data[idx] = rb;
      bsrImg.data[idx + 1] = rb;
      bsrImg.data[idx + 2] = rb;
      bsrImg.data[idx + 3] = 255;
    }
  }
  bsctx.putImageData(bsImg, 0, 0);
  bsrctx.putImageData(bsrImg, 0, 0);
  const bridgeSteelMap = new THREE.CanvasTexture(bsCanvas);
  bridgeSteelMap.wrapS = THREE.RepeatWrapping;
  bridgeSteelMap.wrapT = THREE.RepeatWrapping;
  bridgeSteelMap.anisotropy = maxAniso;
  bridgeSteelMap.colorSpace = THREE.SRGBColorSpace;
  const bridgeSteelNormal = heightToNormalTexture(bsH, 256, 256, 3.8, true, true);
  bridgeSteelNormal.anisotropy = maxAniso;
  const bridgeSteelRoughness = new THREE.CanvasTexture(bsrCanvas);
  bridgeSteelRoughness.wrapS = THREE.RepeatWrapping;
  bridgeSteelRoughness.wrapT = THREE.RepeatWrapping;
  bridgeSteelRoughness.anisotropy = maxAniso;

  // ---------- 5. CARBON FIBER 2x2 TWILL WEAVE ----------
  const [cfCanvas, cfctx] = createCanvas(64, 64);
  const [cfrCanvas, cfrctx] = createCanvas(64, 64);
  const cfH = new Float32Array(64 * 64);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const cell = ((Math.floor(x / 4) + Math.floor(y / 4)) % 4);
      const isWarp = cell < 2;
      const wave = isWarp
        ? Math.sin(((x % 8) / 8) * Math.PI)
        : Math.sin(((y % 8) / 8) * Math.PI);
      const lum = isWarp ? 18 + wave * 24 : 11 + wave * 18;
      cfctx.fillStyle = `rgb(${Math.round(lum)},${Math.round(lum + 1)},${Math.round(lum + 3)})`;
      cfctx.fillRect(x, y, 1, 1);
      const rVal = Math.round((isWarp ? 0.24 : 0.36) * 255);
      cfrctx.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
      cfrctx.fillRect(x, y, 1, 1);
      cfH[y * 64 + x] = wave * (isWarp ? 0.8 : 0.5);
    }
  }
  const carbonMap = new THREE.CanvasTexture(cfCanvas);
  carbonMap.wrapS = THREE.RepeatWrapping;
  carbonMap.wrapT = THREE.RepeatWrapping;
  carbonMap.repeat.set(6, 6);
  carbonMap.anisotropy = maxAniso;
  carbonMap.colorSpace = THREE.SRGBColorSpace;
  const carbonNormal = heightToNormalTexture(cfH, 64, 64, 2.2, true, true);
  carbonNormal.repeat.set(6, 6);
  carbonNormal.anisotropy = maxAniso;
  const carbonRoughness = new THREE.CanvasTexture(cfrCanvas);
  carbonRoughness.wrapS = THREE.RepeatWrapping;
  carbonRoughness.wrapT = THREE.RepeatWrapping;
  carbonRoughness.repeat.set(6, 6);
  carbonRoughness.anisotropy = maxAniso;

  // ---------- 6. ALPINE STRATIFIED ROCK & MOSS (photogrammetric mountain detail) ----------
  const [rkCanvas, rkctx] = createCanvas(256, 256);
  const [rkrCanvas, rkrctx] = createCanvas(256, 256);
  const rkImg = rkctx.createImageData(256, 256);
  const rkrImg = rkrctx.createImageData(256, 256);
  const rkH = new Float32Array(256 * 256);
  const rkN = makeFbm2D(4, 5, 909);
  const rkStrata = makeFbm2D(2, 4, 1010);
  for (let y = 0; y < 256; y++) {
    const v = y / 256;
    for (let x = 0; x < 256; x++) {
      const u = x / 256;
      const n = rkN(u, v);
      const st = rkStrata(u * 0.8, v * 1.4);
      const ridged = 1.0 - Math.abs(n * 2.0 - 1.0);
      const h = ridged * 0.58 + st * 0.42;
      rkH[y * 256 + x] = h;
      const lum = 0.72 + h * 0.36;
      const idx = (y * 256 + x) * 4;
      rkImg.data[idx] = Math.max(48, Math.min(255, Math.round(138 * lum)));
      rkImg.data[idx + 1] = Math.max(50, Math.min(255, Math.round(142 * lum)));
      rkImg.data[idx + 2] = Math.max(48, Math.min(255, Math.round(134 * lum)));
      rkImg.data[idx + 3] = 255;
      const rb = Math.round((0.86 + (1 - h) * 0.12) * 255);
      rkrImg.data[idx] = rb;
      rkrImg.data[idx + 1] = rb;
      rkrImg.data[idx + 2] = rb;
      rkrImg.data[idx + 3] = 255;
    }
  }
  rkctx.putImageData(rkImg, 0, 0);
  rkrctx.putImageData(rkrImg, 0, 0);
  const rockMap = new THREE.CanvasTexture(rkCanvas);
  rockMap.wrapS = THREE.RepeatWrapping;
  rockMap.wrapT = THREE.RepeatWrapping;
  rockMap.repeat.set(5, 3);
  rockMap.anisotropy = maxAniso;
  rockMap.colorSpace = THREE.SRGBColorSpace;
  const rockNormal = heightToNormalTexture(rkH, 256, 256, 4.5, true, true);
  rockNormal.repeat.set(5, 3);
  rockNormal.anisotropy = maxAniso;
  const rockRoughness = new THREE.CanvasTexture(rkrCanvas);
  rockRoughness.wrapS = THREE.RepeatWrapping;
  rockRoughness.wrapT = THREE.RepeatWrapping;
  rockRoughness.repeat.set(5, 3);
  rockRoughness.anisotropy = maxAniso;

  // ---------- 7. SKYSCRAPER CURTAIN WALL + GLOWING WINDOWS EMISSIVE ----------
  const [bCanvas, bctx] = createCanvas(256, 512);
  const [beCanvas, bectx] = createCanvas(256, 512);
  const [brCanvas, brctx] = createCanvas(256, 512);
  bctx.fillStyle = '#252c38';
  bctx.fillRect(0, 0, 256, 512);
  bectx.fillStyle = '#000000';
  bectx.fillRect(0, 0, 256, 512);
  brctx.fillStyle = '#a8a8a8';
  brctx.fillRect(0, 0, 256, 512);

  const bRng = makeRng(1313);
  for (let row = 0; row < 32; row++) {
    const wy = row * 16 + 4;
    const floorLitBias = bRng() > 0.62 ? 0.58 : 0.22;
    for (let col = 0; col < 12; col++) {
      const wx = col * 21 + 3;
      const lit = bRng() < floorLitBias;
      const warm = bRng() > 0.25;
      if (lit) {
        const wCol = warm ? `rgb(255,${190 + Math.floor(bRng() * 48)},${120 + Math.floor(bRng() * 55)})` : `rgb(145,215,255)`;
        bctx.fillStyle = wCol;
        bctx.fillRect(wx, wy, 15, 9);
        bectx.fillStyle = wCol;
        bectx.fillRect(wx, wy, 15, 9);
      } else {
        const refl = 38 + Math.floor(bRng() * 26);
        bctx.fillStyle = `rgb(${refl},${refl + 10},${refl + 22})`;
        bctx.fillRect(wx, wy, 15, 9);
      }
      // Glass windows are smooth/reflective vs matte concrete spandrels
      brctx.fillStyle = '#1f1f1f';
      brctx.fillRect(wx, wy, 15, 9);
    }
  }
  const buildingMap = new THREE.CanvasTexture(bCanvas);
  buildingMap.wrapS = THREE.RepeatWrapping;
  buildingMap.wrapT = THREE.RepeatWrapping;
  buildingMap.anisotropy = maxAniso;
  buildingMap.colorSpace = THREE.SRGBColorSpace;
  const buildingEmissive = new THREE.CanvasTexture(beCanvas);
  buildingEmissive.wrapS = THREE.RepeatWrapping;
  buildingEmissive.wrapT = THREE.RepeatWrapping;
  buildingEmissive.anisotropy = maxAniso;
  buildingEmissive.colorSpace = THREE.SRGBColorSpace;
  const buildingRoughness = new THREE.CanvasTexture(brCanvas);
  buildingRoughness.wrapS = THREE.RepeatWrapping;
  buildingRoughness.wrapT = THREE.RepeatWrapping;
  buildingRoughness.anisotropy = maxAniso;

  // ---------- 8. CORRUGATED SHIPPING CONTAINER NORMAL & ROUGHNESS ----------
  const [ctRCanvas, ctRctx] = createCanvas(128, 128);
  const ctH = new Float32Array(128 * 128);
  const ctNoise = makeFbm2D(8, 3, 1414);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const n = ctNoise(x / 128, y / 128);
      const wave = Math.sin((x / 128) * Math.PI * 16) * 0.5 + 0.5;
      const border = x < 6 || x > 121 || y < 6 || y > 121;
      ctH[y * 128 + x] = border ? 0.72 : wave * 0.8 + n * 0.1;
      const edgeWear = (border || n > 0.72) ? 0.86 : 0.48;
      const rb = Math.round(edgeWear * 255);
      ctRctx.fillStyle = `rgb(${rb},${rb},${rb})`;
      ctRctx.fillRect(x, y, 1, 1);
    }
  }
  const containerNormal = heightToNormalTexture(ctH, 128, 128, 4.2, true, true);
  containerNormal.anisotropy = maxAniso;
  const containerRoughness = new THREE.CanvasTexture(ctRCanvas);
  containerRoughness.wrapS = THREE.RepeatWrapping;
  containerRoughness.wrapT = THREE.RepeatWrapping;
  containerRoughness.anisotropy = maxAniso;

  // ---------- 9. YELLOW CHEVRON SIGN (diffuse + reflective emissive) ----------
  function makeChevronPair(flip: boolean): { map: THREE.CanvasTexture; emissive: THREE.CanvasTexture } {
    const [c, ctx] = createCanvas(256, 256);
    const [e, ectx] = createCanvas(256, 256);
    ctx.fillStyle = '#141922';
    ctx.fillRect(0, 0, 256, 256);
    ectx.fillStyle = '#000000';
    ectx.fillRect(0, 0, 256, 256);

    const drawArrows = (target: CanvasRenderingContext2D, color: string) => {
      target.strokeStyle = color;
      target.lineWidth = 10;
      target.strokeRect(10, 10, 236, 236);
      target.save();
      if (flip) {
        target.translate(256, 0);
        target.scale(-1, 1);
      }
      target.lineWidth = 42;
      target.lineCap = 'butt';
      target.lineJoin = 'miter';
      target.beginPath();
      target.moveTo(84, 46);
      target.lineTo(176, 128);
      target.lineTo(84, 210);
      target.stroke();
      target.restore();
    };
    drawArrows(ctx, '#ffd824');
    drawArrows(ectx, '#ffbe18');

    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = maxAniso;
    const emissive = new THREE.CanvasTexture(e);
    emissive.colorSpace = THREE.SRGBColorSpace;
    emissive.anisotropy = maxAniso;
    return { map, emissive };
  }
  const chevR = makeChevronPair(false);
  const chevL = makeChevronPair(true);

  // ---------- 10. LICENSE PLATE: SOUBHIK 007 (diffuse + subtle LED plate glow) ----------
  const [pCanvas, pctx] = createCanvas(512, 128);
  const [peCanvas, pectx] = createCanvas(512, 128);
  pctx.fillStyle = '#101620';
  pctx.fillRect(0, 0, 512, 128);
  pctx.strokeStyle = '#c8d4e3';
  pctx.lineWidth = 7;
  pctx.strokeRect(7, 7, 498, 114);
  pctx.fillStyle = '#ff6e1a';
  pctx.fillRect(14, 14, 20, 100);
  pctx.fillStyle = '#f5f8fc';
  pctx.font = 'italic 900 58px "Barlow Condensed", "Arial Narrow", sans-serif';
  pctx.textAlign = 'center';
  pctx.textBaseline = 'middle';
  pctx.fillText('SOUBHIK 007', 270, 67);

  pectx.fillStyle = '#080c14';
  pectx.fillRect(0, 0, 512, 128);
  pectx.fillStyle = '#ff5a12';
  pectx.fillRect(14, 14, 20, 100);
  pectx.fillStyle = '#dde9ff';
  pectx.font = 'italic 900 58px "Barlow Condensed", "Arial Narrow", sans-serif';
  pectx.textAlign = 'center';
  pectx.textBaseline = 'middle';
  pectx.fillText('SOUBHIK 007', 270, 67);

  const plateMap = new THREE.CanvasTexture(pCanvas);
  plateMap.colorSpace = THREE.SRGBColorSpace;
  plateMap.anisotropy = maxAniso;
  const plateEmissiveMap = new THREE.CanvasTexture(peCanvas);
  plateEmissiveMap.colorSpace = THREE.SRGBColorSpace;

  // ---------- 11. TUNNEL CONCRETE PANEL WALL (symmetrical, crisp architectural ribs + damp soot wear) ----------
  const [tCanvas, tctx] = createCanvas(512, 256);
  const [trCanvas, trctx] = createCanvas(512, 256);
  const tH = new Float32Array(512 * 256);
  const tNoise = makeFbm2D(6, 4, 1616);

  for (let y = 0; y < 256; y++) {
    // Symmetric from wall base (y=0, y=256) to ceiling crown (y=128)
    const archDist = Math.abs(y - 128) / 128; // 0 = crown, 1 = floor base
    for (let x = 0; x < 512; x++) {
      const n = tNoise(x / 512, y / 256);
      const seamX = x % 64 < 4 ? 1 : 0;
      const seamY = y % 64 < 3 ? 1 : 0;
      const soot = (1 - archDist) * 0.25 + n * 0.14;
      const dampBase = Math.pow(archDist, 2.8) * 0.35;
      const shade = 0.42 + n * 0.16 - seamX * 0.18 - seamY * 0.14 - soot * 0.22 - dampBase * 0.25;
      const r = Math.max(18, Math.min(255, Math.round(92 * shade)));
      const g = Math.max(22, Math.min(255, Math.round(104 * shade)));
      const b = Math.max(28, Math.min(255, Math.round(122 * shade)));
      tctx.fillStyle = `rgb(${r},${g},${b})`;
      tctx.fillRect(x, y, 1, 1);
      const rough = Math.round(Math.max(0.32, Math.min(0.95, 0.72 - dampBase * 0.42 + n * 0.16)) * 255);
      trctx.fillStyle = `rgb(${rough},${rough},${rough})`;
      trctx.fillRect(x, y, 1, 1);
      tH[y * 512 + x] = 0.5 + n * 0.22 - seamX * 0.42 - seamY * 0.32;
    }
  }
  const tunnelWallMap = new THREE.CanvasTexture(tCanvas);
  tunnelWallMap.wrapS = THREE.RepeatWrapping;
  tunnelWallMap.wrapT = THREE.ClampToEdgeWrapping;
  tunnelWallMap.anisotropy = maxAniso;
  tunnelWallMap.colorSpace = THREE.SRGBColorSpace;
  const tunnelWallNormal = heightToNormalTexture(tH, 512, 256, 3.6, true, false);
  tunnelWallNormal.anisotropy = maxAniso;
  const tunnelWallRoughness = new THREE.CanvasTexture(trCanvas);
  tunnelWallRoughness.wrapS = THREE.RepeatWrapping;
  tunnelWallRoughness.wrapT = THREE.ClampToEdgeWrapping;
  tunnelWallRoughness.anisotropy = maxAniso;

  // ---------- 12. TRUE HDRI GOLDEN-HOUR EQUIRECTANGULAR ENVIRONMENT (Float/HalfFloat DataTexture!) ----------
  // Sun direction matches track.ts: (0.08, 0.145, -0.986)
  const sunDir = new THREE.Vector3(0.08, 0.145, -0.986).normalize();
  const hdrW = 512;
  const hdrH = 256;
  const hdrData = new Float32Array(hdrW * hdrH * 4);
  const cloudNoise = makeFbm2D(4, 5, 1919);
  const cirrusNoise = makeFbm2D(8, 3, 2020);
  const dir = new THREE.Vector3();

  for (let y = 0; y < hdrH; y++) {
    // Three.js Equirectangular DataTexture: row 0 = bottom (-Y), row hdrH-1 = top (+Y)
    const v = y / (hdrH - 1);
    const phi = (1.0 - v) * Math.PI; // 0 = zenith (+Y), PI = nadir (-Y)
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);

    for (let x = 0; x < hdrW; x++) {
      const u = x / (hdrW - 1);
      // Matches Three.js equirectangular mapping: u=0.5 -> +X, u=0.75 -> -Z
      const theta = (u - 0.5) * Math.PI * 2.0;
      dir.set(sinPhi * Math.cos(theta), cosPhi, sinPhi * Math.sin(theta));

      const elev = dir.y;
      const sunDot = Math.max(0, dir.dot(sunDir));

      let r = 0;
      let g = 0;
      let b = 0;

      if (elev >= 0) {
        // Rayleigh sky gradient: deep cinema slate-blue zenith -> crisp warm amber horizon
        const hPow = Math.pow(1.0 - elev, 2.8);
        const hTight = Math.pow(1.0 - elev, 7.5);
        r = 0.08 + hPow * 0.62 + hTight * 0.68;
        g = 0.16 + hPow * 0.44 + hTight * 0.36;
        b = 0.34 + hPow * 0.20 + hTight * 0.04;

        // Mie forward-scattering golden glow around low sun (capped cleanly to prevent bloom washout!)
        const mieBroad = Math.pow(sunDot, 5.0);
        const mieCore = Math.pow(sunDot, 42.0);
        const sunDisc = Math.pow(sunDot, 640.0);
        r += mieBroad * 0.36 + mieCore * 0.78 + sunDisc * 2.1;
        g += mieBroad * 0.21 + mieCore * 0.56 + sunDisc * 1.75;
        b += mieBroad * 0.08 + mieCore * 0.28 + sunDisc * 1.1;

        // Layered sunlit golden-hour cumulus & high cirrus clouds
        const cloudMask = Math.max(0, Math.min(1, (elev - 0.03) * 4.5)) * Math.max(0, Math.min(1, (0.75 - elev) * 2.5));
        if (cloudMask > 0.01) {
          const cu = u * 2.0;
          const cv = elev * 1.8;
          const cn = cloudNoise(cu, cv);
          const ci = cirrusNoise(cu * 1.5, cv * 2.0);
          const density = Math.max(0, (cn - 0.48) * 2.4) * cloudMask;
          const wisp = Math.max(0, (ci - 0.56) * 1.6) * cloudMask * 0.45;
          const cTot = Math.min(1, density + wisp);
          // Warm sunlit rims near sun, cool blue-slate cloud bellies away from sun
          const rim = 0.35 + 0.65 * Math.pow(sunDot, 2.0);
          const cR = 0.22 * (1 - rim) + (1.45 + mieBroad * 0.8) * rim;
          const cG = 0.26 * (1 - rim) + (0.98 + mieBroad * 0.4) * rim;
          const cB = 0.36 * (1 - rim) + (0.64 + mieBroad * 0.12) * rim;
          r = r * (1 - cTot * 0.72) + cR * cTot * 0.72;
          g = g * (1 - cTot * 0.72) + cG * cTot * 0.72;
          b = b * (1 - cTot * 0.72) + cB * cTot * 0.72;
        }
      } else {
        // Dark coastal ocean & mountain ground bounce (crucial for rich filmic road/car contrast!)
        const down = Math.min(1, -elev);
        const rimGlow = Math.pow(1 - down, 6.0) * (0.4 + 0.6 * Math.pow(sunDot, 3.0));
        r = 0.025 + rimGlow * 0.32;
        g = 0.042 + rimGlow * 0.20;
        b = 0.068 + rimGlow * 0.12;
      }

      const idx = (y * hdrW + x) * 4;
      hdrData[idx] = Number.isFinite(r) ? Math.max(0, Math.min(2.8, r)) : 0;
      hdrData[idx + 1] = Number.isFinite(g) ? Math.max(0, Math.min(2.8, g)) : 0;
      hdrData[idx + 2] = Number.isFinite(b) ? Math.max(0, Math.min(2.8, b)) : 0;
      hdrData[idx + 3] = 1.0;
    }
  }

  const skyMap = new THREE.DataTexture(hdrData, hdrW, hdrH, THREE.RGBAFormat, THREE.FloatType);
  skyMap.mapping = THREE.EquirectangularReflectionMapping;
  skyMap.magFilter = THREE.LinearFilter;
  skyMap.minFilter = THREE.LinearFilter;
  skyMap.needsUpdate = true;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envMap = pmrem.fromEquirectangular(skyMap).texture;
  pmrem.dispose();

  // ---------- 13. WATER RIPPLE NORMAL MAP (multi-octave wave normals) ----------
  const wSize = 256;
  const wH = new Float32Array(wSize * wSize);
  const wn1 = makeFbm2D(6, 4, 2121);
  const wn2 = makeFbm2D(14, 3, 2222);
  for (let y = 0; y < wSize; y++) {
    for (let x = 0; x < wSize; x++) {
      wH[y * wSize + x] = wn1(x / wSize, y / wSize) * 0.65 + wn2(x / wSize, y / wSize) * 0.35;
    }
  }
  const waterNormalMap = heightToNormalTexture(wH, wSize, wSize, 2.2, true, true);
  waterNormalMap.anisotropy = maxAniso;

  // ---------- 14. SOFT EFFECTS (Tail glow, feathered contact shadow, anamorphic sun flare, volumetric smoke) ----------
  const [tgCanvas, tgctx] = createCanvas(256, 256);
  const tgg = tgctx.createRadialGradient(128, 65, 8, 128, 132, 122);
  tgg.addColorStop(0, 'rgba(255, 38, 26, 0.85)');
  tgg.addColorStop(0.32, 'rgba(235, 22, 16, 0.42)');
  tgg.addColorStop(0.68, 'rgba(180, 10, 10, 0.12)');
  tgg.addColorStop(1, 'rgba(150, 0, 0, 0)');
  tgctx.fillStyle = tgg;
  tgctx.fillRect(0, 0, 256, 256);
  const tailGlowMap = new THREE.CanvasTexture(tgCanvas);
  tailGlowMap.colorSpace = THREE.SRGBColorSpace;

  const [csCanvas, csctx] = createCanvas(128, 256);
  csctx.save();
  csctx.translate(64, 128);
  csctx.scale(1, 2.0);
  const csg = csctx.createRadialGradient(0, 0, 10, 0, 0, 56);
  csg.addColorStop(0, 'rgba(0, 0, 0, 0.92)');
  csg.addColorStop(0.55, 'rgba(0, 0, 0, 0.48)');
  csg.addColorStop(1, 'rgba(0, 0, 0, 0)');
  csctx.fillStyle = csg;
  csctx.beginPath();
  csctx.arc(0, 0, 56, 0, Math.PI * 2);
  csctx.fill();
  csctx.restore();
  const carShadowMap = new THREE.CanvasTexture(csCanvas);

  const [sfCanvas, sfctx] = createCanvas(512, 512);
  const sfg = sfctx.createRadialGradient(256, 256, 6, 256, 256, 250);
  sfg.addColorStop(0, 'rgba(255, 252, 236, 1)');
  sfg.addColorStop(0.10, 'rgba(255, 225, 155, 0.9)');
  sfg.addColorStop(0.32, 'rgba(255, 165, 78, 0.30)');
  sfg.addColorStop(0.65, 'rgba(255, 120, 42, 0.08)');
  sfg.addColorStop(1, 'rgba(255, 110, 30, 0)');
  sfctx.fillStyle = sfg;
  sfctx.fillRect(0, 0, 512, 512);
  // Subtle cinematic horizontal anamorphic flare streak
  const streak = sfctx.createLinearGradient(0, 256, 512, 256);
  streak.addColorStop(0, 'rgba(255,190,110,0)');
  streak.addColorStop(0.32, 'rgba(255,215,155,0.22)');
  streak.addColorStop(0.5, 'rgba(255,244,216,0.58)');
  streak.addColorStop(0.68, 'rgba(255,215,155,0.22)');
  streak.addColorStop(1, 'rgba(255,190,110,0)');
  sfctx.fillStyle = streak;
  sfctx.fillRect(0, 240, 512, 32);
  const sunFlareMap = new THREE.CanvasTexture(sfCanvas);
  sunFlareMap.colorSpace = THREE.SRGBColorSpace;

  // Multi-lobe billowy volumetric smoke puff
  const [smCanvas, smctx] = createCanvas(128, 128);
  const smRng = makeRng(2424);
  for (let i = 0; i < 8; i++) {
    const px = 64 + (smRng() - 0.5) * 34;
    const py = 64 + (smRng() - 0.5) * 34;
    const rad = 26 + smRng() * 24;
    const sg = smctx.createRadialGradient(px, py, 2, px, py, rad);
    sg.addColorStop(0, 'rgba(235, 242, 250, 0.28)');
    sg.addColorStop(0.55, 'rgba(205, 215, 228, 0.14)');
    sg.addColorStop(1, 'rgba(200, 210, 224, 0)');
    smctx.fillStyle = sg;
    smctx.beginPath();
    smctx.arc(px, py, rad, 0, Math.PI * 2);
    smctx.fill();
  }
  const smokeMap = new THREE.CanvasTexture(smCanvas);

  // ---------- 15. OVERHEAD LED GATE BANNERS (diffuse + HDR emissive maps!) ----------
  function createGateBannerSet(text: string, isFinish = false): BannerTextures {
    const [gCanvas, gctx] = createCanvas(1024, 192);
    const [eCanvas, ectx] = createCanvas(1024, 192);

    const drawBanner = (ctx: CanvasRenderingContext2D, emissive: boolean) => {
      ctx.fillStyle = emissive ? '#05080f' : '#0b121e';
      ctx.fillRect(0, 0, 1024, 192);

      // Top & bottom glowing LED bars
      ctx.fillStyle = isFinish ? '#ff6e1a' : '#24f0ff';
      ctx.fillRect(0, 0, 1024, 12);
      ctx.fillRect(0, 180, 1024, 12);

      const stripeColor = isFinish ? '#f6f8fc' : '#24f0ff';
      const drawWing = (startX: number, endX: number) => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(startX, 12, endX - startX, 168);
        ctx.clip();
        ctx.fillStyle = emissive ? '#02060b' : isFinish ? '#ff6e1a' : '#09242e';
        ctx.fillRect(startX, 12, endX - startX, 168);
        if (isFinish) {
          const size = 28;
          for (let x = startX; x < endX; x += size) {
            for (let y = 12; y < 180; y += size) {
              const on = (Math.floor(x / size) + Math.floor(y / size)) % 2 === 0;
              ctx.fillStyle = on ? '#ffffff' : emissive ? '#020408' : '#0d1320';
              ctx.fillRect(x, y, size, size);
            }
          }
        } else {
          ctx.fillStyle = stripeColor;
          for (let x = startX - 180; x < endX + 180; x += 48) {
            ctx.beginPath();
            ctx.moveTo(x, 12);
            ctx.lineTo(x + 24, 12);
            ctx.lineTo(x + 76, 180);
            ctx.lineTo(x + 52, 180);
            ctx.closePath();
            ctx.fill();
          }
        }
        ctx.restore();
      };
      drawWing(0, 210);
      drawWing(814, 1024);

      ctx.fillStyle = emissive ? '#05080f' : '#0b121e';
      ctx.fillRect(210, 12, 604, 168);
      ctx.fillStyle = emissive ? (isFinish ? '#ffd6ad' : '#e6fcff') : '#ffffff';
      ctx.font = 'italic 900 84px "Barlow Condensed", "Arial Narrow", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 512, 100);

      // Subtle LED pixel scanline grid overlay for realistic billboard feel
      if (!emissive) {
        ctx.fillStyle = 'rgba(0,0,0,0.16)';
        for (let y = 0; y < 192; y += 6) ctx.fillRect(0, y, 1024, 1);
      }
    };

    drawBanner(gctx, false);
    drawBanner(ectx, true);

    const map = new THREE.CanvasTexture(gCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = maxAniso;

    const emissiveMap = new THREE.CanvasTexture(eCanvas);
    emissiveMap.colorSpace = THREE.SRGBColorSpace;
    emissiveMap.anisotropy = maxAniso;

    return { map, emissiveMap };
  }

  const finishSet = createGateBannerSet('FINISH', true);

  return {
    asphaltMap,
    asphaltNormal,
    asphaltRoughness,
    kerbMap,
    kerbNormal,
    concreteMap,
    concreteNormal,
    concreteRoughness,
    bridgeSteelMap,
    bridgeSteelNormal,
    bridgeSteelRoughness,
    carbonMap,
    carbonNormal,
    carbonRoughness,
    rockMap,
    rockNormal,
    rockRoughness,
    buildingMap,
    buildingEmissive,
    buildingRoughness,
    containerNormal,
    containerRoughness,
    chevronMap: chevR.map,
    chevronFlipMap: chevL.map,
    chevronEmissiveMap: chevR.emissive,
    chevronEmissiveFlipMap: chevL.emissive,
    plateMap,
    plateEmissiveMap,
    tunnelWallMap,
    tunnelWallNormal,
    tunnelWallRoughness,
    skyMap,
    envMap,
    tailGlowMap,
    carShadowMap,
    sunFlareMap,
    smokeMap,
    waterNormalMap,
    finishBannerMap: finishSet.map,
    finishBannerEmissive: finishSet.emissiveMap,
    createGateBanner: (text: string, isFinish = false) => createGateBannerSet(text, isFinish).map,
    createGateBannerSet,
  };
}
