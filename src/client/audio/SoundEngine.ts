import { ReloadCue, SurfaceType, WeaponId } from '../../sim';

/**
 * Pure Web Audio API synthesizer for BSGO:
 * - Surface-specific footsteps, jump, and landing thuds
 * - 3-layer synthesized gunshots (transient + distorted sine body + algorithmic tail)
 * - Mechanical reload/equip/dry-fire clicks
 * - Crisp headshot "tink", body "thud", and kill confirmation chime
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private reverbImpulse: AudioBuffer | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;
  private saturationCurve: Float32Array<ArrayBuffer> | null = null;
  private volume = 0.7;

  unlock(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();

      // Gentle master limiter/compressor keeps rapid full-auto sprays punchy without clipping
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -10;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 6;
      this.compressor.attack.value = 0.002;
      this.compressor.release.value = 0.08;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
      this.reverbImpulse = this.createShortReverbImpulse(this.ctx, 0.42);
      this.reverbConvolver = this.ctx.createConvolver();
      this.reverbConvolver.buffer = this.reverbImpulse;

      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.28;
      this.reverbSend.connect(this.reverbConvolver);
      this.reverbConvolver.connect(this.compressor);

      this.saturationCurve = this.createSoftClipCurve(256, 3.2);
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

  private get outNode(): AudioNode | null {
    return this.compressor ?? this.masterGain;
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.6);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private createShortReverbImpulse(ctx: AudioContext, durationSec: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * durationSec);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        // Exponential decay with slight early-reflection burst
        const env = Math.pow(1 - t, 2.8) * (i < 420 ? 0.6 : 1.0);
        data[i] = (Math.random() * 2 - 1) * env;
      }
    }
    return buf;
  }

  private createSoftClipCurve(samples: number, amount: number): Float32Array<ArrayBuffer> {
    const buf = new ArrayBuffer(samples * 4);
    const curve = new Float32Array(buf);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      curve[i] = Math.tanh(x * amount);
    }
    return curve;
  }

  // --- Weapons: 3-layer gunshot synth ---

  playGunshot(weaponId: WeaponId): void {
    if (!this.ctx || !this.outNode || !this.noiseBuffer || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const jitter = 0.96 + Math.random() * 0.08;
    const isRifle = weaponId === 'rifle';

    // Layer 1: Sharp supersonic crack transient (5-12 ms filtered noise burst)
    const transSrc = ctx.createBufferSource();
    transSrc.buffer = this.noiseBuffer;
    const transFilter = ctx.createBiquadFilter();
    transFilter.type = 'bandpass';
    transFilter.frequency.value = (isRifle ? 2200 : 3100) * jitter;
    transFilter.Q.value = isRifle ? 0.9 : 1.1;

    const transGain = ctx.createGain();
    transGain.gain.setValueAtTime(isRifle ? 0.72 : 0.56, now);
    transGain.gain.exponentialRampToValueAtTime(0.001, now + (isRifle ? 0.022 : 0.015));

    transSrc.connect(transFilter);
    transFilter.connect(transGain);
    transGain.connect(this.outNode);
    transSrc.start(now, Math.random() * 0.25, 0.03);

    // Layer 2: Punchy chest body (sine sweep 120->40 Hz rifle / 175->62 Hz pistol + soft saturation)
    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = isRifle ? 'triangle' : 'sine';
    bodyOsc.frequency.setValueAtTime((isRifle ? 145 : 195) * jitter, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(isRifle ? 42 : 64, now + (isRifle ? 0.085 : 0.055));

    const shaper = ctx.createWaveShaper();
    shaper.curve = this.saturationCurve;

    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(isRifle ? 0.78 : 0.52, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + (isRifle ? 0.1 : 0.068));

    bodyOsc.connect(shaper);
    shaper.connect(bodyGain);
    bodyGain.connect(this.outNode);
    bodyOsc.start(now);
    bodyOsc.stop(now + 0.11);

    // Layer 3: Mid-punch bark + decaying acoustic tail into algorithmic reverb
    const tailSrc = ctx.createBufferSource();
    tailSrc.buffer = this.noiseBuffer;
    const tailFilter = ctx.createBiquadFilter();
    tailFilter.type = 'lowpass';
    tailFilter.frequency.setValueAtTime((isRifle ? 1800 : 2400) * jitter, now);
    tailFilter.frequency.exponentialRampToValueAtTime(isRifle ? 280 : 420, now + (isRifle ? 0.19 : 0.11));

    const tailGain = ctx.createGain();
    tailGain.gain.setValueAtTime(isRifle ? 0.58 : 0.36, now);
    tailGain.gain.exponentialRampToValueAtTime(0.001, now + (isRifle ? 0.21 : 0.125));

    tailSrc.connect(tailFilter);
    tailFilter.connect(tailGain);
    tailGain.connect(this.outNode);
    if (this.reverbSend) {
      tailGain.connect(this.reverbSend);
    }
    tailSrc.start(now, Math.random() * 0.2, 0.24);

    // Subtle mechanical bolt/slide snap layered 14 ms after ignition
    const mechOsc = ctx.createOscillator();
    mechOsc.type = 'square';
    mechOsc.frequency.value = (isRifle ? 1650 : 2500) * jitter;
    const mechFilter = ctx.createBiquadFilter();
    mechFilter.type = 'bandpass';
    mechFilter.frequency.value = isRifle ? 1800 : 2700;
    mechFilter.Q.value = 3.2;
    const mechGain = ctx.createGain();
    mechGain.gain.setValueAtTime(0.001, now);
    mechGain.gain.setValueAtTime(isRifle ? 0.11 : 0.13, now + 0.012);
    mechGain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    mechOsc.connect(mechFilter);
    mechFilter.connect(mechGain);
    mechGain.connect(this.outNode);
    mechOsc.start(now + 0.01);
    mechOsc.stop(now + 0.036);
  }

  playDryFire(): void {
    if (!this.ctx || !this.outNode || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    this.synthClick(now, 2400, 0.16, 0.02);
  }

  playEquip(weaponId: WeaponId): void {
    if (!this.ctx || !this.outNode || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (weaponId === 'rifle') {
      this.synthClick(now, 950, 0.12, 0.035);
      this.synthClick(now + 0.075, 1650, 0.14, 0.03);
    } else {
      this.synthClick(now, 1800, 0.12, 0.025);
    }
  }

  playReloadCue(cue: ReloadCue, weaponId: WeaponId): void {
    if (!this.ctx || !this.outNode || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const isRifle = weaponId === 'rifle';

    if (cue === 'mag_out') {
      this.synthClick(now, isRifle ? 780 : 1250, 0.18, 0.045);
      this.synthClick(now + 0.04, isRifle ? 520 : 880, 0.12, 0.05);
    } else if (cue === 'mag_in') {
      this.synthClick(now, isRifle ? 620 : 980, 0.22, 0.04);
      this.synthClick(now + 0.045, isRifle ? 1480 : 1950, 0.2, 0.035);
    } else {
      // Bolt rack / slide release
      this.synthClick(now, isRifle ? 1500 : 2100, 0.2, 0.035);
      this.synthClick(now + (isRifle ? 0.11 : 0.06), isRifle ? 2150 : 2800, 0.24, 0.04);
    }
  }

  // --- Hit Feedback Sounds ---

  playHitBody(): void {
    if (!this.ctx || !this.outNode || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.065);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.36, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);

    osc.connect(g);
    g.connect(this.outNode);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  playHitHead(): void {
    if (!this.ctx || !this.outNode || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Iconic crisp metallic "tink!"
    const freqs = [2450, 3920, 5680];
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.value = freqs[i]!;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.24 / (i + 1), now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.11 - i * 0.02);
      osc.connect(g);
      g.connect(this.outNode);
      osc.start(now);
      osc.stop(now + 0.12);
    }
  }

  playKillConfirm(): void {
    if (!this.ctx || !this.outNode || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime + 0.025;

    // Crisp two-tone confirmation chime
    const notes = [880, 1318.5];
    for (let i = 0; i < notes.length; i++) {
      const t = now + i * 0.045;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = notes[i]!;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc.connect(g);
      g.connect(this.outNode);
      osc.start(t);
      osc.stop(t + 0.17);
    }
  }

  private synthClick(time: number, freq: number, level: number, dur: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = 3.5;

    const g = ctx.createGain();
    g.gain.setValueAtTime(level, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.outNode!);
    src.start(time, Math.random() * 0.2, dur + 0.01);
  }

  // --- Movement Audio ---

  playFootstep(surface: SurfaceType): void {
    if (!this.ctx || !this.outNode || !this.noiseBuffer || this.volume <= 0.001) return;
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
    if (!this.ctx || !this.outNode || !this.noiseBuffer || this.volume <= 0.001) return;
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
    gain.connect(this.outNode);

    src.start(now);
    src.stop(now + 0.1);
  }

  playLand(surface: SurfaceType, impactSpeed: number): void {
    if (!this.ctx || !this.outNode || !this.noiseBuffer || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;
    const intensity = Math.min(1, Math.max(0.25, impactSpeed / 7.5));
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.11);

    const oscGain = ctxGain(this.ctx, 0.32 * intensity, now, 0.13);
    osc.connect(oscGain);
    oscGain.connect(this.outNode);
    osc.start(now);
    osc.stop(now + 0.14);

    const jitter = 0.9 + Math.random() * 0.15;
    if (surface === 'metal') this.synthMetalStep(now, jitter * 0.85, 0.34 * intensity);
    else if (surface === 'wood') this.synthWoodStep(now, jitter * 0.85, 0.34 * intensity);
    else if (surface === 'gravel') this.synthGravelStep(now, jitter, 0.34 * intensity);
    else if (surface === 'grass') this.synthGrassStep(now, jitter, 0.28 * intensity);
    else this.synthConcreteStep(now, jitter * 0.88, 0.32 * intensity);
  }

  private synthConcreteStep(now: number, jitter: number, level: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1150 * jitter;
    filter.Q.value = 1.6;

    const g = ctxGain(ctx, level, now, 0.045);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.outNode!);
    src.start(now);
    src.stop(now + 0.055);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.045);
    const og = ctxGain(ctx, level * 0.65, now, 0.045);
    osc.connect(og);
    og.connect(this.outNode!);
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
      const g = ctxGain(ctx, (level * 0.45) / (i + 1), now, 0.11 - i * 0.02);
      osc.connect(g);
      g.connect(this.outNode!);
      osc.start(now);
      osc.stop(now + 0.12);
    }

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1800;
    const ng = ctxGain(ctx, level * 0.5, now, 0.035);
    src.connect(hp);
    hp.connect(ng);
    ng.connect(this.outNode!);
    src.start(now);
    src.stop(now + 0.045);
  }

  private synthWoodStep(now: number, jitter: number, level: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(110 * jitter, now + 0.075);

    const g = ctxGain(ctx, level * 0.9, now, 0.085);
    osc.connect(g);
    g.connect(this.outNode!);
    osc.start(now);
    osc.stop(now + 0.09);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 650 * jitter;
    bp.Q.value = 2.8;
    const ng = ctxGain(ctx, level * 0.55, now, 0.05);
    src.connect(bp);
    bp.connect(ng);
    ng.connect(this.outNode!);
    src.start(now);
    src.stop(now + 0.06);
  }

  private synthGravelStep(now: number, jitter: number, level: number): void {
    const ctx = this.ctx!;
    for (let i = 0; i < 3; i++) {
      const t = now + i * 0.018;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = (1900 + i * 700) * jitter;
      bp.Q.value = 1.5;
      const g = ctxGain(ctx, level * (0.7 - i * 0.15), t, 0.032);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.outNode!);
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
    g.connect(this.outNode!);
    src.start(now, Math.random() * 0.15, 0.11);
  }
}

function ctxGain(ctx: AudioContext, peak: number, start: number, dur: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(peak, start);
  g.gain.exponentialRampToValueAtTime(0.001, start + dur);
  return g;
}
