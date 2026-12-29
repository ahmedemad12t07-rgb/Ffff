import * as THREE from 'three';

export interface ProceduralTextureBundle {
  marbleColor: THREE.CanvasTexture;
  marbleRoughness: THREE.CanvasTexture;
  goldBrushed: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  radialGlow: THREE.CanvasTexture;
  holoScreen: THREE.CanvasTexture;
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function createPalaceTextures(maxAnisotropy: number, liteMode: boolean): ProceduralTextureBundle {
  const size = liteMode ? 512 : 1024;
  const rand = seededRand(20261229);

  // 1. Black marble with subtle gold veins (SRGB color + linear roughness)
  const marbleCanvas = document.createElement('canvas');
  marbleCanvas.width = size;
  marbleCanvas.height = size;
  const mctx = marbleCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rctx = roughCanvas.getContext('2d')!;

  const baseGrad = mctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.05, size * 0.5, size * 0.5, size * 0.72);
  baseGrad.addColorStop(0, '#0B1024');
  baseGrad.addColorStop(0.6, '#060812');
  baseGrad.addColorStop(1, '#040509');
  mctx.fillStyle = baseGrad;
  mctx.fillRect(0, 0, size, size);

  rctx.fillStyle = '#383838';
  rctx.fillRect(0, 0, size, size);

  // Subtle smoky navy stone clouds
  for (let i = 0; i < (liteMode ? 24 : 50); i++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const cr = (0.08 + rand() * 0.22) * size;
    const cg = mctx.createRadialGradient(cx, cy, 0, cx, cy, cr);
    cg.addColorStop(0, `rgba(18, 28, 56, ${0.14 + rand() * 0.12})`);
    cg.addColorStop(1, 'rgba(5, 6, 10, 0)');
    mctx.fillStyle = cg;
    mctx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);

    const rg = rctx.createRadialGradient(cx, cy, 0, cx, cy, cr);
    rg.addColorStop(0, 'rgba(95, 95, 95, 0.25)');
    rg.addColorStop(1, 'rgba(40, 40, 40, 0)');
    rctx.fillStyle = rg;
    rctx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);
  }

  // Organic gold veins across marble
  const veinCount = liteMode ? 12 : 24;
  for (let v = 0; v < veinCount; v++) {
    let x = rand() * size;
    let y = rand() * size;
    let angle = rand() * Math.PI * 2;
    const steps = liteMode ? 32 : 64;
    const goldWidth = 0.7 + rand() * 1.9;

    mctx.beginPath();
    mctx.moveTo(x, y);
    rctx.beginPath();
    rctx.moveTo(x, y);

    for (let s = 0; s < steps; s++) {
      angle += (rand() - 0.5) * 0.75;
      const len = (size / steps) * (0.65 + rand() * 0.8);
      x += Math.cos(angle) * len;
      y += Math.sin(angle) * len;
      mctx.lineTo(x, y);
      rctx.lineTo(x, y);
    }

    const alpha = 0.18 + rand() * 0.34;
    mctx.strokeStyle = v % 3 === 0 ? `rgba(244, 214, 117, ${alpha})` : `rgba(212, 175, 55, ${alpha * 0.82})`;
    mctx.lineWidth = goldWidth;
    mctx.stroke();

    rctx.strokeStyle = 'rgba(20, 20, 20, 0.65)';
    rctx.lineWidth = goldWidth + 1.5;
    rctx.stroke();
  }

  const marbleColor = new THREE.CanvasTexture(marbleCanvas);
  marbleColor.colorSpace = THREE.SRGBColorSpace;
  marbleColor.wrapS = THREE.RepeatWrapping;
  marbleColor.wrapT = THREE.RepeatWrapping;
  marbleColor.repeat.set(3, 3);
  marbleColor.anisotropy = maxAnisotropy;

  const marbleRoughness = new THREE.CanvasTexture(roughCanvas);
  marbleRoughness.wrapS = THREE.RepeatWrapping;
  marbleRoughness.wrapT = THREE.RepeatWrapping;
  marbleRoughness.repeat.set(3, 3);
  marbleRoughness.anisotropy = maxAnisotropy;

  // 2. Brushed gold texture
  const gCanvas = document.createElement('canvas');
  gCanvas.width = 256;
  gCanvas.height = 256;
  const gctx = gCanvas.getContext('2d')!;
  const gg = gctx.createLinearGradient(0, 0, 256, 256);
  gg.addColorStop(0, '#B98C25');
  gg.addColorStop(0.5, '#F4D675');
  gg.addColorStop(1, '#9A721A');
  gctx.fillStyle = gg;
  gctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 180; i++) {
    const yy = rand() * 256;
    gctx.fillStyle = `rgba(255, 240, 185, ${rand() * 0.09})`;
    gctx.fillRect(0, yy, 256, 1);
  }
  const goldBrushed = new THREE.CanvasTexture(gCanvas);
  goldBrushed.colorSpace = THREE.SRGBColorSpace;
  goldBrushed.wrapS = THREE.RepeatWrapping;
  goldBrushed.wrapT = THREE.RepeatWrapping;
  goldBrushed.anisotropy = maxAnisotropy;

  // 3. Soft radial contact shadow
  const shCanvas = document.createElement('canvas');
  shCanvas.width = 128;
  shCanvas.height = 128;
  const shctx = shCanvas.getContext('2d')!;
  const shGrad = shctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  shGrad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
  shGrad.addColorStop(0.55, 'rgba(0, 0, 0, 0.34)');
  shGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  shctx.fillStyle = shGrad;
  shctx.fillRect(0, 0, 128, 128);
  const contactShadow = new THREE.CanvasTexture(shCanvas);

  // 4. Additive radial glow sprite/aura
  const glowCanvas = document.createElement('canvas');
  glowCanvas.width = 256;
  glowCanvas.height = 256;
  const glctx = glowCanvas.getContext('2d')!;
  const glGrad = glctx.createRadialGradient(128, 128, 2, 128, 128, 126);
  glGrad.addColorStop(0, 'rgba(255, 250, 220, 1)');
  glGrad.addColorStop(0.22, 'rgba(244, 214, 117, 0.72)');
  glGrad.addColorStop(0.55, 'rgba(212, 175, 55, 0.18)');
  glGrad.addColorStop(1, 'rgba(212, 175, 55, 0)');
  glctx.fillStyle = glGrad;
  glctx.fillRect(0, 0, 256, 256);
  const radialGlow = new THREE.CanvasTexture(glowCanvas);
  radialGlow.colorSpace = THREE.SRGBColorSpace;

  // 5. Abstract holographic desk screen pattern (zero fake prices or text baked into pixels)
  const hsCanvas = document.createElement('canvas');
  hsCanvas.width = 256;
  hsCanvas.height = 128;
  const hctx = hsCanvas.getContext('2d')!;
  hctx.fillStyle = 'rgba(7, 14, 34, 0.88)';
  hctx.fillRect(0, 0, 256, 128);
  hctx.strokeStyle = 'rgba(92, 225, 255, 0.22)';
  hctx.lineWidth = 1;
  for (let gx = 0; gx <= 256; gx += 32) {
    hctx.beginPath();
    hctx.moveTo(gx, 0);
    hctx.lineTo(gx, 128);
    hctx.stroke();
  }
  for (let gy = 0; gy <= 128; gy += 24) {
    hctx.beginPath();
    hctx.moveTo(0, gy);
    hctx.lineTo(256, gy);
    hctx.stroke();
  }
  // Abstract wave line + bar silhouettes
  hctx.strokeStyle = 'rgba(212, 175, 55, 0.85)';
  hctx.lineWidth = 2;
  hctx.beginPath();
  for (let px = 12; px < 244; px += 8) {
    const py = 64 + Math.sin(px * 0.065) * 18 + Math.cos(px * 0.12) * 8;
    if (px === 12) hctx.moveTo(px, py);
    else hctx.lineTo(px, py);
  }
  hctx.stroke();
  hctx.strokeStyle = 'rgba(92, 225, 255, 0.72)';
  hctx.lineWidth = 1.5;
  for (let i = 0; i < 16; i++) {
    const bx = 18 + i * 14;
    const bh = 12 + (Math.sin(i * 1.1) * 0.5 + 0.5) * 24;
    hctx.fillStyle = i % 3 === 0 ? 'rgba(46, 230, 166, 0.45)' : 'rgba(92, 225, 255, 0.35)';
    hctx.fillRect(bx, 114 - bh, 6, bh);
  }
  const holoScreen = new THREE.CanvasTexture(hsCanvas);
  holoScreen.colorSpace = THREE.SRGBColorSpace;
  holoScreen.anisotropy = maxAnisotropy;

  return {
    marbleColor,
    marbleRoughness,
    goldBrushed,
    contactShadow,
    radialGlow,
    holoScreen,
    dispose: () => {
      marbleColor.dispose();
      marbleRoughness.dispose();
      goldBrushed.dispose();
      contactShadow.dispose();
      radialGlow.dispose();
      holoScreen.dispose();
    },
  };
}
