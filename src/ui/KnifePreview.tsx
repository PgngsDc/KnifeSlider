import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { buildKnife, disposeGroup } from '../game/KnifeModel.js';
import type { KnifeId } from '../../shared/protocol.js';

export function KnifePreview({ id, size = 110 }: { id: KnifeId; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(size * 1.9, size, false);
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;

    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(32, 1.9, 0.1, 10);
    cam.position.set(0, 0, 0.62);

    const key = new THREE.DirectionalLight(0xffffff, 4.2); key.position.set(-1, 1.4, 1.6);
    const rim = new THREE.DirectionalLight(0x5fa8ff, 2.4); rim.position.set(1.6, -0.5, -1);
    scene.add(key, rim, new THREE.AmbientLight(0xffffff, 0.9));

    const g = buildKnife(id, { glowIntensity: 1.1 });
    // display pose: angled across the card rather than straight up
    const holder = new THREE.Group();
    holder.rotation.z = Math.PI * 0.62;
    holder.add(g);
    g.position.y = -0.08;
    scene.add(holder);

    let raf = 0, t = 0, alive = true;
    const loop = () => {
      if (!alive) return;
      raf = requestAnimationFrame(loop);
      t += 0.012;
      g.rotation.y = t;
      holder.rotation.x = Math.sin(t * 0.7) * 0.12;
      renderer.render(scene, cam);
    };
    loop();
    return () => {
      alive = false; cancelAnimationFrame(raf);
      disposeGroup(g); renderer.dispose();
    };
  }, [id, size]);
  return <canvas ref={ref} style={{ position: 'relative', width: size * 1.9, height: size, display: 'block' }} />;
}
