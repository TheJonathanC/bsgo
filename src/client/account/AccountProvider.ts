import { DEFAULT_LOADOUT, PlayerLoadout, WeaponId } from '../../sim';
import { sanitizeLoadout, sanitizePlayerName } from '../settings';

export type AccountProviderKind = 'local' | 'supabase' | 'clerk';

export interface PlayerCareerStats {
  kills: number;
  deaths: number;
  headshots: number;
  meleeKills: number;
  backstabs: number;
  grenadeKills: number;
  matchesPlayed: number;
  matchesWon: number;
  pickupsCollected: number;
  weaponKills: Partial<Record<WeaponId, number>>;
}

export interface PlayerProfile {
  version: 1;
  id: string;
  provider: AccountProviderKind;
  displayName: string;
  callsignTag: string;
  createdAtIso: string;
  updatedAtIso: string;
  favoriteLoadout: PlayerLoadout;
  stats: PlayerCareerStats;
}

export interface KillRecordEvent {
  weapon: WeaponId;
  headshot: boolean;
  melee: boolean;
  backstab: boolean;
  grenade: boolean;
}

export interface CloudSyncStatus {
  connected: boolean;
  provider: AccountProviderKind;
  label: string;
}

/**
 * Clean AccountProvider interface designed so local-first storage works with zero backend cost today,
 * and future OAuth/Email cloud providers (Supabase Auth / Clerk) plug directly into the same contract.
 */
export interface AccountProvider {
  getProfile(): PlayerProfile;
  saveProfile(profile: PlayerProfile): void;
  updateIdentity(displayName: string, callsignTag?: string): PlayerProfile;
  updateFavoriteLoadout(loadout: PlayerLoadout): PlayerProfile;
  recordKill(evt: KillRecordEvent): PlayerProfile;
  recordDeath(): PlayerProfile;
  recordPickup(): PlayerProfile;
  recordMatchResult(won: boolean): PlayerProfile;
  exportJson(): string;
  importJson(rawJson: string): PlayerProfile;
  resetStats(): PlayerProfile;
  getCloudStatus(): CloudSyncStatus;
}

const PROFILE_STORAGE_KEY = 'bsgo.profile.v1';

function createEmptyStats(): PlayerCareerStats {
  return {
    kills: 0,
    deaths: 0,
    headshots: 0,
    meleeKills: 0,
    backstabs: 0,
    grenadeKills: 0,
    matchesPlayed: 0,
    matchesWon: 0,
    pickupsCollected: 0,
    weaponKills: {},
  };
}

function generateLocalProfileId(): string {
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  return `loc_${Date.now().toString(36)}_${rand}`;
}

function sanitizeTag(raw: unknown): string {
  if (typeof raw !== 'string') return 'BSGO';
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4) || 'BSGO';
}

function sanitizeStats(raw: unknown): PlayerCareerStats {
  const base = createEmptyStats();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;

  base.kills = num(r.kills);
  base.deaths = num(r.deaths);
  base.headshots = num(r.headshots);
  base.meleeKills = num(r.meleeKills);
  base.backstabs = num(r.backstabs);
  base.grenadeKills = num(r.grenadeKills);
  base.matchesPlayed = num(r.matchesPlayed);
  base.matchesWon = num(r.matchesWon);
  base.pickupsCollected = num(r.pickupsCollected);

  if (r.weaponKills && typeof r.weaponKills === 'object') {
    for (const [k, v] of Object.entries(r.weaponKills as Record<string, unknown>)) {
      const n = num(v);
      if (n > 0) base.weaponKills[k as WeaponId] = n;
    }
  }
  return base;
}

export class LocalAccountProvider implements AccountProvider {
  private profile: PlayerProfile;

  constructor(initialName = 'Player', initialLoadout: PlayerLoadout = DEFAULT_LOADOUT) {
    this.profile = this.loadOrCreate(initialName, initialLoadout);
  }

  private loadOrCreate(defaultName: string, defaultLoadout: PlayerLoadout): PlayerProfile {
    const now = new Date().toISOString();
    try {
      const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PlayerProfile>;
        return {
          version: 1,
          id: typeof parsed.id === 'string' && parsed.id ? parsed.id : generateLocalProfileId(),
          provider: 'local',
          displayName: sanitizePlayerName(parsed.displayName ?? defaultName),
          callsignTag: sanitizeTag(parsed.callsignTag),
          createdAtIso: typeof parsed.createdAtIso === 'string' ? parsed.createdAtIso : now,
          updatedAtIso: typeof parsed.updatedAtIso === 'string' ? parsed.updatedAtIso : now,
          favoriteLoadout: sanitizeLoadout(parsed.favoriteLoadout ?? defaultLoadout),
          stats: sanitizeStats(parsed.stats),
        };
      }
    } catch {
      // ignore corrupted storage
    }

    const fresh: PlayerProfile = {
      version: 1,
      id: generateLocalProfileId(),
      provider: 'local',
      displayName: sanitizePlayerName(defaultName),
      callsignTag: 'BSGO',
      createdAtIso: now,
      updatedAtIso: now,
      favoriteLoadout: { ...defaultLoadout },
      stats: createEmptyStats(),
    };
    this.saveProfile(fresh);
    return fresh;
  }

  getProfile(): PlayerProfile {
    return this.profile;
  }

  saveProfile(profile: PlayerProfile): void {
    profile.updatedAtIso = new Date().toISOString();
    this.profile = profile;
    try {
      window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    } catch {
      // ignore quota/private-mode errors
    }
  }

  updateIdentity(displayName: string, callsignTag?: string): PlayerProfile {
    this.profile.displayName = sanitizePlayerName(displayName);
    if (callsignTag !== undefined) {
      this.profile.callsignTag = sanitizeTag(callsignTag);
    }
    this.saveProfile(this.profile);
    return this.profile;
  }

  updateFavoriteLoadout(loadout: PlayerLoadout): PlayerProfile {
    this.profile.favoriteLoadout = sanitizeLoadout(loadout);
    this.saveProfile(this.profile);
    return this.profile;
  }

  recordKill(evt: KillRecordEvent): PlayerProfile {
    const s = this.profile.stats;
    s.kills += 1;
    if (evt.headshot) s.headshots += 1;
    if (evt.melee) s.meleeKills += 1;
    if (evt.backstab) s.backstabs += 1;
    if (evt.grenade) s.grenadeKills += 1;
    s.weaponKills[evt.weapon] = (s.weaponKills[evt.weapon] ?? 0) + 1;
    this.saveProfile(this.profile);
    return this.profile;
  }

  recordDeath(): PlayerProfile {
    this.profile.stats.deaths += 1;
    this.saveProfile(this.profile);
    return this.profile;
  }

  recordPickup(): PlayerProfile {
    this.profile.stats.pickupsCollected += 1;
    this.saveProfile(this.profile);
    return this.profile;
  }

  recordMatchResult(won: boolean): PlayerProfile {
    this.profile.stats.matchesPlayed += 1;
    if (won) this.profile.stats.matchesWon += 1;
    this.saveProfile(this.profile);
    return this.profile;
  }

  exportJson(): string {
    return JSON.stringify(this.profile, null, 2);
  }

  importJson(rawJson: string): PlayerProfile {
    const parsed = JSON.parse(rawJson) as Partial<PlayerProfile>;
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid BSGO profile JSON.');
    }
    const next: PlayerProfile = {
      version: 1,
      id: typeof parsed.id === 'string' && parsed.id ? parsed.id : this.profile.id,
      provider: 'local',
      displayName: sanitizePlayerName(parsed.displayName ?? this.profile.displayName),
      callsignTag: sanitizeTag(parsed.callsignTag ?? this.profile.callsignTag),
      createdAtIso:
        typeof parsed.createdAtIso === 'string' ? parsed.createdAtIso : this.profile.createdAtIso,
      updatedAtIso: new Date().toISOString(),
      favoriteLoadout: sanitizeLoadout(parsed.favoriteLoadout ?? this.profile.favoriteLoadout),
      stats: sanitizeStats(parsed.stats),
    };
    this.saveProfile(next);
    return next;
  }

  resetStats(): PlayerProfile {
    this.profile.stats = createEmptyStats();
    this.saveProfile(this.profile);
    return this.profile;
  }

  getCloudStatus(): CloudSyncStatus {
    return {
      connected: false,
      provider: 'local',
      label: 'Local Profile · Cloud Sync Ready',
    };
  }
}

export function computeKdRatio(stats: PlayerCareerStats): string {
  if (stats.deaths === 0) return stats.kills.toFixed(2);
  return (stats.kills / stats.deaths).toFixed(2);
}

export function computeHeadshotPct(stats: PlayerCareerStats): string {
  if (stats.kills === 0) return '0%';
  return `${Math.round((stats.headshots / stats.kills) * 100)}%`;
}
