import * as THREE from 'three';

type MatKey = 'concrete' | 'metal' | 'wood' | 'sand' | 'glass' | 'accent';

function noiseCanvas(size: number, draw: (ctx: CanvasRenderingContext2D, s: number) => void) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  draw(ctx, size);
  return c;
}

function grain(ctx: CanvasRenderingContext2D, s: number, amount: number, scale = 1) {
  const img = ctx.getImageData(0, 0, s, s);
  const d = img.data;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const i = (y * s + x) * 4;
      const n = (Math.random() - 0.5) * amount * 255;
      const m = Math.sin(x * 0.08 * scale) * Math.cos(y * 0.11 * scale) * amount * 40;
      d[i] = Math.max(0, Math.min(255, d[i] + n + m));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n + m));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n + m));
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** Cheap height->normal conversion so surfaces catch light without external assets. */
function normalFrom(canvas: HTMLCanvasElement, strength = 2.2) {
  const s = canvas.width;
  const src = canvas.getContext('2d')!.getImageData(0, 0, s, s).data;
  const out = document.createElement('canvas');
  out.width = out.height = s;
  const octx = out.getContext('2d')!;
  const img = octx.createImageData(s, s);
  const h = (x: number, y: number) => {
    const xi = (x + s) % s, yi = (y + s) % s;
    const i = (yi * s + xi) * 4;
    return (src[i] + src[i + 1] + src[i + 2]) / 765;
  };
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const dx = (h(x - 1, y) - h(x + 1, y)) * strength;
    const dy = (h(x, y - 1) - h(x, y + 1)) * strength;
    const len = Math.hypot(dx, dy, 1);
    const i = (y * s + x) * 4;
    img.data[i] = ((dx / len) * 0.5 + 0.5) * 255;
    img.data[i + 1] = ((dy / len) * 0.5 + 0.5) * 255;
    img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
    img.data[i + 3] = 255;
  }
  octx.putImageData(img, 0, 0);
  return out;
}

/** Albedo -> gentle roughness variation, centred near white. */
function roughFrom(canvas: HTMLCanvasElement, strength: number) {
  const s = canvas.width;
  const src = canvas.getContext('2d')!.getImageData(0, 0, s, s).data;
  const out = document.createElement('canvas');
  out.width = out.height = s;
  const octx = out.getContext('2d')!;
  const img = octx.createImageData(s, s);
  for (let i = 0; i < s * s; i++) {
    const lum = (src[i * 4] + src[i * 4 + 1] + src[i * 4 + 2]) / 765;
    const v = Math.round(255 * (1 - strength * (1 - lum)));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  octx.putImageData(img, 0, 0);
  return out;
}

const cache = new Map<MatKey, THREE.MeshStandardMaterial>();

function build(key: MatKey): THREE.MeshStandardMaterial {
  const S = 512;   // procedural, so resolution costs load time only
  let base: HTMLCanvasElement;
  let rough = 0.9, metal = 0.0, color = 0xffffff;

  switch (key) {
    case 'concrete':
      base = noiseCanvas(S, (ctx, s) => {
        ctx.fillStyle = '#6a6e76'; ctx.fillRect(0, 0, s, s);
        for (let i = 0; i < 160; i++) {
          ctx.fillStyle = `rgba(${40 + Math.random() * 60},${42 + Math.random() * 60},${46 + Math.random() * 60},${Math.random() * 0.25})`;
          const r = Math.random() * 26 + 4;
          ctx.beginPath(); ctx.arc(Math.random() * s, Math.random() * s, r, 0, Math.PI * 2); ctx.fill();
        }
        grain(ctx, s, 0.12);
      });
      rough = 0.95; color = 0x8f949c;
      break;
    case 'metal':
      base = noiseCanvas(S, (ctx, s) => {
        ctx.fillStyle = '#7d848f'; ctx.fillRect(0, 0, s, s);
        for (let y = 0; y < s; y += 8) {
          ctx.fillStyle = `rgba(255,255,255,${0.04 + Math.random() * 0.05})`;
          ctx.fillRect(0, y, s, 2);
        }
        // rivets
        ctx.fillStyle = 'rgba(30,34,40,.55)';
        for (let x = 12; x < s; x += 48) for (let y = 12; y < s; y += 48) {
          ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2); ctx.fill();
        }
        grain(ctx, s, 0.08, 2);
      });
      rough = 0.45; metal = 0.72; color = 0xa6aeba;
      break;
    case 'wood':
      base = noiseCanvas(S, (ctx, s) => {
        ctx.fillStyle = '#8a5f33'; ctx.fillRect(0, 0, s, s);
        for (let i = 0; i < 70; i++) {
          ctx.strokeStyle = `rgba(${60 + Math.random() * 60},${38 + Math.random() * 30},${18 + Math.random() * 20},${0.15 + Math.random() * 0.3})`;
          ctx.lineWidth = 1 + Math.random() * 3;
          ctx.beginPath();
          const y = Math.random() * s;
          ctx.moveTo(0, y);
          ctx.bezierCurveTo(s * 0.3, y + (Math.random() - 0.5) * 20, s * 0.7, y + (Math.random() - 0.5) * 20, s, y + (Math.random() - 0.5) * 10);
          ctx.stroke();
        }
        grain(ctx, s, 0.1);
      });
      rough = 0.8; color = 0xb08658;
      break;
    case 'sand':
      base = noiseCanvas(S, (ctx, s) => {
        ctx.fillStyle = '#c9a67a'; ctx.fillRect(0, 0, s, s);
        for (let i = 0; i < 200; i++) {
          ctx.fillStyle = `rgba(${150 + Math.random() * 70},${120 + Math.random() * 60},${85 + Math.random() * 50},${Math.random() * 0.3})`;
          ctx.fillRect(Math.random() * s, Math.random() * s, Math.random() * 18 + 2, Math.random() * 18 + 2);
        }
        grain(ctx, s, 0.14);
      });
      rough = 0.97; color = 0xdcbd96;
      break;
    case 'accent':
      base = noiseCanvas(S, (ctx, s) => {
        ctx.fillStyle = '#20242e'; ctx.fillRect(0, 0, s, s);
        ctx.strokeStyle = 'rgba(120,190,255,.5)'; ctx.lineWidth = 3;
        for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.moveTo(0, i * 44 + 8); ctx.lineTo(s, i * 44 + 8); ctx.stroke(); }
        grain(ctx, s, 0.06);
      });
      rough = 0.38; metal = 0.5; color = 0x7cc0ff;
      break;
    default:
      base = noiseCanvas(S, (ctx, s) => { ctx.fillStyle = '#aaccee'; ctx.fillRect(0, 0, s, s); });
      rough = 0.1; metal = 0.1; color = 0xaaccee;
  }

  const map = new THREE.CanvasTexture(base);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 16;
  const nrm = new THREE.CanvasTexture(normalFrom(base, key === 'metal' ? 1.6 : 3.0));
  nrm.wrapS = nrm.wrapT = THREE.RepeatWrapping;
  nrm.anisotropy = 8;
  // Subtle roughness break-up derived from the albedo. It has to stay close to
  // white: roughnessMap *multiplies* material.roughness, so a dark map turns
  // every wall glossy, which is what made flat surfaces look wet.
  const rgh = new THREE.CanvasTexture(roughFrom(base, 0.22));
  rgh.wrapS = rgh.wrapT = THREE.RepeatWrapping;

  const mat = new THREE.MeshStandardMaterial({
    map, normalMap: nrm, roughnessMap: rgh, color, roughness: rough, metalness: metal,
    normalScale: new THREE.Vector2(0.95, 0.95),
    envMapIntensity: 1.0,
  });
  return mat;
}

export function material(key: MatKey = 'concrete') {
  let m = cache.get(key);
  if (!m) cache.set(key, (m = build(key)));
  return m;
}

export function disposeMaterials() {
  for (const m of cache.values()) {
    m.map?.dispose(); m.normalMap?.dispose(); m.roughnessMap?.dispose(); m.dispose();
  }
  cache.clear();
}
