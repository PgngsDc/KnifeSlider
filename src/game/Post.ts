/**
 * Post-processing chain.
 *
 * The world and the viewmodel are drawn in one pass (the knife must not be
 * clipped by world geometry, so it gets its own camera and a depth clear),
 * then bloom and a grade pass run over the result. On `low` quality the
 * composer is skipped entirely and the game renders straight to the canvas.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

export type Quality = 'low' | 'medium' | 'high';

/** Draws the world. The viewmodel comes later, after ambient occlusion. */
class WorldPass extends Pass {
  constructor(private scene: THREE.Scene, private camera: THREE.Camera) {
    super();
    this.needsSwap = false;
  }

  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    renderer.setRenderTarget(this.renderToScreen ? null : read);
    renderer.clear();
    renderer.render(this.scene, this.camera);
  }
}

/**
 * Draws the first-person knife on a cleared depth buffer so it is never
 * clipped by walls, and so world-space effects like AO never touch it.
 */
class ViewModelPass extends Pass {
  constructor(private scene: THREE.Scene, private camera: THREE.Camera) {
    super();
    this.needsSwap = false;
  }

  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    renderer.setRenderTarget(this.renderToScreen ? null : read);
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
  }
}

/**
 * Final grade: vignette, a touch of chromatic aberration at the edges, film
 * grain and a gentle contrast/saturation lift. Cheap — one fullscreen pass.
 */
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    time: { value: 0 },
    vignette: { value: 0.55 },
    aberration: { value: 1 },
    grain: { value: 0.05 },
    saturation: { value: 1.14 },
    contrast: { value: 1.075 },
    hurt: { value: 0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float time, vignette, aberration, grain, saturation, contrast, hurt;
    varying vec2 vUv;

    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

    void main(){
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);

      // lens: the further from centre, the wider the channels split
      float a = aberration * 0.0016 * r2;
      vec3 col;
      col.r = texture2D(tDiffuse, vUv + c * a).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, vUv - c * a).b;

      // grade
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, saturation);
      col = (col - 0.5) * contrast + 0.5;

      // vignette
      col *= 1.0 - vignette * smoothstep(0.18, 0.78, r2);

      // low-health wash, so damage reads without a HUD overlay
      col = mix(col, vec3(l * 0.8 + 0.25, l * 0.1, l * 0.12), hurt * smoothstep(0.02, 0.55, r2));

      // film grain
      col += (hash(vUv * 1024.0 + fract(time) * 97.0) - 0.5) * grain;

      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }`,
};

export class Post {
  private composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private ao: GTAOPass | null = null;
  private grade: ShaderPass | null = null;
  private quality: Quality;
  private w = 1;
  private h = 1;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private camera: THREE.Camera,
    private vmScene: THREE.Scene,
    private vmCamera: THREE.Camera,
    quality: Quality,
  ) {
    this.quality = quality;
    this.rebuild();
  }

  private rebuild() {
    this.dispose();
    if (this.quality === 'low') return;

    const target = new THREE.WebGLRenderTarget(this.w, this.h, {
      type: THREE.HalfFloatType,
      samples: this.quality === 'high' ? 4 : 0,   // MSAA inside the composer
    });
    const composer = new EffectComposer(this.renderer, target);
    composer.setSize(this.w, this.h);
    composer.setPixelRatio(this.renderer.getPixelRatio());
    composer.addPass(new WorldPass(this.scene, this.camera));

    if (this.quality === 'high') {
      // Contact shading. A level built from big flat boxes reads as cardboard
      // without it; AO puts the creases and corners back.
      const ao = new GTAOPass(this.scene, this.camera as THREE.PerspectiveCamera, this.w, this.h);
      ao.output = GTAOPass.OUTPUT.Default;
      ao.updateGtaoMaterial({ radius: 0.9, distanceExponent: 1.4, thickness: 0.6, scale: 1.1, samples: 12 });
      ao.blendIntensity = 0.85;
      this.ao = ao;
      composer.addPass(ao);
    }

    composer.addPass(new ViewModelPass(this.vmScene, this.vmCamera));

    if (this.quality === 'high') {
      // bloom belongs here, on the HDR buffer, before tone mapping
      this.bloom = new UnrealBloomPass(new THREE.Vector2(this.w, this.h), 0.42, 0.72, 0.82);
      composer.addPass(this.bloom);
    }

    // Rendering into a target skips the renderer's tone mapping and colour
    // space conversion, so the chain has to do both itself. Without this the
    // image comes out either flat-dark (raw linear) or washed out.
    composer.addPass(new OutputPass());

    this.grade = new ShaderPass(GradeShader);
    this.grade.uniforms.grain.value = this.quality === 'high' ? 0.045 : 0.03;
    this.grade.renderToScreen = true;
    composer.addPass(this.grade);

    this.composer = composer;
  }

  setQuality(q: Quality) {
    if (q === this.quality) return;
    this.quality = q;
    this.rebuild();
  }

  setSize(w: number, h: number) {
    this.w = w; this.h = h;
    this.composer?.setPixelRatio(this.renderer.getPixelRatio());
    this.composer?.setSize(w, h);
    this.bloom?.setSize(w, h);
    this.ao?.setSize(w, h);
  }

  /** `hurt` is 0..1 — how close to death the local player is. */
  render(dt: number, hurt: number) {
    if (!this.composer || !this.grade) {
      this.renderer.setRenderTarget(null);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      this.renderer.clearDepth();
      this.renderer.render(this.vmScene, this.vmCamera);
      return;
    }
    this.grade.uniforms.time.value += dt;
    const u = this.grade.uniforms.hurt;
    u.value += (hurt - u.value) * Math.min(1, dt * 6);
    this.composer.render(dt);
  }

  dispose() {
    this.composer?.renderTarget1.dispose();
    this.composer?.renderTarget2.dispose();
    this.bloom?.dispose();
    this.ao?.dispose();
    this.grade?.dispose();
    this.composer = null;
    this.bloom = null;
    this.ao = null;
    this.grade = null;
  }
}
