import { raycastWorld } from './collision';
import { TICK_DT } from './input';
import { clamp } from './math';
import { SurfaceType, World } from './world';

export type GrenadeKind = 'frag' | 'smoke' | 'flash';

export interface ActiveGrenade {
  id: number;
  kind: GrenadeKind;
  ownerId: number;
  ownerTeam: 'red' | 'blue';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  fuseSec: number;
  bounces: number;
  settled: boolean;
}

export interface ActiveSmokeCloud {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  remainingSec: number;
  maxDurationSec: number;
}

export interface GrenadeBounceEvent {
  id: number;
  kind: GrenadeKind;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  surface: SurfaceType;
  impactSpeed: number;
}

export interface GrenadeDetonationEvent {
  id: number;
  kind: GrenadeKind;
  ownerId: number;
  ownerTeam: 'red' | 'blue';
  x: number;
  y: number;
  z: number;
}

export interface GrenadeStepResult {
  bounces: GrenadeBounceEvent[];
  detonations: GrenadeDetonationEvent[];
}

export const GRENADE_GRAVITY = 16.5;
export const GRENADE_RADIUS = 0.08;
export const FRAG_BLAST_RADIUS = 9.0;
export const FRAG_MAX_DAMAGE = 155;
export const FLASH_MAX_RADIUS = 19.0;
export const SMOKE_RADIUS = 4.6;
export const SMOKE_DURATION_SEC = 13.0;

export interface GrenadeTrajectoryPreview {
  points: Array<{ x: number; y: number; z: number }>;
  bounces: Array<{ x: number; y: number; z: number; nx: number; ny: number; nz: number }>;
  endPoint: { x: number; y: number; z: number };
  detonatesMidAir: boolean;
}

export function getGrenadeFuseSec(kind: GrenadeKind): number {
  if (kind === 'flash') return 1.6;
  if (kind === 'smoke') return 1.7;
  return 2.5; // frag (cookable; overcooking blows up in hand)
}

export function createThrownGrenade(
  id: number,
  kind: GrenadeKind,
  ownerId: number,
  ownerTeam: 'red' | 'blue',
  ox: number,
  oy: number,
  oz: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  playerVx: number,
  playerVz: number,
  underhand: boolean,
  remainingFuseSec?: number,
): ActiveGrenade {
  const throwSpeed = underhand ? 10.2 : 18.8;
  const upBoost = underhand ? 1.8 : 2.8;
  const fuse = remainingFuseSec !== undefined ? Math.max(0, remainingFuseSec) : getGrenadeFuseSec(kind);
  return {
    id,
    kind,
    ownerId,
    ownerTeam,
    x: ox + dirX * 0.35,
    y: oy + dirY * 0.35 - 0.05,
    z: oz + dirZ * 0.35,
    vx: dirX * throwSpeed + playerVx * 0.28,
    vy: dirY * throwSpeed + upBoost,
    vz: dirZ * throwSpeed + playerVz * 0.28,
    fuseSec: fuse,
    bounces: 0,
    settled: false,
  };
}

/**
 * Simulates the exact deterministic grenade arc, wall/floor bounces, and detonation/rest point
 * for the live translucent trajectory preview.
 */
export function predictGrenadeTrajectory(
  kind: GrenadeKind,
  ox: number,
  oy: number,
  oz: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  playerVx: number,
  playerVz: number,
  underhand: boolean,
  world: World,
  remainingFuseSec?: number,
): GrenadeTrajectoryPreview {
  const sim = createThrownGrenade(
    0,
    kind,
    0,
    'red',
    ox,
    oy,
    oz,
    dirX,
    dirY,
    dirZ,
    playerVx,
    playerVz,
    underhand,
    remainingFuseSec,
  );
  const list: ActiveGrenade[] = [sim];
  const points: Array<{ x: number; y: number; z: number }> = [{ x: sim.x, y: sim.y, z: sim.z }];
  const bounces: Array<{ x: number; y: number; z: number; nx: number; ny: number; nz: number }> = [];

  const maxSteps = Math.min(200, Math.max(1, Math.ceil((sim.fuseSec + 0.05) / TICK_DT)));
  let lastX = sim.x;
  let lastY = sim.y;
  let lastZ = sim.z;
  let detonatesMidAir = false;

  for (let step = 0; step < maxSteps && list.length > 0; step++) {
    const res = stepGrenades(list, world, TICK_DT);
    for (const b of res.bounces) {
      bounces.push({ x: b.x, y: b.y, z: b.z, nx: b.nx, ny: b.ny, nz: b.nz });
      points.push({ x: b.x, y: b.y, z: b.z });
    }
    if (res.detonations.length > 0) {
      const det = res.detonations[0]!;
      lastX = det.x;
      lastY = det.y;
      lastZ = det.z;
      points.push({ x: det.x, y: det.y, z: det.z });
      detonatesMidAir = !sim.settled;
      break;
    }
    const curr = list[0];
    if (curr) {
      lastX = curr.x;
      lastY = curr.y;
      lastZ = curr.z;
      // Sample every 2 ticks (~32 Hz) for a super smooth, lightweight curve
      if (step % 2 === 1) {
        points.push({ x: curr.x, y: curr.y, z: curr.z });
      }
      if (curr.settled) {
        points.push({ x: curr.x, y: curr.y, z: curr.z });
        break;
      }
    }
  }

  return {
    points,
    bounces,
    endPoint: { x: lastX, y: lastY, z: lastZ },
    detonatesMidAir,
  };
}

/**
 * Steps all active thrown grenades forward by dt (deterministic bounce physics vs World colliders).
 * Mutates `grenades` in place (removing detonated ones) and returns bounce & detonation events.
 */
export function stepGrenades(
  grenades: ActiveGrenade[],
  world: World,
  dt = TICK_DT,
): GrenadeStepResult {
  const bounces: GrenadeBounceEvent[] = [];
  const detonations: GrenadeDetonationEvent[] = [];

  for (let i = grenades.length - 1; i >= 0; i--) {
    const g = grenades[i]!;
    g.fuseSec -= dt;

    if (!g.settled) {
      g.vy -= GRENADE_GRAVITY * dt;
      // Mild air drag
      const drag = Math.exp(-dt * 0.35);
      g.vx *= drag;
      g.vz *= drag;

      let remTime = dt;
      for (let iter = 0; iter < 3 && remTime > 1e-5; iter++) {
        const speed = Math.hypot(g.vx, g.vy, g.vz);
        if (speed < 1e-4) break;
        const stepDist = speed * remTime;
        const dx = g.vx / speed;
        const dy = g.vy / speed;
        const dz = g.vz / speed;

        const hit = raycastWorld(g.x, g.y, g.z, dx, dy, dz, stepDist + GRENADE_RADIUS, world);
        if (!hit.hit) {
          g.x += g.vx * remTime;
          g.y += g.vy * remTime;
          g.z += g.vz * remTime;
          break;
        }

        const moveT = Math.max(0, hit.distance - GRENADE_RADIUS);
        g.x += dx * moveT;
        g.y += dy * moveT;
        g.z += dz * moveT;

        const fracUsed = clamp(moveT / Math.max(stepDist, 1e-5), 0, 1);
        remTime *= 1 - fracUsed;

        const vn = g.vx * hit.nx + g.vy * hit.ny + g.vz * hit.nz;
        if (vn < 0) {
          const impactSpeed = -vn;
          const restitution = hit.ny > 0.6 ? 0.38 : 0.48;
          const tangFriction = hit.ny > 0.6 ? 0.72 : 0.84;

          const tx = g.vx - vn * hit.nx;
          const ty = g.vy - vn * hit.ny;
          const tz = g.vz - vn * hit.nz;

          g.vx = tx * tangFriction - vn * restitution * hit.nx;
          g.vy = ty * tangFriction - vn * restitution * hit.ny;
          g.vz = tz * tangFriction - vn * restitution * hit.nz;

          // Push slightly off the surface so subsequent rays never start inside it
          g.x += hit.nx * 0.004;
          g.y += hit.ny * 0.004;
          g.z += hit.nz * 0.004;

          g.bounces += 1;
          if (impactSpeed > 1.35) {
            bounces.push({
              id: g.id,
              kind: g.kind,
              x: g.x,
              y: g.y,
              z: g.z,
              nx: hit.nx,
              ny: hit.ny,
              nz: hit.nz,
              surface: hit.surface,
              impactSpeed,
            });
          }

          const postSpeed = Math.hypot(g.vx, g.vy, g.vz);
          if (hit.ny > 0.7 && postSpeed < 0.75) {
            g.vx = 0;
            g.vy = 0;
            g.vz = 0;
            g.settled = true;
            break;
          }
        }
      }
    }

    // Smoke deploys slightly faster once settled on the ground
    if (g.kind === 'smoke' && g.settled && g.fuseSec > 0.35) {
      g.fuseSec = 0.35;
    }

    if (g.fuseSec <= 0) {
      detonations.push({
        id: g.id,
        kind: g.kind,
        ownerId: g.ownerId,
        ownerTeam: g.ownerTeam,
        x: g.x,
        y: g.y,
        z: g.z,
      });
      grenades.splice(i, 1);
    }
  }

  return { bounces, detonations };
}

export function stepSmokeClouds(clouds: ActiveSmokeCloud[], dt = TICK_DT): void {
  for (let i = clouds.length - 1; i >= 0; i--) {
    clouds[i]!.remainingSec -= dt;
    if (clouds[i]!.remainingSec <= 0) {
      clouds.splice(i, 1);
    }
  }
}

/**
 * Computes wall-occluded radial splash damage for an M67 Frag Grenade detonation.
 */
export function computeFragSplashDamage(
  bx: number,
  by: number,
  bz: number,
  tx: number,
  ty: number,
  tz: number,
  world: World,
): number {
  const originY = by + 0.14;
  const targetY = ty + 1.05;
  const dx = tx - bx;
  const dy = targetY - originY;
  const dz = tz - bz;
  const dist = Math.hypot(dx, dy, dz);
  const nearestY = clamp(originY, ty + 0.15, ty + 1.6);
  const splashDist = Math.hypot(dx, nearestY - originY, dz);
  if (splashDist >= FRAG_BLAST_RADIUS) return 0;

  // Check LOS from blast point to target chest/head (either unobstructed passes)
  if (dist > 0.25) {
    const chestWall = raycastWorld(bx, originY, bz, dx / dist, dy / dist, dz / dist, dist, world);
    if (chestWall.hit && chestWall.distance < dist - 0.35) {
      const headDy = ty + 1.55 - originY;
      const headDist = Math.hypot(dx, headDy, dz);
      const headWall = raycastWorld(
        bx,
        originY,
        bz,
        dx / headDist,
        headDy / headDist,
        dz / headDist,
        headDist,
        world,
      );
      if (headWall.hit && headWall.distance < headDist - 0.35) {
        return 0;
      }
    }
  }

  const falloff = clamp(1 - splashDist / FRAG_BLAST_RADIUS, 0, 1);
  return Math.round(FRAG_MAX_DAMAGE * Math.pow(falloff, 0.92));
}

/**
 * Computes wall-occluded & look-angle-weighted blind duration (in seconds) for an M84 Flashbang.
 */
export function computeFlashBlindSec(
  fx: number,
  fy: number,
  fz: number,
  eyeX: number,
  eyeY: number,
  eyeZ: number,
  lookDirX: number,
  lookDirY: number,
  lookDirZ: number,
  world: World,
): number {
  const originY = fy + 0.16;
  const dx = fx - eyeX;
  const dy = originY - eyeY;
  const dz = fz - eyeZ;
  const dist = Math.hypot(dx, dy, dz);
  if (dist >= FLASH_MAX_RADIUS) return 0;

  if (dist > 0.25) {
    const wall = raycastWorld(eyeX, eyeY, eyeZ, dx / dist, dy / dist, dz / dist, dist, world);
    if (wall.hit && wall.distance < dist - 0.3) return 0;
  }

  const invD = 1 / Math.max(dist, 0.001);
  const toDot = clamp((dx * lookDirX + dy * lookDirY + dz * lookDirZ) * invD, -1, 1);
  const distFactor = clamp(1 - (dist / FLASH_MAX_RADIUS) * 0.75, 0.25, 1);
  // Looking straight at the flash: full 3.1s blind; facing away: brief ~0.55s peripheral flash
  const angleFactor = toDot > 0.25 ? 0.55 + ((toDot - 0.25) / 0.75) * 0.45 : toDot > -0.15 ? 0.32 : 0.18;
  return Number((3.1 * distFactor * angleFactor).toFixed(2));
}
