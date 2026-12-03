import { SurfaceType } from '../../sim';

/**
 * Pure Web Audio API synthesizer for Phase 1 movement feedback:
 * surface-specific footsteps (concrete, metal, wood, gravel, grass), jump, and landing thuds.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private volume = 0.7;

  unlock(): void {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.4);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  playFootstep(surface: SurfaceType): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const jitter = 0.92 + Math.random() * 0.16;

    switch (surface) {
      case 'concrete':
        this.synthConcreteStep(now, jitter, 0.24);
        break;
      case 'metal':
        this.synthMetalStep(now, jitter, 0.24);
        break;
      case 'wood':
        this.synthWoodStep(now, jitter, 0.26);
        break;
      case 'gravel':
        this.synthGravelStep(now, jitter, 0.22);
        break;
      case 'grass':
        this.synthGrassStep(now, jitter, 0.22);
        break;
    }
  }

  playJump(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(320, now);
    filter.frequency.exponentialRampToValueAtTime(780, now + 0.075);
    filter.Q.value = 1.4;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    src.start(now);
    src.stop(now + 0.1);
  }

  playLand(surface: SurfaceType, impactSpeed: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;
    const intensity = Math.min(1, Math.max(0.25, impactSpeed / 7.5));
    const now = this.ctx.currentTime;

    // Low body thud
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.11);

    const oscGain = this.ctx.createGain();
    oscGain.gain.setValueAtTime(0.32 * intensity, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

    osc.connect(oscGain);
    oscGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.14);

    // Surface character layer
    const jitter = 0.9 + Math.random() * 0.15;
    if (surface === 'metal') this.synthMetalStep(now, jitter * 0.85, 0.34 * intensity);
    else if (surface === 'wood') this.synthWoodStep(now, jitter * 0.85, 0.34 * intensity);
    else if (surface === 'gravel') this.synthGravelStep(now, jitter, 0.34 * intensity);
    else if (surface === 'grass') this.synthGrassStep(now, jitter, 0.28 * intensity);
    else this.synthConcreteStep(now, jitter * 0.88, 0.32 * intensity);
  }

  private synthConcreteStep(now: number, jitter: number, level: number): void {
    const ctx = this.ctx!;
    // Crisp tap transient
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1150 * jitter;
    filter.Q.value = 1.6;

    const g = ctx.createGain();
    g.gain.setValueAtTime(level, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.045);

    src.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain!);
    src.start(now);
    src.stop(now + 0.055);

    // Tight heel body
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.045);
    const og = ctx.createGain();
    og.gain.setValueAtTime(level * 0.65, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(og);
    og.connect(this.masterGain!);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  private synthMetalStep(now: number, jitter: number, level: number): void {
    const ctx = this.ctx!;
    const freqs = [410 * jitter, 890 * jitter, 1680 * jitter];
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.value = freqs[i]!;
      const g = ctx.createGain();
      g.gain.setValueAtTime((level * 0.45) / (i + 1), now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.11 - i * 0.02);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now);
      osc.stop(now + 0.12);
    }

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1800;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(level * 0.5, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    src.connect(hp);
    hp.connect(ng);
    ng.connect(this.masterGain!);
    src.start(now);
    src.stop(now + 0.045);
  }

  private synthWoodStep(now: number, jitter: number, level: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(110 * jitter, now + 0.075);

    const g = ctx.createGain();
    g.gain.setValueAtTime(level * 0.9, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    osc.connect(g);
    g.connect(this.masterGain!);
    osc.start(now);
    osc.stop(now + 0.09);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 650 * jitter;
    bp.Q.value = 2.8;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(level * 0.55, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    src.connect(bp);
    bp.connect(ng);
    ng.connect(this.masterGain!);
    src.start(now);
    src.stop(now + 0.06);
  }

  private synthGravelStep(now: number, jitter: number, level: number): void {
    const ctx = this.ctx!;
    // 3 rapid micro-crunches
    for (let i = 0; i < 3; i++) {
      const t = now + i * 0.018;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = (1900 + i * 700) * jitter;
      bp.Q.value = 1.5;
      const g = ctx.createGain();
      g.gain.setValueAtTime(level * (0.7 - i * 0.15), t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.032);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.masterGain!);
      src.start(t, Math.random() * 0.2, 0.04);
    }
  }

  private synthGrassStep(now: number, jitter: number, level: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2600 * jitter;
    bp.Q.value = 0.8;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(level * 0.65, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain!);
    src.start(now, Math.random() * 0.15, 0.11);
  }
}
