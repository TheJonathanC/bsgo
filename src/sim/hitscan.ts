import { raycastWorld } from './collision';
import { TICK_DT } from './input';
import { clamp, dot3 } from './math';
import { SurfaceType, World } from './world';
import { WeaponId, WEAPONS, computeDamageForDistance } from './weapons';

export type HitZone = 'head' | 'body' | 'legs';

export interface BeanDummy {
  id: number;
  label: string;
  baseX: number;
  baseY: number;
  baseZ: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawnTimerSec: number;
  /** Optional lateral strafe range & speed for moving range targets */
  strafeAmp: number;
  strafeSpeed: number;
  strafePhase: number;
  /** Visual hit feedback timers (driven in sim/client cleanly) */
  hitFlashSec: number;
  flinchAngle: number;
  color: number;
}

export interface HitscanResult {
  hit: boolean;
  hitKind: 'none' | 'world' | 'dummy';
  distance: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  surface: SurfaceType;
  dummyId: number | null;
  hitZone: HitZone | null;
  damage: number;
  killed: boolean;
}

/**
 * Exact server-side bean hitbox dimensions (independent of visual model):
 * - Head sphere: r = 0.17 m centered at y + 1.59 m
 * - Upper body capsule: y in [0.92, 1.38], r = 0.29 m
 * - Lower body capsule: y in [0.50, 0.92], r = 0.27 m
 * - Legs capsule: y in [0.00, 0.50], r = 0.25 m
 */
function rayVsSphere(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
  maxT: number,
): { t: number; nx: number; ny: number; nz: number } | null {
  const rx = ox - cx;
  const ry = oy - cy;
  const rz = oz - cz;
  const b = dot3(rx, ry, rz, dx, dy, dz);
  const c = rx * rx + ry * ry + rz * rz - r * r;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t <= 0 || t >= maxT) return null;
  const hx = ox + dx * t - cx;
  const hy = oy + dy * t - cy;
  const hz = oz + dz * t - cz;
  const inv = 1 / r;
  return { t, nx: hx * inv, ny: hy * inv, nz: hz * inv };
}

function rayVsVerticalCapsule(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  yMin: number,
  yMax: number,
  cz: number,
  r: number,
  maxT: number,
): { t: number; nx: number; ny: number; nz: number } | null {
  const y0 = yMin + r;
  const y1 = Math.max(y0, yMax - r);
  let best: { t: number; nx: number; ny: number; nz: number } | null = null;
  let bestT = maxT;

  // Infinite cylinder side clipped to [y0, y1]
  const rx = ox - cx;
  const rz = oz - cz;
  const a = dx * dx + dz * dz;
  if (a > 1e-10) {
    const b = rx * dx + rz * dz;
    const c = rx * rx + rz * rz - r * r;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / a;
      if (t > 0 && t < bestT) {
        const y = oy + dy * t;
        if (y >= y0 && y <= y1) {
          bestT = t;
          const inv = 1 / r;
          best = { t, nx: (rx + dx * t) * inv, ny: 0, nz: (rz + dz * t) * inv };
        }
      }
    }
  }

  // Bottom and top hemisphere caps
  const s0 = rayVsSphere(ox, oy, oz, dx, dy, dz, cx, y0, cz, r, bestT);
  if (s0 && s0.t < bestT) {
    bestT = s0.t;
    best = s0;
  }
  const s1 = rayVsSphere(ox, oy, oz, dx, dy, dz, cx, y1, cz, r, bestT);
  if (s1 && s1.t < bestT) {
    best = s1;
  }

  return best;
}

export function raycastBeanHitboxes(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  dummy: BeanDummy,
  maxT: number,
): { t: number; zone: HitZone; nx: number; ny: number; nz: number } | null {
  if (!dummy.alive) return null;

  let bestT = maxT;
  let bestZone: HitZone | null = null;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;

  // Head sphere (r = 0.17 m at eye/head level)
  const headHit = rayVsSphere(ox, oy, oz, dx, dy, dz, dummy.x, dummy.y + 1.59, dummy.z, 0.17, bestT);
  if (headHit && headHit.t < bestT) {
    bestT = headHit.t;
    bestZone = 'head';
    bestNx = headHit.nx;
    bestNy = headHit.ny;
    bestNz = headHit.nz;
  }

  // Upper body capsule
  const upperHit = rayVsVerticalCapsule(
    ox,
    oy,
    oz,
    dx,
    dy,
    dz,
    dummy.x,
    dummy.y + 0.88,
    dummy.y + 1.44,
    dummy.z,
    0.31,
    bestT,
  );
  if (upperHit && upperHit.t < bestT) {
    bestT = upperHit.t;
    bestZone = 'body';
    bestNx = upperHit.nx;
    bestNy = upperHit.ny;
    bestNz = upperHit.nz;
  }

  // Lower body capsule
  const lowerHit = rayVsVerticalCapsule(
    ox,
    oy,
    oz,
    dx,
    dy,
    dz,
    dummy.x,
    dummy.y + 0.48,
    dummy.y + 0.96,
    dummy.z,
    0.29,
    bestT,
  );
  if (lowerHit && lowerHit.t < bestT) {
    bestT = lowerHit.t;
    bestZone = 'body';
    bestNx = lowerHit.nx;
    bestNy = lowerHit.ny;
    bestNz = lowerHit.nz;
  }

  // Legs capsule
  const legsHit = rayVsVerticalCapsule(
    ox,
    oy,
    oz,
    dx,
    dy,
    dz,
    dummy.x,
    dummy.y + 0.0,
    dummy.y + 0.54,
    dummy.z,
    0.27,
    bestT,
  );
  if (legsHit && legsHit.t < bestT) {
    bestT = legsHit.t;
    bestZone = 'legs';
    bestNx = legsHit.nx;
    bestNy = legsHit.ny;
    bestNz = legsHit.nz;
  }

  if (!bestZone) return null;
  return { t: bestT, zone: bestZone, nx: bestNx, ny: bestNy, nz: bestNz };
}

/**
 * Resolves a hitscan shot against world geometry AND bean dummies.
 * Applies exact zone damage + distance falloff and mutates the hit dummy's HP.
 */
export function resolveHitscanShot(
  ox: number,
  oy: number,
  oz: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  weaponId: WeaponId,
  world: World,
  dummies: BeanDummy[],
  maxDist = 160,
): HitscanResult {
  const worldHit = raycastWorld(ox, oy, oz, dirX, dirY, dirZ, maxDist, world);
  let bestDist = worldHit.hit ? worldHit.distance : maxDist;

  let hitDummy: BeanDummy | null = null;
  let hitZone: HitZone | null = null;
  let hitNx = worldHit.nx;
  let hitNy = worldHit.ny;
  let hitNz = worldHit.nz;

  for (let i = 0; i < dummies.length; i++) {
    const d = dummies[i]!;
    const res = raycastBeanHitboxes(ox, oy, oz, dirX, dirY, dirZ, d, bestDist);
    if (res && res.t < bestDist) {
      bestDist = res.t;
      hitDummy = d;
      hitZone = res.zone;
      hitNx = res.nx;
      hitNy = res.ny;
      hitNz = res.nz;
    }
  }

  if (hitDummy && hitZone) {
    const spec = WEAPONS[weaponId];
    const damage = computeDamageForDistance(spec, hitZone, bestDist);
    hitDummy.hp = Math.max(0, hitDummy.hp - damage);
    hitDummy.hitFlashSec = 0.14;
    hitDummy.flinchAngle = hitZone === 'head' ? 0.32 : 0.16;

    let killed = false;
    if (hitDummy.hp <= 0) {
      hitDummy.alive = false;
      hitDummy.respawnTimerSec = 1.25;
      killed = true;
    }

    return {
      hit: true,
      hitKind: 'dummy',
      distance: bestDist,
      x: ox + dirX * bestDist,
      y: oy + dirY * bestDist,
      z: oz + dirZ * bestDist,
      nx: hitNx,
      ny: hitNy,
      nz: hitNz,
      surface: 'concrete',
      dummyId: hitDummy.id,
      hitZone,
      damage,
      killed,
    };
  }

  if (worldHit.hit) {
    return {
      hit: true,
      hitKind: 'world',
      distance: worldHit.distance,
      x: worldHit.x,
      y: worldHit.y,
      z: worldHit.z,
      nx: worldHit.nx,
      ny: worldHit.ny,
      nz: worldHit.nz,
      surface: worldHit.surface,
      dummyId: null,
      hitZone: null,
      damage: 0,
      killed: false,
    };
  }

  return {
    hit: false,
    hitKind: 'none',
    distance: maxDist,
    x: ox + dirX * maxDist,
    y: oy + dirY * maxDist,
    z: oz + dirZ * maxDist,
    nx: 0,
    ny: 1,
    nz: 0,
    surface: 'concrete',
    dummyId: null,
    hitZone: null,
    damage: 0,
    killed: false,
  };
}

/**
 * Creates the 5 interactive Firing Range Bean Dummies positioned in the center range lane.
 */
export function createRangeDummies(): BeanDummy[] {
  return [
    {
      id: 1,
      label: '10m',
      baseX: -1.8,
      baseY: 0,
      baseZ: -16.0,
      x: -1.8,
      y: 0,
      z: -16.0,
      yaw: 0,
      hp: 100,
      maxHp: 100,
      alive: true,
      respawnTimerSec: 0,
      strafeAmp: 0,
      strafeSpeed: 0,
      strafePhase: 0,
      hitFlashSec: 0,
      flinchAngle: 0,
      color: 0xe05252,
    },
    {
      id: 2,
      label: 'STRAFE 16m',
      baseX: 0.6,
      baseY: 0,
      baseZ: -21.5,
      x: 0.6,
      y: 0,
      z: -21.5,
      yaw: 0,
      hp: 100,
      maxHp: 100,
      alive: true,
      respawnTimerSec: 0,
      strafeAmp: 2.6,
      strafeSpeed: 1.75,
      strafePhase: 0,
      hitFlashSec: 0,
      flinchAngle: 0,
      color: 0xf59e0b,
    },
    {
      id: 3,
      label: 'HEADGLITCH 15m',
      baseX: 5.2,
      baseY: 0,
      baseZ: -20.6,
      x: 5.2,
      y: 0,
      z: -20.6,
      yaw: 0,
      hp: 100,
      maxHp: 100,
      alive: true,
      respawnTimerSec: 0,
      strafeAmp: 0,
      strafeSpeed: 0,
      strafePhase: 0,
      hitFlashSec: 0,
      flinchAngle: 0,
      color: 0x3b82f6,
    },
    {
      id: 4,
      label: '20m',
      baseX: 2.0,
      baseY: 0,
      baseZ: -26.0,
      x: 2.0,
      y: 0,
      z: -26.0,
      yaw: 0,
      hp: 100,
      maxHp: 100,
      alive: true,
      respawnTimerSec: 0,
      strafeAmp: 0,
      strafeSpeed: 0,
      strafePhase: 0,
      hitFlashSec: 0,
      flinchAngle: 0,
      color: 0xe05252,
    },
    {
      id: 5,
      label: '28m',
      baseX: -1.8,
      baseY: 0,
      baseZ: -33.5,
      x: -1.8,
      y: 0,
      z: -33.5,
      yaw: 0,
      hp: 100,
      maxHp: 100,
      alive: true,
      respawnTimerSec: 0,
      strafeAmp: 0,
      strafeSpeed: 0,
      strafePhase: 0,
      hitFlashSec: 0,
      flinchAngle: 0,
      color: 0xef4444,
    },
  ];
}

export function stepRangeDummies(dummies: BeanDummy[]): void {
  for (let i = 0; i < dummies.length; i++) {
    const d = dummies[i]!;
    if (!d.alive) {
      d.respawnTimerSec -= TICK_DT;
      if (d.respawnTimerSec <= 0) {
        d.alive = true;
        d.hp = d.maxHp;
        d.hitFlashSec = 0;
        d.flinchAngle = 0;
      }
      continue;
    }

    if (d.strafeAmp > 0) {
      d.strafePhase += d.strafeSpeed * TICK_DT;
      d.x = d.baseX + Math.sin(d.strafePhase) * d.strafeAmp;
    }

    if (d.hitFlashSec > 0) {
      d.hitFlashSec = Math.max(0, d.hitFlashSec - TICK_DT);
    }
    if (d.flinchAngle > 0.001) {
      d.flinchAngle = clamp(d.flinchAngle * Math.exp(-TICK_DT * 16), 0, 1);
    } else {
      d.flinchAngle = 0;
    }
  }
}
