import { Vec3, degToRad } from './math';
import { HillZone, MapConfig, PickupKind, PickupSpawn, TimeOfDayId } from './mapgen/types';

export type SurfaceType = 'concrete' | 'metal' | 'wood' | 'gravel' | 'grass';

interface ColliderBase {
  id: number;
  surface: SurfaceType;
  color: number;
  tag?: string;
}

export interface AabbCollider extends ColliderBase {
  kind: 'aabb';
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface ObbCollider extends ColliderBase {
  kind: 'obb';
  center: Vec3;
  halfExtents: Vec3;
  /** Orthonormal local basis vectors in world space */
  axisX: Vec3;
  axisY: Vec3;
  axisZ: Vec3;
  /** Precomputed world AABB for spatial grid insertion & broadphase */
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface CylinderCollider extends ColliderBase {
  kind: 'cylinder';
  x: number;
  z: number;
  yMin: number;
  yMax: number;
  radius: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export type Collider = AabbCollider | ObbCollider | CylinderCollider;

export interface MapMarker {
  x: number;
  y: number;
  z: number;
  title: string;
  subtitle?: string;
}

export interface SpawnPoint {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export type ArmoryWeaponId =
  | 'ak47'
  | 'awm'
  | 'remington870'
  | 'mp5'
  | 'glock17'
  | 'deagle'
  | 'frag'
  | 'smoke'
  | 'flash';

export interface ArmoryPanel {
  id: string;
  weaponId: ArmoryWeaponId;
  x: number;
  y: number;
  z: number;
  /** Outward unit normal of the front face */
  nx: number;
  nz: number;
  /** Horizontal right tangent vector looking at the wall face */
  rx: number;
  rz: number;
  width: number;
  height: number;
}

export interface ArmoryWallHeader {
  id: string;
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  width: number;
}

/**
 * Exact ray-plane intersection against interactive Armory Wall weapon plaques.
 * Returns the closest front-facing panel hit within maxDist, or null.
 */
export function raycastArmoryPanels(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  panels: readonly ArmoryPanel[],
): { panel: ArmoryPanel; distance: number } | null {
  let best: ArmoryPanel | null = null;
  let bestDist = maxDist;

  for (let i = 0; i < panels.length; i++) {
    const p = panels[i]!;
    const denom = dx * p.nx + dz * p.nz;
    // Must approach the front face of the plaque
    if (denom >= -0.05) continue;

    const t = ((p.x - ox) * p.nx + (p.z - oz) * p.nz) / denom;
    if (t <= 0.1 || t >= bestDist) continue;

    const hx = ox + dx * t;
    const hy = oy + dy * t;
    const hz = oz + dz * t;

    const relX = hx - p.x;
    const relY = hy - p.y;
    const relZ = hz - p.z;

    const u = relX * p.rx + relZ * p.rz;
    if (Math.abs(u) <= p.width * 0.5 && Math.abs(relY) <= p.height * 0.5) {
      bestDist = t;
      best = p;
    }
  }

  return best ? { panel: best, distance: bestDist } : null;
}

/**
 * Uniform 2D spatial hash grid (4 m cells in XZ) for fast broadphase queries.
 * Designed to scale directly to the 320x320 m Phase 2 map.
 */
export class SpatialGrid {
  readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly cells = new Map<number, Collider[]>();
  private readonly stampById: Uint32Array;
  private stamp = 0;

  constructor(colliders: readonly Collider[], cellSize = 4) {
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
    let maxId = 0;
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i]!;
      if (c.id > maxId) maxId = c.id;
    }
    this.stampById = new Uint32Array(maxId + 1);

    for (let i = 0; i < colliders.length; i++) {
      this.insert(colliders[i]!);
    }
  }

  private cellKey(cx: number, cz: number): number {
    // Supports grid coords in [-32768, 32767] -> +/- 131 km at 4 m cells
    return ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
  }

  private insert(c: Collider): void {
    const minCx = Math.floor(c.minX * this.invCellSize);
    const maxCx = Math.floor(c.maxX * this.invCellSize);
    const minCz = Math.floor(c.minZ * this.invCellSize);
    const maxCz = Math.floor(c.maxZ * this.invCellSize);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const key = this.cellKey(cx, cz);
        let list = this.cells.get(key);
        if (!list) {
          list = [];
          this.cells.set(key, list);
        }
        list.push(c);
      }
    }
  }

  queryAabb(minX: number, minZ: number, maxX: number, maxZ: number, out: Collider[]): void {
    out.length = 0;
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.stampById.fill(0);
      this.stamp = 1;
    }

    const minCx = Math.floor(minX * this.invCellSize);
    const maxCx = Math.floor(maxX * this.invCellSize);
    const minCz = Math.floor(minZ * this.invCellSize);
    const maxCz = Math.floor(maxZ * this.invCellSize);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const list = this.cells.get(this.cellKey(cx, cz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const c = list[i]!;
          if (this.stampById[c.id] === this.stamp) continue;
          this.stampById[c.id] = this.stamp;
          if (c.maxX < minX || c.minX > maxX || c.maxZ < minZ || c.minZ > maxZ) continue;
          out.push(c);
        }
      }
    }
  }
}

export interface WorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface World {
  readonly name: string;
  readonly colliders: readonly Collider[];
  readonly grid: SpatialGrid;
  readonly spawn: SpawnPoint;
  readonly blueSpawns: readonly SpawnPoint[];
  readonly redSpawns: readonly SpawnPoint[];
  readonly ffaSpawns: readonly SpawnPoint[];
  readonly duelSpawns: readonly [SpawnPoint, SpawnPoint];
  readonly pickups: readonly PickupSpawn[];
  readonly hillZones: readonly HillZone[];
  readonly markers: readonly MapMarker[];
  readonly armoryPanels: readonly ArmoryPanel[];
  readonly armoryHeaders: readonly ArmoryWallHeader[];
  readonly timeOfDay: TimeOfDayId;
  readonly mapConfig?: MapConfig;
  readonly bounds: WorldBounds;
}

export interface WorldBuildOptions {
  ffaSpawns?: readonly SpawnPoint[];
  duelSpawns?: readonly [SpawnPoint, SpawnPoint];
  timeOfDay?: TimeOfDayId;
  mapConfig?: MapConfig;
  bounds?: WorldBounds;
}

export class WorldBuilder {
  private nextId = 1;
  private nextPickupId = 1;
  private nextHillId = 1;
  private nextArmoryId = 1;
  readonly colliders: Collider[] = [];
  readonly markers: MapMarker[] = [];
  readonly pickups: PickupSpawn[] = [];
  readonly hillZones: HillZone[] = [];
  readonly armoryPanels: ArmoryPanel[] = [];
  readonly armoryHeaders: ArmoryWallHeader[] = [];

  addAabb(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): AabbCollider {
    const c: AabbCollider = {
      kind: 'aabb',
      id: this.nextId++,
      minX: Math.min(minX, maxX),
      minY: Math.min(minY, maxY),
      minZ: Math.min(minZ, maxZ),
      maxX: Math.max(minX, maxX),
      maxY: Math.max(minY, maxY),
      maxZ: Math.max(minZ, maxZ),
      surface,
      color,
      tag,
    };
    this.colliders.push(c);
    return c;
  }

  addBoxCenter(
    cx: number,
    baseY: number,
    cz: number,
    width: number,
    height: number,
    depth: number,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): AabbCollider {
    return this.addAabb(
      cx - width * 0.5,
      baseY,
      cz - depth * 0.5,
      cx + width * 0.5,
      baseY + height,
      cz + depth * 0.5,
      surface,
      color,
      tag,
    );
  }

  addObb(
    center: Vec3,
    halfExtents: Vec3,
    axisX: Vec3,
    axisY: Vec3,
    axisZ: Vec3,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): ObbCollider {
    const ex =
      Math.abs(axisX.x) * halfExtents.x +
      Math.abs(axisY.x) * halfExtents.y +
      Math.abs(axisZ.x) * halfExtents.z;
    const ey =
      Math.abs(axisX.y) * halfExtents.x +
      Math.abs(axisY.y) * halfExtents.y +
      Math.abs(axisZ.y) * halfExtents.z;
    const ez =
      Math.abs(axisX.z) * halfExtents.x +
      Math.abs(axisY.z) * halfExtents.y +
      Math.abs(axisZ.z) * halfExtents.z;

    const c: ObbCollider = {
      kind: 'obb',
      id: this.nextId++,
      center,
      halfExtents,
      axisX,
      axisY,
      axisZ,
      minX: center.x - ex,
      minY: center.y - ey,
      minZ: center.z - ez,
      maxX: center.x + ex,
      maxY: center.y + ey,
      maxZ: center.z + ez,
      surface,
      color,
      tag,
    };
    this.colliders.push(c);
    return c;
  }

  /**
   * Builds a sloped ramp whose top surface starts flush at (startX, baseY, startZ)
   * and climbs along `yawRad` (0 = -Z, +PI/2 = -X, PI = +Z, -PI/2 = +X) by `run`
   * horizontally and `rise` vertically.
   */
  addRamp(
    startX: number,
    baseY: number,
    startZ: number,
    yawRad: number,
    width: number,
    run: number,
    rise: number,
    thickness: number,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): ObbCollider {
    const slopeLen = Math.sqrt(run * run + rise * rise);
    const cosSlope = run / slopeLen;
    const sinSlope = rise / slopeLen;

    // Horizontal forward & right unit vectors for yawRad
    const fx = -Math.sin(yawRad);
    const fz = -Math.cos(yawRad);
    const rx = Math.cos(yawRad);
    const rz = -Math.sin(yawRad);

    // Right-handed local axes of the ramp OBB (det = +1):
    // axisX = width direction (right)
    // axisY = outward surface normal of the ramp top face
    // axisZ = cross(axisX, axisY) = down-slope direction along ramp surface
    const axisX: Vec3 = { x: rx, y: 0, z: rz };
    const axisY: Vec3 = { x: -fx * sinSlope, y: cosSlope, z: -fz * sinSlope };
    const axisZ: Vec3 = { x: -fx * cosSlope, y: -sinSlope, z: -fz * cosSlope };

    // Top-surface midpoint sits at start + 0.5*run*forward + 0.5*rise*up
    const topMidX = startX + fx * (run * 0.5);
    const topMidY = baseY + rise * 0.5;
    const topMidZ = startZ + fz * (run * 0.5);

    // Shift center downward along -axisY by half thickness so the top face meets baseY cleanly
    const halfT = thickness * 0.5;
    const center: Vec3 = {
      x: topMidX - axisY.x * halfT,
      y: topMidY - axisY.y * halfT,
      z: topMidZ - axisY.z * halfT,
    };

    return this.addObb(
      center,
      { x: width * 0.5, y: halfT, z: slopeLen * 0.5 },
      axisX,
      axisY,
      axisZ,
      surface,
      color,
      tag,
    );
  }

  /** Vertical box rotated around Y by yawRad. */
  addRotatedBox(
    cx: number,
    baseY: number,
    cz: number,
    width: number,
    height: number,
    depth: number,
    yawRad: number,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): ObbCollider {
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);
    const axisX: Vec3 = { x: cosY, y: 0, z: -sinY };
    const axisY: Vec3 = { x: 0, y: 1, z: 0 };
    const axisZ: Vec3 = { x: sinY, y: 0, z: cosY };
    return this.addObb(
      { x: cx, y: baseY + height * 0.5, z: cz },
      { x: width * 0.5, y: height * 0.5, z: depth * 0.5 },
      axisX,
      axisY,
      axisZ,
      surface,
      color,
      tag,
    );
  }

  addCylinder(
    x: number,
    yMin: number,
    z: number,
    radius: number,
    height: number,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): CylinderCollider {
    const c: CylinderCollider = {
      kind: 'cylinder',
      id: this.nextId++,
      x,
      z,
      yMin,
      yMax: yMin + height,
      radius,
      minX: x - radius,
      minY: yMin,
      minZ: z - radius,
      maxX: x + radius,
      maxY: yMin + height,
      maxZ: z + radius,
      surface,
      color,
      tag,
    };
    this.colliders.push(c);
    return c;
  }

  addMarker(x: number, y: number, z: number, title: string, subtitle?: string): void {
    this.markers.push({ x, y, z, title, subtitle });
  }

  addPickup(kind: PickupKind, x: number, y: number, z: number): PickupSpawn {
    const p: PickupSpawn = { id: this.nextPickupId++, kind, x, y, z };
    this.pickups.push(p);
    return p;
  }

  addHillZone(name: string, x: number, y: number, z: number, radius = 6.5): HillZone {
    const h: HillZone = { id: this.nextHillId++, name, x, y, z, radius };
    this.hillZones.push(h);
    return h;
  }

  /**
   * Mounts a complete 9-weapon interactive Armory Rack (4 Primaries + 2 Sidearms + 3 Grenades)
   * flush against a wall face at (cx, baseY, cz) with outward face normal (nx, nz).
   */
  addArmoryWall(cx: number, baseY: number, cz: number, nx: number, nz: number): void {
    const wallIdx = this.nextArmoryId++;
    const nLen = Math.hypot(nx, nz) || 1;
    const unx = nx / nLen;
    const unz = nz / nLen;
    // Viewer-right tangent when facing the wall (looking along -normal): cross(up, normal) = (unz, 0, -unx)
    const rx = unz;
    const rz = -unx;

    // Header sign above the 2 weapon rows
    this.armoryHeaders.push({
      id: `armory-hdr-${wallIdx}`,
      x: cx,
      y: baseY + 3.12,
      z: cz,
      nx: unx,
      nz: unz,
      width: 7.4,
    });

    // Top row: 4 Primary Weapons (centered across 7.2 m width)
    const primaries: readonly ArmoryWeaponId[] = ['ak47', 'awm', 'remington870', 'mp5'];
    const pW = 1.66;
    const pH = 0.78;
    const pGap = 0.18;
    const pStart = -((primaries.length - 1) * (pW + pGap)) * 0.5;
    for (let i = 0; i < primaries.length; i++) {
      const u = pStart + i * (pW + pGap);
      this.armoryPanels.push({
        id: `armory-${wallIdx}-${primaries[i]}`,
        weaponId: primaries[i]!,
        x: cx + rx * u,
        y: baseY + 2.34,
        z: cz + rz * u,
        nx: unx,
        nz: unz,
        rx,
        rz,
        width: pW,
        height: pH,
      });
    }

    // Bottom row: 2 Sidearms + 3 Tactical Grenades (centered across 7.2 m width)
    const lower: readonly ArmoryWeaponId[] = ['glock17', 'deagle', 'frag', 'smoke', 'flash'];
    const sW = 1.32;
    const sH = 0.78;
    const sGap = 0.16;
    const sStart = -((lower.length - 1) * (sW + sGap)) * 0.5;
    for (let i = 0; i < lower.length; i++) {
      const u = sStart + i * (sW + sGap);
      this.armoryPanels.push({
        id: `armory-${wallIdx}-${lower[i]}`,
        weaponId: lower[i]!,
        x: cx + rx * u,
        y: baseY + 1.34,
        z: cz + rz * u,
        nx: unx,
        nz: unz,
        rx,
        rz,
        width: sW,
        height: sH,
      });
    }
  }

  build(
    name: string,
    spawn: SpawnPoint,
    blueSpawns: readonly SpawnPoint[] = [spawn],
    redSpawns: readonly SpawnPoint[] = [spawn],
    options: WorldBuildOptions = {},
  ): World {
    let minX = -30;
    let maxX = 30;
    let minZ = -30;
    let maxZ = 30;
    if (options.bounds) {
      minX = options.bounds.minX;
      maxX = options.bounds.maxX;
      minZ = options.bounds.minZ;
      maxZ = options.bounds.maxZ;
    } else if (this.colliders.length > 0) {
      minX = Infinity;
      maxX = -Infinity;
      minZ = Infinity;
      maxZ = -Infinity;
      for (let i = 0; i < this.colliders.length; i++) {
        const c = this.colliders[i]!;
        if (c.minX < minX) minX = c.minX;
        if (c.maxX > maxX) maxX = c.maxX;
        if (c.minZ < minZ) minZ = c.minZ;
        if (c.maxZ > maxZ) maxZ = c.maxZ;
      }
    }

    const ffaSpawns =
      options.ffaSpawns && options.ffaSpawns.length > 0
        ? options.ffaSpawns
        : [...redSpawns, ...blueSpawns];

    const duelSpawns: readonly [SpawnPoint, SpawnPoint] = options.duelSpawns ?? [
      redSpawns[0] ?? spawn,
      blueSpawns[0] ?? spawn,
    ];

    const hillZones: readonly HillZone[] =
      this.hillZones.length > 0
        ? this.hillZones
        : [{ id: 1, name: 'CENTER HILL', x: 0, y: 0, z: 0, radius: 6.5 }];

    return {
      name,
      colliders: this.colliders,
      grid: new SpatialGrid(this.colliders, 4),
      spawn,
      blueSpawns,
      redSpawns,
      ffaSpawns,
      duelSpawns,
      pickups: this.pickups,
      hillZones,
      markers: this.markers,
      armoryPanels: this.armoryPanels,
      armoryHeaders: this.armoryHeaders,
      timeOfDay: options.timeOfDay ?? 'noon',
      mapConfig: options.mapConfig,
      bounds: { minX, maxX, minZ, maxZ },
    };
  }
}

/**
 * Builds the Phase 1 Movement Test Box Map:
 * - Central counter-strafe & strafe-timing plaza
 * - Stairs & step-height gallery (0.20 m, 0.38 m walkable, 0.46 m jump curb)
 * - Ramp & slope lab (20°, 35°, 44° walkable, 52° unwalkable)
 * - Jump & crouch-jump course (0.60 m, 0.80 m, 1.15 m, 1.25 m + elevated catwalk)
 * - Crouch tunnel & low-ceiling clearance test (1.50 m & 1.38 m)
 * - Lean / peek arena (walls, cover boxes, angled OBB peek slits)
 * - Geometry stress-test corner (cylinders, acute 45° V-wedge, tight corridors)
 * - Surface footstep strips (concrete, metal, wood, gravel, grass)
 */
export function createTestBoxMap(
  timeOfDay: TimeOfDayId = 'noon',
  pickupsEnabled = true,
): World {
  const b = new WorldBuilder();

  // Palette (clean, tactical architectural greybox + accent strips)
  const C_FLOOR = 0x525864;
  const C_WALL = 0x3b414c;
  const C_TRIM = 0x2d333d;
  const C_WOOD = 0xa97b4f;
  const C_METAL = 0x697c8f;
  const C_CONCRETE = 0x8b9099;
  const C_ACCENT_BLUE = 0x4b83c3;
  const C_ACCENT_ORANGE = 0xd97938;
  const C_ACCENT_GREEN = 0x588a5e;
  const C_ACCENT_RED = 0xb84c4c;
  const C_GRAVEL = 0x7a756b;

  // --- Main arena floor (72 x 72 m) & perimeter walls ---
  b.addAabb(-36, -1.0, -36, 36, 0, 36, 'concrete', C_FLOOR, 'floor');
  const wallH = 6.5;
  b.addAabb(-36.5, 0, -36.5, 36.5, wallH, -35.5, 'concrete', C_WALL, 'wall-n');
  b.addAabb(-36.5, 0, 35.5, 36.5, wallH, 36.5, 'concrete', C_WALL, 'wall-s');
  b.addAabb(-36.5, 0, -35.5, -35.5, wallH, 35.5, 'concrete', C_WALL, 'wall-w');
  b.addAabb(35.5, 0, -35.5, 36.5, wallH, 35.5, 'concrete', C_WALL, 'wall-e');

  // --- 1. Surface Footstep Strips (right in front of spawn, south-central) ---
  // Raised by only 0.015 m (well below step height) so footsteps register each surface
  const stripZ0 = 6.0;
  const stripZ1 = 12.0;
  const strips: Array<{ x0: number; x1: number; surface: SurfaceType; color: number; label: string }> = [
    { x0: -10, x1: -6, surface: 'concrete', color: 0x7f858f, label: 'CONCRETE' },
    { x0: -6, x1: -2, surface: 'metal', color: C_METAL, label: 'METAL' },
    { x0: -2, x1: 2, surface: 'wood', color: C_WOOD, label: 'WOOD' },
    { x0: 2, x1: 6, surface: 'gravel', color: C_GRAVEL, label: 'GRAVEL' },
    { x0: 6, x1: 10, surface: 'grass', color: C_ACCENT_GREEN, label: 'GRASS' },
  ];
  for (const s of strips) {
    b.addAabb(s.x0, 0, stripZ0, s.x1, 0.02, stripZ1, s.surface, s.color, `surface-${s.surface}`);
  }
  b.addMarker(0, 1.8, 9.0, 'FOOTSTEP SURFACES', 'Concrete · Metal · Wood · Gravel · Grass');

  // --- 2. Central Counter-Strafe & Firing Range Lane (z = -6..-35) ---
  b.addBoxCenter(-4.8, 0, -6.0, 0.9, 2.6, 0.9, 'concrete', C_ACCENT_BLUE, 'strafe-pillar-l');
  b.addBoxCenter(5.8, 0, -6.0, 0.9, 2.6, 0.9, 'concrete', C_ACCENT_BLUE, 'strafe-pillar-r');
  b.addMarker(0.5, 3.2, -6.0, 'FIRING RANGE', '1: AK-Vandal · 2: Glock-17 · RMB: ADS · R: Reload');

  // Firing-line distance floor strips (10m, 20m, 28m from z = -6 firing line)
  b.addAabb(-4.5, 0, -6.15, 5.5, 0.012, -5.85, 'concrete', C_ACCENT_ORANGE, 'range-line-0m');
  b.addAabb(-4.5, 0, -16.12, 5.5, 0.012, -15.88, 'concrete', C_ACCENT_BLUE, 'range-line-10m');
  b.addAabb(-4.5, 0, -26.12, 5.5, 0.012, -25.88, 'concrete', C_ACCENT_BLUE, 'range-line-20m');
  b.addAabb(-4.5, 0, -33.62, 5.5, 0.012, -33.38, 'concrete', C_ACCENT_BLUE, 'range-line-28m');

  // Dedicated high-contrast Recoil Spray Wall (~11.5m from firing line)
  b.addBoxCenter(-5.3, 0, -17.5, 3.4, 3.2, 0.35, 'concrete', 0xdce2ea, 'spray-wall');
  b.addMarker(-5.3, 3.7, -17.5, 'SPRAY PATTERN WALL', 'Spray 30 AK rounds · bullet holes stay painted');

  // Head-glitch cover box in front of the 15m dummy at (5.2, -20.6)
  b.addBoxCenter(5.2, 0, -19.2, 1.8, 1.32, 0.7, 'wood', C_WOOD, 'range-headglitch-cover');
  b.addMarker(5.2, 2.5, -19.2, 'HEAD-GLITCH COVER', '15m · head hitbox exposed');

  // --- 3. Ramp & Slope Lab (North-West: x = -28..-8, z = -28..-14) ---
  // All ramps climb toward -Z (yaw = 0) onto a landing platform (or back wall)
  const rampSpecs: Array<{ x: number; angleDeg: number; run: number; surface: SurfaceType; color: number; label: string }> = [
    { x: -24, angleDeg: 20, run: 6.0, surface: 'wood', color: C_WOOD, label: '20° WALK' },
    { x: -19, angleDeg: 35, run: 5.0, surface: 'concrete', color: C_CONCRETE, label: '35° WALK' },
    { x: -14, angleDeg: 44, run: 4.0, surface: 'metal', color: C_ACCENT_BLUE, label: '44° LIMIT' },
    { x: -9, angleDeg: 52, run: 3.2, surface: 'concrete', color: C_ACCENT_RED, label: '52° SLIDE' },
  ];

  for (const r of rampSpecs) {
    const rise = Math.tan(degToRad(r.angleDeg)) * r.run;
    b.addRamp(r.x, 0, -16, 0, 3.4, r.run, rise, 0.45, r.surface, r.color, `ramp-${r.angleDeg}`);
    // Top landing deck behind each walkable ramp
    b.addAabb(r.x - 1.7, 0, -16 - r.run - 3.0, r.x + 1.7, rise, -16 - r.run, r.surface, C_TRIM, `ramp-deck-${r.angleDeg}`);
    b.addMarker(r.x, rise + 1.1, -16 - r.run * 0.5, r.label, `max slope 46°`);
  }
  // Connect the 3 walkable ramp decks at z = -25..-22 with a cross-walkway? Keep decks distinct so each height is clear.

  // --- 4. Stairs & Step-Height Gallery (North-East: x = 6..26, z = -28..-14) ---
  // A) Smooth stairs: 10 steps × 0.20 m rise = 2.0 m total
  const stairX = 10;
  for (let i = 0; i < 10; i++) {
    const stepTop = (i + 1) * 0.2;
    const zNear = -15 - i * 0.42;
    const zFar = -15 - (i + 1) * 0.42;
    b.addAabb(stairX - 1.8, 0, zFar, stairX + 1.8, stepTop, zNear, 'concrete', i % 2 === 0 ? C_CONCRETE : 0x7c828c, 'stair-20cm');
  }
  b.addAabb(stairX - 1.8, 0, -23.5, stairX + 1.8, 2.0, -19.2, 'concrete', C_TRIM, 'stair-20cm-deck');
  b.addMarker(stairX, 3.0, -17.5, 'STAIRS · 0.20 m', 'Smooth step-up & ground-snap down');

  // B) Tall step test: 5 steps × 0.38 m rise (just under 0.40 m max step height!)
  const tallStairX = 16;
  for (let i = 0; i < 5; i++) {
    const stepTop = (i + 1) * 0.38;
    const zNear = -15 - i * 0.85;
    const zFar = -15 - (i + 1) * 0.85;
    b.addAabb(tallStairX - 1.8, 0, zFar, tallStairX + 1.8, stepTop, zNear, 'metal', C_ACCENT_BLUE, 'stair-38cm');
  }
  b.addAabb(tallStairX - 1.8, 0, -23.5, tallStairX + 1.8, 1.9, -19.25, 'metal', C_TRIM, 'stair-38cm-deck');
  b.addMarker(tallStairX, 3.0, -17.5, 'STEP LIMIT · 0.38 m', 'Walks up without jumping (limit 0.40 m)');

  // C) Blocked curb test: 0.46 m step (above 0.40 m limit -> must jump)
  const curbX = 22;
  b.addAabb(curbX - 1.8, 0, -21.0, curbX + 1.8, 0.46, -15.0, 'concrete', C_ACCENT_RED, 'curb-46cm');
  b.addMarker(curbX, 1.8, -17.5, 'CURB · 0.46 m', 'Blocked (> 0.40 m) · requires jump');

  // --- 5. Jump & Crouch-Jump Course (South-East: x = 14..30, z = 4..26) ---
  const jumpBoxes: Array<{ x: number; z: number; h: number; color: number; label: string }> = [
    { x: 16, z: 14, h: 0.6, color: C_ACCENT_GREEN, label: '0.60 m JUMP' },
    { x: 20, z: 14, h: 0.8, color: C_ACCENT_BLUE, label: '0.80 m MAX JUMP' },
    { x: 24.5, z: 14, h: 1.15, color: C_ACCENT_ORANGE, label: '1.15 m CROUCH-JUMP' },
    { x: 29.0, z: 14, h: 1.25, color: C_ACCENT_RED, label: '1.25 m TIGHT CJ' },
  ];
  for (const jb of jumpBoxes) {
    b.addBoxCenter(jb.x, 0, jb.z, 2.8, jb.h, 2.8, 'wood', jb.color, `jump-box-${jb.h}`);
    b.addMarker(jb.x, jb.h + 1.0, jb.z, jb.label);
  }
  // Elevated metal catwalk reached from crouch-jump boxes
  b.addAabb(15, 1.25, 19.0, 30.5, 1.45, 22.0, 'metal', C_METAL, 'catwalk-deck');
  b.addBoxCenter(16.0, 0, 20.5, 0.4, 1.25, 0.4, 'metal', C_TRIM);
  b.addBoxCenter(29.5, 0, 20.5, 0.4, 1.25, 0.4, 'metal', C_TRIM);
  // Ramp back down from catwalk (flush with x = 15.0..17.8)
  b.addRamp(16.4, 0, 25.5, 0, 2.8, 3.5, 1.45, 0.35, 'metal', C_METAL, 'catwalk-ramp');

  // --- 6. Crouch Tunnel & Ceiling Clearance (South: x = -12..6, z = 19..30) ---
  // Tunnel A: 1.50 m ceiling (standing = 1.80 m blocked, crouched = 1.30 m passes)
  b.addAabb(-8.0, 0, 20.0, -7.2, 2.6, 29.0, 'concrete', C_WALL);
  b.addAabb(-3.8, 0, 20.0, -3.0, 2.6, 29.0, 'concrete', C_WALL);
  b.addAabb(-8.0, 1.5, 20.0, -3.0, 2.6, 29.0, 'concrete', C_ACCENT_ORANGE, 'crouch-ceiling-150');
  b.addMarker(-5.5, 3.3, 20.0, 'CROUCH TUNNEL · 1.50 m', 'Release Ctrl inside — stays crouched until clear');

  // Tunnel B: 1.38 m tight vent
  b.addAabb(-1.0, 0, 20.0, -0.3, 2.4, 27.0, 'metal', C_TRIM);
  b.addAabb(2.3, 0, 20.0, 3.0, 2.4, 27.0, 'metal', C_TRIM);
  b.addAabb(-1.0, 1.38, 20.0, 3.0, 2.4, 27.0, 'metal', C_METAL, 'crouch-ceiling-138');
  b.addMarker(1.0, 3.1, 20.0, 'TIGHT VENT · 1.38 m', 'Metal duct');

  // --- 7. Lean / Peek Arena (West: x = -30..-14, z = -6..18) ---
  // Doorway peek wall
  b.addAabb(-22.0, 0, 0.0, -21.2, 3.2, 4.2, 'concrete', C_CONCRETE, 'peek-wall-1');
  b.addAabb(-22.0, 0, 5.8, -21.2, 3.2, 10.0, 'concrete', C_CONCRETE, 'peek-wall-2');
  b.addAabb(-22.0, 2.4, 4.2, -21.2, 3.2, 5.8, 'concrete', C_TRIM, 'peek-lintel');
  // Head-glitch & lean crates
  b.addBoxCenter(-17.5, 0, 2.0, 1.4, 1.25, 1.4, 'wood', C_WOOD, 'cover-low');
  b.addBoxCenter(-17.5, 0, 7.5, 1.4, 1.65, 1.4, 'wood', C_WOOD, 'cover-high');
  // Angled OBB peek cover walls (rotated 30°)
  b.addRotatedBox(-26.5, 0, 5.0, 0.5, 2.6, 5.0, degToRad(30), 'concrete', C_ACCENT_BLUE, 'peek-obb-1');
  b.addRotatedBox(-26.5, 0, 12.5, 0.5, 2.6, 5.0, degToRad(-30), 'concrete', C_ACCENT_BLUE, 'peek-obb-2');
  b.addMarker(-21.6, 3.9, 5.0, 'LEAN / PEEK ARENA', 'Press Q / E near walls — camera blocks cleanly');

  // --- 8. Geometry Stress-Test Corner (East: x = 15..32, z = -8..6) ---
  // Cylinders (pillars)
  b.addCylinder(19.0, 0, -4.0, 0.65, 3.5, 'concrete', C_CONCRETE, 'cyl-1');
  b.addCylinder(22.5, 0, -4.0, 0.9, 3.5, 'metal', C_METAL, 'cyl-2');
  b.addCylinder(26.0, 0, -4.0, 0.45, 3.5, 'wood', C_WOOD, 'cyl-3');

  // Acute 45° V-wedge made from two OBBs meeting at a tight seam (classic stuck-player trap!)
  b.addRotatedBox(23.5, 0, 2.8, 0.4, 2.8, 5.2, degToRad(22.5), 'concrete', C_ACCENT_ORANGE, 'wedge-a');
  b.addRotatedBox(23.5, 0, 0.2, 0.4, 2.8, 5.2, degToRad(-22.5), 'concrete', C_ACCENT_ORANGE, 'wedge-b');

  // Tight 1.05 m alley between two boxes (bean diameter is 0.70 m -> clean pass)
  b.addBoxCenter(29.0, 0, -1.5, 1.6, 2.6, 5.0, 'concrete', C_CONCRETE, 'alley-l');
  b.addBoxCenter(31.65, 0, -1.5, 1.6, 2.6, 5.0, 'concrete', C_CONCRETE, 'alley-r');
  b.addMarker(23.0, 4.1, -1.0, 'GEOMETRY STRESS TEST', 'Cylinders · 45° V-wedge · tight alley');

  // --- 9. Interactive Armory Weapon-Switch Wall (right beside spawn & firing line, facing West) ---
  b.addAabb(11.4, 0, -5.6, 12.0, 3.7, 2.8, 'metal', 0x262d38, 'armory-wall');
  b.addArmoryWall(11.36, 0, -1.4, -1, 0);

  if (pickupsEnabled) {
    b.addPickup('health', -4.5, 0, -4.5);
    b.addPickup('ammo', 4.5, 0, -4.5);
  }

  return b.build(
    'BSGO Firing & Movement Range',
    {
      x: 0,
      y: 0,
      z: 3.0,
      yaw: 0, // facing -Z toward counter-strafe lane & stairs/ramps
    },
    undefined,
    undefined,
    { timeOfDay },
  );
}
