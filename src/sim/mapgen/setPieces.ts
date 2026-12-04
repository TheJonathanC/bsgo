import { degToRad } from '../math';
import { SpawnPoint, SurfaceType, WorldBuilder } from '../world';
import { PickupKind } from './types';

export const CELL_SIZE = 36;
export const CELL_HALF = CELL_SIZE * 0.5; // 18 m
export const PORTAL_HALF_WIDTH = 5.0; // 10 m wide clear passageways between adjacent cells

export type SetPieceId =
  | 'spawn_courtyard'
  | 'industrial_yard'
  | 'city_block'
  | 'ruined_courtyard'
  | 'central_plaza'
  | 'warehouse_mezzanine'
  | 'market_alley';

export const COMBAT_SET_PIECES: readonly SetPieceId[] = [
  'industrial_yard',
  'city_block',
  'ruined_courtyard',
  'warehouse_mezzanine',
  'market_alley',
];

export interface SetPieceOutput {
  teamSpawns: SpawnPoint[];
  ffaSpawns: SpawnPoint[];
  duelSpawns: SpawnPoint[];
  hillCandidate: { name: string; x: number; y: number; z: number; radius: number } | null;
}

/**
 * Rotation-aware local-to-world geometry builder for a 36x36 m cell centered at (originX, 0, originZ).
 * Local coordinates lie in [-18, +18] x [0, +H] x [-18, +18].
 * `rotQuarter` in {0, 1, 2, 3} rotates clockwise around Y by 0°, 90°, 180°, 270°.
 */
class CellBuilder {
  private readonly cos: number;
  private readonly sin: number;
  private readonly rotRad: number;

  constructor(
    private readonly wb: WorldBuilder,
    private readonly ox: number,
    private readonly oz: number,
    private readonly rotQuarter: 0 | 1 | 2 | 3,
    private readonly pickupsEnabled: boolean,
  ) {
    this.rotRad = (rotQuarter * Math.PI) / 2;
    this.cos = Math.round(Math.cos(this.rotRad));
    this.sin = Math.round(Math.sin(this.rotRad));
  }

  toWorld(lx: number, lz: number): { x: number; z: number } {
    return {
      x: this.ox + lx * this.cos + lz * this.sin,
      z: this.oz - lx * this.sin + lz * this.cos,
    };
  }

  toWorldYaw(localYaw: number): number {
    return localYaw - this.rotRad;
  }

  box(
    lx: number,
    baseY: number,
    lz: number,
    w: number,
    h: number,
    d: number,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): void {
    const p = this.toWorld(lx, lz);
    const swap = this.rotQuarter === 1 || this.rotQuarter === 3;
    this.wb.addBoxCenter(p.x, baseY, p.z, swap ? d : w, h, swap ? w : d, surface, color, tag);
  }

  aabb(
    minLx: number,
    minY: number,
    minLz: number,
    maxLx: number,
    maxY: number,
    maxLz: number,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): void {
    const p1 = this.toWorld(minLx, minLz);
    const p2 = this.toWorld(maxLx, maxLz);
    this.wb.addAabb(
      Math.min(p1.x, p2.x),
      minY,
      Math.min(p1.z, p2.z),
      Math.max(p1.x, p2.x),
      maxY,
      Math.max(p1.z, p2.z),
      surface,
      color,
      tag,
    );
  }

  rotatedBox(
    lx: number,
    baseY: number,
    lz: number,
    w: number,
    h: number,
    d: number,
    localYawRad: number,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): void {
    const p = this.toWorld(lx, lz);
    this.wb.addRotatedBox(p.x, baseY, p.z, w, h, d, this.toWorldYaw(localYawRad), surface, color, tag);
  }

  ramp(
    startLx: number,
    baseY: number,
    startLz: number,
    localYawRad: number,
    width: number,
    run: number,
    rise: number,
    thickness: number,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): void {
    const p = this.toWorld(startLx, startLz);
    this.wb.addRamp(
      p.x,
      baseY,
      p.z,
      this.toWorldYaw(localYawRad),
      width,
      run,
      rise,
      thickness,
      surface,
      color,
      tag,
    );
  }

  cylinder(
    lx: number,
    yMin: number,
    lz: number,
    radius: number,
    height: number,
    surface: SurfaceType,
    color: number,
    tag?: string,
  ): void {
    const p = this.toWorld(lx, lz);
    this.wb.addCylinder(p.x, yMin, p.z, radius, height, surface, color, tag);
  }

  stairs(
    startLx: number,
    baseY: number,
    startLz: number,
    dir: 'north' | 'south' | 'east' | 'west',
    width: number,
    steps: number,
    stepRise: number,
    stepTread: number,
    surface: SurfaceType,
    colorA: number,
    colorB: number,
  ): void {
    for (let i = 0; i < steps; i++) {
      const topY = baseY + (i + 1) * stepRise;
      const col = i % 2 === 0 ? colorA : colorB;
      if (dir === 'north') {
        const zNear = startLz - i * stepTread;
        const zFar = startLz - (i + 1) * stepTread;
        this.aabb(startLx - width * 0.5, baseY, zFar, startLx + width * 0.5, topY, zNear, surface, col);
      } else if (dir === 'south') {
        const zNear = startLz + i * stepTread;
        const zFar = startLz + (i + 1) * stepTread;
        this.aabb(startLx - width * 0.5, baseY, zNear, startLx + width * 0.5, topY, zFar, surface, col);
      } else if (dir === 'east') {
        const xNear = startLx + i * stepTread;
        const xFar = startLx + (i + 1) * stepTread;
        this.aabb(xNear, baseY, startLz - width * 0.5, xFar, topY, startLz + width * 0.5, surface, col);
      } else {
        const xNear = startLx - i * stepTread;
        const xFar = startLx - (i + 1) * stepTread;
        this.aabb(xFar, baseY, startLz - width * 0.5, xNear, topY, startLz + width * 0.5, surface, col);
      }
    }
  }

  marker(lx: number, y: number, lz: number, title: string, subtitle?: string): void {
    const p = this.toWorld(lx, lz);
    this.wb.addMarker(p.x, y, p.z, title, subtitle);
  }

  pickup(kind: PickupKind, lx: number, y: number, lz: number): void {
    if (!this.pickupsEnabled) return;
    const p = this.toWorld(lx, lz);
    this.wb.addPickup(kind, p.x, y, p.z);
  }

  spawnPoint(lx: number, y: number, lz: number, localYaw: number): SpawnPoint {
    const p = this.toWorld(lx, lz);
    return { x: p.x, y, z: p.z, yaw: this.toWorldYaw(localYaw) };
  }
}

// Cohesive stylized tactical palette
const PAL = {
  floorConcrete: 0x5c636e,
  floorSand: 0x7b7263,
  floorIndustrial: 0x525a65,
  floorMarket: 0x706758,
  floorRed: 0x6b4747,
  floorBlue: 0x455873,
  wallConcrete: 0x808895,
  wallSand: 0xaba08b,
  wallRuin: 0x8f8371,
  wallDark: 0x3b424d,
  trim: 0x323843,
  metal: 0x5c7188,
  containerBlue: 0x2f5d8c,
  containerOrange: 0xc46830,
  containerGreen: 0x3f6e52,
  wood: 0x9b6e44,
  woodDark: 0x704d2e,
  grass: 0x517854,
  gravel: 0x787268,
  accent: 0xd97706,
};

/**
 * Emits one curated 36x36 m architectural set piece at (originX, originZ) with rotation.
 */
export function buildSetPiece(
  wb: WorldBuilder,
  kind: SetPieceId,
  originX: number,
  originZ: number,
  rotQuarter: 0 | 1 | 2 | 3,
  pickupsEnabled: boolean,
  options?: { team?: 'red' | 'blue'; faceYawWorld?: number; cellLabel?: string },
): SetPieceOutput {
  const c = new CellBuilder(wb, originX, originZ, rotQuarter, pickupsEnabled);
  const out: SetPieceOutput = {
    teamSpawns: [],
    ffaSpawns: [],
    duelSpawns: [],
    hillCandidate: null,
  };

  if (kind === 'spawn_courtyard') {
    const team = options?.team ?? 'red';
    const isRed = team === 'red';
    const floorCol = isRed ? PAL.floorRed : PAL.floorBlue;
    const accentCol = isRed ? 0xb83e3e : 0x3166a8;
    const faceYaw = options?.faceYawWorld ?? (isRed ? 0 : Math.PI);

    // Subtle colored courtyard concrete pad
    c.aabb(-14.5, -0.04, -14.5, 14.5, 0.002, 14.5, 'concrete', floorCol, 'floor');
    c.marker(0, 4.2, 0, isRed ? 'RED SPAWN' : 'BLUE SPAWN', 'Secure staging compound');

    // Four staggered L-shaped anti-spawn-kill cover baffles around the perimeter (leaves all 4 portals 100% open!)
    c.box(-9.5, 0, -9.5, 5.2, 3.4, 0.9, 'concrete', PAL.wallConcrete);
    c.box(9.5, 0, -9.5, 5.2, 3.4, 0.9, 'concrete', PAL.wallConcrete);
    c.box(-9.5, 0, 9.5, 5.2, 3.4, 0.9, 'concrete', PAL.wallConcrete);
    c.box(9.5, 0, 9.5, 5.2, 3.4, 0.9, 'concrete', PAL.wallConcrete);

    // Center tactical pillar + crate cover so enemy sniper angles across any portal are broken cleanly
    c.box(0, 0, 0, 3.2, 2.8, 3.2, 'concrete', PAL.wallDark);
    c.box(0, 2.8, 0, 3.5, 0.25, 3.5, 'metal', accentCol);
    c.box(-10.5, 0, 0, 1.8, 1.45, 2.2, 'wood', PAL.wood);
    c.box(10.5, 0, 0, 1.8, 1.45, 2.2, 'wood', PAL.wood);

    // 5 non-overlapping spawn pads around the courtyard (at least 4 m apart)
    const offsets: Array<[number, number]> = [
      [0, 6.2],
      [-6.2, 6.2],
      [6.2, 6.2],
      [-6.2, -6.2],
      [6.2, -6.2],
    ];
    for (const [lx, lz] of offsets) {
      const p = c.toWorld(lx, lz);
      out.teamSpawns.push({ x: p.x, y: 0, z: p.z, yaw: faceYaw });
    }
    out.ffaSpawns.push(out.teamSpawns[0]!, out.teamSpawns[3]!);
    return out;
  }

  if (kind === 'central_plaza') {
    // Grand Mid Hub: elevated central overpass bridge + dual smooth staircases + colonnade + monument cover
    c.aabb(-15, -0.04, -15, 15, 0.002, 15, 'concrete', PAL.floorSand);
    c.marker(0, 5.2, 0, options?.cellLabel ?? 'CENTRAL PLAZA', 'Elevated overpass & crossroads');

    // Elevated bridge spanning E-W at y = 3.0 m (leaves N-S ground lane wide open underneath!)
    c.aabb(-10.5, 2.75, -2.2, 10.5, 3.05, 2.2, 'concrete', PAL.wallConcrete);
    // Half-height parapet guard walls on bridge (allow peeking & vaulting)
    c.aabb(-6.5, 3.05, -2.2, -1.6, 4.15, -1.85, 'concrete', PAL.trim);
    c.aabb(1.6, 3.05, -2.2, 6.5, 4.15, -1.85, 'concrete', PAL.trim);
    c.aabb(-6.5, 3.05, 1.85, -1.6, 4.15, 2.2, 'concrete', PAL.trim);
    c.aabb(1.6, 3.05, 1.85, 6.5, 4.15, 2.2, 'concrete', PAL.trim);

    // Bridge support columns (outside the central N-S lane)
    c.cylinder(-7.8, 0, -1.6, 0.5, 2.8, 'concrete', PAL.wallDark);
    c.cylinder(-7.8, 0, 1.6, 0.5, 2.8, 'concrete', PAL.wallDark);
    c.cylinder(7.8, 0, -1.6, 0.5, 2.8, 'concrete', PAL.wallDark);
    c.cylinder(7.8, 0, 1.6, 0.5, 2.8, 'concrete', PAL.wallDark);

    // Dual smooth staircases ascending onto the East and West ends of the bridge
    c.stairs(-10.5, 0, -8.2, 'south', 3.0, 15, 0.2, 0.4, 'concrete', PAL.wallConcrete, PAL.trim);
    c.stairs(10.5, 0, 8.2, 'north', 3.0, 15, 0.2, 0.4, 'concrete', PAL.wallConcrete, PAL.trim);

    // Four tactical corner cover planters/monuments breaking diagonal cross-map sightlines
    c.box(-9.2, 0, 9.2, 3.4, 1.5, 3.4, 'grass', PAL.grass);
    c.box(-9.2, 0, 9.2, 3.8, 0.5, 3.8, 'concrete', PAL.wallSand);
    c.box(9.2, 0, -9.2, 3.4, 1.5, 3.4, 'grass', PAL.grass);
    c.box(9.2, 0, -9.2, 3.8, 0.5, 3.8, 'concrete', PAL.wallSand);

    // Central ground-level cover crates under/flanking bridge
    c.box(0, 0, 7.6, 3.4, 1.45, 1.2, 'concrete', PAL.wallSand);
    c.box(0, 0, -7.6, 3.4, 1.45, 1.2, 'concrete', PAL.wallSand);

    c.pickup('health', 0, 3.05, 0);
    c.pickup('ammo', -12.5, 0, 11.5);

    const hp = c.toWorld(0, 0);
    out.hillCandidate = { name: options?.cellLabel ?? 'CENTRAL PLAZA', x: hp.x, y: 0, z: hp.z, radius: 7.2 };
    out.ffaSpawns.push(c.spawnPoint(-12, 0, -12, -Math.PI * 0.75), c.spawnPoint(12, 0, 12, Math.PI * 0.25));
    out.duelSpawns.push(c.spawnPoint(0, 0, 12.2, 0), c.spawnPoint(0, 0, -12.2, Math.PI));
    return out;
  }

  if (kind === 'industrial_yard') {
    // Shipping containers, angled cargo crates, elevated loading platform + stairs
    c.aabb(-15, -0.04, -15, 15, 0.002, 15, 'gravel', PAL.floorIndustrial);
    c.marker(0, 4.6, 0, options?.cellLabel ?? 'INDUSTRIAL YARD', 'Containers & loading gantry');

    // Primary blue & orange 40ft shipping containers creating crisp close-mid lanes
    c.box(-8.5, 0, -7.2, 3.0, 2.9, 8.2, 'metal', PAL.containerBlue);
    c.box(8.8, 0, 6.8, 3.0, 2.9, 8.2, 'metal', PAL.containerOrange);
    // Angled green container in center-west breaking straight portal-to-portal sniper lanes
    c.rotatedBox(-1.5, 0, 1.2, 2.8, 2.8, 7.2, degToRad(26), 'metal', PAL.containerGreen);

    // Elevated steel loading dock in NE quadrant with ramp & smooth steps
    c.aabb(4.8, 0, -13.5, 13.8, 2.0, -5.5, 'metal', PAL.metal);
    c.box(9.3, 2.0, -5.8, 4.6, 1.25, 0.45, 'metal', PAL.trim); // head-glitch railing
    c.stairs(3.2, 0, -9.5, 'east', 2.8, 10, 0.2, 0.36, 'metal', PAL.metal, PAL.trim);
    // Ramp on south face of dock
    c.ramp(9.3, 0, -1.8, 0, 3.0, 3.8, 2.0, 0.4, 'metal', PAL.trim);

    // Tactical wooden supply crates
    c.box(-9.2, 0, 8.8, 2.4, 1.5, 2.4, 'wood', PAL.wood);
    c.box(-7.5, 0, 10.6, 1.6, 2.6, 1.6, 'wood', PAL.woodDark);
    c.box(4.2, 0, 10.8, 2.2, 1.35, 1.6, 'wood', PAL.wood);

    c.pickup('ammo', 9.3, 2.0, -9.5);
    c.pickup('health', -11.5, 0, 11.2);

    const hp = c.toWorld(1.5, -1.5);
    out.hillCandidate = { name: options?.cellLabel ?? 'INDUSTRIAL YARD', x: hp.x, y: 0, z: hp.z, radius: 6.8 };
    out.ffaSpawns.push(c.spawnPoint(-12.5, 0, 12.0, -Math.PI * 0.25), c.spawnPoint(12.2, 0, -12.0, Math.PI * 0.75));
    return out;
  }

  if (kind === 'city_block') {
    // Enterable 2-storey tactical building ("Heaven") with interior staircase & window perches
    c.aabb(-15, -0.04, -15, 15, 0.002, 15, 'concrete', PAL.floorConcrete);
    c.marker(0, 6.2, 0, options?.cellLabel ?? 'CITY BLOCK', '2-storey building & courtyard');

    // Building footprint: x in [-7.5, 7.5], z in [-7.5, 7.5] (leaves generous 10.5m exterior streets on all 4 sides!)
    const h1 = 3.2;
    const h2 = 6.2;
    // Ground floor outer walls with 4 wide 3.8m doorways on N/S/E/W
    // North wall (z = -7.5..-6.8)
    c.aabb(-7.5, 0, -7.5, -1.9, h1, -6.8, 'concrete', PAL.wallSand);
    c.aabb(1.9, 0, -7.5, 7.5, h1, -6.8, 'concrete', PAL.wallSand);
    c.aabb(-1.9, 2.5, -7.5, 1.9, h1, -6.8, 'concrete', PAL.trim);
    // South wall (z = 6.8..7.5)
    c.aabb(-7.5, 0, 6.8, -1.9, h1, 7.5, 'concrete', PAL.wallSand);
    c.aabb(1.9, 0, 6.8, 7.5, h1, 7.5, 'concrete', PAL.wallSand);
    c.aabb(-1.9, 2.5, 6.8, 1.9, h1, 7.5, 'concrete', PAL.trim);
    // West wall (x = -7.5..-6.8)
    c.aabb(-7.5, 0, -6.8, -6.8, h1, -1.9, 'concrete', PAL.wallSand);
    c.aabb(-7.5, 0, 1.9, -6.8, h1, 6.8, 'concrete', PAL.wallSand);
    c.aabb(-7.5, 2.5, -1.9, -6.8, h1, 1.9, 'concrete', PAL.trim);
    // East wall (x = 6.8..7.5)
    c.aabb(6.8, 0, -6.8, 7.5, h1, -1.9, 'concrete', PAL.wallSand);
    c.aabb(6.8, 0, 1.9, 7.5, h1, 6.8, 'concrete', PAL.wallSand);
    c.aabb(6.8, 2.5, -1.9, 7.5, h1, 1.9, 'concrete', PAL.trim);

    // Second-floor deck (leaves stairwell cutout in NW interior x in [-6.8, -2.5], z in [-6.8, 1.2])
    c.aabb(-2.5, h1, -7.5, 7.5, h1 + 0.3, 7.5, 'concrete', PAL.wallConcrete);
    c.aabb(-7.5, h1, 1.2, -2.5, h1 + 0.3, 7.5, 'concrete', PAL.wallConcrete);

    // Smooth interior staircase climbing North->South up to y = 3.5m
    c.stairs(-4.6, 0, -5.4, 'south', 2.6, 17, 0.2, 0.38, 'concrete', PAL.wallConcrete, PAL.trim);

    // Second-floor windowed walls (sill height 1.1m above deck so snipers/riflers can peek out cleanly!)
    const sillTop = h1 + 1.35;
    // North 2F wall with wide window
    c.aabb(-7.5, h1 + 0.3, -7.5, -3.0, h2, -6.8, 'concrete', PAL.wallSand);
    c.aabb(3.0, h1 + 0.3, -7.5, 7.5, h2, -6.8, 'concrete', PAL.wallSand);
    c.aabb(-3.0, h1 + 0.3, -7.5, 3.0, sillTop, -6.8, 'concrete', PAL.trim);
    // South 2F wall with wide window
    c.aabb(-7.5, h1 + 0.3, 6.8, -3.0, h2, 7.5, 'concrete', PAL.wallSand);
    c.aabb(3.0, h1 + 0.3, 6.8, 7.5, h2, 7.5, 'concrete', PAL.wallSand);
    c.aabb(-3.0, h1 + 0.3, 6.8, 3.0, sillTop, 7.5, 'concrete', PAL.trim);
    // East 2F wall with wide window
    c.aabb(6.8, h1 + 0.3, -6.8, 7.5, h2, -2.6, 'concrete', PAL.wallSand);
    c.aabb(6.8, h1 + 0.3, 2.6, 7.5, h2, 6.8, 'concrete', PAL.wallSand);
    c.aabb(6.8, h1 + 0.3, -2.6, 7.5, sillTop, 2.6, 'concrete', PAL.trim);
    // West 2F solid parapet wall
    c.aabb(-7.5, h1 + 0.3, -6.8, -6.8, sillTop, 6.8, 'concrete', PAL.trim);

    // Street-level cover vehicles/crates around building exterior
    c.box(-11.8, 0, -10.5, 2.2, 1.5, 4.4, 'metal', PAL.metal);
    c.box(11.8, 0, 10.5, 2.2, 1.5, 4.4, 'wood', PAL.wood);

    c.pickup('health', 2.2, h1 + 0.3, 0);
    c.pickup('ammo', 0, 0, 0);

    const hp = c.toWorld(0, 0);
    out.hillCandidate = { name: options?.cellLabel ?? 'CITY BLOCK', x: hp.x, y: 0, z: hp.z, radius: 7.0 };
    out.ffaSpawns.push(c.spawnPoint(-12.5, 0, 11.5, 0), c.spawnPoint(12.5, 0, -11.5, Math.PI));
    return out;
  }

  if (kind === 'ruined_courtyard') {
    // Sandstone ruins, diagonal broken walls, rubble ramp to high parapet, central monument
    c.aabb(-15, -0.04, -15, 15, 0.002, 15, 'gravel', PAL.floorSand);
    c.marker(0, 4.6, 0, options?.cellLabel ?? 'RUINED COURTYARD', 'Sandstone arches & rubble perch');

    // Central weathered sandstone plinth & pillars
    c.box(0, 0, 0, 3.6, 1.4, 3.6, 'concrete', PAL.wallRuin);
    c.cylinder(0, 1.4, 0, 1.0, 2.6, 'concrete', PAL.wallSand);

    // Curved-feel angled ruin walls breaking all sightlines cleanly
    c.rotatedBox(-7.8, 0, -7.8, 0.9, 3.2, 7.4, degToRad(45), 'concrete', PAL.wallRuin);
    c.rotatedBox(7.8, 0, 7.8, 0.9, 3.2, 7.4, degToRad(45), 'concrete', PAL.wallRuin);
    c.rotatedBox(-8.2, 0, 8.2, 0.9, 1.6, 6.2, degToRad(-45), 'concrete', PAL.wallSand);

    // Elevated ruin bastion in NE corner accessible by gravel rubble ramp
    c.aabb(6.2, 0, -13.2, 13.4, 2.2, -6.2, 'concrete', PAL.wallRuin);
    c.aabb(6.2, 2.2, -6.6, 10.6, 3.4, -6.2, 'concrete', PAL.wallSand); // crouch/peek wall
    c.ramp(3.2, 0, -9.8, -Math.PI * 0.5, 3.2, 3.2, 2.2, 0.4, 'gravel', PAL.gravel);

    // Tall sandstone archway columns framing center
    c.cylinder(-5.5, 0, 0, 0.65, 4.4, 'concrete', PAL.wallSand);
    c.cylinder(5.5, 0, 0, 0.65, 4.4, 'concrete', PAL.wallSand);

    c.pickup('health', 9.8, 2.2, -9.8);
    c.pickup('ammo', -10.5, 0, -2.5);

    const hp = c.toWorld(0, 0);
    out.hillCandidate = { name: options?.cellLabel ?? 'RUINED COURTYARD', x: hp.x, y: 0, z: hp.z, radius: 7.2 };
    out.ffaSpawns.push(c.spawnPoint(-12, 0, -12, -Math.PI * 0.75), c.spawnPoint(12, 0, 12, Math.PI * 0.25));
    return out;
  }

  if (kind === 'warehouse_mezzanine') {
    // Open-bay industrial warehouse with L-shaped upper steel catwalk & stacked pallet cover
    c.aabb(-15, -0.04, -15, 15, 0.002, 15, 'concrete', PAL.floorIndustrial);
    c.marker(0, 5.2, 0, options?.cellLabel ?? 'WAREHOUSE', 'Steel mezzanine & cargo stacks');

    // Structural steel columns supporting the mezzanine
    c.box(-10, 0, -10, 0.7, 5.8, 0.7, 'metal', PAL.trim);
    c.box(10, 0, -10, 0.7, 5.8, 0.7, 'metal', PAL.trim);
    c.box(-10, 0, 10, 0.7, 5.8, 0.7, 'metal', PAL.trim);
    c.box(10, 0, 10, 0.7, 5.8, 0.7, 'metal', PAL.trim);

    // L-shaped elevated steel mezzanine catwalk along North and West bays (y = 3.0 m)
    c.aabb(-12.5, 2.75, -12.5, 11.5, 3.05, -8.5, 'metal', PAL.metal);
    c.aabb(-12.5, 2.75, -8.5, -8.5, 3.05, 10.5, 'metal', PAL.metal);
    // Low tactical cover shields along catwalk edge
    c.aabb(-4.5, 3.05, -8.85, 3.5, 4.15, -8.5, 'metal', PAL.trim);
    c.aabb(-8.85, 3.05, -3.5, -8.5, 4.15, 4.5, 'metal', PAL.trim);

    // Dual stairs up to mezzanine
    c.stairs(10.0, 0, -2.5, 'north', 2.8, 15, 0.2, 0.4, 'metal', PAL.metal, PAL.trim);
    c.stairs(-2.5, 0, 9.5, 'west', 2.8, 15, 0.2, 0.4, 'metal', PAL.metal, PAL.trim);

    // Floor cargo pallet clusters creating snappy CQB corners
    c.box(0, 0, 0, 3.6, 2.2, 2.4, 'wood', PAL.wood);
    c.box(2.8, 0, 1.6, 1.8, 1.25, 1.8, 'wood', PAL.woodDark);
    c.box(6.5, 0, 6.2, 3.2, 1.65, 2.0, 'metal', PAL.containerOrange);
    c.box(-2.5, 0, -3.2, 2.2, 1.35, 1.8, 'wood', PAL.wood);

    c.pickup('ammo', -10.5, 3.05, -10.5);
    c.pickup('health', 7.5, 0, 10.8);

    const hp = c.toWorld(1.5, 1.5);
    out.hillCandidate = { name: options?.cellLabel ?? 'WAREHOUSE', x: hp.x, y: 0, z: hp.z, radius: 6.8 };
    out.ffaSpawns.push(c.spawnPoint(12.2, 0, 11.5, Math.PI * 0.25), c.spawnPoint(-10.5, 3.05, 6.0, -Math.PI * 0.5));
    return out;
  }

  // 'market_alley' — Dense tactical bazaar with wooden market stalls, narrow flank alleys & awnings
  c.aabb(-15, -0.04, -15, 15, 0.002, 15, 'gravel', PAL.floorMarket, 'floor');
  c.marker(0, 4.5, 0, options?.cellLabel ?? 'MARKET ALLEY', 'Close-quarters bazaar stalls');

  // Four staggered market stall kiosks with overhead timber shade roofs
  const stalls: Array<[number, number, number]> = [
    [-7.8, -7.5, PAL.containerOrange],
    [7.8, -7.5, PAL.containerBlue],
    [-7.8, 7.5, PAL.containerGreen],
    [7.8, 7.5, PAL.accent],
  ];
  for (const [sx, sz, canopyCol] of stalls) {
    // Counter base (crouch-cover height)
    c.box(sx, 0, sz, 4.4, 1.25, 2.6, 'wood', PAL.wood);
    // Corner posts
    c.box(sx - 2.0, 0, sz - 1.1, 0.25, 3.1, 0.25, 'wood', PAL.woodDark);
    c.box(sx + 2.0, 0, sz - 1.1, 0.25, 3.1, 0.25, 'wood', PAL.woodDark);
    c.box(sx - 2.0, 0, sz + 1.1, 0.25, 3.1, 0.25, 'wood', PAL.woodDark);
    c.box(sx + 2.0, 0, sz + 1.1, 0.25, 3.1, 0.25, 'wood', PAL.woodDark);
    // Overhead canopy slab
    c.box(sx, 3.05, sz, 4.8, 0.22, 3.0, 'wood', canopyCol);
  }

  // Central staggered bazaar spine walls (SMG/shotgun paradise, forces tight peeks)
  c.rotatedBox(0, 0, 0, 1.0, 2.6, 5.4, degToRad(32), 'concrete', PAL.wallSand);
  c.box(-3.6, 0, 1.8, 1.6, 1.35, 1.6, 'wood', PAL.woodDark);
  c.box(3.6, 0, -1.8, 1.6, 1.35, 1.6, 'wood', PAL.woodDark);

  c.pickup('health', 0, 0, -5.6);
  c.pickup('ammo', 0, 0, 5.6);

  const hp = c.toWorld(0, 0);
  out.hillCandidate = { name: options?.cellLabel ?? 'MARKET ALLEY', x: hp.x, y: 0, z: hp.z, radius: 6.5 };
  out.ffaSpawns.push(c.spawnPoint(-12.5, 0, 0, -Math.PI * 0.5), c.spawnPoint(12.5, 0, 0, Math.PI * 0.5));
  return out;
}
