import { describe, expect, it } from 'vitest';
import {
  InputButton,
  SeededRng,
  TICK_RATE,
  WEAPONS,
  computeDamageForDistance,
  computeWeaponSpreadDeg,
  createDefaultTunables,
  createInitialWeaponState,
  createNeutralInput,
  createRangeDummies,
  createTestBoxMap,
  resolveHitscanShot,
  stepWeapon,
} from './index';

describe('sim/ weapons, recoil, spread, and hitboxes', () => {
  it('enforces exact rifle 585 RPM (9.75 shots/s) full-auto and pistol semi-auto', () => {
    const tunables = createDefaultTunables();
    const rng = new SeededRng(123);
    let w = createInitialWeaponState('rifle');

    // Hold fire for 2 seconds (128 ticks) -> expect ~19-20 shots (9.75 * 2 = 19.5)
    let rifleShots = 0;
    let tracerCount = 0;
    for (let t = 1; t <= TICK_RATE * 2; t++) {
      const res = stepWeapon(
        w,
        { ...createNeutralInput(t), buttons: InputButton.FIRE },
        {},
        0,
        0,
        true,
        tunables,
        rng,
      );
      w = res.state;
      if (res.events.shot) {
        rifleShots++;
        if (res.events.shot.isTracer) tracerCount++;
      }
    }
    expect(rifleShots).toBeGreaterThanOrEqual(19);
    expect(rifleShots).toBeLessThanOrEqual(20);
    expect(tracerCount).toBe(Math.floor(rifleShots / 3));

    // Pistol is strictly semi-auto: holding fire fires exactly 1 shot
    let p = createInitialWeaponState('pistol');
    let pistolShots = 0;
    for (let t = 1; t <= 40; t++) {
      const res = stepWeapon(
        p,
        { ...createNeutralInput(t), buttons: InputButton.FIRE },
        {},
        0,
        0,
        true,
        tunables,
        rng,
      );
      p = res.state;
      if (res.events.shot) pistolShots++;
    }
    expect(pistolShots).toBe(1);
  });

  it('calculates exact spread for standing, counter-strafe dead zone, running, jumping, ADS, and pistol spam', () => {
    const tunables = createDefaultTunables();

    // Standing & inside 0.1 m/s dead zone -> exact base spread
    expect(computeWeaponSpreadDeg(WEAPONS.rifle, 0, true, 0, 0, 0, tunables)).toBeCloseTo(0.25, 4);
    expect(computeWeaponSpreadDeg(WEAPONS.rifle, 0.08, true, 0, 0, 0, tunables)).toBeCloseTo(0.25, 4);
    expect(computeWeaponSpreadDeg(WEAPONS.pistol, 0, true, 0, 0, 0, tunables)).toBeCloseTo(0.4, 4);

    // Moving at runSpeed adds 6.0 deg (rifle) / 3.0 deg (pistol)
    expect(computeWeaponSpreadDeg(WEAPONS.rifle, tunables.runSpeed, true, 0, 0, 0, tunables)).toBeCloseTo(6.25, 2);
    expect(computeWeaponSpreadDeg(WEAPONS.pistol, tunables.runSpeed, true, 0, 0, 0, tunables)).toBeCloseTo(3.4, 2);

    // ADS reduces spread by 25% (rifle) / 15% (pistol)
    expect(computeWeaponSpreadDeg(WEAPONS.rifle, 0, true, 1, 0, 0, tunables)).toBeCloseTo(0.25 * 0.75, 4);
    expect(computeWeaponSpreadDeg(WEAPONS.pistol, 0, true, 1, 0, 0, tunables)).toBeCloseTo(0.4 * 0.85, 4);

    // Pistol rapid tapping inside spam window adds 0.6 deg spam bloom per shot
    const rng = new SeededRng(9);
    let p = createInitialWeaponState('pistol');
    const fireTap = (tick: number): void => {
      p = stepWeapon(p, { ...createNeutralInput(tick), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng).state;
      p = stepWeapon(p, { ...createNeutralInput(tick + 1), buttons: 0 }, {}, 0, 0, true, tunables, rng).state;
    };
    fireTap(1);
    for (let t = 3; t <= 10; t++) {
      p = stepWeapon(p, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }
    fireTap(11);
    expect(p.spamBloomDeg).toBeCloseTo(0.6, 2);
  });

  it('applies exact head/body/legs damage and pistol 20-50m falloff vs rifle no falloff', () => {
    expect(computeDamageForDistance(WEAPONS.rifle, 'head', 10)).toBe(160);
    expect(computeDamageForDistance(WEAPONS.rifle, 'head', 45)).toBe(160);
    expect(computeDamageForDistance(WEAPONS.rifle, 'body', 15)).toBe(40);
    expect(computeDamageForDistance(WEAPONS.rifle, 'legs', 15)).toBe(34);

    expect(computeDamageForDistance(WEAPONS.pistol, 'head', 10)).toBe(78);
    expect(computeDamageForDistance(WEAPONS.pistol, 'body', 10)).toBe(26);
    expect(computeDamageForDistance(WEAPONS.pistol, 'legs', 10)).toBe(22);
    expect(computeDamageForDistance(WEAPONS.pistol, 'head', 45)).toBe(Math.round(78 * 0.85));
  });

  it('resolves hitboxes (1-tap AK headshot, 2-tap Glock headshot, cover occlusion)', () => {
    const world = createTestBoxMap();
    const dummies = createRangeDummies();
    const d10 = dummies[0]!; // at (-1.8, 0, -16.0)

    // Aim dead-center at head (y = 1.59) from z = -6
    const rifleHead = resolveHitscanShot(d10.x, 1.59, -6, 0, 0, -1, 'rifle', world, dummies);
    expect(rifleHead.hitKind).toBe('dummy');
    expect(rifleHead.hitZone).toBe('head');
    expect(rifleHead.damage).toBe(160);
    expect(rifleHead.killed).toBe(true);
    expect(d10.alive).toBe(false);

    // Pistol 2-tap headshot on 20m dummy (id 4 at x=2.0, z=-26.0, distance from z=-10 = 16m <= 20m)
    const d20 = dummies[3]!;
    const tap1 = resolveHitscanShot(d20.x, 1.59, -10, 0, 0, -1, 'pistol', world, dummies);
    expect(tap1.hitZone).toBe('head');
    expect(tap1.damage).toBe(78);
    expect(tap1.killed).toBe(false);
    expect(d20.hp).toBe(22);

    const tap2 = resolveHitscanShot(d20.x, 1.59, -10, 0, 0, -1, 'pistol', world, dummies);
    expect(tap2.killed).toBe(true);
    expect(d20.alive).toBe(false);

    // Head-glitch dummy (id 3 at x=5.2, z=-20.6) behind 1.32m crate at z=-19.2:
    const dCover = dummies[2]!;
    const blockedBody = resolveHitscanShot(dCover.x, 1.0, -10, 0, 0, -1, 'rifle', world, dummies);
    expect(blockedBody.hitKind).toBe('world');
    expect(blockedBody.surface).toBe('wood');

    const clearHead = resolveHitscanShot(dCover.x, 1.59, -10, 0, 0, -1, 'rifle', world, dummies);
    expect(clearHead.hitKind).toBe('dummy');
    expect(clearHead.hitZone).toBe('head');
    expect(clearHead.killed).toBe(true);
  });

  it('handles tactical vs empty reload timing and weapon switching equip time', () => {
    const tunables = createDefaultTunables();
    const rng = new SeededRng(5);
    let w = createInitialWeaponState('pistol');

    // Fire 1 shot -> 16/17 -> tactical reload
    w = stepWeapon(w, { ...createNeutralInput(1), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng).state;
    expect(w.slots.pistol.ammoInMag).toBe(16);

    const startRel = stepWeapon(w, { ...createNeutralInput(2), buttons: InputButton.RELOAD }, {}, 0, 0, true, tunables, rng);
    w = startRel.state;
    expect(startRel.events.reloadStarted).toBe(true);
    expect(startRel.events.reloadEmpty).toBe(false);
    expect(w.reloadDurationSec).toBeCloseTo(WEAPONS.pistol.reloadTacticalSec, 3);

    // Advance past reload duration -> reload finishes
    const ticksNeeded = Math.ceil(WEAPONS.pistol.reloadTacticalSec * TICK_RATE) + 4;
    for (let t = 3; t <= 3 + ticksNeeded; t++) {
      w = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }
    expect(w.slots.pistol.ammoInMag).toBe(17);
    expect(w.slots.pistol.reserveAmmo).toBe(50);

    // Switch to rifle -> matches WEAPONS.rifle.equipTimeSec
    const sw = stepWeapon(w, createNeutralInput(150), { switchTo: 'rifle' }, 0, 0, true, tunables, rng);
    expect(sw.state.active).toBe('rifle');
    expect(sw.state.equipDurationSec).toBe(WEAPONS.rifle.equipTimeSec);
  });
});
