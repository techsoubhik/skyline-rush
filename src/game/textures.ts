import * as THREE from 'three';

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

export interface GameTextures {
  asphaltMap: THREE.CanvasTexture;
  asphaltRoughness: THREE.CanvasTexture;
  kerbMap: THREE.CanvasTexture;
  chevronMap: THREE.CanvasTexture;
  chevronFlipMap: THREE.CanvasTexture;
  plateMap: THREE.CanvasTexture;
  tunnelWallMap: THREE.CanvasTexture;
  skyMap: THREE.CanvasTexture;
  envMap: THREE.Texture;
  tailGlowMap: THREE.CanvasTexture;
  carShadowMap: THREE.CanvasTexture;
  sunFlareMap: THREE.CanvasTexture;
  smokeMap: THREE.CanvasTexture;
  finishBannerMap: THREE.CanvasTexture;
  createGateBanner: (text: string, isFinish?: boolean) => THREE.CanvasTexture;
}

export function buildGameTextures(renderer: THREE.WebGLRenderer): GameTextures {
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  // 1. Wet asphalt albedo (deep glossy obsidian charcoal + blazing crisp 3 lanes + yellow edge lines)
  const [aCanvas, actx] = createCanvas(512, 512);
  const grad = actx.createLinearGradient(0, 0, 512, 0);
  grad.addColorStop(0, '#070a0f');
  grad.addColorStop(0.14, '#0c1016');
  grad.addColorStop(0.5, '#06080d');
  grad.addColorStop(0.86, '#0c1016');
  grad.addColorStop(1, '#070a0f');
  actx.fillStyle = grad;
  actx.fillRect(0, 0, 512, 512);

  // Subtle aggregate grain + glossy longitudinal wet tire streaks
  for (let i = 0; i < 4200; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const v = 10 + Math.floor(Math.random() * 14);
    actx.fillStyle = `rgba(${v},${v + 2},${v + 5},0.28)`;
    actx.fillRect(x, y, 2, 4 + Math.random() * 10);
  }
  actx.fillStyle = 'rgba(2, 4, 7, 0.52)';
  [95, 130, 232, 280, 382, 417].forEach((tx) => {
    actx.fillRect(tx - 13, 0, 26, 512);
  });

  // Edge solid yellow + crisp white highway shoulder lines
  actx.fillStyle = '#f5be22';
  actx.fillRect(24, 0, 9, 512);
  actx.fillRect(479, 0, 9, 512);
  actx.fillStyle = '#f2f6ff';
  actx.fillRect(39, 0, 6, 512);
  actx.fillRect(467, 0, 6, 512);

  // Crisp dashed lane dividers for 3 lanes
  actx.fillStyle = '#f5f8ff';
  for (let y = 0; y < 512; y += 128) {
    actx.fillRect(172, y + 16, 12, 72);
    actx.fillRect(328, y + 16, 12, 72);
  }

  const asphaltMap = new THREE.CanvasTexture(aCanvas);
  asphaltMap.wrapS = THREE.RepeatWrapping;
  asphaltMap.wrapT = THREE.RepeatWrapping;
  asphaltMap.repeat.set(1, 160);
  asphaltMap.anisotropy = maxAniso;
  asphaltMap.colorSpace = THREE.SRGBColorSpace;

  // 2. Wet asphalt roughness (very glossy puddles = 0.08, damp road = 0.32)
  const [rCanvas, rctx] = createCanvas(256, 256);
  rctx.fillStyle = '#525252';
  rctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 42; i++) {
    const px = Math.random() * 256;
    const py = Math.random() * 256;
    const rx = 20 + Math.random() * 58;
    const ry = 40 + Math.random() * 98;
    const pg = rctx.createRadialGradient(px, py, 2, px, py, Math.max(rx, ry));
    pg.addColorStop(0, 'rgba(14,14,14,0.92)');
    pg.addColorStop(1, 'rgba(82,82,82,0)');
    rctx.fillStyle = pg;
    rctx.beginPath();
    rctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
    rctx.fill();
  }
  const asphaltRoughness = new THREE.CanvasTexture(rCanvas);
  asphaltRoughness.wrapS = THREE.RepeatWrapping;
  asphaltRoughness.wrapT = THREE.RepeatWrapping;
  asphaltRoughness.repeat.set(1, 130);

  // 3. Red and white kerbs
  const [kCanvas, kctx] = createCanvas(64, 256);
  kctx.fillStyle = '#d93226';
  kctx.fillRect(0, 0, 64, 128);
  kctx.fillStyle = '#f2f4f8';
  kctx.fillRect(0, 128, 64, 128);
  kctx.fillStyle = 'rgba(0,0,0,0.16)';
  kctx.fillRect(0, 0, 8, 256);
  const kerbMap = new THREE.CanvasTexture(kCanvas);
  kerbMap.wrapS = THREE.RepeatWrapping;
  kerbMap.wrapT = THREE.RepeatWrapping;
  kerbMap.repeat.set(1, 320);
  kerbMap.colorSpace = THREE.SRGBColorSpace;

  // 4. Yellow chevron sign (point right & point left)
  function makeChevron(flip: boolean): THREE.CanvasTexture {
    const [c, ctx] = createCanvas(128, 128);
    ctx.fillStyle = '#141923';
    ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = '#ffd21f';
    ctx.lineWidth = 4;
    ctx.strokeRect(6, 6, 116, 116);
    ctx.save();
    if (flip) {
      ctx.translate(128, 0);
      ctx.scale(-1, 1);
    }
    ctx.strokeStyle = '#ffdc2e';
    ctx.lineWidth = 22;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    ctx.moveTo(42, 24);
    ctx.lineTo(86, 64);
    ctx.lineTo(42, 104);
    ctx.stroke();
    ctx.restore();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }
  const chevronMap = makeChevron(false);
  const chevronFlipMap = makeChevron(true);

  // 5. License plate: SOUBHIK 007
  const [pCanvas, pctx] = createCanvas(512, 128);
  pctx.fillStyle = '#131922';
  pctx.fillRect(0, 0, 512, 128);
  pctx.strokeStyle = '#b9c6d6';
  pctx.lineWidth = 6;
  pctx.strokeRect(8, 8, 496, 112);
  pctx.fillStyle = '#ff6e1a';
  pctx.fillRect(14, 14, 18, 100);
  pctx.fillStyle = '#f5f8fc';
  pctx.font = 'italic 900 58px "Barlow Condensed", "Arial Narrow", sans-serif';
  pctx.textAlign = 'center';
  pctx.textBaseline = 'middle';
  pctx.fillText('SOUBHIK 007', 268, 67);
  const plateMap = new THREE.CanvasTexture(pCanvas);
  plateMap.colorSpace = THREE.SRGBColorSpace;
  plateMap.anisotropy = maxAniso;

  // 6. Tunnel concrete panel wall with warm orange horizontal accent stripe
  const [tCanvas, tctx] = createCanvas(512, 256);
  tctx.fillStyle = '#4e5968';
  tctx.fillRect(0, 0, 512, 256);
  // Ribbed concrete panels
  for (let x = 0; x < 512; x += 64) {
    tctx.fillStyle = 'rgba(18, 24, 34, 0.35)';
    tctx.fillRect(x, 0, 5, 256);
    tctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    tctx.fillRect(x + 5, 0, 2, 256);
  }
  // Darker base plinth
  tctx.fillStyle = '#2d3542';
  tctx.fillRect(0, 190, 512, 66);
  // Horizontal seam & warm orange strip
  tctx.fillStyle = '#ff7b24';
  tctx.fillRect(0, 178, 512, 8);
  tctx.fillStyle = '#24f0ff';
  tctx.fillRect(0, 232, 512, 6);
  const tunnelWallMap = new THREE.CanvasTexture(tCanvas);
  tunnelWallMap.wrapS = THREE.RepeatWrapping;
  tunnelWallMap.wrapT = THREE.ClampToEdgeWrapping;
  tunnelWallMap.repeat.set(22, 1);
  tunnelWallMap.colorSpace = THREE.SRGBColorSpace;

  // 7. Golden hour equirectangular sky dome (luminous slate-blue zenith -> sunlit clouds -> golden peach horizon)
  const [sCanvas, sctx] = createCanvas(1024, 512);
  const skyGrad = sctx.createLinearGradient(0, 0, 0, 512);
  skyGrad.addColorStop(0.0, '#2a4563');
  skyGrad.addColorStop(0.20, '#4f6e8c');
  skyGrad.addColorStop(0.36, '#9cb0c2');
  skyGrad.addColorStop(0.45, '#f2d9b6');
  skyGrad.addColorStop(0.50, '#ffd485');
  skyGrad.addColorStop(0.56, '#b5c2cc');
  skyGrad.addColorStop(0.68, '#3f586b');
  skyGrad.addColorStop(1.0, '#142330');
  sctx.fillStyle = skyGrad;
  sctx.fillRect(0, 0, 1024, 512);

  // Soft sunlit clouds band across sky
  const drawCloud = (cx: number, cy: number, rx: number, ry: number, col: string) => {
    const cg = sctx.createRadialGradient(cx, cy, rx * 0.1, cx, cy, rx);
    cg.addColorStop(0, col);
    cg.addColorStop(1, 'rgba(255,220,175,0)');
    sctx.save();
    sctx.translate(cx, cy);
    sctx.scale(1, ry / rx);
    sctx.fillStyle = cg;
    sctx.beginPath();
    sctx.arc(0, 0, rx, 0, Math.PI * 2);
    sctx.fill();
    sctx.restore();
  };

  for (let i = 0; i < 65; i++) {
    const cx = Math.random() * 1024;
    const cy = 90 + Math.random() * 165;
    const rx = 50 + Math.random() * 120;
    const ry = 14 + Math.random() * 34;
    const isWarm = cy > 175;
    const col = isWarm
      ? `rgba(255, 214, 162, ${0.18 + Math.random() * 0.25})`
      : `rgba(110, 128, 150, ${0.22 + Math.random() * 0.22})`;
    drawCloud(cx, cy, rx, ry, col);
  }
  // Bright sunlit glow region centered around sun azimuth (-Z aligns with equirect u = 0.75)
  const sunX = 768;
  const sunY = 232;
  const glow = sctx.createRadialGradient(sunX, sunY, 6, sunX, sunY, 210);
  glow.addColorStop(0, 'rgba(255, 252, 232, 1)');
  glow.addColorStop(0.12, 'rgba(255, 215, 130, 0.92)');
  glow.addColorStop(0.35, 'rgba(255, 168, 86, 0.42)');
  glow.addColorStop(1, 'rgba(255, 155, 70, 0)');
  sctx.fillStyle = glow;
  sctx.beginPath();
  sctx.arc(sunX, sunY, 210, 0, Math.PI * 2);
  sctx.fill();

  const skyMap = new THREE.CanvasTexture(sCanvas);
  skyMap.mapping = THREE.EquirectangularReflectionMapping;
  skyMap.colorSpace = THREE.SRGBColorSpace;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envMap = pmrem.fromEquirectangular(skyMap).texture;
  pmrem.dispose();

  // 8. Soft crimson red tail-light wet asphalt reflection glow
  const [tgCanvas, tgctx] = createCanvas(256, 256);
  const tgg = tgctx.createRadialGradient(128, 65, 8, 128, 130, 122);
  tgg.addColorStop(0, 'rgba(255, 36, 26, 0.72)');
  tgg.addColorStop(0.35, 'rgba(235, 22, 18, 0.34)');
  tgg.addColorStop(0.7, 'rgba(180, 10, 10, 0.08)');
  tgg.addColorStop(1, 'rgba(150, 0, 0, 0)');
  tgctx.fillStyle = tgg;
  tgctx.fillRect(0, 0, 256, 256);
  const tailGlowMap = new THREE.CanvasTexture(tgCanvas);
  tailGlowMap.colorSpace = THREE.SRGBColorSpace;

  // 8b. Soft feathered oval contact shadow under supercars (no hard rectangle!)
  const [csCanvas, csctx] = createCanvas(128, 256);
  csctx.save();
  csctx.translate(64, 128);
  csctx.scale(1, 2.0);
  const csg = csctx.createRadialGradient(0, 0, 10, 0, 0, 56);
  csg.addColorStop(0, 'rgba(0, 0, 0, 0.88)');
  csg.addColorStop(0.55, 'rgba(0, 0, 0, 0.45)');
  csg.addColorStop(1, 'rgba(0, 0, 0, 0)');
  csctx.fillStyle = csg;
  csctx.beginPath();
  csctx.arc(0, 0, 56, 0, Math.PI * 2);
  csctx.fill();
  csctx.restore();
  const carShadowMap = new THREE.CanvasTexture(csCanvas);

  // 9. Sun lens flare / glare glow sprite
  const [sfCanvas, sfctx] = createCanvas(256, 256);
  const sfg = sfctx.createRadialGradient(128, 128, 4, 128, 128, 126);
  sfg.addColorStop(0, 'rgba(255, 252, 232, 1)');
  sfg.addColorStop(0.18, 'rgba(255, 222, 145, 0.85)');
  sfg.addColorStop(0.45, 'rgba(255, 165, 78, 0.25)');
  sfg.addColorStop(1, 'rgba(255, 130, 40, 0)');
  sfctx.fillStyle = sfg;
  sfctx.fillRect(0, 0, 256, 256);
  // Subtle anamorphic streak
  const streak = sfctx.createLinearGradient(0, 128, 256, 128);
  streak.addColorStop(0, 'rgba(255,200,120,0)');
  streak.addColorStop(0.5, 'rgba(255,235,190,0.42)');
  streak.addColorStop(1, 'rgba(255,200,120,0)');
  sfctx.fillStyle = streak;
  sfctx.fillRect(0, 118, 256, 20);
  const sunFlareMap = new THREE.CanvasTexture(sfCanvas);
  sunFlareMap.colorSpace = THREE.SRGBColorSpace;

  // 10. Soft tire smoke / puff sprite
  const [smCanvas, smctx] = createCanvas(128, 128);
  const smg = smctx.createRadialGradient(64, 64, 6, 64, 64, 60);
  smg.addColorStop(0, 'rgba(235, 240, 248, 0.65)');
  smg.addColorStop(0.5, 'rgba(205, 214, 226, 0.28)');
  smg.addColorStop(1, 'rgba(200, 210, 220, 0)');
  smctx.fillStyle = smg;
  smctx.fillRect(0, 0, 128, 128);
  const smokeMap = new THREE.CanvasTexture(smCanvas);

  // 11. Overhead zone gate banner generator (matches Screenshot 1 cyan diagonal stripes!)
  function createGateBanner(text: string, isFinish = false): THREE.CanvasTexture {
    const [gCanvas, gctx] = createCanvas(1024, 192);
    gctx.fillStyle = '#0e1622';
    gctx.fillRect(0, 0, 1024, 192);

    // Top & bottom glowing border bars
    gctx.fillStyle = isFinish ? '#ff6e1a' : '#24f0ff';
    gctx.fillRect(0, 0, 1024, 10);
    gctx.fillRect(0, 182, 1024, 10);

    // Diagonal hazard stripes on left & right wings
    const stripeColor = isFinish ? '#f6f8fc' : '#24f0ff';
    const drawWing = (startX: number, endX: number) => {
      gctx.save();
      gctx.beginPath();
      gctx.rect(startX, 12, endX - startX, 168);
      gctx.clip();
      gctx.fillStyle = isFinish ? '#ff6e1a' : '#0b2f38';
      gctx.fillRect(startX, 12, endX - startX, 168);
      if (isFinish) {
        // Checkered racing pattern
        const size = 28;
        for (let x = startX; x < endX; x += size) {
          for (let y = 12; y < 180; y += size) {
            const on = (Math.floor(x / size) + Math.floor(y / size)) % 2 === 0;
            gctx.fillStyle = on ? '#ffffff' : '#101622';
            gctx.fillRect(x, y, size, size);
          }
        }
      } else {
        gctx.fillStyle = stripeColor;
        for (let x = startX - 180; x < endX + 180; x += 48) {
          gctx.beginPath();
          gctx.moveTo(x, 12);
          gctx.lineTo(x + 24, 12);
          gctx.lineTo(x + 76, 180);
          gctx.lineTo(x + 52, 180);
          gctx.closePath();
          gctx.fill();
        }
      }
      gctx.restore();
    };
    drawWing(0, 210);
    drawWing(814, 1024);

    // Dark center backing panel + crisp italic zone text
    gctx.fillStyle = '#0e1622';
    gctx.fillRect(210, 12, 604, 168);
    gctx.fillStyle = '#ffffff';
    gctx.font = 'italic 900 84px "Barlow Condensed", "Arial Narrow", sans-serif';
    gctx.textAlign = 'center';
    gctx.textBaseline = 'middle';
    gctx.fillText(text, 512, 100);

    const tex = new THREE.CanvasTexture(gCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
  }

  const finishBannerMap = createGateBanner('FINISH', true);

  return {
    asphaltMap,
    asphaltRoughness,
    kerbMap,
    chevronMap,
    chevronFlipMap,
    plateMap,
    tunnelWallMap,
    skyMap,
    envMap,
    tailGlowMap,
    carShadowMap,
    sunFlareMap,
    smokeMap,
    finishBannerMap,
    createGateBanner,
  };
}
