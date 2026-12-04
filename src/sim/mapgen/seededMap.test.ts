import { describe, expect, it } from 'vitest';
import {
  CELL_SIZE,
  createInitialWeaponState,
  createPickupRuntimeStates,
  createSeededMap,
  createWorldFromConfig,
  hashSeed,
  isPlayerWithinPickup,
  stepPickupTimers,
  verifyGridConnectivity,
  applyAmmoPickupToWeapon,
  HEALTH_PICKUP_RESPAWN_SEC,
} from '../index';

describe('sim/mapgen seeded set-piece maps & pickups', () => {
  it('generates bit-identical worlds for the same seed and distinct worlds for different seeds', () => {
    const w1 = createSeededMap({ seed: 'VORTEX-742', gridSize: 3, spawnLayout: 'diagonal', timeOfDay: 'golden' });
    const w2 = createSeededMap({ seed: 'vortex-742', gridSize: 3, spawnLayout: 'diagonal', timeOfDay: 'golden' });
    const w3 = createSeededMap({ seed: 'TITAN-999', gridSize: 3, spawnLayout: 'diagonal', timeOfDay: 'golden' });

    expect(hashSeed('VORTEX-742')).toBe(hashSeed('vortex-742'));
    expect(w1.colliders.length).toBe(w2.colliders.length);
    expect(w1.pickups.length).toBe(w2.pickups.length);
    expect(w1.hillZones.length).toBe(w2.hillZones.length);
    expect(w1.timeOfDay).toBe('golden');

    // Different seed changes interior set-piece geometry & pickup layout
    const sig1 = w1.colliders.map((c) => `${c.minX.toFixed(1)},${c.minZ.toFixed(1)},${c.maxY.toFixed(1)}`).join('|');
    const sig2 = w2.colliders.map((c) => `${c.minX.toFixed(1)},${c.minZ.toFixed(1)},${c.maxY.toFixed(1)}`).join('|');
    const sig3 = w3.colliders.map((c) => `${c.minX.toFixed(1)},${c.minZ.toFixed(1)},${c.maxY.toFixed(1)}`).join('|');
    expect(sig1).toBe(sig2);
    expect(sig1).not.toBe(sig3);
  });

  it('supports 3x3, 4x4, and 5x5 grid sizes with exact world dimensions, pickups, hills, and BFS connectivity', () => {
    for (const gridSize of [3, 4, 5] as const) {
      const world = createSeededMap({ seed: 'APEX-101', gridSize, spawnLayout: 'diagonal', pickupsEnabled: true });
      const expectedHalf = (gridSize * CELL_SIZE) / 2;
      expect(world.bounds.minX).toBeCloseTo(-expectedHalf, 2);
      expect(world.bounds.maxX).toBeCloseTo(expectedHalf, 2);
      expect(world.bounds.minZ).toBeCloseTo(-expectedHalf, 2);
      expect(world.bounds.maxZ).toBeCloseTo(expectedHalf, 2);

      expect(world.redSpawns.length).toBe(5);
      expect(world.blueSpawns.length).toBe(5);
      expect(world.ffaSpawns.length).toBeGreaterThanOrEqual(8);
      expect(world.duelSpawns.length).toBe(2);
      expect(world.hillZones.length).toBeGreaterThanOrEqual(3);
      expect(world.pickups.length).toBeGreaterThanOrEqual(4);
      expect(verifyGridConnectivity(gridSize, [0, gridSize - 1])).toBe(true);
    }
  });

  it('positions Red and Blue spawns accurately for diagonal, same_side, and center spawn layouts', () => {
    const diag = createSeededMap({ seed: 'SPAWN-1', gridSize: 3, spawnLayout: 'diagonal' });
    // Diagonal: Red SW (-x, +z), Blue NE (+x, -z)
    expect(diag.redSpawns[0]!.x).toBeLessThan(-18);
    expect(diag.redSpawns[0]!.z).toBeGreaterThan(18);
    expect(diag.blueSpawns[0]!.x).toBeGreaterThan(18);
    expect(diag.blueSpawns[0]!.z).toBeLessThan(-18);

    const sameSide = createSeededMap({ seed: 'SPAWN-1', gridSize: 3, spawnLayout: 'same_side' });
    // Same side: Red SW (-x, +z), Blue SE (+x, +z)
    expect(sameSide.redSpawns[0]!.x).toBeLessThan(-18);
    expect(sameSide.redSpawns[0]!.z).toBeGreaterThan(18);
    expect(sameSide.blueSpawns[0]!.x).toBeGreaterThan(18);
    expect(sameSide.blueSpawns[0]!.z).toBeGreaterThan(18);

    const center = createSeededMap({ seed: 'SPAWN-1', gridSize: 3, spawnLayout: 'center' });
    // Center edges: Red South-Center (|x| < 18, +z), Blue North-Center (|x| < 18, -z)
    expect(Math.abs(center.redSpawns[0]!.x)).toBeLessThan(18);
    expect(center.redSpawns[0]!.z).toBeGreaterThan(18);
    expect(Math.abs(center.blueSpawns[0]!.x)).toBeLessThan(18);
    expect(center.blueSpawns[0]!.z).toBeLessThan(-18);
  });

  it('respects pickupsEnabled toggle and simulates walk-over ammo/health pickups and respawn timers', () => {
    const noPickups = createWorldFromConfig({ preset: 'seeded', seed: 'NOPAD', pickupsEnabled: false }).world;
    expect(noPickups.pickups.length).toBe(0);

    const withPickups = createWorldFromConfig({ preset: 'seeded', seed: 'PADTEST', pickupsEnabled: true }).world;
    const runtime = createPickupRuntimeStates(withPickups.pickups);
    expect(runtime.length).toBeGreaterThan(0);

    const p0 = runtime[0]!;
    expect(isPlayerWithinPickup(p0.x + 0.5, p0.y, p0.z, p0)).toBe(true);
    expect(isPlayerWithinPickup(p0.x + 4.0, p0.y, p0.z, p0)).toBe(false);

    // Collect pickup -> enters cooldown -> ticks down to 0 -> available again
    p0.respawnTimerSec = HEALTH_PICKUP_RESPAWN_SEC;
    expect(isPlayerWithinPickup(p0.x, p0.y, p0.z, p0)).toBe(false);
    stepPickupTimers(runtime, HEALTH_PICKUP_RESPAWN_SEC + 0.1);
    expect(p0.respawnTimerSec).toBe(0);
    expect(isPlayerWithinPickup(p0.x, p0.y, p0.z, p0)).toBe(true);

    // Ammo pickup refills reserve mags + empty grenade slot
    const w = createInitialWeaponState('ak47');
    w.slots.ak47.reserveAmmo = 10;
    w.slots.frag.ammoInMag = 0;
    expect(applyAmmoPickupToWeapon(w)).toBe(true);
    expect(w.slots.ak47.reserveAmmo).toBe(70); // +2 mags (60)
    expect(w.slots.frag.ammoInMag).toBe(1);
  });
});
