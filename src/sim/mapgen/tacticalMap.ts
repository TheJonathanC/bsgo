import { degToRad } from '../math';
import { BeanDummy } from '../hitscan';
import { SpawnPoint, SurfaceType, World, WorldBuilder } from '../world';
import { TimeOfDayId } from './types';

/**
 * Helper to construct a clean, smooth staircase along +/-Z or +/-X with 0.20 m risers.
 */
function addStaircase(
  b: WorldBuilder,
  startX: number,
  baseY: number,
  startZ: number,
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
      const zNear = startZ - i * stepTread;
      const zFar = startZ - (i + 1) * stepTread;
      b.addAabb(startX - width * 0.5, baseY, zFar, startX + width * 0.5, topY, zNear, surface, col);
    } else if (dir === 'south') {
      const zNear = startZ + i * stepTread;
      const zFar = startZ + (i + 1) * stepTread;
      b.addAabb(startX - width * 0.5, baseY, zNear, startX + width * 0.5, topY, zFar, surface, col);
    } else if (dir === 'east') {
      const xNear = startX + i * stepTread;
      const xFar = startX + (i + 1) * stepTread;
      b.addAabb(xNear, baseY, startZ - width * 0.5, xFar, topY, startZ + width * 0.5, surface, col);
    } else {
      const xNear = startX - i * stepTread;
      const xFar = startX - (i + 1) * stepTread;
      b.addAabb(xFar, baseY, startZ - width * 0.5, xNear, topY, startZ + width * 0.5, surface, col);
    }
  }
}

/**
 * Builds a 140 x 110 m 3-Lane Competitive Tactical Arena:
 * - Two opposite team spawn courtyards (Blue Spawn North at z = -44, Red Spawn South at z = +44)
 * - A Site (West — Industrial Yard): shipping containers, crane crates, enterable warehouse mezzanine ("A Heaven") with smooth stairs & catwalk
 * - Mid Lane (Center — Plaza & Bridge): central fountain monument, colonnade pillars, elevated Mid overpass bridge with ramps/stairs, Mid-to-A & Mid-to-B connectors
 * - B Site (East — City Block & Ruins): enterable 2-storey "B Heaven" building with windows & smooth stairs, broken ruin peek walls, rubble ramp, market stalls
 *
 * Clean greybox architecture with distinct zone palettes so callouts and sightlines read immediately.
 */
export function createTacticalArenaMap(
  timeOfDay: TimeOfDayId = 'noon',
  pickupsEnabled = true,
): World {
  const b = new WorldBuilder();

  // Zone palettes
  const C_FLOOR_MAIN = 0x5c626d;
  const C_FLOOR_SPAWN_BLUE = 0x455873;
  const C_FLOOR_SPAWN_RED = 0x6b4747;
  const C_FLOOR_SITE = 0x6d685c;
  const C_WALL_EXT = 0x3b424d;
  const C_WALL_CONCRETE = 0x7e8591;
  const C_WALL_SAND = 0xa99e8a;
  const C_WALL_RUIN = 0x8e8373;
  const C_TRIM = 0x333944;
  const C_METAL = 0x5d7288;
  const C_CONTAINER_BLUE = 0x2f5d8c;
  const C_CONTAINER_ORANGE = 0xc46830;
  const C_CONTAINER_GREEN = 0x3f6e52;
  const C_WOOD = 0x9b6e44;
  const C_GRASS = 0x537a56;
  const C_GRAVEL = 0x787268;
  const C_SITE_PAD = 0xd97706;

  // --- Main Ground Floor (140 x 110 m: x in [-70, 70], z in [-55, 55]) & Perimeter Walls ---
  b.addAabb(-70, -1.0, -55, 70, 0, 55, 'concrete', C_FLOOR_MAIN, 'floor');
  const outerH = 9.0;
  b.addAabb(-71, 0, -56, 71, outerH, -54.5, 'concrete', C_WALL_EXT);
  b.addAabb(-71, 0, 54.5, 71, outerH, 56, 'concrete', C_WALL_EXT);
  b.addAabb(-71, 0, -55, -69.5, outerH, 55, 'concrete', C_WALL_EXT);
  b.addAabb(69.5, 0, -55, 71, outerH, 55, 'concrete', C_WALL_EXT);

  // =========================================================================
  // 1. BLUE SPAWN (NORTH, z = -54..-36) & RED SPAWN (SOUTH, z = +36..+54)
  // =========================================================================
  // Blue Spawn floor accent + anti-spawn-kill courtyard dividers
  b.addAabb(-26, -0.04, -54, 26, 0.002, -36, 'concrete', C_FLOOR_SPAWN_BLUE, 'floor');
  b.addMarker(0, 4.2, -45, 'BLUE SPAWN', 'A Industrial (Right) · Mid Plaza (Center) · B City (Left)');
  // Spawn sightline-blocking screen walls (leave wide left/center/right exits!)
  b.addAabb(-14, 0, -37.5, -5.5, 4.2, -36.5, 'concrete', C_WALL_CONCRETE);
  b.addAabb(5.5, 0, -37.5, 14, 4.2, -36.5, 'concrete', C_WALL_CONCRETE);
  b.addBoxCenter(0, 0, -39.5, 5.2, 2.6, 1.0, 'concrete', C_WALL_CONCRETE);
  b.addBoxCenter(-20, 0, -45, 2.2, 1.5, 2.2, 'wood', C_WOOD);
  b.addBoxCenter(20, 0, -45, 2.2, 1.5, 2.2, 'wood', C_WOOD);
  // Interactive Armory Wall facing Blue Spawn
  b.addArmoryWall(-9.75, 0, -37.54, 0, -1);

  // Red Spawn floor accent + mirrored tactical exits
  b.addAabb(-26, -0.04, 36, 26, 0.002, 54, 'concrete', C_FLOOR_SPAWN_RED, 'floor');
  b.addMarker(0, 4.2, 45, 'RED SPAWN', 'A Industrial (Left) · Mid Plaza (Center) · B City (Right)');
  b.addAabb(-14, 0, 36.5, -5.5, 4.2, 37.5, 'concrete', C_WALL_CONCRETE);
  b.addAabb(5.5, 0, 36.5, 14, 4.2, 37.5, 'concrete', C_WALL_CONCRETE);
  b.addBoxCenter(0, 0, 39.5, 5.2, 2.6, 1.0, 'concrete', C_WALL_CONCRETE);
  b.addBoxCenter(-20, 0, 45, 2.2, 1.5, 2.2, 'wood', C_WOOD);
  b.addBoxCenter(20, 0, 45, 2.2, 1.5, 2.2, 'wood', C_WOOD);
  // Interactive Armory Wall facing Red Spawn
  b.addArmoryWall(9.75, 0, 37.54, 0, 1);

  // =========================================================================
  // 2. LANE SEPARATION WALLS (carving clean A-Lane, Mid, and B-Lane corridors)
  // =========================================================================
  // West divider (separating A Site from Mid at x = -23..-21.5)
  // Openings at: Blue A-link (-34..-25), Mid-to-A connector (-5..+5), Red A-link (+25..+34)
  b.addAabb(-23, 0, -54.5, -21.5, 6.5, -34, 'concrete', C_WALL_CONCRETE);
  b.addAabb(-23, 0, -25, -21.5, 6.5, -5, 'concrete', C_WALL_CONCRETE);
  b.addAabb(-23, 0, 5, -21.5, 6.5, 25, 'concrete', C_WALL_CONCRETE);
  b.addAabb(-23, 0, 34, -21.5, 6.5, 54.5, 'concrete', C_WALL_CONCRETE);
  // Overhead lintel above Mid-to-A connector
  b.addAabb(-23, 3.8, -5, -21.5, 6.5, 5, 'concrete', C_TRIM);

  // East divider (separating B Site from Mid at x = +21.5..+23)
  // Openings at: Blue B-link (-34..-25), Mid-to-B connector (-5..+5), Red B-link (+25..+34)
  b.addAabb(21.5, 0, -54.5, 23, 6.5, -34, 'concrete', C_WALL_SAND);
  b.addAabb(21.5, 0, -25, 23, 6.5, -5, 'concrete', C_WALL_SAND);
  b.addAabb(21.5, 0, 5, 23, 6.5, 25, 'concrete', C_WALL_SAND);
  b.addAabb(21.5, 0, 34, 23, 6.5, 54.5, 'concrete', C_WALL_SAND);
  b.addAabb(21.5, 3.8, -5, 23, 6.5, 5, 'concrete', C_TRIM);

  // =========================================================================
  // 3. MID LANE — PLAZA, FOUNTAIN, ELEVATED OVERPASS BRIDGE & ARCHED ARCADE
  // =========================================================================
  b.addAabb(-21, -0.04, -34, 21, 0.002, 34, 'gravel', C_GRAVEL, 'floor');
  b.addMarker(0, 6.8, 0, 'MID PLAZA & OVERPASS', 'High ground bridge · Connectors to A & B');

  // Central octagonal-feel monument / fountain base (blocks direct spawn-to-spawn sniping!)
  b.addCylinder(0, 0, 0, 3.4, 0.55, 'concrete', C_WALL_SAND);
  b.addCylinder(0, 0.55, 0, 1.5, 2.7, 'concrete', C_WALL_CONCRETE);
  b.addCylinder(0, 0, 0, 0.7, 4.4, 'metal', C_METAL);

  // Mid Elevated Overpass Bridge spanning E-W at z = -14..-10, y = 3.2 m (connects West & East mid)
  // Leaves open archway beneath (3.0 m clear height!)
  b.addAabb(-14, 3.0, -14.5, 14, 3.3, -10.0, 'metal', C_METAL);
  // Low tactical chest-high parapet walls along bridge edges (with center peek gap!)
  b.addAabb(-14, 3.3, -14.5, -2.2, 4.45, -14.1, 'metal', C_TRIM);
  b.addAabb(2.2, 3.3, -14.5, 14, 4.45, -14.1, 'metal', C_TRIM);
  b.addAabb(-14, 3.3, -10.4, -2.2, 4.45, -10.0, 'metal', C_TRIM);
  b.addAabb(2.2, 3.3, -10.4, 14, 4.45, -10.0, 'metal', C_TRIM);
  // Bridge support columns
  b.addCylinder(-12.5, 0, -12.25, 0.55, 3.0, 'concrete', C_WALL_CONCRETE);
  b.addCylinder(12.5, 0, -12.25, 0.55, 3.0, 'concrete', C_WALL_CONCRETE);
  b.addCylinder(-4.5, 0, -14.1, 0.4, 3.0, 'concrete', C_WALL_CONCRETE);
  b.addCylinder(4.5, 0, -14.1, 0.4, 3.0, 'concrete', C_WALL_CONCRETE);

  // Smooth ramp up to West side of Mid Bridge (from South, climbing North toward -Z)
  b.addRamp(-16.0, 0, -2.0, 0, 3.6, 8.0, 3.3, 0.4, 'metal', C_METAL);
  // Smooth staircase up to East side of Mid Bridge (16 steps × 0.206 m = 3.3 m, climbing North)
  addStaircase(b, 16.0, 0, -3.6, 'north', 3.6, 16, 3.3 / 16, 0.4, 'concrete', C_WALL_CONCRETE, 0x6f7682);
  // Top landings connecting ramp & stairs flush into bridge
  b.addAabb(-17.8, 0, -14.5, -14.0, 3.3, -10.0, 'metal', C_TRIM);
  b.addAabb(14.0, 0, -14.5, 17.8, 3.3, -10.0, 'concrete', C_TRIM);

  // South Mid Courtyard low cover walls & pillared arcade (z = +10..+28)
  b.addBoxCenter(-8.5, 0, 14.5, 5.0, 1.35, 0.75, 'concrete', C_WALL_SAND);
  b.addBoxCenter(8.5, 0, 14.5, 5.0, 1.35, 0.75, 'concrete', C_WALL_SAND);
  b.addRotatedBox(-11.5, 0, 23.0, 4.6, 2.3, 0.7, degToRad(26), 'concrete', C_WALL_CONCRETE);
  b.addRotatedBox(11.5, 0, 23.0, 4.6, 2.3, 0.7, degToRad(-26), 'concrete', C_WALL_CONCRETE);

  // Pillared arcade along North Mid (z = -24)
  for (let px = -12; px <= 12; px += 6) {
    b.addCylinder(px, 0, -24.5, 0.55, 3.8, 'concrete', C_WALL_SAND);
  }
  b.addAabb(-13.5, 3.8, -26.0, 13.5, 4.5, -23.0, 'concrete', C_WALL_SAND);

  // Grass planter beds flanking Mid
  b.addAabb(-20.5, 0, 7.0, -15.5, 0.25, 17.0, 'grass', C_GRASS);
  b.addAabb(15.5, 0, 7.0, 20.5, 0.25, 17.0, 'grass', C_GRASS);

  // =========================================================================
  // 4. A SITE (WEST — INDUSTRIAL YARD, x = -69..-24, z = -34..+34)
  // =========================================================================
  b.addAabb(-64, -0.04, -22, -28, 0.002, 22, 'concrete', C_FLOOR_SITE, 'floor');
  // Orange plant/capture zone pad on A Site
  b.addAabb(-52, -0.04, -7, -40, 0.004, 7, 'concrete', C_SITE_PAD, 'floor');
  b.addMarker(-46, 5.8, 0, 'A SITE · INDUSTRIAL YARD', 'Containers · Warehouse Mezzanine · Smooth Stairs');

  // Stacked Shipping Containers (classic tight corners + jumpable top angles!)
  // Container 1 (Blue, angled slightly on site)
  b.addRotatedBox(-46.5, 0, -1.5, 3.0, 2.8, 8.2, degToRad(14), 'metal', C_CONTAINER_BLUE);
  // Jump crate stepped right next to Container 1 (1.1 m + 1.1 m crouch-jump access!)
  b.addBoxCenter(-43.6, 0, 3.6, 2.0, 1.05, 2.0, 'wood', C_WOOD);
  b.addBoxCenter(-44.6, 0, 5.4, 2.0, 1.95, 1.8, 'wood', C_WOOD);

  // Container 2 (Orange, double-stacked on West flank!)
  b.addBoxCenter(-59.5, 0, 6.0, 3.2, 2.8, 9.0, 'metal', C_CONTAINER_ORANGE);
  b.addBoxCenter(-59.5, 2.8, 8.0, 3.2, 2.8, 8.0, 'metal', C_CONTAINER_GREEN);

  // Container 3 (Green, North-West choke cover)
  b.addBoxCenter(-55.0, 0, -17.5, 8.5, 2.8, 3.2, 'metal', C_CONTAINER_GREEN);

  // A-Main South cover crates & concrete barrier (Red approach into A)
  b.addBoxCenter(-34.0, 0, 18.0, 5.5, 2.4, 1.2, 'concrete', C_WALL_CONCRETE);
  b.addBoxCenter(-48.0, 0, 21.5, 2.4, 1.35, 2.4, 'wood', C_WOOD);
  b.addBoxCenter(-60.0, 0, 25.0, 6.0, 3.2, 1.2, 'concrete', C_WALL_CONCRETE);

  // Enterable Warehouse Mezzanine ("A Heaven") along North-West side (x = -40..-24, z = -26..-12)
  // Upper steel floor at y = 3.4 m with open doorway under + balcony overlooking A Site!
  b.addAabb(-38, 3.15, -24, -24, 3.45, -13, 'metal', C_METAL);
  // Support columns under mezzanine
  b.addBoxCenter(-37.5, 0, -13.5, 0.6, 3.15, 0.6, 'metal', C_TRIM);
  b.addBoxCenter(-37.5, 0, -23.5, 0.6, 3.15, 0.6, 'metal', C_TRIM);
  b.addBoxCenter(-24.5, 0, -13.5, 0.6, 3.15, 0.6, 'metal', C_TRIM);
  // Balcony waist-high cover rail overlooking A Site (facing South +Z and West -X)
  b.addAabb(-38, 3.45, -13.35, -31.5, 4.65, -13.0, 'metal', C_TRIM);
  b.addAabb(-29.0, 3.45, -13.35, -24.0, 4.65, -13.0, 'metal', C_TRIM);
  b.addAabb(-38, 3.45, -24, -37.65, 4.65, -16.5, 'metal', C_TRIM);
  // Smooth staircase climbing UP to A Heaven from North-West (17 steps × 0.203 m = 3.45 m)
  addStaircase(b, -35.5, 0, -31.0, 'south', 3.4, 17, 3.45 / 17, 0.41, 'metal', C_METAL, 0x4f6378);
  // Elevated side catwalk connecting A Heaven toward South-West overlook
  b.addAabb(-32, 3.15, -13, -24, 3.45, -7.5, 'metal', C_METAL);
  // Ramp down from A Heaven back toward Blue side
  b.addRamp(-26.5, 0, -32.5, Math.PI, 3.2, 8.5, 3.45, 0.35, 'metal', C_METAL);

  // Industrial pipe silos (cylinders for peek variety)
  b.addCylinder(-64.5, 0, -8.0, 1.4, 5.5, 'metal', C_METAL);
  b.addCylinder(-64.5, 0, -4.2, 1.4, 5.5, 'metal', C_METAL);

  // =========================================================================
  // 5. B SITE (EAST — CITY BLOCK & RUINS, x = +24..+69, z = -34..+34)
  // =========================================================================
  b.addAabb(28, -0.04, -22, 64, 0.002, 22, 'concrete', C_FLOOR_SITE, 'floor');
  // Orange plant/capture zone pad on B Site
  b.addAabb(40, -0.04, -7, 52, 0.004, 7, 'concrete', C_SITE_PAD, 'floor');
  b.addMarker(46, 6.2, 0, 'B SITE · CITY & RUINS', '2-Storey Heaven Building · Window Peeks · Rubble Ramp');

  // Enterable 2-Storey Building ("B Heaven / Apartments") at x = 52..69, z = -18..+6
  const bX0 = 54;
  const bX1 = 69.2;
  const bZ0 = -18;
  const bZ1 = 6;
  const bFloor2Y = 3.6;
  const bRoofY = 7.0;

  // Ground floor front wall (x = 54) with 2 wide doorways (z = -15..-11 and z = -1..+3)
  b.addAabb(bX0, 0, bZ0, bX0 + 0.6, bFloor2Y, -15, 'concrete', C_WALL_SAND);
  b.addAabb(bX0, 0, -11, bX0 + 0.6, bFloor2Y, -1, 'concrete', C_WALL_SAND);
  b.addAabb(bX0, 0, 3, bX0 + 0.6, bFloor2Y, bZ1, 'concrete', C_WALL_SAND);
  // Doorway lintels
  b.addAabb(bX0, 2.7, -15, bX0 + 0.6, bFloor2Y, -11, 'concrete', C_WALL_SAND);
  b.addAabb(bX0, 2.7, -1, bX0 + 0.6, bFloor2Y, 3, 'concrete', C_WALL_SAND);

  // North & South exterior walls of building (with North stair entrance opening!)
  b.addAabb(bX0, 0, bZ0, 62, bRoofY, bZ0 + 0.6, 'concrete', C_WALL_SAND);
  b.addAabb(66, 0, bZ0, bX1, bRoofY, bZ0 + 0.6, 'concrete', C_WALL_SAND);
  b.addAabb(62, 2.8, bZ0, 66, bRoofY, bZ0 + 0.6, 'concrete', C_WALL_SAND);
  b.addAabb(bX0, 0, bZ1 - 0.6, bX1, bRoofY, bZ1, 'concrete', C_WALL_SAND);

  // 2nd Floor Slab (leaves stairwell cutout on East/North-East at x = 62..68.5, z = -17..-8!)
  b.addAabb(bX0, bFloor2Y - 0.3, bZ0, 62, bFloor2Y, bZ1, 'concrete', C_WALL_CONCRETE);
  b.addAabb(62, bFloor2Y - 0.3, -8.0, bX1, bFloor2Y, bZ1, 'concrete', C_WALL_CONCRETE);

  // Smooth interior staircase up to B Heaven 2nd floor (18 steps × 0.20 m = 3.60 m, climbing South)
  addStaircase(b, 65.2, 0, -15.2, 'south', 3.4, 18, 0.2, 0.4, 'concrete', C_WALL_CONCRETE, 0x6e7580);

  // 2nd Floor West Wall overlooking B Site — wide tactical window bays!
  // Solid wall piers + waist-high window sills (1.15 m tall) + header beam
  b.addAabb(bX0, bFloor2Y, bZ0, bX0 + 0.6, bRoofY, -14.5, 'concrete', C_WALL_SAND);
  b.addAabb(bX0, bFloor2Y, -8.5, bX0 + 0.6, bRoofY, -4.5, 'concrete', C_WALL_SAND);
  b.addAabb(bX0, bFloor2Y, 1.5, bX0 + 0.6, bRoofY, bZ1, 'concrete', C_WALL_SAND);
  // Window sills (can lean/peek & shoot right over!)
  b.addAabb(bX0, bFloor2Y, -14.5, bX0 + 0.6, bFloor2Y + 1.12, -8.5, 'concrete', C_WALL_SAND);
  b.addAabb(bX0, bFloor2Y, -4.5, bX0 + 0.6, bFloor2Y + 1.12, 1.5, 'concrete', C_WALL_SAND);
  // Top roof fascia
  b.addAabb(bX0, bRoofY - 0.6, bZ0, bX1, bRoofY, bZ1, 'concrete', C_TRIM);

  // B Site Center Ruins (broken walls with peek holes, rubble ramp up to half-collapsed perch!)
  b.addBoxCenter(42.5, 0, -3.5, 4.6, 2.2, 0.7, 'concrete', C_WALL_RUIN);
  b.addBoxCenter(40.5, 0, 1.5, 0.7, 2.4, 4.8, 'concrete', C_WALL_RUIN);
  // Half-collapsed ruin slab at y = 1.8 m with walkable rubble ramp!
  b.addAabb(33.5, 0, -13.5, 39.0, 1.8, -8.0, 'concrete', C_WALL_RUIN);
  b.addRamp(36.25, 0, -3.5, 0, 3.2, 4.5, 1.8, 0.4, 'gravel', C_GRAVEL);
  // Broken ruin parapet
  b.addAabb(33.5, 1.8, -13.5, 39.0, 3.0, -12.9, 'concrete', C_WALL_RUIN);

  // Wooden Market Stalls on South B approach (Red B-Main)
  b.addBoxCenter(38.0, 0, 17.0, 4.8, 1.25, 2.2, 'wood', C_WOOD);
  b.addBoxCenter(49.5, 0, 19.5, 4.8, 1.25, 2.2, 'wood', C_WOOD);
  // Market stall canopy roofs (pillars + thin wooden roofs)
  b.addBoxCenter(35.8, 0, 16.0, 0.25, 2.9, 0.25, 'wood', C_TRIM);
  b.addBoxCenter(40.2, 0, 16.0, 0.25, 2.9, 0.25, 'wood', C_TRIM);
  b.addAabb(35.4, 2.85, 15.6, 40.6, 3.05, 18.4, 'wood', C_CONTAINER_ORANGE);

  // North B-Short cover (Blue approach into B)
  b.addBoxCenter(39.0, 0, -24.0, 5.2, 2.2, 0.9, 'concrete', C_WALL_SAND);
  b.addCylinder(47.0, 0, -25.5, 0.85, 3.2, 'concrete', C_WALL_SAND);

  // =========================================================================
  // 6. TEAM SPAWN POINTS (5 Blue North + 5 Red South — zero spawn-to-spawn LOS)
  // =========================================================================
  // 6. PICKUPS, KOTH HILLS, FFA & 1v1 DUEL SPAWNS
  // =========================================================================
  if (pickupsEnabled) {
    // Health pads (+35 HP) in contested connectors & mid
    b.addPickup('health', -16, 0, 0);
    b.addPickup('health', 16, 0, 0);
    b.addPickup('health', -44, 0, -24);
    b.addPickup('health', 44, 0, 24);
    // Ammo pads (+2 mags + grenade) in flanking power positions
    b.addPickup('ammo', -42, 0, 24);
    b.addPickup('ammo', 42, 0, -24);
    b.addPickup('ammo', 0, 0, 24);
    b.addPickup('ammo', 0, 0, -24);
  }

  // KOTH rotating hills (4 distinct tactical zones)
  b.addHillZone('MID PLAZA', 0, 0, 0, 7.0);
  b.addHillZone('A SITE INDUSTRIAL', -46, 0, 0, 7.2);
  b.addHillZone('B SITE RUINS', 46, 0, 0, 7.2);
  b.addHillZone('MID BRIDGE', 0, 0, -16, 6.8);

  const blueSpawns: SpawnPoint[] = [
    { x: 0, y: 0, z: -47, yaw: Math.PI },
    { x: -7, y: 0, z: -48, yaw: Math.PI },
    { x: 7, y: 0, z: -48, yaw: Math.PI },
    { x: -13, y: 0, z: -46, yaw: Math.PI },
    { x: 13, y: 0, z: -46, yaw: Math.PI },
  ];

  const redSpawns: SpawnPoint[] = [
    { x: 0, y: 0, z: 47, yaw: 0 },
    { x: -7, y: 0, z: 48, yaw: 0 },
    { x: 7, y: 0, z: 48, yaw: 0 },
    { x: -13, y: 0, z: 46, yaw: 0 },
    { x: 13, y: 0, z: 46, yaw: 0 },
  ];

  const ffaSpawns: SpawnPoint[] = [
    { x: 0, y: 0, z: 46, yaw: 0 },
    { x: 0, y: 0, z: -46, yaw: Math.PI },
    { x: -56, y: 0, z: 28, yaw: 0 },
    { x: -56, y: 0, z: -28, yaw: Math.PI },
    { x: 56, y: 0, z: 28, yaw: 0 },
    { x: 56, y: 0, z: -28, yaw: Math.PI },
    { x: -34, y: 0, z: 0, yaw: -Math.PI * 0.5 },
    { x: 34, y: 0, z: 0, yaw: Math.PI * 0.5 },
    { x: -16, y: 0, z: 26, yaw: 0 },
    { x: 16, y: 0, z: -26, yaw: Math.PI },
  ];

  // Clean mirrored Mid Arena duel spawns facing each other with cover between
  const duelSpawns: [SpawnPoint, SpawnPoint] = [
    { x: 0, y: 0, z: 22, yaw: 0 },
    { x: 0, y: 0, z: -22, yaw: Math.PI },
  ];

  // Default spawn: Red Spawn South facing North (-Z) into Mid & Sites
  return b.build('Tactical Arena · 3-Lane (140×110m)', redSpawns[0]!, blueSpawns, redSpawns, {
    ffaSpawns,
    duelSpawns,
    timeOfDay,
    bounds: { minX: -70, maxX: 70, minZ: -55, maxZ: 55 },
  });
}

/**
 * Interactive tactical bean dummies holding realistic competitive angles across
 * A Site, Mid Plaza/Bridge, B Site, and B Heaven.
 */
export function createTacticalMapDummies(): BeanDummy[] {
  const make = (
    id: number,
    label: string,
    x: number,
    y: number,
    z: number,
    color: number,
    strafeAmp = 0,
    strafeSpeed = 0,
  ): BeanDummy => ({
    id,
    label,
    baseX: x,
    baseY: y,
    baseZ: z,
    x,
    y,
    z,
    yaw: 0,
    hp: 100,
    maxHp: 100,
    alive: true,
    respawnTimerSec: 0,
    strafeAmp,
    strafeSpeed,
    strafePhase: id * 1.1,
    hitFlashSec: 0,
    flinchAngle: 0,
    color,
  });

  return [
    // Mid Plaza & Bridge
    make(101, 'MID FOUNTAIN', 5.5, 0, 2.5, 0xe05252),
    make(102, 'MID STRAFER', 0, 0, -18.5, 0xf59e0b, 4.5, 1.9),
    make(103, 'MID BRIDGE', 0, 3.3, -12.2, 0x3b82f6),
    // A Site (Industrial Yard)
    make(104, 'A SITE BOX', -40.5, 0, 3.5, 0xe05252),
    make(105, 'A HEAVEN', -30.2, 3.45, -14.2, 0x3b82f6),
    make(106, 'A LONG', -54.0, 0, -6.5, 0xf59e0b, 2.8, 1.8),
    // B Site (City & Ruins)
    make(107, 'B RUINS', 44.5, 0, 0.5, 0xe05252),
    make(108, 'B HEAVEN', 55.6, 3.6, -11.5, 0x3b82f6),
    make(109, 'B PERCH', 36.2, 1.8, -10.8, 0xe05252),
    // Close melee dummy right outside Red Spawn courtyard so you can test knife slashes/backstabs immediately!
    make(110, 'MELEE DUMMY', -4.2, 0, 34.0, 0x10b981),
  ];
}
