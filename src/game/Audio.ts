/** Tiny synthesized SFX engine — no audio files, everything is generated. */
export class AudioEngine {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private noiseBuf!: AudioBuffer;
  volume = 0.7;
  enabled = true;

  start() {
    if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
    const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
    if (!Ctx) return;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 7;
    this.master.connect(comp).connect(this.ctx.destination);

    const len = this.ctx.sampleRate * 1.0;
    this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  setVolume(v: number) { this.volume = v; if (this.master) this.master.gain.value = v; }

  private noise(dur: number, gain: number, filter: number, q = 1, type: BiquadFilterType = 'bandpass', pan = 0) {
    if (!this.ctx || !this.enabled) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = type; f.frequency.value = filter; f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, this.ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0008, this.ctx.currentTime + dur);
    const p = this.ctx.createStereoPanner();
    p.pan.value = pan;
    src.connect(f).connect(g).connect(p).connect(this.master);
    src.start();
    src.stop(this.ctx.currentTime + dur + 0.02);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = 'sine', slideTo?: number, pan = 0) {
    if (!this.ctx || !this.enabled) return;
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, this.ctx.currentTime);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), this.ctx.currentTime + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, this.ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(gain, this.ctx.currentTime + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0008, this.ctx.currentTime + dur);
    const p = this.ctx.createStereoPanner();
    p.pan.value = pan;
    o.connect(g).connect(p).connect(this.master);
    o.start();
    o.stop(this.ctx.currentTime + dur + 0.02);
  }

  swing(pan = 0) { this.noise(0.17, 0.26, 1900, 1.1, 'bandpass', pan); this.tone(420, 0.1, 0.05, 'triangle', 180, pan); }
  hitFlesh(pan = 0) { this.noise(0.2, 0.5, 420, 1.4, 'lowpass', pan); this.tone(110, 0.16, 0.22, 'sine', 55, pan); }
  hitWall(pan = 0) { this.noise(0.14, 0.4, 3200, 2.2, 'bandpass', pan); this.tone(1500, 0.09, 0.1, 'square', 600, pan); }
  throwSfx(pan = 0) { this.noise(0.22, 0.3, 1200, 0.9, 'bandpass', pan); this.tone(760, 0.2, 0.07, 'sawtooth', 240, pan); }
  jump() { this.tone(360, 0.11, 0.1, 'sine', 560); this.noise(0.07, 0.1, 900, 1); }
  doubleJump() { this.tone(520, 0.15, 0.12, 'triangle', 880); this.noise(0.1, 0.12, 1600, 1.4); }
  land(force: number) { this.noise(0.17, Math.min(0.5, 0.1 + force * 0.03), 260, 0.9, 'lowpass'); this.tone(90, 0.12, 0.1, 'sine', 48); }
  slide() { this.noise(0.75, 0.3, 700, 0.6, 'bandpass'); }
  step() { this.noise(0.07, 0.1, 1100, 1.6, 'bandpass', (Math.random() - 0.5) * 0.4); }
  kill() { this.tone(880, 0.1, 0.16, 'square', 1320); setTimeout(() => this.tone(1320, 0.14, 0.14, 'square', 1760), 70); }
  death() { this.tone(300, 0.6, 0.2, 'sawtooth', 70); this.noise(0.5, 0.25, 400, 0.7, 'lowpass'); }
  hurt() { this.tone(180, 0.18, 0.18, 'square', 90); this.noise(0.14, 0.22, 700, 1, 'lowpass'); }
  hitmarker() { this.tone(1700, 0.05, 0.1, 'square'); }
  pickup() { this.tone(640, 0.09, 0.1, 'sine', 980); }
  uiClick() { this.tone(900, 0.04, 0.05, 'square', 1200); }
  countdown(final = false) { this.tone(final ? 1200 : 700, 0.12, 0.1, 'square'); }
}

export const audio = new AudioEngine();
