import {
  ALL_WEAPON_IDS,
  GrenadeWeaponId,
  HitZone,
  MapConfig,
  MapPresetId,
  MeleeKind,
  PickupKind,
  PlayerLoadout,
  SurfaceType,
  WeaponId,
} from '../sim';
import { MatchStateSnapshot } from '../host/modes';

export const NET_PROTOCOL_VERSION = 3;

export type TeamId = 'red' | 'blue';
export type NetMapId = MapPresetId;

export const WEAPON_CODE_COUNT = ALL_WEAPON_IDS.length;

export function weaponIdToCode(id: WeaponId): number {
  const idx = ALL_WEAPON_IDS.indexOf(id);
  return idx >= 0 ? idx : 0;
}

export function codeToWeaponId(code: number): WeaponId {
  return ALL_WEAPON_IDS[code] ?? 'ak47';
}

export function teamToCode(team: TeamId): number {
  return team === 'blue' ? 1 : 0;
}

export function codeToTeam(code: number): TeamId {
  return code === 1 ? 'blue' : 'red';
}

export const enum NetPlayerFlags {
  GROUNDED = 1 << 0,
  ADS = 1 << 1,
  RELOADING = 1 << 2,
  MELEE = 1 << 3,
}

export interface NetPlayerSnapshot {
  id: number;
  team: TeamId;
  alive: boolean;
  hp: number;
  weapon: WeaponId;
  flags: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yawQ: number;
  pitchQ: number;
  lean: number; // -1..+1
  crouch: number; // 0..1
}

export interface RosterEntry {
  id: number;
  name: string;
  team: TeamId;
  kills: number;
  deaths: number;
  score: number;
  pingMs: number;
  isHost: boolean;
}

export interface KillFeedEvent {
  attackerId: number;
  attackerName: string;
  attackerTeam: TeamId;
  victimId: number;
  victimName: string;
  victimTeam: TeamId;
  weapon: WeaponId;
  meleeKind?: MeleeKind;
  headshot: boolean;
  backstab?: boolean;
  timestampMs: number;
}

/**
 * Reliable (ordered) DataChannel messages for infrequent match events.
 * High-frequency inputs & snapshots travel over the binary unreliable channel.
 */
export type ReliableMessage =
  | {
      type: 'hello';
      protocol: number;
      name: string;
      loadout?: PlayerLoadout;
    }
  | {
      type: 'welcome';
      protocol: number;
      playerId: number;
      team: TeamId;
      mapId: NetMapId;
      mapConfig?: MapConfig;
      matchState?: MatchStateSnapshot;
      roomCode: string;
      spawnX: number;
      spawnY: number;
      spawnZ: number;
      spawnYaw: number;
      roster: RosterEntry[];
    }
  | {
      type: 'roster';
      roster: RosterEntry[];
    }
  | {
      type: 'match_state';
      state: MatchStateSnapshot;
    }
  | {
      type: 'set_loadout';
      loadout: PlayerLoadout;
    }
  | {
      type: 'weapon_override';
      playerId: number;
      weapon: WeaponId;
    }
  | {
      type: 'pickup_sync';
      pickups: Array<{ id: number; respawnTimerSec: number }>;
    }
  | {
      type: 'pickup_collected';
      pickupId: number;
      kind: PickupKind;
      playerId: number;
      respawnSec: number;
    }
  | {
      type: 'shot';
      shooterId: number;
      weapon: WeaponId;
      ox: number;
      oy: number;
      oz: number;
      hx: number;
      hy: number;
      hz: number;
      nx: number;
      ny: number;
      nz: number;
      hitWorld: boolean;
      surface: SurfaceType;
      isTracer: boolean;
    }
  | {
      type: 'melee';
      attackerId: number;
      kind: MeleeKind;
      weapon: WeaponId;
      chargeFrac?: number;
      hitWorld: boolean;
      hx: number;
      hy: number;
      hz: number;
      nx: number;
      ny: number;
      nz: number;
      surface: SurfaceType;
    }
  | {
      type: 'grenade_spawn';
      id: number;
      ownerId: number;
      ownerTeam: TeamId;
      kind: GrenadeWeaponId;
      x: number;
      y: number;
      z: number;
      vx: number;
      vy: number;
      vz: number;
      fuseSec: number;
    }
  | {
      type: 'grenade_detonate';
      id: number;
      kind: GrenadeWeaponId;
      x: number;
      y: number;
      z: number;
    }
  | {
      type: 'flash_blind';
      victimId: number;
      durationSec: number;
    }
  | {
      type: 'hit';
      attackerId: number;
      attackerName: string;
      attackerTeam: TeamId;
      victimId: number;
      zone: HitZone;
      damage: number;
      killed: boolean;
      victimHp: number;
      ax: number;
      ay: number;
      az: number;
      hx: number;
      hy: number;
      hz: number;
      weapon: WeaponId;
      meleeKind?: MeleeKind;
      backstab?: boolean;
    }
  | {
      type: 'kill';
      event: KillFeedEvent;
    }
  | {
      type: 'respawn';
      playerId: number;
      x: number;
      y: number;
      z: number;
      yaw: number;
    }
  | {
      type: 'swap_team';
    }
  | {
      type: 'map_change';
      mapId: NetMapId;
      mapConfig?: MapConfig;
    }
  | {
      type: 'host_closing';
      reason: string;
    };
