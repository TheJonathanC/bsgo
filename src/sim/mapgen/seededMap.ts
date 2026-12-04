import { BeanDummy } from '../hitscan';
import { SeededRng } from '../rng';
import { SpawnPoint, World, WorldBuilder, createTestBoxMap } from '../world';
import { createRangeDummies } from '../hitscan';
import {
  CELL_HALF,
  CELL_SIZE,
  COMBAT_SET_PIECES,
  PORTAL_HALF_WIDTH,
  SetPieceId,
  buildSetPiece,
} from './setPieces';
import { createTacticalArenaMap, createTacticalMapDummies } from './tacticalMap';
import { MapConfig, SpawnLayoutId, hashSeed, sanitizeMapConfig } from './types';

export interface GeneratedCellInfo {
  gx: number;
  gz: number;
  kind: SetPieceId;
  rotQuarter: 0 | 1 | 2 | 3;
}

function getSpawnCells(
  gridSize: number,
  spawnLayout: SpawnLayoutId,
): { red: [number, number]; blue: [number, number] } {
  const last = gridSize - 1;
  const mid = Math.floor(gridSize / 2);
  if (spawnLayout === 'same_side') {
    // SW corner vs SE corner (same-side flank race)
    return { red: [0, last], blue: [last, last] };
  }
  if (spawnLayout === 'center') {
    // Opposite edge centers (South-Center vs North-Center)
    return { red: [mid, last], blue: [mid, 0] };
  }
  // Default: Opposite diagonal corners (SW vs NE)
  return { red: [0, last], blue: [last, 0] };
}

/**
 * Verifies BFS connectivity from `start` to every cell in the N×N grid (all adjacent interior cells share 10m portals).
 */
export function verifyGridConnectivity(gridSize: number, start: [number, number]): boolean {
  const visited = new Uint8Array(gridSize * gridSize);
  const queue: Array<[number, number]> = [start];
  visited[start[1] * gridSize + start[0]] = 1;
  let count = 0;

  while (queue.length > 0) {
    const [cx, cz] = queue.shift()!;
    count++;
    const dirs: Array<[number, number]> = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (const [dx, dz] of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < 0 || nx >= gridSize || nz < 0 || nz >= gridSize) continue;
      const idx = nz * gridSize + nx;
      if (!visited[idx]) {
        visited[idx] = 1;
        queue.push([nx, nz]);
      }
    }
  }
  return count === gridSize * gridSize;
}

const SECTOR_LETTERS = ['A', 'B', 'C', 'D', 'E'];

/**
 * Builds a deterministic, rule-validated seeded set-piece map of size (gridSize × 36 m)^2.
 * Same `config` always produces bit-identical geometry, spawns, pickups, and KOTH hill zones.
 */
export function createSeededMap(rawConfig: Partial<MapConfig>): World {
  const config = sanitizeMapConfig({ ...rawConfig, preset: 'seeded' });
  const n = config.gridSize;
  const rng = new SeededRng(hashSeed(`${config.seed}|${n}|${config.spawnLayout}`));
  const wb = new WorldBuilder();

  const totalSize = n * CELL_SIZE;
  const halfTotal = totalSize * 0.5;
  const { red: redCell, blue: blueCell } = getSpawnCells(n, config.spawnLayout);
  const centerCell: [number, number] = [Math.floor(n / 2), Math.floor(n / 2)];

  // 1. Assign set piece to every cell with no touching duplicate combat pieces
  const grid: GeneratedCellInfo[][] = Array.from({ length: n }, () => []);
  for (let gz = 0; gz < n; gz++) {
    for (let gx = 0; gx < n; gx++) {
      let kind: SetPieceId;
      let rotQuarter: 0 | 1 | 2 | 3 = (Math.floor(rng.next() * 4) % 4) as 0 | 1 | 2 | 3;

      if (gx === redCell[0] && gz === redCell[1]) {
        kind = 'spawn_courtyard';
        rotQuarter = 0;
      } else if (gx === blueCell[0] && gz === blueCell[1]) {
        kind = 'spawn_courtyard';
        rotQuarter = 2;
      } else if (gx === centerCell[0] && gz === centerCell[1]) {
        kind = 'central_plaza';
        rotQuarter = (Math.floor(rng.next() * 2) as 0 | 1);
      } else {
        const northKind = gz > 0 ? grid[gz - 1]![gx]?.kind : null;
        const westKind = gx > 0 ? grid[gz]![gx - 1]?.kind : null;
        const candidates = COMBAT_SET_PIECES.filter((k) => k !== northKind && k !== westKind);
        const pool = candidates.length > 0 ? candidates : COMBAT_SET_PIECES;
        kind = pool[Math.floor(rng.next() * pool.length)]!;
      }

      grid[gz]![gx] = { gx, gz, kind, rotQuarter };
    }
  }

  // Validate BFS reachability across the entire generated grid
  if (!verifyGridConnectivity(n, redCell)) {
    throw new Error('Seeded map grid failed BFS connectivity validation');
  }

  // 2. Main ground slab & exterior fortress perimeter walls
  const C_FLOOR_BASE = 0x565d68;
  const C_WALL_EXT = 0x383f4a;
  const C_WALL_DIV = 0x737b88;
  const C_LINTEL = 0x2e3540;

  wb.addAabb(-halfTotal, -1.0, -halfTotal, halfTotal, 0, halfTotal, 'concrete', C_FLOOR_BASE, 'floor');

  const outerH = 9.5;
  const wallT = 1.4;
  wb.addAabb(-halfTotal - wallT, 0, -halfTotal - wallT, halfTotal + wallT, outerH, -halfTotal, 'concrete', C_WALL_EXT);
  wb.addAabb(-halfTotal - wallT, 0, halfTotal, halfTotal + wallT, outerH, halfTotal + wallT, 'concrete', C_WALL_EXT);
  wb.addAabb(-halfTotal - wallT, 0, -halfTotal, -halfTotal, outerH, halfTotal, 'concrete', C_WALL_EXT);
  wb.addAabb(halfTotal, 0, -halfTotal, halfTotal + wallT, outerH, halfTotal, 'concrete', C_WALL_EXT);

  const cellCenter = (gx: number, gz: number): { x: number; z: number } => ({
    x: -halfTotal + (gx + 0.5) * CELL_SIZE,
    z: -halfTotal + (gz + 0.5) * CELL_SIZE,
  });

  // 3. Standardized interior sector divider walls with 10 m wide clear N/S/E/W portals + overhead lintels
  const divH = 6.2;
  const divHalfT = 0.55;
  const portalH = 4.0;

  // Vertical (East-West) dividers between column gx and gx+1
  for (let gz = 0; gz < n; gz++) {
    const cz = -halfTotal + (gz + 0.5) * CELL_SIZE;
    for (let gx = 0; gx < n - 1; gx++) {
      const wallX = -halfTotal + (gx + 1) * CELL_SIZE;
      // North wing of divider
      wb.addAabb(
        wallX - divHalfT,
        0,
        cz - CELL_HALF,
        wallX + divHalfT,
        divH,
        cz - PORTAL_HALF_WIDTH,
        'concrete',
        C_WALL_DIV,
      );
      // South wing of divider
      wb.addAabb(
        wallX - divHalfT,
        0,
        cz + PORTAL_HALF_WIDTH,
        wallX + divHalfT,
        divH,
        cz + CELL_HALF,
        'concrete',
        C_WALL_DIV,
      );
      // Overhead portal lintel
      wb.addAabb(
        wallX - divHalfT,
        portalH,
        cz - PORTAL_HALF_WIDTH,
        wallX + divHalfT,
        divH,
        cz + PORTAL_HALF_WIDTH,
        'concrete',
        C_LINTEL,
      );
    }
  }

  // Horizontal (North-South) dividers between row gz and gz+1
  for (let gx = 0; gx < n; gx++) {
    const cx = -halfTotal + (gx + 0.5) * CELL_SIZE;
    for (let gz = 0; gz < n - 1; gz++) {
      const wallZ = -halfTotal + (gz + 1) * CELL_SIZE;
      // West wing
      wb.addAabb(
        cx - CELL_HALF,
        0,
        wallZ - divHalfT,
        cx - PORTAL_HALF_WIDTH,
        divH,
        wallZ + divHalfT,
        'concrete',
        C_WALL_DIV,
      );
      // East wing
      wb.addAabb(
        cx + PORTAL_HALF_WIDTH,
        0,
        wallZ - divHalfT,
        cx + CELL_HALF,
        divH,
        wallZ + divHalfT,
        'concrete',
        C_WALL_DIV,
      );
      // Overhead lintel
      wb.addAabb(
        cx - PORTAL_HALF_WIDTH,
        portalH,
        wallZ - divHalfT,
        cx + PORTAL_HALF_WIDTH,
        divH,
        wallZ + divHalfT,
        'concrete',
        C_LINTEL,
      );
    }
  }

  // 4. Emit every curated set piece and collect spawns/hills
  const redCenter = cellCenter(redCell[0], redCell[1]);
  const blueCenter = cellCenter(blueCell[0], blueCell[1]);
  const redFaceYaw = Math.atan2(-(blueCenter.x - redCenter.x), -(blueCenter.z - redCenter.z));
  const blueFaceYaw = Math.atan2(-(redCenter.x - blueCenter.x), -(redCenter.z - blueCenter.z));

  let redSpawns: SpawnPoint[] = [];
  let blueSpawns: SpawnPoint[] = [];
  const ffaSpawns: SpawnPoint[] = [];
  let duelSpawns: [SpawnPoint, SpawnPoint] | undefined;

  const hillCandidates: Array<{ name: string; x: number; y: number; z: number; radius: number; distFromCenter: number }> = [];

  for (let gz = 0; gz < n; gz++) {
    for (let gx = 0; gx < n; gx++) {
      const cell = grid[gz]![gx]!;
      const pos = cellCenter(gx, gz);
      const sectorCode = `${SECTOR_LETTERS[gx] ?? 'X'}${gz + 1}`;

      const isRed = gx === redCell[0] && gz === redCell[1];
      const isBlue = gx === blueCell[0] && gz === blueCell[1];

      const res = buildSetPiece(wb, cell.kind, pos.x, pos.z, cell.rotQuarter, config.pickupsEnabled, {
        team: isRed ? 'red' : isBlue ? 'blue' : undefined,
        faceYawWorld: isRed ? redFaceYaw : isBlue ? blueFaceYaw : undefined,
        cellLabel: `SECTOR ${sectorCode}`,
      });

      if (isRed) redSpawns = res.teamSpawns;
      if (isBlue) blueSpawns = res.teamSpawns;
      for (const sp of res.ffaSpawns) ffaSpawns.push(sp);
      if (res.duelSpawns.length >= 2) {
        duelSpawns = [res.duelSpawns[0]!, res.duelSpawns[1]!];
      }
      if (res.hillCandidate) {
        hillCandidates.push({
          ...res.hillCandidate,
          distFromCenter: Math.hypot(pos.x, pos.z),
        });
      }
    }
  }

  // Pick up to 5 well-distributed KOTH hills starting with Central Plaza first
  hillCandidates.sort((a, b) => a.distFromCenter - b.distFromCenter);
  const selectedHills = hillCandidates.slice(0, Math.min(5, hillCandidates.length));
  for (const h of selectedHills) {
    wb.addHillZone(h.name, h.x, h.y, h.z, h.radius);
  }

  const spawn = redSpawns[0] ?? { x: redCenter.x, y: 0, z: redCenter.z, yaw: redFaceYaw };
  const layoutTag =
    config.spawnLayout === 'diagonal' ? 'Diag' : config.spawnLayout === 'same_side' ? 'Flank' : 'Center';

  return wb.build(
    `Seeded ${n}×${n} · ${config.seed} (${layoutTag})`,
    spawn,
    blueSpawns.length > 0 ? blueSpawns : [spawn],
    redSpawns.length > 0 ? redSpawns : [spawn],
    {
      ffaSpawns,
      duelSpawns,
      timeOfDay: config.timeOfDay,
      mapConfig: config,
      bounds: { minX: -halfTotal, maxX: halfTotal, minZ: -halfTotal, maxZ: halfTotal },
    },
  );
}

/**
 * Places interactive practice bean dummies cleanly across the generated seeded map's FFA & central positions.
 */
export function createSeededMapDummies(world: World): BeanDummy[] {
  const dummies: BeanDummy[] = [];
  const colors = [0xe05252, 0xf59e0b, 0x3b82f6, 0x10b981];
  const sp = world.spawn;

  // Put one close melee dummy right outside Red spawn courtyard for immediate practice
  const fwdX = -Math.sin(sp.yaw);
  const fwdZ = -Math.cos(sp.yaw);
  dummies.push({
    id: 200,
    label: 'MELEE DUMMY',
    baseX: sp.x + fwdX * 7.2,
    baseY: 0,
    baseZ: sp.z + fwdZ * 7.2,
    x: sp.x + fwdX * 7.2,
    y: 0,
    z: sp.z + fwdZ * 7.2,
    yaw: sp.yaw + Math.PI,
    hp: 100,
    maxHp: 100,
    alive: true,
    respawnTimerSec: 0,
    strafeAmp: 0,
    strafeSpeed: 0,
    strafePhase: 0,
    hitFlashSec: 0,
    flinchAngle: 0,
    color: 0x10b981,
  });

  // Add targets at FFA spawns across the map (skip spawns right next to player)
  let id = 201;
  for (let i = 0; i < world.ffaSpawns.length && dummies.length < 10; i++) {
    const p = world.ffaSpawns[i]!;
    if (Math.hypot(p.x - sp.x, p.z - sp.z) < 16) continue;
    dummies.push({
      id: id++,
      label: `TARGET ${i + 1}`,
      baseX: p.x,
      baseY: p.y,
      baseZ: p.z,
      x: p.x,
      y: p.y,
      z: p.z,
      yaw: p.yaw,
      hp: 100,
      maxHp: 100,
      alive: true,
      respawnTimerSec: 0,
      strafeAmp: i % 3 === 0 ? 2.2 : 0,
      strafeSpeed: i % 3 === 0 ? 1.8 : 0,
      strafePhase: i * 1.2,
      hitFlashSec: 0,
      flinchAngle: 0,
      color: colors[i % colors.length]!,
    });
  }
  return dummies;
}

/**
 * Unified map builder for all presets: Handcrafted Tactical Arena, Seeded Set-Piece Maps, or Firing Range.
 */
export function createWorldFromConfig(rawConfig: Partial<MapConfig>): { world: World; dummies: BeanDummy[] } {
  const cfg = sanitizeMapConfig(rawConfig);
  if (cfg.preset === 'seeded') {
    const world = createSeededMap(cfg);
    return { world, dummies: createSeededMapDummies(world) };
  }
  if (cfg.preset === 'gym') {
    return {
      world: createTestBoxMap(cfg.timeOfDay, cfg.pickupsEnabled),
      dummies: createRangeDummies(),
    };
  }
  return {
    world: createTacticalArenaMap(cfg.timeOfDay, cfg.pickupsEnabled),
    dummies: createTacticalMapDummies(),
  };
}
