import { ReloadCue, SurfaceType, WeaponId } from '../../sim';

/**
 * Audio Engine v2 — procedural sample-accurate acoustic buffer synthesis.
 * Zero tonal "laser" oscillators or square-wave beeps: gunshots, reloads,
 * footsteps, and hit sounds are synthesized sample-by-sample into stereo
 * AudioBuffers with asymmetric saturation, resonant body shaping, and
 * low-passed stereo early reflections for crisp, punchy, low-latency playback.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private volume = 0.7;

  // Pre-rendered acoustic sample buffers (multiple seeded variants for organic sprays)
  private rifleShots: AudioBuffer[] = [];
  private pistolShots: AudioBuffer[] = [];
  private magOutRifle: AudioBuffer | null = null;
  private magInRifle: AudioBuffer | null = null;
  private rackRifle: AudioBuffer | null = null;
  private magOutPistol: AudioBuffer | null = null;
  private magInPistol: AudioBuffer | null = null;
  private rackPistol: AudioBuffer | null = null;
  private dryFireBuf: AudioBuffer | null = null;
  private equipBuf: AudioBuffer | null = null;
  private hitBodyBuf: AudioBuffer | null = null;
  private hitHeadBuf: AudioBuffer | null = null;
  private killConfirmBuf: AudioBuffer | null = null;
  private meleeSwingBuf: AudioBuffer | null = null;
  private meleeBonkBuf: AudioBuffer | null = null;
  private meleeSlashHitBuf: AudioBuffer | null = null;
  private footsteps: Record<SurfaceType, AudioBuffer[]> = {
    concrete: [],
    metal: [],
    wood: [],
    gravel: [],
    grass: [],
  };
  private jumpBuf: AudioBuffer | null = null;
  private landBuf: AudioBuffer | null = null;

  private shotCursor = 0;

  unlock(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();

      // Transparent bus limiter keeps rapid sprays thick & loud without harsh digital clipping
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -8;
      this.compressor.knee.value = 10;
      this.compressor.ratio.value = 5;
      this.compressor.attack.value = 0.0015;
      this.compressor.release.value = 0.065;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.buildAllBuffers(this.ctx);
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

  private playBuffer(
    buf: AudioBuffer | null,
    gainLevel = 1.0,
    rateMin = 0.98,
    rateMax = 1.02,
    delaySec = 0,
  ): void {
    if (!this.ctx || !this.compressor || !buf || this.volume <= 0.001) return;
    if (this.ctx.state !== 'running') return;

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rateMin + Math.random() * (rateMax - rateMin);

    const g = this.ctx.createGain();
    g.gain.value = gainLevel;

    src.connect(g);
    g.connect(this.compressor);
    src.start(this.ctx.currentTime + delaySec);
  }

  playGunshot(weaponId: WeaponId): void {
    const bank = weaponId === 'rifle' ? this.rifleShots : this.pistolShots;
    if (bank.length === 0) return;
    const buf = bank[this.shotCursor++ % bank.length]!;
    this.playBuffer(buf, weaponId === 'rifle' ? 0.95 : 0.85, 0.975, 1.025);
  }

  /**
   * Plays another player's gunshot with stereo panning (-1 left .. +1 right),
   * smooth distance attenuation, and subtle distance low-pass damping.
   */
  playRemoteGunshot(weaponId: WeaponId, distanceM: number, pan: number): void {
    if (!this.ctx || !this.compressor || this.volume <= 0.001 || this.ctx.state !== 'running') return;
    const bank = weaponId === 'rifle' ? this.rifleShots : this.pistolShots;
    if (bank.length === 0) return;
    const buf = bank[this.shotCursor++ % bank.length]!;

    const dist = Math.max(1, distanceM);
    const atten = Math.min(0.88, Math.max(0.08, 1 / (1 + dist * 0.055)));
    const gainLevel = atten * (weaponId === 'rifle' ? 0.92 : 0.8);

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.96 + Math.random() * 0.08;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = Math.max(1100, 12000 - dist * 165);

    const g = this.ctx.createGain();
    g.gain.value = gainLevel;

    src.connect(filter);
    filter.connect(g);

    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(panner);
      panner.connect(this.compressor);
    } else {
      g.connect(this.compressor);
    }

    src.start(this.ctx.currentTime);
  }

  /**
   * Plays visceral impact audio when the local player takes damage.
   */
  playDamaged(headshot: boolean): void {
    if (headshot) {
      this.playBuffer(this.meleeBonkBuf, 0.95, 1.18, 1.26);
      this.playBuffer(this.hitHeadBuf, 0.65, 0.72, 0.78);
    } else {
      this.playBuffer(this.hitBodyBuf, 0.92, 0.74, 0.84);
      this.playBuffer(this.landBuf, 0.55, 0.82, 0.92);
    }
  }

  playDeath(): void {
    this.playBuffer(this.landBuf, 0.95, 0.55, 0.62);
    this.playBuffer(this.meleeBonkBuf, 0.7, 0.62, 0.68, 0.02);
  }

  playDryFire(): void {
    this.playBuffer(this.dryFireBuf, 0.55, 0.96, 1.04);
  }

  playEquip(weaponId: WeaponId): void {
    this.playBuffer(this.equipBuf, weaponId === 'rifle' ? 0.55 : 0.45, 0.95, 1.06);
  }

  playReloadCue(cue: ReloadCue, weaponId: WeaponId): void {
    const isRifle = weaponId === 'rifle';
    if (cue === 'mag_out') {
      this.playBuffer(isRifle ? this.magOutRifle : this.magOutPistol, 0.65, 0.97, 1.03);
    } else if (cue === 'mag_in') {
      this.playBuffer(isRifle ? this.magInRifle : this.magInPistol, 0.72, 0.97, 1.03);
    } else {
      this.playBuffer(isRifle ? this.rackRifle : this.rackPistol, 0.72, 0.97, 1.03);
    }
  }

  playHitBody(): void {
    this.playBuffer(this.hitBodyBuf, 0.78, 0.94, 1.06);
  }

  playHitHead(): void {
    this.playBuffer(this.hitHeadBuf, 0.88, 0.97, 1.03);
  }

  playKillConfirm(): void {
    this.playBuffer(this.killConfirmBuf, 0.58, 0.99, 1.01, 0.02);
  }

  playMeleeSwing(heavy: boolean): void {
    this.playBuffer(this.meleeSwingBuf, heavy ? 0.72 : 0.54, heavy ? 0.82 : 1.02, heavy ? 0.9 : 1.12);
  }

  playMeleeHit(isBonk: boolean, heavy: boolean): void {
    if (isBonk) {
      this.playBuffer(this.meleeBonkBuf, 0.95, 0.94, 1.05);
    } else {
      this.playBuffer(this.meleeSlashHitBuf, heavy ? 0.92 : 0.76, heavy ? 0.86 : 1.0, heavy ? 0.94 : 1.08);
    }
  }

  playFootstep(surface: SurfaceType): void {
    const bank = this.footsteps[surface];
    if (bank.length === 0) return;
    const buf = bank[Math.floor(Math.random() * bank.length)]!;
    this.playBuffer(buf, 0.42, 0.92, 1.08);
  }

  playJump(): void {
    this.playBuffer(this.jumpBuf, 0.28, 0.95, 1.05);
  }

  playLand(surface: SurfaceType, impactSpeed: number): void {
    const intensity = Math.min(1, Math.max(0.3, impactSpeed / 8.5));
    this.playBuffer(this.landBuf, 0.45 * intensity, 0.93, 1.05);
    const bank = this.footsteps[surface];
    if (bank.length > 0) {
      this.playBuffer(bank[0]!, 0.35 * intensity, 0.82, 0.92);
    }
  }

  // --- Sample-Accurate Procedural Sound Designers ---

  private buildAllBuffers(ctx: AudioContext): void {
    const sr = ctx.sampleRate;

    // 4 subtle noise variants per weapon so rapid auto sprays feel alive and non-repetitive
    this.rifleShots = [11, 29, 53, 89].map((seed) => this.synthRifleShot(ctx, sr, seed));
    this.pistolShots = [17, 41, 71, 101].map((seed) => this.synthPistolShot(ctx, sr, seed));

    this.magOutRifle = this.synthMagOut(ctx, sr, true);
    this.magInRifle = this.synthMagIn(ctx, sr, true);
    this.rackRifle = this.synthBoltRack(ctx, sr, true);
    this.magOutPistol = this.synthMagOut(ctx, sr, false);
    this.magInPistol = this.synthMagIn(ctx, sr, false);
    this.rackPistol = this.synthBoltRack(ctx, sr, false);

    this.dryFireBuf = this.synthClickBurst(ctx, sr, 0.04, 2400, 1200, 0.7);
    this.equipBuf = this.synthEquip(ctx, sr);
    this.hitBodyBuf = this.synthHitBody(ctx, sr);
    this.hitHeadBuf = this.synthHitHead(ctx, sr);
    this.killConfirmBuf = this.synthKillConfirm(ctx, sr);
    this.meleeSwingBuf = this.synthMeleeSwing(ctx, sr);
    this.meleeBonkBuf = this.synthMeleeBonk(ctx, sr);
    this.meleeSlashHitBuf = this.synthMeleeSlashHit(ctx, sr);

    const surfaces: SurfaceType[] = ['concrete', 'metal', 'wood', 'gravel', 'grass'];
    for (const s of surfaces) {
      this.footsteps[s] = [1, 2, 3].map((v) => this.synthFootstep(ctx, sr, s, v * 37));
    }
    this.jumpBuf = this.synthJump(ctx, sr);
    this.landBuf = this.synthLand(ctx, sr);
  }

  /**
   * Thick, aggressive AK-47 / Vandal acoustic shot:
   * - Instant 1ms supersonic muzzle crack (hard-clipped broadband impulse)
   * - Deep 24ms chest sub-punch (felt pressure, zero laser pitch sweep)
   * - Dense 65ms mid-low barrel bark with asymmetric tape saturation
   * - Crisp dry steel bolt clack at 16ms
   * - Smoothly low-passed stereo early reflections (zero white-noise hiss)
   */
  private synthRifleShot(ctx: AudioContext, sr: number, seed: number): AudioBuffer {
    const dur = 0.34;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(2, len, sr);
    const outL = buf.getChannelData(0);
    const outR = buf.getChannelData(1);

    const rand = makePrng(seed);
    let lpSub = 0;
    let lpBark = 0;
    let hpBark = 0;
    let prevIn = 0;
    let lpTailL = 0;
    let lpTailR = 0;
    let subPhase = 0;
    let boltPhase = 0;

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const nL = rand() * 2 - 1;
      const nR = rand() * 2 - 1;
      const nMono = (nL + nR) * 0.5;

      // 1) Razor-sharp muzzle crack transient (0..12ms)
      const crackEnv = Math.exp(-t * 320);
      const crack = Math.tanh(nMono * 3.8) * crackEnv * 1.15;

      // 2) Chest sub-punch (pure 0..32ms damped low-end pressure wave)
      const subFreq = 46 + 68 * Math.exp(-t * 145);
      subPhase += (Math.PI * 2 * subFreq) / sr;
      const subEnv = Math.exp(-t * 48);
      const subRaw = Math.sin(subPhase) * subEnv;
      lpSub += (subRaw - lpSub) * 0.14;
      const sub = lpSub * 1.25;

      // 3) Barrel pressure bark (dense saturated mid-low band, 0..95ms)
      const barkEnv = Math.exp(-t * 28) * (1 - Math.exp(-t * 1400));
      lpBark += (nMono - lpBark) * 0.24; // ~1.8kHz lowpass
      hpBark = 0.965 * (hpBark + lpBark - prevIn); // ~180Hz highpass
      prevIn = lpBark;
      const bark = Math.tanh((hpBark * 2.8 + 0.12) * 1.7) * barkEnv * 1.1;

      // 4) Mechanical steel bolt clack (delayed 15ms, ultra-short damped metal impact)
      let bolt = 0;
      const tb = t - 0.015;
      if (tb > 0 && tb < 0.035) {
        boltPhase += (Math.PI * 2 * 3150) / sr;
        const bEnv = Math.exp(-tb * 190);
        bolt = (nMono * 0.5 + Math.sin(boltPhase) * 0.35) * bEnv * 0.24;
      }

      // 5) Low-passed stereo outdoor/range slapback tail (smooth rolloff, zero hiss)
      const tailEnv = Math.exp(-t * 12.5) * (1 - Math.exp(-t * 120));
      const tailCutoff = 0.03 + 0.11 * Math.exp(-t * 14);
      lpTailL += (nL - lpTailL) * tailCutoff;
      lpTailR += (nR - lpTailR) * tailCutoff;
      const tailL = lpTailL * tailEnv * 0.52;
      const tailR = lpTailR * tailEnv * 0.52;

      const core = crack + sub + bark + bolt;
      outL[i] = Math.tanh((core + tailL) * 0.85);
      outR[i] = Math.tanh((core + tailR) * 0.85);
    }

    return buf;
  }

  /**
   * Dry, snappy 9mm Glock-17 shot:
   * - Tight supersonic snap (0..8ms)
   * - Crisp upper-mid pop (400..2600 Hz, fast 38ms decay)
   * - Tight punchy low thump (no boom)
   * - Clean slide snap at 9ms
   */
  private synthPistolShot(ctx: AudioContext, sr: number, seed: number): AudioBuffer {
    const dur = 0.22;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(2, len, sr);
    const outL = buf.getChannelData(0);
    const outR = buf.getChannelData(1);

    const rand = makePrng(seed);
    let lpPop = 0;
    let hpPop = 0;
    let prevPop = 0;
    let lpTailL = 0;
    let lpTailR = 0;
    let punchPhase = 0;

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const nL = rand() * 2 - 1;
      const nR = rand() * 2 - 1;
      const nMono = (nL + nR) * 0.5;

      // Crisp 9mm snap
      const snapEnv = Math.exp(-t * 420);
      const snap = Math.tanh(nMono * 3.4) * snapEnv * 1.05;

      // Tight chest punch (short 18ms)
      const pFreq = 68 + 85 * Math.exp(-t * 210);
      punchPhase += (Math.PI * 2 * pFreq) / sr;
      const punch = Math.sin(punchPhase) * Math.exp(-t * 85) * 0.65;

      // Dry mid-high pop
      const popEnv = Math.exp(-t * 52) * (1 - Math.exp(-t * 1800));
      lpPop += (nMono - lpPop) * 0.36;
      hpPop = 0.92 * (hpPop + lpPop - prevPop);
      prevPop = lpPop;
      const pop = Math.tanh(hpPop * 3.0) * popEnv * 0.9;

      // Slide cycle click at 9ms
      let slide = 0;
      const ts = t - 0.009;
      if (ts > 0 && ts < 0.025) {
        slide = nMono * Math.exp(-ts * 260) * 0.28;
      }

      // Clean short reflection tail
      const tailEnv = Math.exp(-t * 19) * (1 - Math.exp(-t * 160));
      const cut = 0.04 + 0.1 * Math.exp(-t * 20);
      lpTailL += (nL - lpTailL) * cut;
      lpTailR += (nR - lpTailR) * cut;

      const core = snap + punch + pop + slide;
      outL[i] = Math.tanh((core + lpTailL * tailEnv * 0.38) * 0.85);
      outR[i] = Math.tanh((core + lpTailR * tailEnv * 0.38) * 0.85);
    }

    return buf;
  }

  private synthMagOut(ctx: AudioContext, sr: number, isRifle: boolean): AudioBuffer {
    const dur = 0.14;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rand = makePrng(isRifle ? 201 : 202);
    let lp = 0;

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      // Latch release click at t=0 + polymer slide friction 15..95ms
      const click = n * Math.exp(-t * 320) * 0.7;
      const scrapeEnv = t > 0.014 ? Math.exp(-(t - 0.014) * 34) * (1 - Math.exp(-(t - 0.014) * 260)) : 0;
      lp += (n - lp) * (isRifle ? 0.18 : 0.28);
      d[i] = Math.tanh((click + lp * scrapeEnv * 0.9) * 0.9);
    }
    return buf;
  }

  private synthMagIn(ctx: AudioContext, sr: number, isRifle: boolean): AudioBuffer {
    const dur = 0.14;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rand = makePrng(isRifle ? 211 : 212);
    let thumpPhase = 0;
    let lp = 0;

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      // Hollow palm slap thump at t=0
      thumpPhase += (Math.PI * 2 * (isRifle ? 145 : 210)) / sr;
      const thump = Math.sin(thumpPhase) * Math.exp(-t * 68) * 0.55;
      lp += (n - lp) * 0.22;
      const body = lp * Math.exp(-t * 80) * 0.7;
      // Crisp locking latch click at 32ms
      const tc = t - 0.032;
      const lock = tc > 0 ? n * Math.exp(-tc * 380) * 0.85 : 0;
      d[i] = Math.tanh((thump + body + lock) * 0.95);
    }
    return buf;
  }

  private synthBoltRack(ctx: AudioContext, sr: number, isRifle: boolean): AudioBuffer {
    const dur = isRifle ? 0.22 : 0.15;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rand = makePrng(isRifle ? 221 : 222);
    let lp = 0;
    let hp = 0;
    let prev = 0;
    let ringPhase = 0;

    const releaseAt = isRifle ? 0.095 : 0.055;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      lp += (n - lp) * 0.45;
      hp = 0.88 * (hp + lp - prev);
      prev = lp;

      // Stage 1: pull bolt/slide back (steel rail slide)
      const pullEnv = Math.exp(-t * 48) * (1 - Math.exp(-t * 600));
      const pull = hp * pullEnv * 0.7;

      // Stage 2: steel slam forward
      let slam = 0;
      const ts = t - releaseAt;
      if (ts > 0) {
        ringPhase += (Math.PI * 2 * (isRifle ? 2850 : 3650)) / sr;
        const slamEnv = Math.exp(-ts * 165);
        slam = (hp * 1.2 + Math.sin(ringPhase) * 0.22) * slamEnv;
      }

      d[i] = Math.tanh((pull + slam) * 0.95);
    }
    return buf;
  }

  private synthEquip(ctx: AudioContext, sr: number): AudioBuffer {
    const dur = 0.12;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rand = makePrng(303);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      lp += (n - lp) * 0.16;
      const rustle = lp * Math.exp(-t * 32) * (1 - Math.exp(-t * 250)) * 0.65;
      const tc = t - 0.045;
      const snap = tc > 0 ? n * Math.exp(-tc * 340) * 0.45 : 0;
      d[i] = Math.tanh(rustle + snap);
    }
    return buf;
  }

  private synthClickBurst(
    ctx: AudioContext,
    sr: number,
    dur: number,
    ringHz: number,
    _unused: number,
    level: number,
  ): AudioBuffer {
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rand = makePrng(404);
    let phase = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      phase += (Math.PI * 2 * ringHz) / sr;
      const env = Math.exp(-t * 280);
      d[i] = ((rand() * 2 - 1) * 0.65 + Math.sin(phase) * 0.35) * env * level;
    }
    return buf;
  }

  private synthHitBody(ctx: AudioContext, sr: number): AudioBuffer {
    const dur = 0.085;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rand = makePrng(501);
    let lp = 0;
    let phase = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      lp += (n - lp) * 0.12;
      phase += (Math.PI * 2 * (135 * Math.exp(-t * 28))) / sr;
      const env = Math.exp(-t * 68);
      d[i] = Math.tanh((lp * 0.75 + Math.sin(phase) * 0.65) * env * 1.1);
    }
    return buf;
  }

  private synthHitHead(ctx: AudioContext, sr: number): AudioBuffer {
    const dur = 0.13;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(2, len, sr);
    const l = buf.getChannelData(0);
    const r = buf.getChannelData(1);
    const rand = makePrng(502);
    let p1 = 0;
    let p2 = 0;
    let p3 = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      p1 += (Math.PI * 2 * 2650) / sr;
      p2 += (Math.PI * 2 * 4120) / sr;
      p3 += (Math.PI * 2 * 6180) / sr;
      // Crisp helmet/steel "dink!" transient + fast clean decay
      const crack = (rand() * 2 - 1) * Math.exp(-t * 480) * 0.55;
      const dink =
        Math.sin(p1) * Math.exp(-t * 46) * 0.5 +
        Math.sin(p2) * Math.exp(-t * 62) * 0.28 +
        Math.sin(p3) * Math.exp(-t * 90) * 0.16;
      const s = Math.tanh((crack + dink) * 1.05);
      l[i] = s;
      r[i] = s;
    }
    return buf;
  }

  private synthKillConfirm(ctx: AudioContext, sr: number): AudioBuffer {
    const dur = 0.18;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(2, len, sr);
    const l = buf.getChannelData(0);
    const r = buf.getChannelData(1);
    let p1 = 0;
    let p2 = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      p1 += (Math.PI * 2 * 784) / sr;
      p2 += (Math.PI * 2 * 1174.66) / sr;
      const env1 = Math.exp(-t * 28) * (1 - Math.exp(-t * 400));
      const t2 = Math.max(0, t - 0.032);
      const env2 = t > 0.032 ? Math.exp(-t2 * 24) * (1 - Math.exp(-t2 * 400)) : 0;
      const s = (Math.sin(p1) * env1 * 0.45 + Math.sin(p2) * env2 * 0.45);
      l[i] = s;
      r[i] = s;
    }
    return buf;
  }

  private synthFootstep(ctx: AudioContext, sr: number, surface: SurfaceType, seed: number): AudioBuffer {
    const dur = 0.11;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rand = makePrng(seed);
    let lp1 = 0;
    let lp2 = 0;
    let hp = 0;
    let prev = 0;
    let ring = 0;

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      // Natural two-part heel + toe strike
      const heel = Math.exp(-t * 130);
      const tToe = t - 0.022;
      const toe = tToe > 0 ? Math.exp(-tToe * 95) * 0.6 : 0;
      const env = heel + toe;

      if (surface === 'concrete') {
        lp1 += (n - lp1) * 0.22;
        lp2 += (n - lp2) * 0.05;
        d[i] = (lp1 * 0.65 + lp2 * 0.55) * env;
      } else if (surface === 'metal') {
        lp1 += (n - lp1) * 0.35;
        hp = 0.9 * (hp + lp1 - prev);
        prev = lp1;
        ring += (Math.PI * 2 * 720) / sr;
        d[i] = (hp * 0.7 + Math.sin(ring) * Math.exp(-t * 75) * 0.22) * env;
      } else if (surface === 'wood') {
        lp1 += (n - lp1) * 0.14;
        ring += (Math.PI * 2 * 185) / sr;
        d[i] = (lp1 * 0.75 + Math.sin(ring) * Math.exp(-t * 68) * 0.35) * env;
      } else if (surface === 'gravel') {
        const grain = Math.sin(t * 240) > 0.2 ? 1.0 : 0.35;
        lp1 += (n - lp1) * 0.42;
        hp = 0.85 * (hp + lp1 - prev);
        prev = lp1;
        d[i] = hp * env * grain * 0.85;
      } else {
        // grass
        lp1 += (n - lp1) * 0.38;
        hp = 0.82 * (hp + lp1 - prev);
        prev = lp1;
        d[i] = hp * Math.exp(-t * 42) * (1 - Math.exp(-t * 200)) * 0.55;
      }
    }
    return buf;
  }

  private synthJump(ctx: AudioContext, sr: number): AudioBuffer {
    const dur = 0.09;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rand = makePrng(601);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      lp += (n - lp) * (0.08 + t * 1.4);
      const env = Math.exp(-t * 42) * (1 - Math.exp(-t * 280));
      d[i] = lp * env * 0.65;
    }
    return buf;
  }

  private synthLand(ctx: AudioContext, sr: number): AudioBuffer {
    const dur = 0.12;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rand = makePrng(602);
    let lp = 0;
    let phase = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      lp += (n - lp) * 0.07;
      phase += (Math.PI * 2 * (78 * Math.exp(-t * 22))) / sr;
      const env = Math.exp(-t * 48);
      d[i] = Math.tanh((lp * 0.8 + Math.sin(phase) * 0.65) * env);
    }
    return buf;
  }

  private synthMeleeSwing(ctx: AudioContext, sr: number): AudioBuffer {
    const dur = 0.16;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rand = makePrng(701);
    let lp = 0;
    let hp = 0;
    let prev = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      const cut = 0.06 + 0.36 * Math.sin(Math.min(1, t / dur) * Math.PI);
      lp += (n - lp) * cut;
      hp = 0.9 * (hp + lp - prev);
      prev = lp;
      const env = Math.sin(Math.min(1, t / dur) * Math.PI) * Math.exp(-t * 10);
      d[i] = Math.tanh(hp * env * 1.9);
    }
    return buf;
  }

  private synthMeleeBonk(ctx: AudioContext, sr: number): AudioBuffer {
    const dur = 0.15;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(2, len, sr);
    const l = buf.getChannelData(0);
    const r = buf.getChannelData(1);
    const rand = makePrng(702);
    let lp = 0;
    let bodyPhase = 0;
    let hollowPhase = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      // Weighty hollow "BONK / THWACK" impact (low sub + hollow wood/polymer knock + slap crack)
      bodyPhase += (Math.PI * 2 * (130 * Math.exp(-t * 24) + 52)) / sr;
      hollowPhase += (Math.PI * 2 * (340 * Math.exp(-t * 18) + 210)) / sr;
      lp += (n - lp) * 0.25;
      const crack = n * Math.exp(-t * 320) * 0.65;
      const knock = (Math.sin(bodyPhase) * 0.7 + Math.sin(hollowPhase) * 0.42 + lp * 0.5) * Math.exp(-t * 42);
      const s = Math.tanh((crack + knock) * 1.15);
      l[i] = s;
      r[i] = s;
    }
    return buf;
  }

  private synthMeleeSlashHit(ctx: AudioContext, sr: number): AudioBuffer {
    const dur = 0.13;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(2, len, sr);
    const l = buf.getChannelData(0);
    const r = buf.getChannelData(1);
    const rand = makePrng(703);
    let lp = 0;
    let hp = 0;
    let prev = 0;
    let thudPhase = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const n = rand() * 2 - 1;
      lp += (n - lp) * 0.42;
      hp = 0.86 * (hp + lp - prev);
      prev = lp;
      thudPhase += (Math.PI * 2 * (115 * Math.exp(-t * 32) + 45)) / sr;
      const slice = hp * Math.exp(-t * 68) * 1.15;
      const impact = Math.sin(thudPhase) * Math.exp(-t * 58) * 0.55;
      const s = Math.tanh((slice + impact) * 1.05);
      l[i] = s;
      r[i] = s;
    }
    return buf;
  }
}

function makePrng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
