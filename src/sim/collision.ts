import { clamp, dot3, len3 } from './math';
import { AabbCollider, Collider, CylinderCollider, ObbCollider, SurfaceType, World } from './world';

export interface ContactResult {
  /** Signed distance from capsule surface to collider (< 0 means penetrated). */
  signedDist: number;
  /** Outward unit normal pointing from collider toward capsule. */
  nx: number;
  ny: number;
  nz: number;
  /** Effective upward normal of the supporting face (e.g., 1.0 on flat AABB/cylinder top edges). */
  supportNy: number;
  /** True top-face Y elevation for flat-topped colliders (AABB/cylinder), or NaN for tilted OBBs. */
  surfaceTopY: number;
  surface: SurfaceType;
}

export interface SweepResult {
  hit: boolean;
  /** Safe travel fraction in [0, 1]. */
  fraction: number;
  nx: number;
  ny: number;
  nz: number;
  supportNy: number;
  surfaceTopY: number;
  surface: SurfaceType;
}

export interface RayHit {
  hit: boolean;
  distance: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  surface: SurfaceType;
}

// Reusable scratch buffers (safe because sim/ is single-threaded synchronous)
const queryScratch: Collider[] = [];
const breakpointsScratch = new Float64Array(8);

function capsuleVsAabb(
  cx: number,
  feetY: number,
  cz: number,
  height: number,
  radius: number,
  box: AabbCollider,
  out: ContactResult,
): void {
  const y0 = feetY + radius;
  const y1 = Math.max(y0, feetY + height - radius);

  // Closest Y between vertical segment [y0, y1] and [box.minY, box.maxY]
  let sy: number;
  let by: number;
  if (y1 < box.minY) {
    sy = y1;
    by = box.minY;
  } else if (y0 > box.maxY) {
    sy = y0;
    by = box.maxY;
  } else {
    const ovMin = y0 > box.minY ? y0 : box.minY;
    const ovMax = y1 < box.maxY ? y1 : box.maxY;
    sy = (ovMin + ovMax) * 0.5;
    by = sy;
  }

  const bx = clamp(cx, box.minX, box.maxX);
  const bz = clamp(cz, box.minZ, box.maxZ);

  const dx = cx - bx;
  const dy = sy - by;
  const dz = cz - bz;
  const distSq = dx * dx + dy * dy + dz * dz;

  out.surface = box.surface;

  if (distSq > 1e-12) {
    const dist = Math.sqrt(distSq);
    const inv = 1 / dist;
    out.nx = dx * inv;
    out.ny = dy * inv;
    out.nz = dz * inv;
    // Flat horizontal top face or top edge of an AABB supports standing cleanly
    out.supportNy = by >= box.maxY - 1e-5 && out.ny > 0.05 ? 1 : out.ny;
    out.surfaceTopY = box.maxY;
    out.signedDist = dist - radius;
    return;
  }

  // Segment intersects AABB interior: pick minimum push-out face
  const pNegX = cx - box.minX + radius;
  const pPosX = box.maxX - cx + radius;
  const pNegZ = cz - box.minZ + radius;
  const pPosZ = box.maxZ - cz + radius;
  const pNegY = y1 - box.minY + radius;
  const pPosY = box.maxY - y0 + radius;

  let minPush = pPosY;
  let nx = 0;
  let ny = 1;
  let nz = 0;

  if (pNegY < minPush) {
    minPush = pNegY;
    nx = 0;
    ny = -1;
    nz = 0;
  }
  if (pNegX < minPush) {
    minPush = pNegX;
    nx = -1;
    ny = 0;
    nz = 0;
  }
  if (pPosX < minPush) {
    minPush = pPosX;
    nx = 1;
    ny = 0;
    nz = 0;
  }
  if (pNegZ < minPush) {
    minPush = pNegZ;
    nx = 0;
    ny = 0;
    nz = -1;
  }
  if (pPosZ < minPush) {
    minPush = pPosZ;
    nx = 0;
    ny = 0;
    nz = 1;
  }

  out.nx = nx;
  out.ny = ny;
  out.nz = nz;
  out.supportNy = ny;
  out.surfaceTopY = box.maxY;
  out.signedDist = -minPush;
}

function capsuleVsCylinder(
  cx: number,
  feetY: number,
  cz: number,
  height: number,
  radius: number,
  cyl: CylinderCollider,
  out: ContactResult,
): void {
  const y0 = feetY + radius;
  const y1 = Math.max(y0, feetY + height - radius);

  let sy: number;
  let by: number;
  if (y1 < cyl.yMin) {
    sy = y1;
    by = cyl.yMin;
  } else if (y0 > cyl.yMax) {
    sy = y0;
    by = cyl.yMax;
  } else {
    const ovMin = y0 > cyl.yMin ? y0 : cyl.yMin;
    const ovMax = y1 < cyl.yMax ? y1 : cyl.yMax;
    sy = (ovMin + ovMax) * 0.5;
    by = sy;
  }

  const hx = cx - cyl.x;
  const hz = cz - cyl.z;
  const hDistSq = hx * hx + hz * hz;
  const hDist = Math.sqrt(hDistSq);

  let dx = 0;
  let dz = 0;
  if (hDist > cyl.radius) {
    const scale = (hDist - cyl.radius) / hDist;
    dx = hx * scale;
    dz = hz * scale;
  }
  const dy = sy - by;
  const distSq = dx * dx + dy * dy + dz * dz;

  out.surface = cyl.surface;

  if (distSq > 1e-12) {
    const dist = Math.sqrt(distSq);
    const inv = 1 / dist;
    out.nx = dx * inv;
    out.ny = dy * inv;
    out.nz = dz * inv;
    out.supportNy = by >= cyl.yMax - 1e-5 && out.ny > 0.05 ? 1 : out.ny;
    out.surfaceTopY = cyl.yMax;
    out.signedDist = dist - radius;
    return;
  }

  // Segment penetrates cylinder interior
  const pRad = cyl.radius - hDist + radius;
  const pPosY = cyl.yMax - y0 + radius;
  const pNegY = y1 - cyl.yMin + radius;

  out.surfaceTopY = cyl.yMax;
  if (pRad <= pPosY && pRad <= pNegY) {
    if (hDist > 1e-8) {
      out.nx = hx / hDist;
      out.ny = 0;
      out.nz = hz / hDist;
    } else {
      out.nx = 1;
      out.ny = 0;
      out.nz = 0;
    }
    out.supportNy = 0;
    out.signedDist = -pRad;
  } else if (pPosY <= pNegY) {
    out.nx = 0;
    out.ny = 1;
    out.nz = 0;
    out.supportNy = 1;
    out.signedDist = -pPosY;
  } else {
    out.nx = 0;
    out.ny = -1;
    out.nz = 0;
    out.supportNy = -1;
    out.signedDist = -pNegY;
  }
}

function evalSegToLocalBoxDistSq(
  t: number,
  ax: number,
  ay: number,
  az: number,
  dx: number,
  dy: number,
  dz: number,
  hx: number,
  hy: number,
  hz: number,
): number {
  const sx = ax + dx * t;
  const sy = ay + dy * t;
  const sz = az + dz * t;
  const ex = sx - clamp(sx, -hx, hx);
  const ey = sy - clamp(sy, -hy, hy);
  const ez = sz - clamp(sz, -hz, hz);
  return ex * ex + ey * ey + ez * ez;
}

function capsuleVsObb(
  cx: number,
  feetY: number,
  cz: number,
  height: number,
  radius: number,
  obb: ObbCollider,
  out: ContactResult,
): void {
  const y0 = feetY + radius;
  const y1 = Math.max(y0, feetY + height - radius);

  const ux = obb.axisX;
  const uy = obb.axisY;
  const uz = obb.axisZ;
  const hx = obb.halfExtents.x;
  const hy = obb.halfExtents.y;
  const hz = obb.halfExtents.z;

  // Transform segment endpoints P0, P1 into OBB local space
  const r0x = cx - obb.center.x;
  const r0y = y0 - obb.center.y;
  const r0z = cz - obb.center.z;

  const ax = dot3(r0x, r0y, r0z, ux.x, ux.y, ux.z);
  const ay = dot3(r0x, r0y, r0z, uy.x, uy.y, uy.z);
  const az = dot3(r0x, r0y, r0z, uz.x, uz.y, uz.z);

  const segLen = y1 - y0;
  // Since P1 - P0 = (0, segLen, 0), local delta D = segLen * (ux.y, uy.y, uz.y)
  const dx = segLen * ux.y;
  const dy = segLen * uy.y;
  const dz = segLen * uz.y;

  // Exact minimization of piecewise-quadratic convex distance² on t in [0, 1]
  let bpCount = 2;
  breakpointsScratch[0] = 0;
  breakpointsScratch[1] = 1;

  if (Math.abs(dx) > 1e-10) {
    const t1 = (-hx - ax) / dx;
    const t2 = (hx - ax) / dx;
    if (t1 > 0 && t1 < 1) breakpointsScratch[bpCount++] = t1;
    if (t2 > 0 && t2 < 1) breakpointsScratch[bpCount++] = t2;
  }
  if (Math.abs(dy) > 1e-10) {
    const t1 = (-hy - ay) / dy;
    const t2 = (hy - ay) / dy;
    if (t1 > 0 && t1 < 1) breakpointsScratch[bpCount++] = t1;
    if (t2 > 0 && t2 < 1) breakpointsScratch[bpCount++] = t2;
  }
  if (Math.abs(dz) > 1e-10) {
    const t1 = (-hz - az) / dz;
    const t2 = (hz - az) / dz;
    if (t1 > 0 && t1 < 1) breakpointsScratch[bpCount++] = t1;
    if (t2 > 0 && t2 < 1) breakpointsScratch[bpCount++] = t2;
  }

  // Insertion sort on <= 8 breakpoints
  for (let i = 1; i < bpCount; i++) {
    const val = breakpointsScratch[i]!;
    let j = i - 1;
    while (j >= 0 && breakpointsScratch[j]! > val) {
      breakpointsScratch[j + 1] = breakpointsScratch[j]!;
      j--;
    }
    breakpointsScratch[j + 1] = val;
  }

  let bestT = 0;
  let bestDistSq = evalSegToLocalBoxDistSq(0, ax, ay, az, dx, dy, dz, hx, hy, hz);
  const endDistSq = evalSegToLocalBoxDistSq(1, ax, ay, az, dx, dy, dz, hx, hy, hz);
  if (endDistSq < bestDistSq) {
    bestDistSq = endDistSq;
    bestT = 1;
  }

  for (let i = 0; i < bpCount - 1; i++) {
    const tA = breakpointsScratch[i]!;
    const tB = breakpointsScratch[i + 1]!;
    if (tB - tA < 1e-10) continue;
    const tMid = (tA + tB) * 0.5;
    const mx = ax + dx * tMid;
    const my = ay + dy * tMid;
    const mz = az + dz * tMid;

    let num = 0;
    let den = 0;
    if (mx < -hx) {
      num += (ax + hx) * dx;
      den += dx * dx;
    } else if (mx > hx) {
      num += (ax - hx) * dx;
      den += dx * dx;
    }
    if (my < -hy) {
      num += (ay + hy) * dy;
      den += dy * dy;
    } else if (my > hy) {
      num += (ay - hy) * dy;
      den += dy * dy;
    }
    if (mz < -hz) {
      num += (az + hz) * dz;
      den += dz * dz;
    } else if (mz > hz) {
      num += (az - hz) * dz;
      den += dz * dz;
    }

    const candT = den > 1e-12 ? clamp(-num / den, tA, tB) : tMid;
    const dSq = evalSegToLocalBoxDistSq(candT, ax, ay, az, dx, dy, dz, hx, hy, hz);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestT = candT;
    }
  }

  out.surface = obb.surface;

  if (bestDistSq > 1e-12) {
    const sx = ax + dx * bestT;
    const sy = ay + dy * bestT;
    const sz = az + dz * bestT;
    const qx = clamp(sx, -hx, hx);
    const qy = clamp(sy, -hy, hy);
    const qz = clamp(sz, -hz, hz);

    const dist = Math.sqrt(bestDistSq);
    const inv = 1 / dist;
    const lnx = (sx - qx) * inv;
    const lny = (sy - qy) * inv;
    const lnz = (sz - qz) * inv;

    out.nx = ux.x * lnx + uy.x * lny + uz.x * lnz;
    out.ny = ux.y * lnx + uy.y * lny + uz.y * lnz;
    out.nz = ux.z * lnx + uy.z * lny + uz.z * lnz;
    // If resting on the OBB's top (+axisY) face or top rim, report the true top-face normal Y
    out.supportNy = qy >= hy - 1e-5 && lny > 0.05 ? Math.max(out.ny, uy.y) : out.ny;
    out.surfaceTopY = uy.y > 0.999 ? obb.maxY : Number.NaN;
    out.signedDist = dist - radius;
    return;
  }

  // Segment penetrates OBB interior: exact SAT MTV over 3 face axes + 3 edge-cross axes
  const bx = ax + dx;
  const by = ay + dy;
  const bz = az + dz;

  let minPush = Number.POSITIVE_INFINITY;
  let bestLnx = 0;
  let bestLny = 1;
  let bestLnz = 0;

  const testAxis = (tx: number, ty: number, tz: number): void => {
    const l = len3(tx, ty, tz);
    if (l < 1e-8) return;
    const inv = 1 / l;
    const nx = tx * inv;
    const ny = ty * inv;
    const nz = tz * inv;

    const boxExtent = Math.abs(nx) * hx + Math.abs(ny) * hy + Math.abs(nz) * hz;
    const pA = ax * nx + ay * ny + az * nz;
    const pB = bx * nx + by * ny + bz * nz;
    const sMin = pA < pB ? pA : pB;
    const sMax = pA > pB ? pA : pB;

    const pushPos = boxExtent - sMin + radius;
    if (pushPos < minPush) {
      minPush = pushPos;
      bestLnx = nx;
      bestLny = ny;
      bestLnz = nz;
    }
    const pushNeg = boxExtent + sMax + radius;
    if (pushNeg < minPush) {
      minPush = pushNeg;
      bestLnx = -nx;
      bestLny = -ny;
      bestLnz = -nz;
    }
  };

  // Face normals
  testAxis(1, 0, 0);
  testAxis(0, 1, 0);
  testAxis(0, 0, 1);

  // Edge cross products (local axes x segment direction)
  if (segLen > 1e-6) {
    testAxis(0, -dz, dy);
    testAxis(dz, 0, -dx);
    testAxis(-dy, dx, 0);
  }

  out.nx = ux.x * bestLnx + uy.x * bestLny + uz.x * bestLnz;
  out.ny = ux.y * bestLnx + uy.y * bestLny + uz.y * bestLnz;
  out.nz = ux.z * bestLnx + uy.z * bestLny + uz.z * bestLnz;
  out.supportNy = out.ny;
  out.surfaceTopY = uy.y > 0.999 ? obb.maxY : Number.NaN;
  out.signedDist = -minPush;
}

export function capsuleVsCollider(
  cx: number,
  feetY: number,
  cz: number,
  height: number,
  radius: number,
  collider: Collider,
  out: ContactResult,
): void {
  if (collider.kind === 'aabb') {
    capsuleVsAabb(cx, feetY, cz, height, radius, collider, out);
  } else if (collider.kind === 'obb') {
    capsuleVsObb(cx, feetY, cz, height, radius, collider, out);
  } else {
    capsuleVsCylinder(cx, feetY, cz, height, radius, collider, out);
  }
}

const tempContact: ContactResult = {
  signedDist: 0,
  nx: 0,
  ny: 1,
  nz: 0,
  supportNy: 1,
  surfaceTopY: Number.NaN,
  surface: 'concrete',
};

/**
 * Sweeps a vertical capsule from (x, feetY, z) along (dx, dy, dz) against the world
 * using exact conservative advancement. Never tunnels and never snags on parallel surfaces.
 */
export function sweepCapsule(
  x: number,
  feetY: number,
  z: number,
  dx: number,
  dy: number,
  dz: number,
  height: number,
  radius: number,
  skinWidth: number,
  world: World,
): SweepResult {
  const moveLen = len3(dx, dy, dz);
  if (moveLen < 1e-7) {
    return { hit: false, fraction: 1, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
  }

  const pad = radius + skinWidth + 0.08;
  const minX = Math.min(x, x + dx) - pad;
  const maxX = Math.max(x, x + dx) + pad;
  const minY = Math.min(feetY, feetY + dy) - pad;
  const maxY = Math.max(feetY, feetY + dy) + height + pad;
  const minZ = Math.min(z, z + dz) - pad;
  const maxZ = Math.max(z, z + dz) + pad;

  world.grid.queryAabb(minX, minZ, maxX, maxZ, queryScratch);
  const count = queryScratch.length;
  if (count === 0) {
    return { hit: false, fraction: 1, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
  }

  // Filter vertical overlap in-place (quick Y reject)
  let activeCount = 0;
  for (let i = 0; i < count; i++) {
    const c = queryScratch[i]!;
    if (c.maxY >= minY && c.minY <= maxY) {
      queryScratch[activeCount++] = c;
    }
  }
  if (activeCount === 0) {
    return { hit: false, fraction: 1, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
  }

  const contactTol = skinWidth + 1e-4;
  let t = 0;

  for (let iter = 0; iter < 20; iter++) {
    const px = x + dx * t;
    const py = feetY + dy * t;
    const pz = z + dz * t;

    let minSafeDist = Number.POSITIVE_INFINITY;
    let hitFound = false;
    let hitMinDist = Number.POSITIVE_INFINITY;
    let hitNx = 0;
    let hitNy = 1;
    let hitNz = 0;
    let hitSupportNy = 1;
    let hitSurfaceTopY = Number.NaN;
    let hitSurface: SurfaceType = 'concrete';

    for (let i = 0; i < activeCount; i++) {
      const c = queryScratch[i]!;
      capsuleVsCollider(px, py, pz, height, radius, c, tempContact);
      const d = tempContact.signedDist;
      const closing = -(dx * tempContact.nx + dy * tempContact.ny + dz * tempContact.nz);

      // By convexity (AABB/OBB/Cylinder), if we are moving parallel or away from the closest point,
      // distance is monotonically non-decreasing along the ray and can never cause a hit or restrict step size.
      if (closing <= 1e-6) {
        continue;
      }

      if (d <= contactTol) {
        // Moving into this surface at fraction t
        if (d < hitMinDist) {
          hitFound = true;
          hitMinDist = d;
          hitNx = tempContact.nx;
          hitNy = tempContact.ny;
          hitNz = tempContact.nz;
          hitSupportNy = tempContact.supportNy;
          hitSurfaceTopY = tempContact.surfaceTopY;
          hitSurface = tempContact.surface;
        }
        continue;
      }

      if (d < minSafeDist) {
        minSafeDist = d;
      }
    }

    if (hitFound) {
      return {
        hit: true,
        fraction: t,
        nx: hitNx,
        ny: hitNy,
        nz: hitNz,
        supportNy: hitSupportNy,
        surfaceTopY: hitSurfaceTopY,
        surface: hitSurface,
      };
    }

    if (!Number.isFinite(minSafeDist)) {
      // No collider ahead can block us
      return { hit: false, fraction: 1, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
    }

    const stepFrac = (minSafeDist - skinWidth) / moveLen;
    if (stepFrac <= 1e-6) {
      t += Math.min(1 - t, 1e-4 / moveLen);
    } else {
      t += stepFrac;
    }

    if (t >= 1) {
      return { hit: false, fraction: 1, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
    }
  }

  return { hit: false, fraction: t, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
}

/**
 * Downward-only ground probe that prioritizes walkable support surfaces (`supportNy >= minGroundNormalY`)
 * so brushing against a wall, pillar, or angled OBB edge never masks the floor underneath and drops friction.
 */
export function sweepGround(
  x: number,
  feetY: number,
  z: number,
  maxDrop: number,
  height: number,
  radius: number,
  skinWidth: number,
  minGroundNormalY: number,
  world: World,
): SweepResult {
  if (maxDrop <= 1e-9) {
    return { hit: false, fraction: 1, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
  }

  const pad = radius + skinWidth + 0.1;
  world.grid.queryAabb(x - pad, z - pad, x + pad, z + pad, queryScratch);
  const count = queryScratch.length;
  if (count === 0) {
    return { hit: false, fraction: 1, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
  }

  const minY = feetY - maxDrop - skinWidth - 0.1;
  const maxY = feetY + height + skinWidth + 0.1;
  let activeCount = 0;
  for (let i = 0; i < count; i++) {
    const c = queryScratch[i]!;
    if (c.maxY >= minY && c.minY <= maxY) {
      queryScratch[activeCount++] = c;
    }
  }
  if (activeCount === 0) {
    return { hit: false, fraction: 1, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
  }

  const contactTol = skinWidth + 1e-4;
  let t = 0;

  for (let iter = 0; iter < 20; iter++) {
    const py = feetY - maxDrop * t;

    let minSafeDist = Number.POSITIVE_INFINITY;
    let hitFound = false;
    let hitMinDist = Number.POSITIVE_INFINITY;
    let hitNx = 0;
    let hitNy = 1;
    let hitNz = 0;
    let hitSupportNy = 1;
    let hitSurfaceTopY = Number.NaN;
    let hitSurface: SurfaceType = 'concrete';

    for (let i = 0; i < activeCount; i++) {
      const c = queryScratch[i]!;
      capsuleVsCollider(x, py, z, height, radius, c, tempContact);
      // Ignore vertical/steep side walls during ground probing so wall grazes cannot unground the player!
      if (tempContact.supportNy < minGroundNormalY) continue;

      const d = tempContact.signedDist;
      const closing = maxDrop * tempContact.ny;
      if (closing <= 1e-6) continue;

      if (d <= contactTol) {
        if (d < hitMinDist) {
          hitFound = true;
          hitMinDist = d;
          hitNx = tempContact.nx;
          hitNy = tempContact.ny;
          hitNz = tempContact.nz;
          hitSupportNy = tempContact.supportNy;
          hitSurfaceTopY = tempContact.surfaceTopY;
          hitSurface = tempContact.surface;
        }
        continue;
      }

      if (d < minSafeDist) {
        minSafeDist = d;
      }
    }

    if (hitFound) {
      return {
        hit: true,
        fraction: t,
        nx: hitNx,
        ny: hitNy,
        nz: hitNz,
        supportNy: hitSupportNy,
        surfaceTopY: hitSurfaceTopY,
        surface: hitSurface,
      };
    }

    if (!Number.isFinite(minSafeDist)) {
      return { hit: false, fraction: 1, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
    }

    const stepFrac = (minSafeDist - skinWidth) / maxDrop;
    if (stepFrac <= 1e-6) {
      t += Math.min(1 - t, 1e-4 / maxDrop);
    } else {
      t += stepFrac;
    }

    if (t >= 1) {
      return { hit: false, fraction: 1, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
    }
  }

  return { hit: false, fraction: t, nx: 0, ny: 1, nz: 0, supportNy: 1, surfaceTopY: Number.NaN, surface: 'concrete' };
}

/**
 * Resolves any residual overlap so the capsule can never become wedged in corners or seams.
 * Walkable top-surface contacts push purely vertically (+Y) so players never slide off step/box rims.
 */
export function depenetrateCapsule(
  pos: { x: number; y: number; z: number },
  height: number,
  radius: number,
  skinWidth: number,
  world: World,
): void {
  const pad = radius + skinWidth + 0.1;
  world.grid.queryAabb(pos.x - pad, pos.z - pad, pos.x + pad, pos.z + pad, queryScratch);
  const count = queryScratch.length;
  if (count === 0) return;

  const targetDist = skinWidth * 0.5;
  for (let iter = 0; iter < 4; iter++) {
    let deepest = targetDist;
    let pushNx = 0;
    let pushNy = 0;
    let pushNz = 0;
    let pushSupportNy = 0;
    let found = false;

    for (let i = 0; i < count; i++) {
      const c = queryScratch[i]!;
      if (c.maxY < pos.y - 0.1 || c.minY > pos.y + height + 0.1) continue;
      capsuleVsCollider(pos.x, pos.y, pos.z, height, radius, c, tempContact);
      if (tempContact.signedDist < deepest) {
        deepest = tempContact.signedDist;
        pushNx = tempContact.nx;
        pushNy = tempContact.ny;
        pushNz = tempContact.nz;
        pushSupportNy = tempContact.supportNy;
        found = true;
      }
    }

    if (!found) break;
    const push = targetDist - deepest + 1e-4;
    if (pushSupportNy >= 0.69 && pushNy > 0.15) {
      // Lift cleanly onto walkable floor/step/ramp instead of sliding sideways off the lip
      pos.y += push / Math.max(0.5, pushNy);
    } else {
      pos.x += pushNx * push;
      pos.y += pushNy * push;
      pos.z += pushNz * push;
    }
  }
}

/**
 * Checks whether the capsule can stand at (x, feetY, z) with `targetHeight` without overlapping solid geometry.
 */
export function hasCapsuleClearance(
  x: number,
  feetY: number,
  z: number,
  targetHeight: number,
  radius: number,
  world: World,
): boolean {
  const pad = radius + 0.05;
  world.grid.queryAabb(x - pad, z - pad, x + pad, z + pad, queryScratch);
  const minClear = 0.002;
  for (let i = 0; i < queryScratch.length; i++) {
    const c = queryScratch[i]!;
    if (c.maxY < feetY - 0.05 || c.minY > feetY + targetHeight + 0.05) continue;
    capsuleVsCollider(x, feetY, z, targetHeight, radius, c, tempContact);
    if (tempContact.signedDist < -minClear) {
      return false;
    }
  }
  return true;
}

/**
 * Sweeps a small head/camera sphere from eyeOrigin along leanDir * targetDistance
 * to prevent leaning into or seeing through walls.
 * Returns the allowed lean fraction in [0, 1].
 */
export function traceLeanClearance(
  eyeX: number,
  eyeY: number,
  eyeZ: number,
  dirX: number,
  dirZ: number,
  targetDistance: number,
  probeRadius: number,
  world: World,
): number {
  if (targetDistance <= 1e-5) return 0;
  // A sphere of radius probeRadius is a degenerate capsule of height = 2 * probeRadius
  const sweep = sweepCapsule(
    eyeX,
    eyeY - probeRadius,
    eyeZ,
    dirX * targetDistance,
    0,
    dirZ * targetDistance,
    probeRadius * 2,
    probeRadius,
    0.02,
    world,
  );
  return sweep.hit ? clamp(sweep.fraction, 0, 1) : 1;
}

/**
 * Raycast against all world geometry (AABB, OBB, Cylinder) using the spatial grid.
 */
export function raycastWorld(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  world: World,
): RayHit {
  const minX = Math.min(ox, ox + dx * maxDist);
  const maxX = Math.max(ox, ox + dx * maxDist);
  const minZ = Math.min(oz, oz + dz * maxDist);
  const maxZ = Math.max(oz, oz + dz * maxDist);

  world.grid.queryAabb(minX, minZ, maxX, maxZ, queryScratch);

  let bestT = maxDist;
  let hit = false;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;
  let bestSurface: SurfaceType = 'concrete';

  for (let i = 0; i < queryScratch.length; i++) {
    const c = queryScratch[i]!;
    if (c.kind === 'aabb') {
      const res = rayVsAabb(ox, oy, oz, dx, dy, dz, bestT, c.minX, c.minY, c.minZ, c.maxX, c.maxY, c.maxZ);
      if (res && res.t < bestT) {
        bestT = res.t;
        hit = true;
        bestNx = res.nx;
        bestNy = res.ny;
        bestNz = res.nz;
        bestSurface = c.surface;
      }
    } else if (c.kind === 'obb') {
      const rx = ox - c.center.x;
      const ry = oy - c.center.y;
      const rz = oz - c.center.z;
      const lox = dot3(rx, ry, rz, c.axisX.x, c.axisX.y, c.axisX.z);
      const loy = dot3(rx, ry, rz, c.axisY.x, c.axisY.y, c.axisY.z);
      const loz = dot3(rx, ry, rz, c.axisZ.x, c.axisZ.y, c.axisZ.z);
      const ldx = dot3(dx, dy, dz, c.axisX.x, c.axisX.y, c.axisX.z);
      const ldy = dot3(dx, dy, dz, c.axisY.x, c.axisY.y, c.axisY.z);
      const ldz = dot3(dx, dy, dz, c.axisZ.x, c.axisZ.y, c.axisZ.z);
      const res = rayVsAabb(
        lox,
        loy,
        loz,
        ldx,
        ldy,
        ldz,
        bestT,
        -c.halfExtents.x,
        -c.halfExtents.y,
        -c.halfExtents.z,
        c.halfExtents.x,
        c.halfExtents.y,
        c.halfExtents.z,
      );
      if (res && res.t < bestT) {
        bestT = res.t;
        hit = true;
        bestNx = c.axisX.x * res.nx + c.axisY.x * res.ny + c.axisZ.x * res.nz;
        bestNy = c.axisX.y * res.nx + c.axisY.y * res.ny + c.axisZ.y * res.nz;
        bestNz = c.axisX.z * res.nx + c.axisY.z * res.ny + c.axisZ.z * res.nz;
        bestSurface = c.surface;
      }
    } else {
      const res = rayVsCylinder(ox, oy, oz, dx, dy, dz, bestT, c);
      if (res && res.t < bestT) {
        bestT = res.t;
        hit = true;
        bestNx = res.nx;
        bestNy = res.ny;
        bestNz = res.nz;
        bestSurface = c.surface;
      }
    }
  }

  return {
    hit,
    distance: bestT,
    x: ox + dx * bestT,
    y: oy + dy * bestT,
    z: oz + dz * bestT,
    nx: bestNx,
    ny: bestNy,
    nz: bestNz,
    surface: bestSurface,
  };
}

function rayVsAabb(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxT: number,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): { t: number; nx: number; ny: number; nz: number } | null {
  let tMin = 0;
  let tMax = maxT;
  let nx = 0;
  let ny = 0;
  let nz = 0;

  // X slab
  if (Math.abs(dx) < 1e-10) {
    if (ox < minX || ox > maxX) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - ox) * inv;
    let t2 = (maxX - ox) * inv;
    let sign = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      sign = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      nx = sign;
      ny = 0;
      nz = 0;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  // Y slab
  if (Math.abs(dy) < 1e-10) {
    if (oy < minY || oy > maxY) return null;
  } else {
    const inv = 1 / dy;
    let t1 = (minY - oy) * inv;
    let t2 = (maxY - oy) * inv;
    let sign = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      sign = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      nx = 0;
      ny = sign;
      nz = 0;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  // Z slab
  if (Math.abs(dz) < 1e-10) {
    if (oz < minZ || oz > maxZ) return null;
  } else {
    const inv = 1 / dz;
    let t1 = (minZ - oz) * inv;
    let t2 = (maxZ - oz) * inv;
    let sign = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      sign = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      nx = 0;
      ny = 0;
      nz = sign;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  if (tMin <= 0 || tMin >= maxT) return null;
  return { t: tMin, nx, ny, nz };
}

function rayVsCylinder(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxT: number,
  cyl: CylinderCollider,
): { t: number; nx: number; ny: number; nz: number } | null {
  const rx = ox - cyl.x;
  const rz = oz - cyl.z;
  const r2 = cyl.radius * cyl.radius;

  let bestT = maxT;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let found = false;

  // Curved side
  const a = dx * dx + dz * dz;
  if (a > 1e-10) {
    const b = rx * dx + rz * dz;
    const c = rx * rx + rz * rz - r2;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / a;
      if (t > 0 && t < bestT) {
        const y = oy + dy * t;
        if (y >= cyl.yMin && y <= cyl.yMax) {
          bestT = t;
          const hx = rx + dx * t;
          const hz = rz + dz * t;
          const inv = 1 / cyl.radius;
          nx = hx * inv;
          ny = 0;
          nz = hz * inv;
          found = true;
        }
      }
    }
  }

  // Top & bottom caps
  if (Math.abs(dy) > 1e-10) {
    const tTop = (cyl.yMax - oy) / dy;
    if (tTop > 0 && tTop < bestT) {
      const hx = rx + dx * tTop;
      const hz = rz + dz * tTop;
      if (hx * hx + hz * hz <= r2) {
        bestT = tTop;
        nx = 0;
        ny = 1;
        nz = 0;
        found = true;
      }
    }
    const tBot = (cyl.yMin - oy) / dy;
    if (tBot > 0 && tBot < bestT) {
      const hx = rx + dx * tBot;
      const hz = rz + dz * tBot;
      if (hx * hx + hz * hz <= r2) {
        bestT = tBot;
        nx = 0;
        ny = -1;
        nz = 0;
        found = true;
      }
    }
  }

  return found ? { t: bestT, nx, ny, nz } : null;
}
