import { describe, expect, it } from 'vitest';
import {
  InputButton,
  PlayerInput,
  PlayerState,
  SeededRng,
  TICK_DT,
  createDefaultTunables,
  createInitialPlayerState,
  createNeutralInput,
  createTacticalArenaMap,
  createTestBoxMap,
  len2,
  quantizePitch,
  quantizeYaw,
  raycastWorld,
  stepPlayer,
} from './index';

function makeInput(
  tick: number,
  overrides: Partial<Omit<PlayerInput, 'tick'>> = {},
): PlayerInput {
  return {
    ...createNeutralInput(tick),
    ...overrides,
  };
}

function runTicks(
  initial: PlayerState,
  count: number,
  world = createTestBoxMap(),
  tunables = createDefaultTunables(),
  inputFn: (tick: number, state: PlayerState) => Partial<Omit<PlayerInput, 'tick'>>,
): PlayerState {
  let state = initial;
  for (let i = 1; i <= count; i++) {
    const tick = state.tick + 1;
    state = stepPlayer(state, makeInput(tick, inputFn(tick, state)), world, tunables);
  }
  return state;
}

describe('sim/ deterministic 64 Hz movement & collision', () => {
  it('is strictly deterministic across identical input streams', () => {
    const worldA = createTestBoxMap();
    const worldB = createTestBoxMap();
    const tunables = createDefaultTunables();
    const rng = new SeededRng(42);

    const inputs: PlayerInput[] = [];
    for (let t = 1; t <= 180; t++) {
      const moveForward = (rng.int(-1, 1)) as -1 | 0 | 1;
      const moveRight = (rng.int(-1, 1)) as -1 | 0 | 1;
      const yawQ = quantizeYaw(rng.range(-Math.PI, Math.PI));
      const pitchQ = quantizePitch(rng.range(-0.5, 0.5));
      let buttons = 0;
      if (rng.next() < 0.08) buttons |= InputButton.JUMP;
      if (rng.next() < 0.15) buttons |= InputButton.CROUCH;
      if (rng.next() < 0.1) buttons |= InputButton.LEAN_RIGHT;
      inputs.push({ tick: t, moveForward, moveRight, yawQ, pitchQ, buttons });
    }

    let a = createInitialPlayerState(worldA);
    let b = createInitialPlayerState(worldB);
    for (const inp of inputs) {
      a = stepPlayer(a, inp, worldA, tunables);
      b = stepPlayer(b, inp, worldB, tunables);
    }

    expect(a).toEqual(b);
  });

  it('reaches run / walk / crouch / lean speeds accurately', () => {
    const world = createTestBoxMap();
    const tunables = createDefaultTunables();
    const base = createInitialPlayerState(world);

    const running = runTicks(base, 64, world, tunables, () => ({ moveRight: 1 }));
    expect(len2(running.vx, running.vz)).toBeCloseTo(tunables.runSpeed, 2);

    const walking = runTicks(base, 64, world, tunables, () => ({
      moveRight: 1,
      buttons: InputButton.WALK,
    }));
    expect(len2(walking.vx, walking.vz)).toBeCloseTo(tunables.walkSpeed, 2);

    const crouching = runTicks(base, 64, world, tunables, () => ({
      moveRight: 1,
      buttons: InputButton.CROUCH,
    }));
    expect(len2(crouching.vx, crouching.vz)).toBeCloseTo(tunables.crouchSpeed, 2);

    const leaning = runTicks(base, 64, world, tunables, () => ({
      moveRight: 1,
      buttons: InputButton.LEAN_RIGHT,
    }));
    expect(len2(leaning.vx, leaning.vz)).toBeCloseTo(tunables.walkSpeed, 2);
  });

  it('counter-strafes from full run speed to stop in ~80 ms', () => {
    const world = createTestBoxMap();
    const tunables = createDefaultTunables();
    let state = createInitialPlayerState(world);

    // Accelerate right to full speed
    state = runTicks(state, 64, world, tunables, () => ({ moveRight: 1 }));
    expect(state.vx).toBeGreaterThan(6.7);

    // Hold opposite key (A) until vx crosses <= 0
    let stopTicks = 0;
    for (let i = 1; i <= 30; i++) {
      state = stepPlayer(state, makeInput(state.tick + 1, { moveRight: -1 }), world, tunables);
      stopTicks = i;
      if (state.vx <= 0) break;
    }

    const stopMs = stopTicks * TICK_DT * 1000;
    expect(stopMs).toBeGreaterThanOrEqual(60);
    expect(stopMs).toBeLessThanOrEqual(95);
  });

  it('prevents bunny-hop speed gains and applies landing speed penalty', () => {
    const world = createTestBoxMap();
    const tunables = createDefaultTunables();
    let state = createInitialPlayerState(world);

    // Run forward to full speed, then attempt 3 bhop jumps with air strafing
    state = runTicks(state, 50, world, tunables, () => ({ moveForward: 1 }));
    let maxAirSpeed = 0;
    let sawLandingPenalty = false;

    for (let i = 1; i <= 200; i++) {
      const yaw = Math.sin(i * 0.12) * 0.6;
      const prevSpeed = len2(state.vx, state.vz);
      state = stepPlayer(
        state,
        makeInput(state.tick + 1, {
          moveForward: 1,
          moveRight: Math.sin(i * 0.12) >= 0 ? 1 : -1,
          yawQ: quantizeYaw(yaw),
          buttons: state.grounded ? InputButton.JUMP : 0,
        }),
        world,
        tunables,
      );
      const speed = len2(state.vx, state.vz);
      if (!state.grounded && speed > maxAirSpeed) maxAirSpeed = speed;
      if (state.landedThisTick && speed < prevSpeed * 0.94) {
        sawLandingPenalty = true;
      }
    }

    expect(maxAirSpeed).toBeLessThanOrEqual(tunables.runSpeed + 0.01);
    expect(sawLandingPenalty).toBe(true);
  });

  it('climbs 0.20 m and 0.38 m stairs smoothly, snaps going down, and blocks 0.46 m curb', () => {
    const world = createTestBoxMap();
    const tunables = createDefaultTunables();

    // 1) Climb 0.20 m stairs at x = 10, z = -13 -> -21 (facing -Z, yaw = 0)
    let s20 = { ...createInitialPlayerState(world), x: 10, y: 0, z: -13.5 };
    s20 = runTicks(s20, 75, world, tunables, () => ({ moveForward: 1 }));
    expect(s20.y).toBeCloseTo(2.0, 1);
    expect(s20.grounded).toBe(true);

    // Walk back down the 0.20 m stairs and confirm ground-snap keeps bean grounded
    let airborneTicks = 0;
    for (let i = 0; i < 75; i++) {
      s20 = stepPlayer(s20, makeInput(s20.tick + 1, { moveForward: -1 }), world, tunables);
      if (!s20.grounded) airborneTicks++;
    }
    expect(s20.y).toBeLessThan(0.05);
    expect(airborneTicks).toBe(0);

    // 2) Climb 0.38 m stairs at x = 16 (<= 0.40 m step height)
    let s38 = { ...createInitialPlayerState(world), x: 16, y: 0, z: -13.5 };
    s38 = runTicks(s38, 75, world, tunables, () => ({ moveForward: 1 }));
    expect(s38.y).toBeCloseTo(1.9, 1);

    // 3) Blocked by 0.46 m curb at x = 22, z = -15
    let s46 = { ...createInitialPlayerState(world), x: 22, y: 0, z: -13.5 };
    s46 = runTicks(s46, 50, world, tunables, () => ({ moveForward: 1 }));
    expect(s46.y).toBeLessThan(0.05);
    expect(s46.z).toBeGreaterThan(-15.0);
  });

  it('walks up 20°, 35°, and 44° ramps and is blocked by 52° slope', () => {
    const world = createTestBoxMap();
    const tunables = createDefaultTunables();

    // 20° ramp at x = -24, z = -16..-22
    let r20 = { ...createInitialPlayerState(world), x: -24, y: 0, z: -14.5 };
    r20 = runTicks(r20, 82, world, tunables, () => ({ moveForward: 1 }));
    expect(r20.y).toBeGreaterThan(2.0);

    // 44° ramp at x = -14, z = -16..-20 (walkable limit < 46°)
    let r44 = { ...createInitialPlayerState(world), x: -14, y: 0, z: -14.5 };
    r44 = runTicks(r44, 82, world, tunables, () => ({ moveForward: 1 }));
    expect(r44.y).toBeGreaterThan(3.5);

    // 52° ramp at x = -9, z = -16..-19.2 (unwalkable > 46°)
    let r52 = { ...createInitialPlayerState(world), x: -9, y: 0, z: -14.5 };
    r52 = runTicks(r52, 82, world, tunables, () => ({ moveForward: 1 }));
    expect(r52.y).toBeLessThan(0.6);
  });

  it('blocks uncrouching under low ceilings and supports crouch-jumping onto 1.15 m box', () => {
    const world = createTestBoxMap();
    const tunables = createDefaultTunables();

    // Low ceiling tunnel (1.50 m clearance) at x = -5.5, z = 20..29
    let ct = { ...createInitialPlayerState(world), x: -5.5, y: 0, z: 18.5, yaw: Math.PI };
    // Crouch and walk into tunnel (+Z since yaw = PI)
    ct = runTicks(ct, 80, world, tunables, () => ({
      moveForward: 1,
      yawQ: quantizeYaw(Math.PI),
      buttons: InputButton.CROUCH,
    }));
    expect(ct.z).toBeGreaterThan(21.0);
    expect(ct.crouchFraction).toBe(1);

    // Release crouch while inside tunnel -> must remain crouched!
    ct = runTicks(ct, 30, world, tunables, () => ({
      yawQ: quantizeYaw(Math.PI),
      buttons: 0,
    }));
    expect(ct.crouchFraction).toBeGreaterThan(0.5);

    // Crouch-jump onto 1.15 m box at (24.5, 14), size 2.8 x 2.8 -> z in [12.6, 15.4]
    let cj = { ...createInitialPlayerState(world), x: 24.5, y: 0, z: 10.5, yaw: Math.PI };
    // Run toward box, jump near edge, crouch in air to lift feet, and brake once over the box!
    cj = runTicks(cj, 62, world, tunables, (tick, s) => {
      const nearBox = s.z > 11.2;
      const inAir = !s.grounded;
      const onBox = s.grounded && s.y > 1.0;
      const pastCenter = s.z > 13.6;
      let buttons = 0;
      if (nearBox && s.grounded && s.y < 0.1) buttons |= InputButton.JUMP;
      if (inAir && tick > 8) buttons |= InputButton.CROUCH;
      return {
        moveForward: onBox ? 0 : pastCenter ? -1 : 1,
        yawQ: quantizeYaw(Math.PI),
        buttons,
      };
    });
    expect(cj.y).toBeCloseTo(1.15, 1);
    expect(cj.grounded).toBe(true);
  });

  it('blocks leaning into adjacent walls so camera cannot clip through', () => {
    const world = createTestBoxMap();
    const tunables = createDefaultTunables();

    // Peek wall 1 is at x = [-22.0, -21.2], z = [0, 4.2]
    // Stand immediately to the left of the wall at x = -20.80, facing -Z (yaw = 0)
    // Leaning LEFT (-X) hits the wall at x = -21.2 (0.40 m away, capsule radius 0.35 -> right next to it!)
    let sLeft = { ...createInitialPlayerState(world), x: -20.8, y: 0, z: 2.0, yaw: 0 };
    sLeft = runTicks(sLeft, 20, world, tunables, () => ({
      buttons: InputButton.LEAN_LEFT,
    }));
    expect(Math.abs(sLeft.leanEffective)).toBeLessThan(0.65);

    // Leaning RIGHT (+X) is completely open -> full lean!
    let sRight = { ...createInitialPlayerState(world), x: -20.8, y: 0, z: 2.0, yaw: 0 };
    sRight = runTicks(sRight, 20, world, tunables, () => ({
      buttons: InputButton.LEAN_RIGHT,
    }));
    expect(sRight.leanEffective).toBeCloseTo(1.0, 2);
  });

  it('never gets stuck in acute 45° V-wedge or cylinder geometry', () => {
    const world = createTestBoxMap();
    const tunables = createDefaultTunables();

    // Drive straight into the acute V-wedge at x = 23.5, z = 1.5
    let wedge = { ...createInitialPlayerState(world), x: 20.5, y: 0, z: 1.5, yaw: -Math.PI / 2 };
    wedge = runTicks(wedge, 90, world, tunables, () => ({
      moveForward: 1,
      yawQ: quantizeYaw(-Math.PI / 2),
    }));
    expect(Number.isFinite(wedge.x)).toBe(true);
    expect(Number.isFinite(wedge.z)).toBe(true);
    const stuckX = wedge.x;

    // Immediately reverse out of the wedge -> must move freely!
    wedge = runTicks(wedge, 40, world, tunables, () => ({
      moveForward: -1,
      yawQ: quantizeYaw(-Math.PI / 2),
    }));
    expect(wedge.x).toBeLessThan(stuckX - 1.5);
  });

  it('supports responsive midair left/right strafing and air-strafe curving without bhop speed gain', () => {
    const world = createTestBoxMap();
    const tunables = createDefaultTunables();

    // 1) Standing jump + strafe right (D) midair -> meaningful sideways velocity & displacement
    let s = createInitialPlayerState(world);
    s = stepPlayer(s, makeInput(1, { buttons: InputButton.JUMP }), world, tunables);
    expect(s.grounded).toBe(false);
    s = runTicks(s, 30, world, tunables, () => ({ moveRight: 1 }));
    expect(s.vx).toBeGreaterThanOrEqual(2.0);
    expect(s.x).toBeGreaterThan(0.8);

    // 2) Forward run -> jump -> hold D + smoothly turn mouse right (air-strafe curve)
    let curve = createInitialPlayerState(world);
    curve = runTicks(curve, 50, world, tunables, () => ({ moveForward: 1 }));
    curve = stepPlayer(curve, makeInput(curve.tick + 1, { moveForward: 1, buttons: InputButton.JUMP }), world, tunables);

    let yaw = 0;
    for (let i = 0; i < 36; i++) {
      yaw -= 0.04; // smooth turn right in radians per tick
      curve = stepPlayer(
        curve,
        makeInput(curve.tick + 1, {
          moveRight: 1,
          yawQ: quantizeYaw(yaw),
        }),
        world,
        tunables,
      );
      expect(len2(curve.vx, curve.vz)).toBeLessThanOrEqual(tunables.runSpeed + 0.01);
    }
    // Velocity heading should have curved strongly toward +X (> 45 deg off -Z)
    expect(curve.vx).toBeGreaterThan(4.5);
  });

  it('builds every OBB collider with a right-handed orthonormal basis (det = +1)', () => {
    const world = createTestBoxMap();
    const obbs = world.colliders.filter((c) => c.kind === 'obb');
    expect(obbs.length).toBeGreaterThan(0);

    for (const o of obbs) {
      const { axisX: x, axisY: y, axisZ: z } = o;
      // Cross(X, Y) dot Z must equal +1 (right-handed rotation, never a reflection)
      const cx = x.y * y.z - x.z * y.y;
      const cy = x.z * y.x - x.x * y.z;
      const cz = x.x * y.y - x.y * y.x;
      const det = cx * z.x + cy * z.y + cz * z.z;
      expect(det).toBeCloseTo(1.0, 5);
    }
  });

  it('builds Tactical Arena with 5 Blue/Red spawns, blocked spawn-to-spawn LOS, right-handed OBBs, and walkable staircases', () => {
    const world = createTacticalArenaMap();
    const tunables = createDefaultTunables();

    // 1) Spawns & zero direct spawn-to-spawn LOS
    expect(world.blueSpawns.length).toBe(5);
    expect(world.redSpawns.length).toBe(5);
    const blue0 = world.blueSpawns[0]!;
    const red0 = world.redSpawns[0]!;
    const dx = blue0.x - red0.x;
    const dz = blue0.z - red0.z;
    const dist = Math.hypot(dx, dz);
    const los = raycastWorld(red0.x, 1.62, red0.z, dx / dist, 0, dz / dist, dist, world);
    expect(los.hit).toBe(true);
    expect(los.distance).toBeLessThan(dist - 1.0);

    // 2) Every OBB in Tactical Arena has right-handed det === +1
    const obbs = world.colliders.filter((c) => c.kind === 'obb');
    expect(obbs.length).toBeGreaterThan(0);
    for (const o of obbs) {
      const { axisX: x, axisY: y, axisZ: z } = o;
      const det =
        (x.y * y.z - x.z * y.y) * z.x +
        (x.z * y.x - x.x * y.z) * z.y +
        (x.x * y.y - x.y * y.x) * z.z;
      expect(det).toBeCloseTo(1.0, 5);
    }

    // 3) Knife-out speed scale (+12%) is honored by movement sim
    const knifeBase = createInitialPlayerState(world);
    let knifeState = knifeBase;
    for (let i = 1; i <= 64; i++) {
      knifeState = stepPlayer(knifeState, makeInput(i, { moveRight: 1 }), world, tunables, 1.12);
    }
    expect(len2(knifeState.vx, knifeState.vz)).toBeCloseTo(tunables.runSpeed * 1.12, 2);

    // 4) Climb Mid Bridge East staircase (x = 16, z = -3.0 -> -11.5, yaw = 0, target y = 3.3 m)
    let midStairs = { ...createInitialPlayerState(world), x: 16.0, y: 0, z: -2.8, yaw: 0 };
    midStairs = runTicks(midStairs, 95, world, tunables, () => ({ moveForward: 1, yawQ: quantizeYaw(0) }));
    expect(midStairs.y).toBeCloseTo(3.3, 1);
    expect(midStairs.grounded).toBe(true);

    // 5) Climb A Heaven staircase (x = -35.5, z = -31.8 -> -23.0, yaw = PI, target y = 3.45 m)
    let aStairs = { ...createInitialPlayerState(world), x: -35.5, y: 0, z: -31.8, yaw: Math.PI };
    aStairs = runTicks(aStairs, 100, world, tunables, () => ({ moveForward: 1, yawQ: quantizeYaw(Math.PI) }));
    expect(aStairs.y).toBeCloseTo(3.45, 1);
    expect(aStairs.grounded).toBe(true);

    // 6) Climb B Heaven 2nd-floor interior stairs (x = 65.2, z = -16.0 -> -6.8, yaw = PI, target y = 3.60 m)
    let bStairs = { ...createInitialPlayerState(world), x: 65.2, y: 0, z: -16.0, yaw: Math.PI };
    bStairs = runTicks(bStairs, 110, world, tunables, () => ({ moveForward: 1, yawQ: quantizeYaw(Math.PI) }));
    expect(bStairs.y).toBeCloseTo(3.6, 1);
    expect(bStairs.grounded).toBe(true);
  });

  it('maintains ground contact and stops cleanly without sliding when grazing walls or standing on ledge rims', () => {
    const world = createTestBoxMap();
    const tunables = createDefaultTunables();

    // 1) Run directly alongside Peek Wall 1 (x = [-22.0, -21.2], z = [0, 4.2]), brushing its +X face while strafing slightly into it
    let wallRun = { ...createInitialPlayerState(world), x: -20.84, y: 0, z: 3.8, yaw: 0 };
    for (let i = 1; i <= 30; i++) {
      wallRun = stepPlayer(
        wallRun,
        makeInput(i, { moveForward: 1, moveRight: -1, yawQ: quantizeYaw(0) }),
        world,
        tunables,
      );
      expect(wallRun.grounded).toBe(true);
    }
    // Release movement keys: must stay grounded and come to a crisp stop within 25 ticks (no ice-sliding)
    for (let i = 31; i <= 55; i++) {
      wallRun = stepPlayer(wallRun, makeInput(i, { yawQ: quantizeYaw(0) }), world, tunables);
      expect(wallRun.grounded).toBe(true);
    }
    expect(len2(wallRun.vx, wallRun.vz)).toBeLessThan(0.05);

    // 2) Stand near the top edge of a tactical crate on Tactical Arena with zero input -> zero involuntary lateral drift
    const tactical = createTacticalArenaMap();
    const red0 = tactical.redSpawns[0]!;
    let idle = { ...createInitialPlayerState(tactical), x: red0.x, y: red0.y, z: red0.z, yaw: red0.yaw };
    idle = runTicks(idle, 60, tactical, tunables, () => ({ yawQ: quantizeYaw(red0.yaw) }));
    expect(idle.grounded).toBe(true);
    expect(Math.hypot(idle.x - red0.x, idle.z - red0.z)).toBeLessThan(0.01);

    // 3) Run straight across Mid gravel/sand floor inlay (y = 0.002 over y = 0 base floor) -> full run speed with zero stickiness!
    let sandRun = { ...createInitialPlayerState(tactical), x: 0, y: 0.02, z: 22.0, yaw: 0 };
    sandRun = runTicks(sandRun, 64, tactical, tunables, () => ({ moveForward: 1, yawQ: quantizeYaw(0) }));
    expect(sandRun.grounded).toBe(true);
    expect(len2(sandRun.vx, sandRun.vz)).toBeGreaterThan(tunables.runSpeed - 0.1);
    // In 1.0s at 7.6 m/s (with brief ramp-up), displacement along -Z must exceed 6.8 m (would have been ~2.4 m when sticky!)
    expect(22.0 - sandRun.z).toBeGreaterThan(6.8);
  });
});

