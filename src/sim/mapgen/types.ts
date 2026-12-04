export type MapPresetId = 'tactical' | 'seeded' | 'gym';
export type MapGridSize = 3 | 4 | 5;
export type SpawnLayoutId = 'diagonal' | 'same_side' | 'center';
export type TimeOfDayId = 'noon' | 'golden' | 'overcast' | 'night';

export type PickupKind = 'health' | 'ammo';

export interface PickupSpawn {
  id: number;
  kind: PickupKind;
  x: number;
  y: number;
  z: number;
}

export interface HillZone {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  radius: number;
}

export interface MapConfig {
  preset: MapPresetId;
  seed: string;
  gridSize: MapGridSize;
  spawnLayout: SpawnLayoutId;
  timeOfDay: TimeOfDayId;
  pickupsEnabled: boolean;
}

export const DEFAULT_MAP_CONFIG: MapConfig = {
  preset: 'tactical',
  seed: 'VORTEX-742',
  gridSize: 3,
  spawnLayout: 'diagonal',
  timeOfDay: 'noon',
  pickupsEnabled: true,
};

const SEED_WORDS = [
  'APEX',
  'VORTEX',
  'TITAN',
  'SPECTRE',
  'KODIAK',
  'FALCON',
  'COBALT',
  'MIRAGE',
  'DUST',
  'IRON',
  'NOVA',
  'ONYX',
  'VECTOR',
  'ATLAS',
  'STRIKE',
  'DELTA',
];

/**
 * Deterministic FNV-1a 32-bit string hash for converting any user seed string into a PRNG seed.
 */
export function hashSeed(seed: string): number {
  const clean = seed.trim().toUpperCase() || 'BSGO-DEFAULT';
  let h = 0x811c9dc5;
  for (let i = 0; i < clean.length; i++) {
    h ^= clean.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h === 0 ? 0x5eed1337 : h;
}

export function generateRandomSeed(rng: () => number = Math.random): string {
  const word = SEED_WORDS[Math.floor(rng() * SEED_WORDS.length)] ?? 'APEX';
  const num = 100 + Math.floor(rng() * 900);
  return `${word}-${num}`;
}

export function sanitizeSeed(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_MAP_CONFIG.seed;
  const clean = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24);
  return clean || DEFAULT_MAP_CONFIG.seed;
}

export function sanitizeMapConfig(raw?: Partial<MapConfig> | null): MapConfig {
  const preset: MapPresetId =
    raw?.preset === 'seeded' || raw?.preset === 'gym' || raw?.preset === 'tactical'
      ? raw.preset
      : DEFAULT_MAP_CONFIG.preset;
  const gridSize: MapGridSize =
    raw?.gridSize === 3 || raw?.gridSize === 4 || raw?.gridSize === 5
      ? raw.gridSize
      : DEFAULT_MAP_CONFIG.gridSize;
  const spawnLayout: SpawnLayoutId =
    raw?.spawnLayout === 'diagonal' || raw?.spawnLayout === 'same_side' || raw?.spawnLayout === 'center'
      ? raw.spawnLayout
      : DEFAULT_MAP_CONFIG.spawnLayout;
  const timeOfDay: TimeOfDayId =
    raw?.timeOfDay === 'noon' ||
    raw?.timeOfDay === 'golden' ||
    raw?.timeOfDay === 'overcast' ||
    raw?.timeOfDay === 'night'
      ? raw.timeOfDay
      : DEFAULT_MAP_CONFIG.timeOfDay;

  return {
    preset,
    seed: sanitizeSeed(raw?.seed),
    gridSize,
    spawnLayout,
    timeOfDay,
    pickupsEnabled: typeof raw?.pickupsEnabled === 'boolean' ? raw.pickupsEnabled : DEFAULT_MAP_CONFIG.pickupsEnabled,
  };
}
