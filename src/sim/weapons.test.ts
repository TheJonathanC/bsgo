import { describe, expect, it } from 'vitest';
import {
  InputButton,
  MELEE_BACKSTAB_DAMAGE,
  MELEE_CHARGE_MAX_SEC,
  MELEE_SLASH_DAMAGE,
  MELEE_STAB_MAX_DAMAGE,
  MELEE_STAB_MIN_DAMAGE,
  SeededRng,
  TICK_DT,
  TICK_RATE,
  WEAPONS,
  applyMeleeLunge,
  computeDamageForDistance,
  computeFlashBlindSec,
  computeFragSplashDamage,
  computeWeaponSpreadDeg,
  createDefaultTunables,
  createInitialPlayerState,
  createInitialWeaponState,
  createNeutralInput,
  createRangeDummies,
  createTacticalArenaMap,
  createTacticalMapDummies,
  createTestBoxMap,
  createThrownGrenade,
  findMeleeLungeTarget,
  getActiveAdsZoom,
  getGrenadeFuseSec,
  getLogicalSelectedWeapon,
  getWeaponMoveSpeedScale,
  isSniperScopeActive,
  markMeleeHitResolved,
  predictGrenadeTrajectory,
  raycastArmoryPanels,
  resolveHitscanShot,
  resolveMeleeAttack,
  stepGrenades,
  stepWeapon,
} from './index';

describe('sim/ weapons, recoil, spread, and hitboxes', () => {
  it('enforces exact AK-47 585 RPM (9.75 shots/s) full-auto and Glock 17 semi-auto', () => {
    const tunables = createDefaultTunables();
    const rng = new SeededRng(123);
    let w = createInitialWeaponState('ak47');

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

    // Glock 17 is strictly semi-auto: holding fire fires exactly 1 shot
    let p = createInitialWeaponState('glock17');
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
    expect(computeWeaponSpreadDeg(WEAPONS.ak47, 0, true, 0, 0, 0, tunables)).toBeCloseTo(0.25, 4);
    expect(computeWeaponSpreadDeg(WEAPONS.ak47, 0.08, true, 0, 0, 0, tunables)).toBeCloseTo(0.25, 4);
    expect(computeWeaponSpreadDeg(WEAPONS.glock17, 0, true, 0, 0, 0, tunables)).toBeCloseTo(0.4, 4);

    // Moving at runSpeed adds 6.0 deg (AK-47) / 3.0 deg (Glock 17)
    expect(computeWeaponSpreadDeg(WEAPONS.ak47, tunables.runSpeed, true, 0, 0, 0, tunables)).toBeCloseTo(6.25, 2);
    expect(computeWeaponSpreadDeg(WEAPONS.glock17, tunables.runSpeed, true, 0, 0, 0, tunables)).toBeCloseTo(3.4, 2);

    // ADS reduces spread by 25% (AK-47) / 15% (Glock 17)
    expect(computeWeaponSpreadDeg(WEAPONS.ak47, 0, true, 1, 0, 0, tunables)).toBeCloseTo(0.25 * 0.75, 4);
    expect(computeWeaponSpreadDeg(WEAPONS.glock17, 0, true, 1, 0, 0, tunables)).toBeCloseTo(0.4 * 0.85, 4);

    // Glock 17 rapid tapping inside spam window adds 0.6 deg spam bloom per shot
    const rng = new SeededRng(9);
    let p = createInitialWeaponState('glock17');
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

  it('applies exact head/body/legs damage and pistol 20-50m falloff vs AK-47 no falloff', () => {
    expect(computeDamageForDistance(WEAPONS.ak47, 'head', 10)).toBe(160);
    expect(computeDamageForDistance(WEAPONS.ak47, 'head', 45)).toBe(160);
    expect(computeDamageForDistance(WEAPONS.ak47, 'body', 15)).toBe(40);
    expect(computeDamageForDistance(WEAPONS.ak47, 'legs', 15)).toBe(34);

    expect(computeDamageForDistance(WEAPONS.glock17, 'head', 10)).toBe(78);
    expect(computeDamageForDistance(WEAPONS.glock17, 'body', 10)).toBe(26);
    expect(computeDamageForDistance(WEAPONS.glock17, 'legs', 10)).toBe(22);
    expect(computeDamageForDistance(WEAPONS.glock17, 'head', 45)).toBe(Math.round(78 * 0.85));
  });

  it('resolves hitboxes (1-tap AK headshot, 2-tap Glock headshot, cover occlusion)', () => {
    const world = createTestBoxMap();
    const dummies = createRangeDummies();
    const d10 = dummies[0]!; // at (-1.8, 0, -16.0)

    // Aim dead-center at head (y = 1.59) from z = -6
    const rifleHead = resolveHitscanShot(d10.x, 1.59, -6, 0, 0, -1, 'ak47', world, dummies);
    expect(rifleHead.hitKind).toBe('dummy');
    expect(rifleHead.hitZone).toBe('head');
    expect(rifleHead.damage).toBe(160);
    expect(rifleHead.killed).toBe(true);
    expect(d10.alive).toBe(false);

    // Glock 17 2-tap headshot on 20m dummy (id 4 at x=2.0, z=-26.0, distance from z=-10 = 16m <= 20m)
    const d20 = dummies[3]!;
    const tap1 = resolveHitscanShot(d20.x, 1.59, -10, 0, 0, -1, 'glock17', world, dummies);
    expect(tap1.hitZone).toBe('head');
    expect(tap1.damage).toBe(78);
    expect(tap1.killed).toBe(false);
    expect(d20.hp).toBe(22);

    const tap2 = resolveHitscanShot(d20.x, 1.59, -10, 0, 0, -1, 'glock17', world, dummies);
    expect(tap2.killed).toBe(true);
    expect(d20.alive).toBe(false);

    // Head-glitch dummy (id 3 at x=5.2, z=-20.6) behind 1.32m crate at z=-19.2:
    const dCover = dummies[2]!;
    const blockedBody = resolveHitscanShot(dCover.x, 1.0, -10, 0, 0, -1, 'ak47', world, dummies);
    expect(blockedBody.hitKind).toBe('world');
    expect(blockedBody.surface).toBe('wood');

    const clearHead = resolveHitscanShot(dCover.x, 1.59, -10, 0, 0, -1, 'ak47', world, dummies);
    expect(clearHead.hitKind).toBe('dummy');
    expect(clearHead.hitZone).toBe('head');
    expect(clearHead.killed).toBe(true);
  });

  it('handles tactical vs empty reload timing and weapon switching equip time', () => {
    const tunables = createDefaultTunables();
    const rng = new SeededRng(5);
    let w = createInitialWeaponState('glock17');

    // Fire 1 shot -> 16/17 -> tactical reload
    w = stepWeapon(w, { ...createNeutralInput(1), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng).state;
    expect(w.slots.glock17.ammoInMag).toBe(16);

    const startRel = stepWeapon(w, { ...createNeutralInput(2), buttons: InputButton.RELOAD }, {}, 0, 0, true, tunables, rng);
    w = startRel.state;
    expect(startRel.events.reloadStarted).toBe(true);
    expect(startRel.events.reloadEmpty).toBe(false);
    expect(w.reloadDurationSec).toBeCloseTo(WEAPONS.glock17.reloadTacticalSec, 3);

    // Advance past reload duration -> reload finishes
    const ticksNeeded = Math.ceil(WEAPONS.glock17.reloadTacticalSec * TICK_RATE) + 4;
    for (let t = 3; t <= 3 + ticksNeeded; t++) {
      w = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }
    expect(w.slots.glock17.ammoInMag).toBe(17);
    expect(w.slots.glock17.reserveAmmo).toBe(50);

    // Switch to AK-47 -> matches WEAPONS.ak47.equipTimeSec
    const sw = stepWeapon(w, createNeutralInput(150), { switchTo: 'ak47' }, 0, 0, true, tunables, rng);
    expect(sw.state.active).toBe('ak47');
    expect(sw.state.equipDurationSec).toBe(WEAPONS.ak47.equipTimeSec);
  });

  it('triggers Quick Melee knife draw-slash-return (F), respects windup/active window, deals flat 50 dmg, and respects walls', () => {
    const tunables = createDefaultTunables();
    const rng = new SeededRng(17);
    const world = createTacticalArenaMap();
    const dummies = createTacticalMapDummies();
    const meleeDummy = dummies.find((d) => d.label === 'MELEE DUMMY')!;
    expect(meleeDummy).toBeDefined();

    // Start an AK-47 reload, then press Quick Melee -> cancels reload, temporarily draws knife, starts windup
    let w = createInitialWeaponState('ak47');
    w = stepWeapon(w, { ...createNeutralInput(1), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng).state;
    w = stepWeapon(w, { ...createNeutralInput(2), buttons: InputButton.RELOAD }, {}, 0, 0, true, tunables, rng).state;
    expect(w.reloadTimerSec).toBeGreaterThan(0);

    const startStep = stepWeapon(
      w,
      { ...createNeutralInput(3), buttons: InputButton.MELEE },
      {},
      0,
      0,
      true,
      tunables,
      rng,
    );
    w = startStep.state;
    expect(w.reloadTimerSec).toBe(0);
    expect(w.active).toBe('knife');
    expect(w.meleeReturnWeapon).toBe('ak47');
    expect(getLogicalSelectedWeapon(w)).toBe('ak47');
    expect(w.meleeKind).toBe('quick_slash');
    expect(startStep.events.meleeStarted?.kind).toBe('quick_slash');
    // Real swing windup: NO active hit event on frame 0!
    expect(startStep.events.melee).toBeNull();

    // Advance until active hit-frame window opens (~0.09 s = ~6 ticks)
    let activeEvent = null;
    for (let t = 4; t <= 14; t++) {
      const step = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng);
      w = step.state;
      if (step.events.melee) {
        activeEvent = step.events.melee;
        break;
      }
    }
    expect(activeEvent).not.toBeNull();
    expect(activeEvent!.kind).toBe('quick_slash');
    expect(activeEvent!.damage).toBe(MELEE_SLASH_DAMAGE);

    // Body slash -> flat 50 damage
    const bodyHit = resolveMeleeAttack(
      meleeDummy.x,
      1.15,
      meleeDummy.z + 1.4,
      0,
      0,
      -1,
      activeEvent!,
      world,
      dummies,
    );
    expect(bodyHit.hitKind).toBe('dummy');
    expect(bodyHit.damage).toBe(50);
    expect(meleeDummy.hp).toBe(50);

    // Head slash -> ALSO flat 50 damage (zone-independent) -> finishes 2-hit kill!
    const headHit = resolveMeleeAttack(
      meleeDummy.x,
      1.59,
      meleeDummy.z + 1.4,
      0,
      0,
      -1,
      activeEvent!,
      world,
      dummies,
    );
    expect(headHit.hitKind).toBe('dummy');
    expect(headHit.damage).toBe(50);
    expect(headHit.killed).toBe(true);

    // Mark resolved so subsequent ticks in the active window do not emit duplicate hits
    markMeleeHitResolved(w);
    const nextStep = stepWeapon(w, createNeutralInput(20), {}, 0, 0, true, tunables, rng);
    expect(nextStep.events.melee).toBeNull();

    // Wall occlusion check: dummy behind solid Red Spawn screen wall cannot be slashed
    const occludedDummy = { ...meleeDummy, id: 999, x: -9, y: 0, z: 35.8, hp: 100, alive: true };
    const wallBlocked = resolveMeleeAttack(
      -9,
      1.2,
      38.0,
      0,
      0,
      -1,
      activeEvent!,
      world,
      [occludedDummy],
    );
    expect(wallBlocked.hitKind).toBe('world');
    expect(occludedDummy.hp).toBe(100);

    // Advance past quick-melee duration -> automatically returns to AK-47!
    for (let t = 21; t <= 55; t++) {
      w = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }
    expect(w.active).toBe('ak47');
    expect(w.meleeReturnWeapon).toBeNull();
  });

  it('supports Combat Knife (+18% speed), wide cleave arc, chargeable RMB stab (65->90), 150-dmg backstab, and lunge assist', () => {
    const tunables = createDefaultTunables();
    const rng = new SeededRng(33);
    const world = createTacticalArenaMap();
    const dummies = createTacticalMapDummies();
    const target = dummies.find((d) => d.label === 'MELEE DUMMY')!;

    let w = createInitialWeaponState('knife');
    expect(w.active).toBe('knife');
    expect(getWeaponMoveSpeedScale(w)).toBeCloseTo(1.18, 3);

    // 1. LMB Slash combo + wide swept cleave arc (hits target offset ~20° horizontally!)
    const s1 = stepWeapon(w, { ...createNeutralInput(1), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng);
    expect(s1.events.meleeStarted?.kind).toBe('slash');
    const firstCombo = s1.state.meleeComboFlip;
    w = s1.state;
    let slashEvt = null;
    for (let t = 2; t <= 12; t++) {
      const r = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng);
      w = r.state;
      if (r.events.melee) {
        slashEvt = r.events.melee;
        break;
      }
    }
    expect(slashEvt).not.toBeNull();
    // Aim rotated 20° right of target at 1.6 m -> wide ±28° cleave arc still connects!
    const offAngle = (20 * Math.PI) / 180;
    const cleaveRes = resolveMeleeAttack(
      target.x,
      1.15,
      target.z + 1.6,
      Math.sin(offAngle),
      0,
      -Math.cos(offAngle),
      slashEvt!,
      world,
      dummies,
    );
    expect(cleaveRes.hitKind).toBe('dummy');
    expect(cleaveRes.damage).toBe(50);

    // Wait out slash cooldown, then slash again -> combo alternates
    for (let t = 13; t <= 45; t++) {
      w = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }
    const s2 = stepWeapon(w, { ...createNeutralInput(46), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng);
    expect(s2.state.meleeComboFlip).toBe(!firstCombo);
    w = s2.state;
    for (let t = 47; t <= 80; t++) {
      w = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }

    // 2. Uncharged RMB tap -> 65 flat damage
    w = stepWeapon(w, { ...createNeutralInput(81), buttons: InputButton.ADS }, {}, 0, 0, true, tunables, rng).state;
    const tapRel = stepWeapon(w, createNeutralInput(82), {}, 0, 0, true, tunables, rng);
    expect(tapRel.events.meleeStarted?.kind).toBe('stab');
    w = tapRel.state;
    let unchargedStab = null;
    for (let t = 83; t <= 96; t++) {
      const r = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng);
      w = r.state;
      if (r.events.melee) {
        unchargedStab = r.events.melee;
        break;
      }
    }
    expect(unchargedStab?.damage).toBe(MELEE_STAB_MIN_DAMAGE);
    for (let t = 97; t <= 145; t++) {
      w = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }

    // 3. Full-charged RMB hold (0.55 s) -> meleeChargeReady fires, release deals 90 front / 150 backstab!
    let sawChargeReady = false;
    const chargeTicks = Math.ceil(MELEE_CHARGE_MAX_SEC * TICK_RATE) + 2;
    for (let t = 146; t < 146 + chargeTicks; t++) {
      const r = stepWeapon(w, { ...createNeutralInput(t), buttons: InputButton.ADS }, {}, 0, 0, true, tunables, rng);
      w = r.state;
      if (r.events.meleeChargeReady) sawChargeReady = true;
    }
    expect(sawChargeReady).toBe(true);
    expect(w.meleeChargeFrac).toBeCloseTo(1, 3);

    const chargedRel = stepWeapon(w, createNeutralInput(200), {}, 0, 0, true, tunables, rng);
    expect(chargedRel.events.meleeStarted?.kind).toBe('stab');
    expect(chargedRel.events.meleeStarted?.chargeFrac).toBeCloseTo(1, 3);
    w = chargedRel.state;
    let chargedStab = null;
    for (let t = 201; t <= 216; t++) {
      const r = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng);
      w = r.state;
      if (r.events.melee) {
        chargedStab = r.events.melee;
        break;
      }
    }
    expect(chargedStab?.damage).toBe(MELEE_STAB_MAX_DAMAGE);
    expect(chargedStab?.reachM).toBeCloseTo(3.05, 2);

    // Front stab (dummy facing +Z = yaw PI, attacker aiming -Z) -> 90 flat damage, NOT backstab
    target.hp = 100;
    target.alive = true;
    target.yaw = Math.PI;
    const frontRes = resolveMeleeAttack(target.x, 1.59, target.z + 1.8, 0, 0, -1, chargedStab!, world, dummies);
    expect(frontRes.hitKind).toBe('dummy');
    expect(frontRes.backstab).toBe(false);
    expect(frontRes.damage).toBe(90);
    expect(frontRes.killed).toBe(false);

    // Backstab (dummy facing -Z = yaw 0, attacker aiming -Z into dummy's back) -> 150 dmg 1-shot kill!
    target.hp = 100;
    target.alive = true;
    target.yaw = 0;
    const backRes = resolveMeleeAttack(target.x, 1.15, target.z + 1.8, 0, 0, -1, chargedStab!, world, dummies);
    expect(backRes.hitKind).toBe('dummy');
    expect(backRes.backstab).toBe(true);
    expect(backRes.damage).toBe(MELEE_BACKSTAB_DAMAGE);
    expect(backRes.killed).toBe(true);

    // 4. Melee lunge target assist finds enemy within range & applies forward velocity boost
    target.hp = 100;
    target.alive = true;
    const lunge = findMeleeLungeTarget(target.x, 1.5, target.z + 2.8, 0, 0, -1, 3.5, world, dummies);
    expect(lunge).not.toBeNull();
    const ps = createInitialPlayerState(world);
    const lunged = applyMeleeLunge(ps, lunge!.dirX, lunge!.dirZ, 9.5);
    expect(Math.hypot(lunged.vx, lunged.vz)).toBeGreaterThanOrEqual(9.4);
  });

  it('supports AWM 2-stage telescopic scope, bolt-cycle, 1-shot chest/head, and Desert Eagle 1-tap head', () => {
    const tunables = createDefaultTunables();
    const rng = new SeededRng(50);
    let w = createInitialWeaponState('awm');

    // Hold ADS for ~20 ticks -> sniper scope activates at stage 0 (2.6x)
    for (let t = 1; t <= 20; t++) {
      w = stepWeapon(w, { ...createNeutralInput(t), buttons: InputButton.ADS }, {}, 0, 0, true, tunables, rng).state;
    }
    expect(isSniperScopeActive(w)).toBe(true);
    expect(getActiveAdsZoom(w)).toBeCloseTo(WEAPONS.awm.adsZoom, 2);

    // Toggle zoom stage while scoped -> switches to stage 1 (4.4x)
    w = stepWeapon(
      w,
      { ...createNeutralInput(21), buttons: InputButton.ADS | InputButton.ZOOM_TOGGLE },
      {},
      0,
      0,
      true,
      tunables,
      rng,
    ).state;
    expect(w.scopeZoomStage).toBe(1);
    expect(getActiveAdsZoom(w)).toBeCloseTo(WEAPONS.awm.adsZoomAlt, 2);

    // Fire AWM -> 1-shot chest/head damage + bolt-cycle starts!
    const shotStep = stepWeapon(
      w,
      { ...createNeutralInput(22), buttons: InputButton.ADS | InputButton.FIRE },
      {},
      0,
      0,
      true,
      tunables,
      rng,
    );
    expect(shotStep.events.shot?.weaponId).toBe('awm');
    expect(shotStep.state.cycleTimerSec).toBeGreaterThan(0);
    expect(computeDamageForDistance(WEAPONS.awm, 'body', 35)).toBeGreaterThanOrEqual(110);
    expect(computeDamageForDistance(WEAPONS.awm, 'head', 35)).toBeGreaterThanOrEqual(240);

    // Desert Eagle 1-tap headshot inside range
    expect(computeDamageForDistance(WEAPONS.deagle, 'head', 15)).toBeGreaterThanOrEqual(130);
    expect(computeDamageForDistance(WEAPONS.deagle, 'body', 15)).toBeGreaterThanOrEqual(50);
  });

  it('supports Remington 870 8-pellet spread, pump cycle, interruptible shell-by-shell reload, and MP5 800 RPM low run-spread', () => {
    const tunables = createDefaultTunables();
    const rng = new SeededRng(77);

    // Remington 870 fires 8 pellets with spread and initiates pump rack cycle
    let sg = createInitialWeaponState('remington870');
    const fire1 = stepWeapon(sg, { ...createNeutralInput(1), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng);
    sg = fire1.state;
    expect(fire1.events.shot).not.toBeNull();
    expect(fire1.events.shot!.pellets.length).toBe(8);
    expect(sg.cycleTimerSec).toBeGreaterThan(0);
    expect(sg.slots.remington870.ammoInMag).toBe(5);

    // Wait past pump cycle and fire another shell -> 4/6
    for (let t = 2; t <= 60; t++) {
      sg = stepWeapon(sg, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }
    sg = stepWeapon(sg, { ...createNeutralInput(61), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng).state;
    expect(sg.slots.remington870.ammoInMag).toBe(4);
    for (let t = 62; t <= 120; t++) {
      sg = stepWeapon(sg, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }

    // Start shell-by-shell reload -> wait for 1 shell to load (4 -> 5), then INTERRUPT by pressing FIRE!
    sg = stepWeapon(sg, { ...createNeutralInput(121), buttons: InputButton.RELOAD }, {}, 0, 0, true, tunables, rng).state;
    expect(sg.reloadTimerSec).toBeGreaterThan(0);
    let sawShellIn = false;
    for (let t = 122; t <= 165; t++) {
      const r = stepWeapon(sg, createNeutralInput(t), {}, 0, 0, true, tunables, rng);
      sg = r.state;
      if (r.events.reloadCue === 'shell_in') sawShellIn = true;
      if (sg.slots.remington870.ammoInMag >= 5) break;
    }
    expect(sawShellIn).toBe(true);
    expect(sg.slots.remington870.ammoInMag).toBe(5);
    expect(sg.reloadTimerSec).toBeGreaterThan(0); // still loading shell #6

    // Interrupt reload immediately with FIRE!
    const interrupted = stepWeapon(sg, { ...createNeutralInput(180), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng);
    expect(interrupted.events.shot).not.toBeNull();
    expect(interrupted.state.reloadTimerSec).toBe(0);
    expect(interrupted.state.slots.remington870.ammoInMag).toBe(4);

    // MP5: high RPM (~800 RPM -> ~13.3 shots/s) and significantly tighter moving spread than AK-47
    expect(WEAPONS.mp5.fireRate).toBeGreaterThan(13);
    expect(computeWeaponSpreadDeg(WEAPONS.mp5, tunables.runSpeed, true, 0, 0, 0, tunables)).toBeLessThan(
      computeWeaponSpreadDeg(WEAPONS.ak47, tunables.runSpeed, true, 0, 0, 0, tunables) * 0.5,
    );
  });

  it('simulates deterministic grenade bounces, wall-occluded frag splash, and look-angle weighted flashbang blind', () => {
    const world = createTacticalArenaMap();

    // Throw frag grenade forward in open mid -> bounces and detonates deterministically
    const g1 = createThrownGrenade(1, 'frag', 1, 'red', 0, 1.5, 16, 0, 0.15, -1, 0, 0, false);
    const list = [g1];
    let totalBounces = 0;
    let detonated = false;
    for (let t = 0; t < TICK_RATE * 3; t++) {
      const res = stepGrenades(list, world, TICK_DT);
      totalBounces += res.bounces.length;
      if (res.detonations.length > 0) {
        detonated = true;
        break;
      }
    }
    expect(totalBounces).toBeGreaterThanOrEqual(1);
    expect(detonated).toBe(true);

    // Frag splash: close-range (<= 2.5m) unobstructed target takes >= 100 lethal damage; 4.5m takes heavy damage; wall-occluded takes 0!
    expect(computeFragSplashDamage(0, 0.2, 16, 0, 0, 15.6, world)).toBeGreaterThanOrEqual(135);
    expect(computeFragSplashDamage(0, 0.2, 16, 0, 0, 13.5, world)).toBeGreaterThanOrEqual(100);
    expect(computeFragSplashDamage(0, 0.2, 16, 0, 0, 11.5, world)).toBeGreaterThanOrEqual(65);
    const occludedDmg = computeFragSplashDamage(-9, 0.5, 38.0, -9, 0, 35.8, world);
    expect(occludedDmg).toBe(0);

    // Flashbang: looking directly at flash gives strong blind; turning 180° away drastically reduces blind!
    const lookingAtFlash = computeFlashBlindSec(0, 1.4, 12, 0, 1.5, 17, 0, 0, -1, world);
    const lookingAway = computeFlashBlindSec(0, 1.4, 12, 0, 1.5, 17, 0, 0, 1, world);
    expect(lookingAtFlash).toBeGreaterThan(2.0);
    expect(lookingAway).toBeLessThan(lookingAtFlash * 0.35);

    // Wall-occluded flashbang behind solid wall causes 0 blind
    const blockedFlash = computeFlashBlindSec(-9, 1.4, 38.0, -9, 1.5, 35.8, 0, 0, 1, world);
    expect(blockedFlash).toBe(0);
  });

  it('supports grenade cooking, R-cancel without ammo loss, overcook detonation in hand, and deterministic bounce trajectory preview', () => {
    const world = createTacticalArenaMap();
    const tunables = createDefaultTunables();
    const rng = new SeededRng(42);

    // 1) Equip frag -> hold LMB to pull pin & cook -> press R to cancel -> ammo stays 1 & returns to primary
    let w = createInitialWeaponState('ak47');
    let r = stepWeapon(w, { ...createNeutralInput(1), buttons: InputButton.GRENADE }, {}, 0, 0, true, tunables, rng);
    w = r.state;
    expect(w.active).toBe('frag');
    // Finish equip animation
    for (let t = 2; t <= 22; t++) {
      w = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }
    expect(w.equipTimerSec).toBe(0);

    // Pull pin & cook for 0.5s
    r = stepWeapon(w, { ...createNeutralInput(23), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng);
    w = r.state;
    expect(r.events.grenadePinPulled).toBe(true);
    expect(w.grenadeCooking).toBe(true);
    for (let t = 24; t <= 55; t++) {
      w = stepWeapon(w, { ...createNeutralInput(t), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng).state;
    }
    expect(w.grenadeFuseRemainingSec).toBeLessThan(getGrenadeFuseSec('frag') - 0.4);

    // Cancel with R -> returns to AK-47 with frag still available!
    r = stepWeapon(
      w,
      { ...createNeutralInput(56), buttons: InputButton.FIRE | InputButton.RELOAD },
      {},
      0,
      0,
      true,
      tunables,
      rng,
    );
    w = r.state;
    expect(r.events.grenadeCancelled).toBe(true);
    expect(w.active).toBe('ak47');
    expect(w.slots.frag.ammoInMag).toBe(1);

    // 2) Re-equip frag, cook for ~1.0s, release LMB -> throws with shorter remaining fuse
    w = stepWeapon(w, { ...createNeutralInput(57), buttons: InputButton.GRENADE }, {}, 0, 0, true, tunables, rng).state;
    for (let t = 58; t <= 80; t++) {
      w = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng).state;
    }
    for (let t = 81; t <= 145; t++) {
      w = stepWeapon(w, { ...createNeutralInput(t), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng).state;
    }
    let thrownEvent = null;
    for (let t = 146; t <= 170; t++) {
      r = stepWeapon(w, createNeutralInput(t), {}, 0, 0, true, tunables, rng);
      w = r.state;
      if (r.events.grenadeThrown) thrownEvent = r.events.grenadeThrown;
    }
    expect(thrownEvent).not.toBeNull();
    expect(thrownEvent!.overcookedInHand).toBeUndefined();
    expect(thrownEvent!.remainingFuseSec).toBeLessThan(1.7);
    expect(thrownEvent!.remainingFuseSec).toBeGreaterThan(0.8);
    expect(w.slots.frag.ammoInMag).toBe(0);

    // 3) Overcook grenade in hand until fuse hits 0 -> explodes immediately in hand!
    let w2 = createInitialWeaponState('frag');
    let overcooked = null;
    for (let t = 1; t <= TICK_RATE * 3; t++) {
      r = stepWeapon(w2, { ...createNeutralInput(t), buttons: InputButton.FIRE }, {}, 0, 0, true, tunables, rng);
      w2 = r.state;
      if (r.events.grenadeThrown) {
        overcooked = r.events.grenadeThrown;
        break;
      }
    }
    expect(overcooked).not.toBeNull();
    expect(overcooked!.overcookedInHand).toBe(true);
    expect(overcooked!.remainingFuseSec).toBe(0);

    // 4) Trajectory predictor accurately computes arc + surface-normal bounce + landing spot
    const preview = predictGrenadeTrajectory('frag', 0, 1.5, 16, 0, 0.15, -1, 0, 0, false, world);
    expect(preview.points.length).toBeGreaterThan(10);
    expect(preview.bounces.length).toBeGreaterThanOrEqual(1);
    const firstBounce = preview.bounces[0]!;
    expect(Math.hypot(firstBounce.nx, firstBounce.ny, firstBounce.nz)).toBeCloseTo(1, 3);
    expect(Number.isFinite(preview.endPoint.x)).toBe(true);

    // 5) Preset arenas include interactive 9-weapon Armory Walls hit cleanly by raycastArmoryPanels
    const gym = createTestBoxMap();
    expect(gym.armoryPanels.length).toBe(9);
    expect(world.armoryPanels.length).toBe(18); // Red Spawn + Blue Spawn walls
    const awmPanel = gym.armoryPanels.find((p) => p.weaponId === 'awm')!;
    expect(awmPanel).toBeDefined();
    const ox = 4.0;
    const oy = 1.62;
    const oz = awmPanel.z;
    const dx = awmPanel.x - ox;
    const dy = awmPanel.y - oy;
    const dz = awmPanel.z - oz;
    const dLen = Math.hypot(dx, dy, dz);
    const hit = raycastArmoryPanels(ox, oy, oz, dx / dLen, dy / dLen, dz / dLen, 25, gym.armoryPanels);
    expect(hit).not.toBeNull();
    expect(hit!.panel.weaponId).toBe('awm');
  });
});
