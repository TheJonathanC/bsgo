import { DEFAULT_MAP_CONFIG, MapConfig, WeaponId, sanitizeMapConfig } from '../sim';

export type GameModeId = 'tdm' | 'ffa' | 'koth' | 'gungame' | 'duel';
export type MatchPhase = 'lobby' | 'countdown' | 'playing' | 'round_end' | 'match_end';

export interface GameModeMeta {
  id: GameModeId;
  name: string;
  shortName: string;
  description: string;
  teamBased: boolean;
  usesCustomLoadout: boolean;
}

export const GAME_MODES: Record<GameModeId, GameModeMeta> = {
  tdm: {
    id: 'tdm',
    name: 'Team Deathmatch',
    shortName: 'TDM',
    description: 'Red vs Blue squad warfare. First team to the kill limit wins.',
    teamBased: true,
    usesCustomLoadout: true,
  },
  ffa: {
    id: 'ffa',
    name: 'Free-For-All',
    shortName: 'FFA',
    description: 'Every operator for themselves. Smart furthest-spawn placement.',
    teamBased: false,
    usesCustomLoadout: true,
  },
  koth: {
    id: 'koth',
    name: 'King of the Hill',
    shortName: 'KOTH',
    description: 'Capture & hold rotating hill zones to rack up team points.',
    teamBased: true,
    usesCustomLoadout: true,
  },
  gungame: {
    id: 'gungame',
    name: 'Gun Game',
    shortName: 'GUN GAME',
    description: 'Climb the 7-weapon ladder to the Combat Knife win. Knife demotes!',
    teamBased: false,
    usesCustomLoadout: false,
  },
  duel: {
    id: 'duel',
    name: '1v1 Arena Duels',
    shortName: '1v1 DUEL',
    description: 'Best-of-9 mirrored rounds with freeze countdown and instant resets.',
    teamBased: true,
    usesCustomLoadout: false,
  },
};

export const ALL_GAME_MODES: readonly GameModeId[] = ['tdm', 'ffa', 'koth', 'gungame', 'duel'];

export const GUN_GAME_LADDER: readonly WeaponId[] = [
  'mp5',
  'remington870',
  'ak47',
  'awm',
  'deagle',
  'glock17',
  'knife',
];

export const DUEL_ROUND_WEAPONS: readonly WeaponId[] = [
  'ak47',
  'awm',
  'deagle',
  'mp5',
  'remington870',
  'ak47',
  'glock17',
  'awm',
  'deagle',
];

export interface MatchRules {
  mode: GameModeId;
  scoreLimit: number;
  timeLimitSec: number;
  hillDurationSec: number;
  mirroredWeapons: boolean;
  pickupsEnabled: boolean;
}

export interface MatchStateSnapshot {
  mode: GameModeId;
  phase: MatchPhase;
  rules: MatchRules;
  mapConfig: MapConfig;
  timeRemainingSec: number;
  countdownSec: number;
  scoreRed: number;
  scoreBlue: number;
  leaderName: string;
  leaderScore: number;
  roundNumber: number;
  activeHillIndex: number;
  hillTimeRemainingSec: number;
  hillOwner: 'red' | 'blue' | 'neutral';
  hillContested: boolean;
  winnerLabel: string;
  winnerTeam: 'red' | 'blue' | 'none';
  gunGameTiers: Record<number, number>;
  forcedWeapon: WeaponId | null;
}

export function isTeamMode(mode: GameModeId): boolean {
  return GAME_MODES[mode].teamBased;
}

export function getDefaultMatchRules(mode: GameModeId): MatchRules {
  switch (mode) {
    case 'ffa':
      return {
        mode: 'ffa',
        scoreLimit: 20,
        timeLimitSec: 480,
        hillDurationSec: 45,
        mirroredWeapons: false,
        pickupsEnabled: true,
      };
    case 'koth':
      return {
        mode: 'koth',
        scoreLimit: 150,
        timeLimitSec: 600,
        hillDurationSec: 45,
        mirroredWeapons: false,
        pickupsEnabled: true,
      };
    case 'gungame':
      return {
        mode: 'gungame',
        scoreLimit: GUN_GAME_LADDER.length,
        timeLimitSec: 480,
        hillDurationSec: 45,
        mirroredWeapons: false,
        pickupsEnabled: false,
      };
    case 'duel':
      return {
        mode: 'duel',
        scoreLimit: 5, // Best-of-9 (first to 5 rounds)
        timeLimitSec: 90,
        hillDurationSec: 45,
        mirroredWeapons: true,
        pickupsEnabled: false,
      };
    case 'tdm':
    default:
      return {
        mode: 'tdm',
        scoreLimit: 30,
        timeLimitSec: 600,
        hillDurationSec: 45,
        mirroredWeapons: false,
        pickupsEnabled: true,
      };
  }
}

export function sanitizeMatchRules(raw?: Partial<MatchRules> | null): MatchRules {
  const mode: GameModeId =
    raw?.mode && raw.mode in GAME_MODES ? raw.mode : 'tdm';
  const def = getDefaultMatchRules(mode);
  const scoreLimit =
    typeof raw?.scoreLimit === 'number' && Number.isFinite(raw.scoreLimit)
      ? Math.max(1, Math.min(500, Math.round(raw.scoreLimit)))
      : def.scoreLimit;
  const timeLimitSec =
    typeof raw?.timeLimitSec === 'number' && Number.isFinite(raw.timeLimitSec)
      ? Math.max(30, Math.min(1800, Math.round(raw.timeLimitSec)))
      : def.timeLimitSec;
  const hillDurationSec =
    typeof raw?.hillDurationSec === 'number' && Number.isFinite(raw.hillDurationSec)
      ? Math.max(15, Math.min(180, Math.round(raw.hillDurationSec)))
      : def.hillDurationSec;
  return {
    mode,
    scoreLimit: mode === 'gungame' ? GUN_GAME_LADDER.length : scoreLimit,
    timeLimitSec,
    hillDurationSec,
    mirroredWeapons: typeof raw?.mirroredWeapons === 'boolean' ? raw.mirroredWeapons : def.mirroredWeapons,
    pickupsEnabled: typeof raw?.pickupsEnabled === 'boolean' ? raw.pickupsEnabled : def.pickupsEnabled,
  };
}

export function createInitialMatchState(
  rules: MatchRules,
  mapConfig: MapConfig = DEFAULT_MAP_CONFIG,
  phase: MatchPhase = 'playing',
): MatchStateSnapshot {
  return {
    mode: rules.mode,
    phase,
    rules: sanitizeMatchRules(rules),
    mapConfig: sanitizeMapConfig(mapConfig),
    timeRemainingSec: rules.timeLimitSec,
    countdownSec: 0,
    scoreRed: 0,
    scoreBlue: 0,
    leaderName: '',
    leaderScore: 0,
    roundNumber: 1,
    activeHillIndex: 0,
    hillTimeRemainingSec: rules.hillDurationSec,
    hillOwner: 'neutral',
    hillContested: false,
    winnerLabel: '',
    winnerTeam: 'none',
    gunGameTiers: {},
    forcedWeapon: null,
  };
}
