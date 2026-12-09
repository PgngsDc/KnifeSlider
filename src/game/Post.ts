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
    exposure: { value: 1 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float time, vignette, aberration, grain, saturation, contrast, hurt, exposure;
    varying vec2 vUv;

    // Rendering into a target skips the renderer's tone mapping and colour
    // conversion, so this pass does both — folded in here rather than costing
    // a second fullscreen pass.
    vec3 acesFilmic(vec3 c){
      c *= exposure;
      const mat3 In = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
      const mat3 Out = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
      vec3 v = In * c;
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return clamp(Out * (a / b), 0.0, 1.0);
    }
    vec3 toSRGB(vec3 c){
      return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
    }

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

      col = toSRGB(acesFilmic(col));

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
  /** 2 = AO + bloom, 1 = bloom only, 0 = grade only. Driven by the governor. */
  private effects = 2;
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
      samples: this.quality === 'high' && this.effects >= 2 ? 2 : 0,  // MSAA inside the composer
    });
    const composer = new EffectComposer(this.renderer, target);
    composer.setSize(this.w, this.h);
    composer.setPixelRatio(this.renderer.getPixelRatio());
    composer.addPass(new WorldPass(this.scene, this.camera));

    if (this.quality === 'high' && this.effects >= 2) {
      // Contact shading. A level built from big flat boxes reads as cardboard
      // without it; AO puts the creases and corners back.
      // half resolution and a modest sample count: AO is a soft, low-frequency
      // term, and at full res it was the single most expensive pass by far
      const ao = new GTAOPass(this.scene, this.camera as THREE.PerspectiveCamera, this.w / 2, this.h / 2);
      ao.output = GTAOPass.OUTPUT.Default;
      ao.updateGtaoMaterial({ radius: 0.85, distanceExponent: 1.4, thickness: 0.6, scale: 1.05, samples: 8 });
      ao.blendIntensity = 0.65;   // contact shade, not a dirt layer
      this.ao = ao;
      composer.addPass(ao);
    }

    composer.addPass(new ViewModelPass(this.vmScene, this.vmCamera));

    if (this.quality === 'high') {
      // bloom belongs here, on the HDR buffer, before tone mapping
      // bloom mips at half res — invisible difference, half the fill cost
      this.bloom = new UnrealBloomPass(new THREE.Vector2(this.w / 2, this.h / 2), 0.42, 0.72, 0.82);
      composer.addPass(this.bloom);
    }

    this.grade = new ShaderPass(GradeShader);
    this.grade.uniforms.grain.value = this.quality === 'high' ? 0.045 : 0.03;
    this.grade.renderToScreen = true;
    composer.addPass(this.grade);

    this.composer = composer;
  }

  setQuality(q: Quality) {
    if (q === this.quality) return;
    this.quality = q;
    this.effects = 2;
    this.rebuild();
  }

  /** Drop or restore the expensive passes without touching the user's setting. */
  setEffectLevel(level: 0 | 1 | 2) {
    if (level === this.effects) return;
    this.effects = level;
    this.rebuild();
  }
  get effectLevel() { return this.effects; }

  setSize(w: number, h: number) {
    this.w = w; this.h = h;
    this.composer?.setPixelRatio(this.renderer.getPixelRatio());
    this.composer?.setSize(w, h);
    this.bloom?.setSize(w, h);
    this.ao?.setSize(w / 2, h / 2);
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
    this.grade.uniforms.exposure.value = this.renderer.toneMappingExposure;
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
