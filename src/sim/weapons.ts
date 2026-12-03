import { InputButton, PlayerInput, TICK_DT } from './input';
import { clamp, degToRad, len2 } from './math';
import { SeededRng } from './rng';
import { MovementTunables } from './tunables';

export type WeaponId = 'pistol' | 'rifle';

export interface RecoilPoint {
  /** Upward pitch offset in degrees */
  pitchDeg: number;
  /** Horizontal yaw offset in degrees (+ = right, - = left) */
  yawDeg: number;
}

export interface WeaponSpec {
  id: WeaponId;
  name: string;
  slot: 1 | 2;
  fireMode: 'semi' | 'auto';
  fireRate: number; // shots/s
  magSize: number;
  reserveMax: number;
  damageHead: number;
  damageBody: number;
  damageLegs: number;
  falloffStartM: number;
  falloffEndM: number;
  falloffMultiplier: number;
  reloadTacticalSec: number;
  reloadEmptySec: number;
  equipTimeSec: number;
  baseSpreadDeg: number;
  movingSpreadDeg: number; // added at runSpeed
  jumpSpreadDeg: number;   // added when airborne
  adsZoom: number;
  adsSpreadScale: number;  // e.g. 0.85 for -15%, 0.75 for -25%
  adsMoveSpeedScale: number; // e.g. 1.0 for pistol, 0.76 for rifle (-24%)
  firstShotRecoverSec: number;
  spamWindowSec: number;
  spamBloomDeg: number;
  maxSpamBloomDeg: number;
  recoilResetSec: number;
  cameraFollowRatio: number; // ~0.60 of pattern
  punchPitchDeg: number;
  punchYawJitterDeg: number;
  recoilJitterDeg: number;  // ±0.1° seeded jitter
  pattern: readonly RecoilPoint[];
}

/**
 * 30-shot AK/Vandal-style bullet recoil pattern (degrees).
 * Shots 1-3 climb nearly straight, 4-9 climb with slight right drift,
 * 10-30 snake left and right near the top.
 */
const RIFLE_PATTERN: readonly RecoilPoint[] = [
  { pitchDeg: 0.0, yawDeg: 0.0 },
  { pitchDeg: 0.55, yawDeg: 0.04 },
  { pitchDeg: 1.25, yawDeg: -0.05 },
  { pitchDeg: 2.05, yawDeg: 0.25 },
  { pitchDeg: 2.95, yawDeg: 0.58 },
  { pitchDeg: 3.85, yawDeg: 0.85 },
  { pitchDeg: 4.65, yawDeg: 1.08 },
  { pitchDeg: 5.3, yawDeg: 1.15 },
  { pitchDeg: 5.8, yawDeg: 0.95 },
  { pitchDeg: 6.1, yawDeg: 0.45 },
  { pitchDeg: 6.25, yawDeg: -0.25 },
  { pitchDeg: 6.3, yawDeg: -1.0 },
  { pitchDeg: 6.35, yawDeg: -1.65 },
  { pitchDeg: 6.3, yawDeg: -2.05 },
  { pitchDeg: 6.25, yawDeg: -2.15 },
  { pitchDeg: 6.2, yawDeg: -1.85 },
  { pitchDeg: 6.2, yawDeg: -1.25 },
  { pitchDeg: 6.25, yawDeg: -0.5 },
  { pitchDeg: 6.3, yawDeg: 0.35 },
  { pitchDeg: 6.35, yawDeg: 1.15 },
  { pitchDeg: 6.35, yawDeg: 1.8 },
  { pitchDeg: 6.3, yawDeg: 2.15 },
  { pitchDeg: 6.25, yawDeg: 2.05 },
  { pitchDeg: 6.2, yawDeg: 1.55 },
  { pitchDeg: 6.2, yawDeg: 0.85 },
  { pitchDeg: 6.25, yawDeg: 0.05 },
  { pitchDeg: 6.3, yawDeg: -0.75 },
  { pitchDeg: 6.3, yawDeg: -1.45 },
  { pitchDeg: 6.25, yawDeg: -1.85 },
  { pitchDeg: 6.2, yawDeg: -1.6 },
];

/** 6-shot Glock-style pistol recoil pattern (stronger punch, fast recovery). */
const PISTOL_PATTERN: readonly RecoilPoint[] = [
  { pitchDeg: 0.0, yawDeg: 0.0 },
  { pitchDeg: 0.9, yawDeg: 0.1 },
  { pitchDeg: 1.85, yawDeg: -0.15 },
  { pitchDeg: 2.7, yawDeg: 0.28 },
  { pitchDeg: 3.35, yawDeg: -0.25 },
  { pitchDeg: 3.8, yawDeg: 0.18 },
];

export const WEAPONS: Record<WeaponId, WeaponSpec> = {
  rifle: {
    id: 'rifle',
    name: 'AK-VANDAL',
    slot: 1,
    fireMode: 'auto',
    fireRate: 9.75, // 585 RPM
    magSize: 30,
    reserveMax: 90,
    damageHead: 160,
    damageBody: 40,
    damageLegs: 34,
    falloffStartM: 9999,
    falloffEndM: 9999,
    falloffMultiplier: 1.0,
    reloadTacticalSec: 1.75,
    reloadEmptySec: 2.1,
    equipTimeSec: 0.55,
    baseSpreadDeg: 0.25,
    movingSpreadDeg: 6.0,
    jumpSpreadDeg: 8.5,
    adsZoom: 1.25,
    adsSpreadScale: 0.75,
    adsMoveSpeedScale: 0.84, // snappier ADS strafing
    firstShotRecoverSec: 0.3,
    spamWindowSec: 0,
    spamBloomDeg: 0,
    maxSpamBloomDeg: 0,
    recoilResetSec: 0.36,
    cameraFollowRatio: 0.6,
    punchPitchDeg: 0.9,
    punchYawJitterDeg: 0.16,
    recoilJitterDeg: 0.1,
    pattern: RIFLE_PATTERN,
  },
  pistol: {
    id: 'pistol',
    name: 'GLOCK-17',
    slot: 2,
    fireMode: 'semi',
    fireRate: 6.75,
    magSize: 17,
    reserveMax: 51,
    damageHead: 78,
    damageBody: 26,
    damageLegs: 22,
    falloffStartM: 20,
    falloffEndM: 50,
    falloffMultiplier: 0.85,
    reloadTacticalSec: 1.15,
    reloadEmptySec: 1.4,
    equipTimeSec: 0.38,
    baseSpreadDeg: 0.4,
    movingSpreadDeg: 3.0,
    jumpSpreadDeg: 5.0,
    adsZoom: 1.15,
    adsSpreadScale: 0.85,
    adsMoveSpeedScale: 1.0,
    firstShotRecoverSec: 0.2,
    spamWindowSec: 0.28,
    spamBloomDeg: 0.6,
    maxSpamBloomDeg: 3.6,
    recoilResetSec: 0.22,
    cameraFollowRatio: 0.6,
    punchPitchDeg: 1.35,
    punchYawJitterDeg: 0.22,
    recoilJitterDeg: 0.1,
    pattern: PISTOL_PATTERN,
  },
};

export interface WeaponSlotState {
  ammoInMag: number;
  reserveAmmo: number;
}

export interface ShotEvent {
  weaponId: WeaponId;
  shotIndex: number; // 0-based within current spray/burst
  /** Final ray pitch & yaw offsets relative to player view (radians) */
  rayPitchOffsetRad: number;
  rayYawOffsetRad: number;
  /** Spread cone half-angle in degrees for HUD / telemetry */
  spreadDeg: number;
  /** Every 3rd rifle shot spawns a tracer */
  isTracer: boolean;
  /** Sustained spray triggers barrel smoke wisp */
  smokeWisp: boolean;
}

export type ReloadCue = 'mag_out' | 'mag_in' | 'rack';

export interface WeaponStepEvents {
  shot: ShotEvent | null;
  dryFire: boolean;
  equipped: WeaponId | null;
  reloadStarted: boolean;
  reloadEmpty: boolean;
  reloadCue: ReloadCue | null;
  reloadFinished: boolean;
  inspectStarted: boolean;
}

export interface WeaponState {
  active: WeaponId;
  slots: Record<WeaponId, WeaponSlotState>;

  fireCooldownSec: number;
  equipTimerSec: number;
  equipDurationSec: number;
  reloadTimerSec: number;
  reloadDurationSec: number;
  reloadWasEmpty: boolean;
  reloadCueStage: number; // 0..3 for audio sync

  adsFraction: number; // 0 = hipfire, 1 = full ADS
  inspectTimerSec: number;
  inspectDurationSec: number;

  prevFireHeld: boolean;
  timeSinceLastShotSec: number;
  shotsFiredInBurst: number;
  totalRifleShotsFired: number;

  // Recoil pattern progress (float index into spec.pattern)
  recoilProgress: number;
  // Pistol spam bloom (degrees)
  spamBloomDeg: number;

  // Camera recoil layer: pattern follow + critically damped punch spring
  camRecoilPitchDeg: number;
  camRecoilYawDeg: number;
  punchPitchDeg: number;
  punchPitchVel: number;
  punchYawDeg: number;
  punchYawVel: number;

  /** Current effective spread in degrees (for crosshair preview) */
  currentSpreadDeg: number;
}

export function createInitialWeaponState(initial: WeaponId = 'rifle'): WeaponState {
  return {
    active: initial,
    slots: {
      rifle: { ammoInMag: WEAPONS.rifle.magSize, reserveAmmo: WEAPONS.rifle.reserveMax },
      pistol: { ammoInMag: WEAPONS.pistol.magSize, reserveAmmo: WEAPONS.pistol.reserveMax },
    },
    fireCooldownSec: 0,
    equipTimerSec: 0,
    equipDurationSec: WEAPONS[initial].equipTimeSec,
    reloadTimerSec: 0,
    reloadDurationSec: 0,
    reloadWasEmpty: false,
    reloadCueStage: 0,
    adsFraction: 0,
    inspectTimerSec: 0,
    inspectDurationSec: 1.15,
    prevFireHeld: false,
    timeSinceLastShotSec: 10,
    shotsFiredInBurst: 0,
    totalRifleShotsFired: 0,
    recoilProgress: 0,
    spamBloomDeg: 0,
    camRecoilPitchDeg: 0,
    camRecoilYawDeg: 0,
    punchPitchDeg: 0,
    punchPitchVel: 0,
    punchYawDeg: 0,
    punchYawVel: 0,
    currentSpreadDeg: WEAPONS[initial].baseSpreadDeg,
  };
}

export function cloneWeaponState(w: WeaponState): WeaponState {
  return {
    ...w,
    slots: {
      rifle: { ...w.slots.rifle },
      pistol: { ...w.slots.pistol },
    },
  };
}

export function samplePattern(pattern: readonly RecoilPoint[], progress: number): RecoilPoint {
  if (progress <= 0) return pattern[0]!;
  const maxIdx = pattern.length - 1;
  if (progress >= maxIdx) return pattern[maxIdx]!;
  const lo = Math.floor(progress);
  const hi = Math.min(maxIdx, lo + 1);
  const t = progress - lo;
  const a = pattern[lo]!;
  const b = pattern[hi]!;
  return {
    pitchDeg: a.pitchDeg + (b.pitchDeg - a.pitchDeg) * t,
    yawDeg: a.yawDeg + (b.yawDeg - a.yawDeg) * t,
  };
}

export function computeWeaponSpreadDeg(
  spec: WeaponSpec,
  horizSpeed: number,
  grounded: boolean,
  adsFraction: number,
  spamBloomDeg: number,
  recoilProgress: number,
  tunables: MovementTunables,
): number {
  let spread = spec.baseSpreadDeg;

  // Movement inaccuracy with 0.1 m/s counter-strafe dead zone
  if (horizSpeed > tunables.accurateSpeedThreshold) {
    const moveRatio = clamp(
      (horizSpeed - tunables.accurateSpeedThreshold) /
        Math.max(0.1, tunables.runSpeed - tunables.accurateSpeedThreshold),
      0,
      1.2,
    );
    spread += spec.movingSpreadDeg * moveRatio;
  }

  // Airborne penalty
  if (!grounded) {
    spread += spec.jumpSpreadDeg;
  }

  // Spray/recoil bloom term (keeps first-shot accurate, blooms slightly during sustained spray)
  if (recoilProgress > 0.5) {
    const bloomFrac = clamp((recoilProgress - 0.5) / 8, 0, 1);
    spread += bloomFrac * (spec.id === 'rifle' ? 0.65 : 0.45);
  }

  // Pistol rapid-tap spam bloom
  spread += spamBloomDeg;

  // ADS spread reduction
  const adsScale = 1 + (spec.adsSpreadScale - 1) * clamp(adsFraction, 0, 1);
  return spread * adsScale;
}

export function computeDamageForDistance(
  spec: WeaponSpec,
  zone: 'head' | 'body' | 'legs',
  distanceM: number,
): number {
  const base =
    zone === 'head'
      ? spec.damageHead
      : zone === 'body'
        ? spec.damageBody
        : spec.damageLegs;

  if (spec.falloffMultiplier >= 0.999 || distanceM <= spec.falloffStartM) {
    return base;
  }
  const t = clamp(
    (distanceM - spec.falloffStartM) / Math.max(0.001, spec.falloffEndM - spec.falloffStartM),
    0,
    1,
  );
  // Apply full falloff at 20-50 m (smoothly ramped from 20 m -> 35 m, clamped to x0.85)
  const mult = 1 + (spec.falloffMultiplier - 1) * clamp(t * 2, 0, 1);
  return Math.round(base * mult);
}

export function getWeaponMoveSpeedScale(state: WeaponState): number {
  const spec = WEAPONS[state.active];
  return 1 + (spec.adsMoveSpeedScale - 1) * state.adsFraction;
}

export interface WeaponCommand {
  switchTo?: WeaponId | null;
  inspect?: boolean;
}

const ADS_DURATION_SEC = 0.1;

/**
 * Advances weapon state by one deterministic 64 Hz tick.
 */
export function stepWeapon(
  prev: WeaponState,
  input: PlayerInput,
  command: WeaponCommand,
  playerVx: number,
  playerVz: number,
  grounded: boolean,
  tunables: MovementTunables,
  rng: SeededRng,
): { state: WeaponState; events: WeaponStepEvents } {
  const s = cloneWeaponState(prev);
  const events: WeaponStepEvents = {
    shot: null,
    dryFire: false,
    equipped: null,
    reloadStarted: false,
    reloadEmpty: false,
    reloadCue: null,
    reloadFinished: false,
    inspectStarted: false,
  };

  // 1. Weapon switch
  if (command.switchTo && command.switchTo !== s.active) {
    s.active = command.switchTo;
    const newSpec = WEAPONS[s.active];
    s.equipTimerSec = newSpec.equipTimeSec;
    s.equipDurationSec = newSpec.equipTimeSec;
    s.reloadTimerSec = 0;
    s.reloadDurationSec = 0;
    s.reloadCueStage = 0;
    s.inspectTimerSec = 0;
    s.adsFraction = 0;
    s.recoilProgress = 0;
    s.spamBloomDeg = 0;
    s.shotsFiredInBurst = 0;
    s.fireCooldownSec = 0;
    events.equipped = s.active;
  }

  const spec = WEAPONS[s.active];
  const slot = s.slots[s.active];

  // 2. Timers
  s.fireCooldownSec = Math.max(0, s.fireCooldownSec - TICK_DT);
  s.timeSinceLastShotSec += TICK_DT;

  if (s.equipTimerSec > 0) {
    s.equipTimerSec = Math.max(0, s.equipTimerSec - TICK_DT);
  }

  if (s.inspectTimerSec > 0) {
    s.inspectTimerSec = Math.max(0, s.inspectTimerSec - TICK_DT);
  }

  // 3. Reload progression & mechanical sound cues
  const wantReload = (input.buttons & InputButton.RELOAD) !== 0;
  if (
    wantReload &&
    s.reloadTimerSec <= 0 &&
    s.equipTimerSec <= 0 &&
    slot.ammoInMag < spec.magSize &&
    slot.reserveAmmo > 0
  ) {
    const empty = slot.ammoInMag === 0;
    const dur = empty ? spec.reloadEmptySec : spec.reloadTacticalSec;
    s.reloadDurationSec = dur;
    s.reloadTimerSec = dur;
    s.reloadWasEmpty = empty;
    s.reloadCueStage = 0;
    s.inspectTimerSec = 0;
    events.reloadStarted = true;
    events.reloadEmpty = empty;
  }

  if (s.reloadTimerSec > 0) {
    s.reloadTimerSec = Math.max(0, s.reloadTimerSec - TICK_DT);
    const frac = 1 - s.reloadTimerSec / Math.max(0.01, s.reloadDurationSec);
    if (s.reloadCueStage === 0 && frac >= 0.2) {
      s.reloadCueStage = 1;
      events.reloadCue = 'mag_out';
    } else if (s.reloadCueStage === 1 && frac >= 0.62) {
      s.reloadCueStage = 2;
      events.reloadCue = 'mag_in';
    } else if (s.reloadWasEmpty && s.reloadCueStage === 2 && frac >= 0.84) {
      s.reloadCueStage = 3;
      events.reloadCue = 'rack';
    }

    if (s.reloadTimerSec <= 0) {
      const needed = spec.magSize - slot.ammoInMag;
      const take = Math.min(needed, slot.reserveAmmo);
      slot.ammoInMag += take;
      slot.reserveAmmo -= take;
      s.reloadCueStage = 0;
      events.reloadFinished = true;
    }
  }

  // 4. Inspect (F)
  if (command.inspect && s.equipTimerSec <= 0 && s.reloadTimerSec <= 0 && s.inspectTimerSec <= 0) {
    s.inspectTimerSec = s.inspectDurationSec;
    events.inspectStarted = true;
  }

  // 5. ADS transition (blocked during equip/reload)
  const wantAds =
    (input.buttons & InputButton.ADS) !== 0 && s.equipTimerSec <= 0 && s.reloadTimerSec <= 0;
  const adsStep = TICK_DT / ADS_DURATION_SEC;
  if (wantAds) {
    s.adsFraction = Math.min(1, s.adsFraction + adsStep);
    s.inspectTimerSec = 0;
  } else {
    s.adsFraction = Math.max(0, s.adsFraction - adsStep);
  }

  // 6. Recoil & bloom recovery when not actively shooting
  const fireHeld = (input.buttons & InputButton.FIRE) !== 0;
  const firePressed = fireHeld && !s.prevFireHeld;
  const intervalSec = 1 / spec.fireRate;

  if (s.timeSinceLastShotSec > intervalSec * 1.15) {
    // Pattern resets faster than climb over recoilResetSec
    const decayRate = spec.pattern.length / Math.max(0.05, spec.recoilResetSec);
    s.recoilProgress = Math.max(0, s.recoilProgress - decayRate * TICK_DT);
    if (s.recoilProgress <= 0.01) {
      s.recoilProgress = 0;
      s.shotsFiredInBurst = 0;
    }
  }

  if (s.timeSinceLastShotSec > spec.firstShotRecoverSec) {
    s.spamBloomDeg = 0;
    s.shotsFiredInBurst = 0;
  } else if (s.spamBloomDeg > 0 && s.timeSinceLastShotSec > spec.spamWindowSec * 0.5) {
    s.spamBloomDeg = Math.max(0, s.spamBloomDeg - (spec.maxSpamBloomDeg / 0.25) * TICK_DT);
  }

  // 7. Firing logic (tick-exact fire rate)
  const canFireNow = s.equipTimerSec <= 0 && s.reloadTimerSec <= 0 && s.fireCooldownSec <= 1e-6;
  const triggerFire = spec.fireMode === 'auto' ? fireHeld : firePressed;
  const hSpeed = len2(playerVx, playerVz);

  if (canFireNow && triggerFire) {
    if (slot.ammoInMag > 0) {
      s.inspectTimerSec = 0;

      // Pistol spam bloom if tapped within 0.3 s of previous shot
      if (spec.spamWindowSec > 0 && s.timeSinceLastShotSec < spec.spamWindowSec) {
        s.spamBloomDeg = Math.min(spec.maxSpamBloomDeg, s.spamBloomDeg + spec.spamBloomDeg);
      }

      const spreadDeg = computeWeaponSpreadDeg(
        spec,
        hSpeed,
        grounded,
        s.adsFraction,
        s.spamBloomDeg,
        s.recoilProgress,
        tunables,
      );

      const shotIdx = Math.min(spec.pattern.length - 1, Math.floor(s.recoilProgress));
      const pat = samplePattern(spec.pattern, s.recoilProgress);

      // Seeded ±0.1° recoil jitter
      const jitterPitch = (rng.next() * 2 - 1) * spec.recoilJitterDeg;
      const jitterYaw = (rng.next() * 2 - 1) * spec.recoilJitterDeg;

      // Uniform disk spread inside cone of radius spreadDeg
      const angle = rng.next() * Math.PI * 2;
      const mag = Math.sqrt(rng.next()) * spreadDeg;
      const spreadPitch = Math.sin(angle) * mag;
      const spreadYaw = Math.cos(angle) * mag;

      // Note: positive yaw in our camera turns LEFT, so +pattern.yawDeg (right drift) subtracts yaw
      const totalPitchDeg = pat.pitchDeg + jitterPitch + spreadPitch;
      const totalYawDeg = -(pat.yawDeg + jitterYaw + spreadYaw);

      slot.ammoInMag -= 1;
      s.fireCooldownSec += intervalSec;
      s.timeSinceLastShotSec = 0;
      s.shotsFiredInBurst += 1;
      s.recoilProgress = Math.min(spec.pattern.length - 1, s.recoilProgress + 1);

      // Camera view-punch impulse (critically damped recovery in ~150 ms)
      s.punchPitchVel += spec.punchPitchDeg * 28;
      s.punchYawVel += (rng.next() * 2 - 1) * spec.punchYawJitterDeg * 28;

      let isTracer = false;
      if (spec.id === 'rifle') {
        s.totalRifleShotsFired += 1;
        isTracer = s.totalRifleShotsFired % 3 === 0;
      }

      events.shot = {
        weaponId: spec.id,
        shotIndex: shotIdx,
        rayPitchOffsetRad: degToRad(totalPitchDeg),
        rayYawOffsetRad: degToRad(totalYawDeg),
        spreadDeg,
        isTracer,
        smokeWisp: spec.id === 'rifle' && s.shotsFiredInBurst >= 6,
      };
    } else if (firePressed) {
      events.dryFire = true;
      s.fireCooldownSec = 0.2;
      // Auto-reload when clicking empty with reserve ammo
      if (slot.reserveAmmo > 0) {
        const dur = spec.reloadEmptySec;
        s.reloadDurationSec = dur;
        s.reloadTimerSec = dur;
        s.reloadWasEmpty = true;
        s.reloadCueStage = 0;
        events.reloadStarted = true;
        events.reloadEmpty = true;
      }
    }
  }

  // 8. Camera recoil follow (~60% of pattern) + critically damped punch spring (~150 ms)
  const patNow = samplePattern(spec.pattern, s.recoilProgress);
  const targetCamPitch = patNow.pitchDeg * spec.cameraFollowRatio;
  const targetCamYaw = -patNow.yawDeg * spec.cameraFollowRatio;
  const followAlpha = 1 - Math.exp(-TICK_DT * 28);
  s.camRecoilPitchDeg += (targetCamPitch - s.camRecoilPitchDeg) * followAlpha;
  s.camRecoilYawDeg += (targetCamYaw - s.camRecoilYawDeg) * followAlpha;

  // Critically damped spring: omega = 26 rad/s settles cleanly in ~150 ms with zero float
  const omega = 26;
  const springStep = (pos: number, vel: number): [number, number] => {
    const accel = -omega * omega * pos - 2 * omega * vel;
    const nextVel = vel + accel * TICK_DT;
    const nextPos = pos + nextVel * TICK_DT;
    if (Math.abs(nextPos) < 1e-4 && Math.abs(nextVel) < 1e-3) return [0, 0];
    return [nextPos, nextVel];
  };

  [s.punchPitchDeg, s.punchPitchVel] = springStep(s.punchPitchDeg, s.punchPitchVel);
  [s.punchYawDeg, s.punchYawVel] = springStep(s.punchYawDeg, s.punchYawVel);

  s.currentSpreadDeg = computeWeaponSpreadDeg(
    spec,
    hSpeed,
    grounded,
    s.adsFraction,
    s.spamBloomDeg,
    s.recoilProgress,
    tunables,
  );
  s.prevFireHeld = fireHeld;

  return { state: s, events };
}

/** Total camera pitch/yaw offset (radians) from weapon recoil + punch spring. */
export function getCameraRecoilOffsetRad(w: WeaponState): { pitchRad: number; yawRad: number } {
  return {
    pitchRad: degToRad(w.camRecoilPitchDeg + w.punchPitchDeg),
    yawRad: degToRad(w.camRecoilYawDeg + w.punchYawDeg),
  };
}

/** Reload refill helper for the firing range (infinite ammo refresh when low). */
export function refillReserveAmmo(w: WeaponState): void {
  w.slots.rifle.reserveAmmo = WEAPONS.rifle.reserveMax;
  w.slots.pistol.reserveAmmo = WEAPONS.pistol.reserveMax;
}
