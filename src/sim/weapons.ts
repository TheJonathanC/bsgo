import { InputButton, PlayerInput, TICK_DT } from './input';
import { clamp, degToRad, len2, lerp } from './math';
import { GrenadeKind, getGrenadeFuseSec } from './projectiles';
import { SeededRng } from './rng';
import { MovementTunables } from './tunables';

export type PrimaryWeaponId = 'ak47' | 'awm' | 'remington870' | 'mp5';
export type SecondaryWeaponId = 'glock17' | 'deagle';
export type GrenadeWeaponId = GrenadeKind; // 'frag' | 'smoke' | 'flash'
export type WeaponId = PrimaryWeaponId | SecondaryWeaponId | 'knife' | GrenadeWeaponId;

export type MeleeKind = 'none' | 'quick_slash' | 'slash' | 'stab';

export interface PlayerLoadout {
  primary: PrimaryWeaponId;
  secondary: SecondaryWeaponId;
  grenade: GrenadeWeaponId;
}

export const PRIMARY_WEAPONS: readonly PrimaryWeaponId[] = ['ak47', 'awm', 'remington870', 'mp5'];
export const SECONDARY_WEAPONS: readonly SecondaryWeaponId[] = ['glock17', 'deagle'];
export const GRENADE_WEAPONS: readonly GrenadeWeaponId[] = ['frag', 'smoke', 'flash'];
export const ALL_WEAPON_IDS: readonly WeaponId[] = [
  'ak47',
  'awm',
  'remington870',
  'mp5',
  'glock17',
  'deagle',
  'knife',
  'frag',
  'smoke',
  'flash',
];

export const DEFAULT_LOADOUT: PlayerLoadout = {
  primary: 'ak47',
  secondary: 'glock17',
  grenade: 'frag',
};

export interface RecoilPoint {
  /** Upward pitch offset in degrees */
  pitchDeg: number;
  /** Horizontal yaw offset in degrees (+ = right, - = left) */
  yawDeg: number;
}

export interface WeaponSpec {
  id: WeaponId;
  name: string;
  shortDesc: string;
  slot: 1 | 2 | 3 | 4;
  isMeleeOnly: boolean;
  isGrenade: boolean;
  fireMode: 'semi' | 'auto' | 'melee' | 'throw';
  fireRate: number; // shots/s
  magSize: number;
  reserveMax: number;
  pelletsPerShot: number;
  pelletSpreadDeg: number;
  damageHead: number;
  damageBody: number;
  damageLegs: number;
  falloffStartM: number;
  falloffEndM: number;
  falloffMultiplier: number;
  reloadTacticalSec: number;
  reloadEmptySec: number;
  reloadShellByShell: boolean;
  reloadShellSec: number;
  cycleAction: 'none' | 'bolt' | 'pump';
  cycleDurationSec: number;
  hasScopeOverlay: boolean;
  equipTimeSec: number;
  baseSpreadDeg: number;
  movingSpreadDeg: number;
  jumpSpreadDeg: number;
  adsZoom: number;
  adsZoomAlt: number;
  adsSpreadScale: number;
  /** Movement speed multiplier while holding weapon (hipfire) */
  moveSpeedScale: number;
  /** Movement speed multiplier while aiming down sights */
  adsMoveSpeedScale: number;
  firstShotRecoverSec: number;
  spamWindowSec: number;
  spamBloomDeg: number;
  maxSpamBloomDeg: number;
  recoilResetSec: number;
  cameraFollowRatio: number;
  punchPitchDeg: number;
  punchYawJitterDeg: number;
  recoilJitterDeg: number;
  pattern: readonly RecoilPoint[];
}

const AK47_PATTERN: readonly RecoilPoint[] = [
  { pitchDeg: 0.0, yawDeg: 0.0 },
  { pitchDeg: 0.55, yawDeg: 0.04 },
  { pitchDeg: 1.25, yawDeg: -0.05 },
  { pitchDeg: 2.05, yawDeg: 0.25 },
  { pitchDeg: 2.95, yawDeg: 0.58 },
  { pitchDeg: 3.85, yawDeg: 0.85 },
  { pitchDeg: 4.65, yawDeg: 1.08 },
  { pitchDeg: 5.3, yawDeg: 1.15 },
  { pitchDeg: 5.8, yawDeg: 0.95 },
  { pitchDeg: 6.1, yawDeg: 0.45 },
  { pitchDeg: 6.25, yawDeg: -0.25 },
  { pitchDeg: 6.3, yawDeg: -1.0 },
  { pitchDeg: 6.35, yawDeg: -1.65 },
  { pitchDeg: 6.3, yawDeg: -2.05 },
  { pitchDeg: 6.25, yawDeg: -2.15 },
  { pitchDeg: 6.2, yawDeg: -1.85 },
  { pitchDeg: 6.2, yawDeg: -1.25 },
  { pitchDeg: 6.25, yawDeg: -0.5 },
  { pitchDeg: 6.3, yawDeg: 0.35 },
  { pitchDeg: 6.35, yawDeg: 1.15 },
  { pitchDeg: 6.35, yawDeg: 1.8 },
  { pitchDeg: 6.3, yawDeg: 2.15 },
  { pitchDeg: 6.25, yawDeg: 2.05 },
  { pitchDeg: 6.2, yawDeg: 1.55 },
  { pitchDeg: 6.2, yawDeg: 0.85 },
  { pitchDeg: 6.25, yawDeg: 0.05 },
  { pitchDeg: 6.3, yawDeg: -0.75 },
  { pitchDeg: 6.3, yawDeg: -1.45 },
  { pitchDeg: 6.25, yawDeg: -1.85 },
  { pitchDeg: 6.2, yawDeg: -1.6 },
];

const MP5_PATTERN: readonly RecoilPoint[] = [
  { pitchDeg: 0.0, yawDeg: 0.0 },
  { pitchDeg: 0.32, yawDeg: -0.04 },
  { pitchDeg: 0.72, yawDeg: 0.08 },
  { pitchDeg: 1.18, yawDeg: 0.22 },
  { pitchDeg: 1.68, yawDeg: 0.34 },
  { pitchDeg: 2.15, yawDeg: 0.32 },
  { pitchDeg: 2.55, yawDeg: 0.14 },
  { pitchDeg: 2.85, yawDeg: -0.18 },
  { pitchDeg: 3.05, yawDeg: -0.56 },
  { pitchDeg: 3.15, yawDeg: -0.88 },
  { pitchDeg: 3.2, yawDeg: -1.02 },
  { pitchDeg: 3.2, yawDeg: -0.85 },
  { pitchDeg: 3.25, yawDeg: -0.45 },
  { pitchDeg: 3.25, yawDeg: 0.12 },
  { pitchDeg: 3.25, yawDeg: 0.65 },
  { pitchDeg: 3.25, yawDeg: 1.02 },
  { pitchDeg: 3.2, yawDeg: 1.08 },
  { pitchDeg: 3.2, yawDeg: 0.78 },
  { pitchDeg: 3.2, yawDeg: 0.28 },
  { pitchDeg: 3.2, yawDeg: -0.32 },
  { pitchDeg: 3.2, yawDeg: -0.84 },
  { pitchDeg: 3.2, yawDeg: -1.05 },
  { pitchDeg: 3.2, yawDeg: -0.82 },
  { pitchDeg: 3.2, yawDeg: -0.35 },
  { pitchDeg: 3.2, yawDeg: 0.24 },
  { pitchDeg: 3.2, yawDeg: 0.74 },
  { pitchDeg: 3.2, yawDeg: 0.96 },
  { pitchDeg: 3.2, yawDeg: 0.72 },
  { pitchDeg: 3.2, yawDeg: 0.25 },
  { pitchDeg: 3.2, yawDeg: -0.2 },
];

const GLOCK17_PATTERN: readonly RecoilPoint[] = [
  { pitchDeg: 0.0, yawDeg: 0.0 },
  { pitchDeg: 0.9, yawDeg: 0.1 },
  { pitchDeg: 1.85, yawDeg: -0.15 },
  { pitchDeg: 2.7, yawDeg: 0.28 },
  { pitchDeg: 3.35, yawDeg: -0.25 },
  { pitchDeg: 3.8, yawDeg: 0.18 },
];

const DEAGLE_PATTERN: readonly RecoilPoint[] = [
  { pitchDeg: 0.0, yawDeg: 0.0 },
  { pitchDeg: 2.2, yawDeg: 0.25 },
  { pitchDeg: 4.1, yawDeg: -0.38 },
  { pitchDeg: 5.5, yawDeg: 0.45 },
  { pitchDeg: 6.4, yawDeg: -0.42 },
];

const SINGLE_SHOT_PATTERN: readonly RecoilPoint[] = [
  { pitchDeg: 0.0, yawDeg: 0.0 },
  { pitchDeg: 2.6, yawDeg: 0.12 },
];

const ZERO_PATTERN: readonly RecoilPoint[] = [{ pitchDeg: 0, yawDeg: 0 }];

export const WEAPONS: Record<WeaponId, WeaponSpec> = {
  ak47: {
    id: 'ak47',
    name: 'AK-47',
    shortDesc: '7.62mm Assault Rifle · 1-tap headshots',
    slot: 1,
    isMeleeOnly: false,
    isGrenade: false,
    fireMode: 'auto',
    fireRate: 9.75, // 585 RPM
    magSize: 30,
    reserveMax: 90,
    pelletsPerShot: 1,
    pelletSpreadDeg: 0,
    damageHead: 160,
    damageBody: 40,
    damageLegs: 34,
    falloffStartM: 9999,
    falloffEndM: 9999,
    falloffMultiplier: 1.0,
    reloadTacticalSec: 1.75,
    reloadEmptySec: 2.15,
    reloadShellByShell: false,
    reloadShellSec: 0,
    cycleAction: 'none',
    cycleDurationSec: 0,
    hasScopeOverlay: false,
    equipTimeSec: 0.55,
    baseSpreadDeg: 0.25,
    movingSpreadDeg: 6.0,
    jumpSpreadDeg: 8.5,
    adsZoom: 1.25,
    adsZoomAlt: 1.25,
    adsSpreadScale: 0.75,
    moveSpeedScale: 1.0,
    adsMoveSpeedScale: 0.84,
    firstShotRecoverSec: 0.3,
    spamWindowSec: 0,
    spamBloomDeg: 0,
    maxSpamBloomDeg: 0,
    recoilResetSec: 0.36,
    cameraFollowRatio: 0.6,
    punchPitchDeg: 0.9,
    punchYawJitterDeg: 0.16,
    recoilJitterDeg: 0.1,
    pattern: AK47_PATTERN,
  },
  awm: {
    id: 'awm',
    name: 'AWM',
    shortDesc: '.338 Bolt-Action Sniper · 1-shot chest/head',
    slot: 1,
    isMeleeOnly: false,
    isGrenade: false,
    fireMode: 'semi',
    fireRate: 0.72,
    magSize: 5,
    reserveMax: 20,
    pelletsPerShot: 1,
    pelletSpreadDeg: 0,
    damageHead: 250,
    damageBody: 115,
    damageLegs: 85,
    falloffStartM: 9999,
    falloffEndM: 9999,
    falloffMultiplier: 1.0,
    reloadTacticalSec: 2.35,
    reloadEmptySec: 2.85,
    reloadShellByShell: false,
    reloadShellSec: 0,
    cycleAction: 'bolt',
    cycleDurationSec: 1.12,
    hasScopeOverlay: true,
    equipTimeSec: 0.72,
    baseSpreadDeg: 4.8, // Hipfire no-scope spread; razor accurate when scoped!
    movingSpreadDeg: 7.5,
    jumpSpreadDeg: 11.0,
    adsZoom: 2.6,
    adsZoomAlt: 4.4,
    adsSpreadScale: 0.015, // ~0.07 deg when scoped & still
    moveSpeedScale: 0.86,
    adsMoveSpeedScale: 0.56,
    firstShotRecoverSec: 0.45,
    spamWindowSec: 0,
    spamBloomDeg: 0,
    maxSpamBloomDeg: 0,
    recoilResetSec: 0.45,
    cameraFollowRatio: 0.45,
    punchPitchDeg: 3.1,
    punchYawJitterDeg: 0.25,
    recoilJitterDeg: 0.04,
    pattern: SINGLE_SHOT_PATTERN,
  },
  remington870: {
    id: 'remington870',
    name: 'REMINGTON 870',
    shortDesc: '12ga Pump Shotgun · 8-pellet blast · shell reload',
    slot: 1,
    isMeleeOnly: false,
    isGrenade: false,
    fireMode: 'semi',
    fireRate: 1.15,
    magSize: 6,
    reserveMax: 24,
    pelletsPerShot: 8,
    pelletSpreadDeg: 2.9,
    damageHead: 28,
    damageBody: 16,
    damageLegs: 13,
    falloffStartM: 8,
    falloffEndM: 22,
    falloffMultiplier: 0.35,
    reloadTacticalSec: 0.52,
    reloadEmptySec: 0.62,
    reloadShellByShell: true,
    reloadShellSec: 0.42,
    cycleAction: 'pump',
    cycleDurationSec: 0.68,
    hasScopeOverlay: false,
    equipTimeSec: 0.58,
    baseSpreadDeg: 0.6,
    movingSpreadDeg: 1.8,
    jumpSpreadDeg: 3.2,
    adsZoom: 1.15,
    adsZoomAlt: 1.15,
    adsSpreadScale: 0.82,
    moveSpeedScale: 0.98,
    adsMoveSpeedScale: 0.85,
    firstShotRecoverSec: 0.3,
    spamWindowSec: 0,
    spamBloomDeg: 0,
    maxSpamBloomDeg: 0,
    recoilResetSec: 0.35,
    cameraFollowRatio: 0.5,
    punchPitchDeg: 2.6,
    punchYawJitterDeg: 0.32,
    recoilJitterDeg: 0.15,
    pattern: SINGLE_SHOT_PATTERN,
  },
  mp5: {
    id: 'mp5',
    name: 'MP5',
    shortDesc: '9mm High-RPM SMG · mobile run-and-gun',
    slot: 1,
    isMeleeOnly: false,
    isGrenade: false,
    fireMode: 'auto',
    fireRate: 13.33, // 800 RPM
    magSize: 30,
    reserveMax: 120,
    pelletsPerShot: 1,
    pelletSpreadDeg: 0,
    damageHead: 72,
    damageBody: 24,
    damageLegs: 20,
    falloffStartM: 16,
    falloffEndM: 42,
    falloffMultiplier: 0.72,
    reloadTacticalSec: 1.55,
    reloadEmptySec: 1.95,
    reloadShellByShell: false,
    reloadShellSec: 0,
    cycleAction: 'none',
    cycleDurationSec: 0,
    hasScopeOverlay: false,
    equipTimeSec: 0.42,
    baseSpreadDeg: 0.38,
    movingSpreadDeg: 1.65,
    jumpSpreadDeg: 4.5,
    adsZoom: 1.18,
    adsZoomAlt: 1.18,
    adsSpreadScale: 0.78,
    moveSpeedScale: 1.06,
    adsMoveSpeedScale: 0.94,
    firstShotRecoverSec: 0.22,
    spamWindowSec: 0,
    spamBloomDeg: 0,
    maxSpamBloomDeg: 0,
    recoilResetSec: 0.28,
    cameraFollowRatio: 0.55,
    punchPitchDeg: 0.52,
    punchYawJitterDeg: 0.14,
    recoilJitterDeg: 0.12,
    pattern: MP5_PATTERN,
  },
  glock17: {
    id: 'glock17',
    name: 'GLOCK 17',
    shortDesc: '9mm Tactical Sidearm · fast & reliable',
    slot: 2,
    isMeleeOnly: false,
    isGrenade: false,
    fireMode: 'semi',
    fireRate: 6.75,
    magSize: 17,
    reserveMax: 51,
    pelletsPerShot: 1,
    pelletSpreadDeg: 0,
    damageHead: 78,
    damageBody: 26,
    damageLegs: 22,
    falloffStartM: 20,
    falloffEndM: 50,
    falloffMultiplier: 0.85,
    reloadTacticalSec: 1.15,
    reloadEmptySec: 1.4,
    reloadShellByShell: false,
    reloadShellSec: 0,
    cycleAction: 'none',
    cycleDurationSec: 0,
    hasScopeOverlay: false,
    equipTimeSec: 0.36,
    baseSpreadDeg: 0.4,
    movingSpreadDeg: 3.0,
    jumpSpreadDeg: 5.0,
    adsZoom: 1.15,
    adsZoomAlt: 1.15,
    adsSpreadScale: 0.85,
    moveSpeedScale: 1.04,
    adsMoveSpeedScale: 1.0,
    firstShotRecoverSec: 0.2,
    spamWindowSec: 0.28,
    spamBloomDeg: 0.6,
    maxSpamBloomDeg: 3.6,
    recoilResetSec: 0.22,
    cameraFollowRatio: 0.6,
    punchPitchDeg: 1.35,
    punchYawJitterDeg: 0.22,
    recoilJitterDeg: 0.1,
    pattern: GLOCK17_PATTERN,
  },
  deagle: {
    id: 'deagle',
    name: 'DESERT EAGLE',
    shortDesc: '.50 AE Hand Cannon · 1-tap headshots',
    slot: 2,
    isMeleeOnly: false,
    isGrenade: false,
    fireMode: 'semi',
    fireRate: 3.1,
    magSize: 7,
    reserveMax: 28,
    pelletsPerShot: 1,
    pelletSpreadDeg: 0,
    damageHead: 145,
    damageBody: 54,
    damageLegs: 42,
    falloffStartM: 24,
    falloffEndM: 58,
    falloffMultiplier: 0.78,
    reloadTacticalSec: 1.55,
    reloadEmptySec: 1.85,
    reloadShellByShell: false,
    reloadShellSec: 0,
    cycleAction: 'none',
    cycleDurationSec: 0,
    hasScopeOverlay: false,
    equipTimeSec: 0.46,
    baseSpreadDeg: 0.28,
    movingSpreadDeg: 5.2,
    jumpSpreadDeg: 8.0,
    adsZoom: 1.18,
    adsZoomAlt: 1.18,
    adsSpreadScale: 0.76,
    moveSpeedScale: 1.01,
    adsMoveSpeedScale: 0.92,
    firstShotRecoverSec: 0.38,
    spamWindowSec: 0.42,
    spamBloomDeg: 1.35,
    maxSpamBloomDeg: 5.4,
    recoilResetSec: 0.36,
    cameraFollowRatio: 0.58,
    punchPitchDeg: 2.95,
    punchYawJitterDeg: 0.36,
    recoilJitterDeg: 0.12,
    pattern: DEAGLE_PATTERN,
  },
  knife: {
    id: 'knife',
    name: 'COMBAT KNIFE',
    shortDesc: 'Fast sprint · charged stab · 1-shot backstab',
    slot: 3,
    isMeleeOnly: true,
    isGrenade: false,
    fireMode: 'melee',
    fireRate: 2.5,
    magSize: 0,
    reserveMax: 0,
    pelletsPerShot: 0,
    pelletSpreadDeg: 0,
    damageHead: 50,
    damageBody: 50,
    damageLegs: 50,
    falloffStartM: 9999,
    falloffEndM: 9999,
    falloffMultiplier: 1.0,
    reloadTacticalSec: 0,
    reloadEmptySec: 0,
    reloadShellByShell: false,
    reloadShellSec: 0,
    cycleAction: 'none',
    cycleDurationSec: 0,
    hasScopeOverlay: false,
    equipTimeSec: 0.28,
    baseSpreadDeg: 0,
    movingSpreadDeg: 0,
    jumpSpreadDeg: 0,
    adsZoom: 1.0,
    adsZoomAlt: 1.0,
    adsSpreadScale: 1.0,
    moveSpeedScale: 1.18,
    adsMoveSpeedScale: 1.18,
    firstShotRecoverSec: 0.1,
    spamWindowSec: 0,
    spamBloomDeg: 0,
    maxSpamBloomDeg: 0,
    recoilResetSec: 0.1,
    cameraFollowRatio: 0,
    punchPitchDeg: 0,
    punchYawJitterDeg: 0,
    recoilJitterDeg: 0,
    pattern: ZERO_PATTERN,
  },
  frag: {
    id: 'frag',
    name: 'M67 FRAG',
    shortDesc: 'High-explosive fragmentation grenade',
    slot: 4,
    isMeleeOnly: false,
    isGrenade: true,
    fireMode: 'throw',
    fireRate: 1.5,
    magSize: 1,
    reserveMax: 1,
    pelletsPerShot: 0,
    pelletSpreadDeg: 0,
    damageHead: 112,
    damageBody: 112,
    damageLegs: 112,
    falloffStartM: 0,
    falloffEndM: 7.5,
    falloffMultiplier: 0,
    reloadTacticalSec: 0,
    reloadEmptySec: 0,
    reloadShellByShell: false,
    reloadShellSec: 0,
    cycleAction: 'none',
    cycleDurationSec: 0,
    hasScopeOverlay: false,
    equipTimeSec: 0.26,
    baseSpreadDeg: 0,
    movingSpreadDeg: 0,
    jumpSpreadDeg: 0,
    adsZoom: 1.0,
    adsZoomAlt: 1.0,
    adsSpreadScale: 1.0,
    moveSpeedScale: 1.1,
    adsMoveSpeedScale: 1.1,
    firstShotRecoverSec: 0.1,
    spamWindowSec: 0,
    spamBloomDeg: 0,
    maxSpamBloomDeg: 0,
    recoilResetSec: 0.1,
    cameraFollowRatio: 0,
    punchPitchDeg: 0,
    punchYawJitterDeg: 0,
    recoilJitterDeg: 0,
    pattern: ZERO_PATTERN,
  },
  smoke: {
    id: 'smoke',
    name: 'M18 SMOKE',
    shortDesc: 'Dense tactical smoke screen (13s)',
    slot: 4,
    isMeleeOnly: false,
    isGrenade: true,
    fireMode: 'throw',
    fireRate: 1.5,
    magSize: 1,
    reserveMax: 1,
    pelletsPerShot: 0,
    pelletSpreadDeg: 0,
    damageHead: 0,
    damageBody: 0,
    damageLegs: 0,
    falloffStartM: 0,
    falloffEndM: 1,
    falloffMultiplier: 0,
    reloadTacticalSec: 0,
    reloadEmptySec: 0,
    reloadShellByShell: false,
    reloadShellSec: 0,
    cycleAction: 'none',
    cycleDurationSec: 0,
    hasScopeOverlay: false,
    equipTimeSec: 0.26,
    baseSpreadDeg: 0,
    movingSpreadDeg: 0,
    jumpSpreadDeg: 0,
    adsZoom: 1.0,
    adsZoomAlt: 1.0,
    adsSpreadScale: 1.0,
    moveSpeedScale: 1.1,
    adsMoveSpeedScale: 1.1,
    firstShotRecoverSec: 0.1,
    spamWindowSec: 0,
    spamBloomDeg: 0,
    maxSpamBloomDeg: 0,
    recoilResetSec: 0.1,
    cameraFollowRatio: 0,
    punchPitchDeg: 0,
    punchYawJitterDeg: 0,
    recoilJitterDeg: 0,
    pattern: ZERO_PATTERN,
  },
  flash: {
    id: 'flash',
    name: 'M84 FLASH',
    shortDesc: 'Stun flashbang · blinds enemies in view',
    slot: 4,
    isMeleeOnly: false,
    isGrenade: true,
    fireMode: 'throw',
    fireRate: 1.5,
    magSize: 1,
    reserveMax: 1,
    pelletsPerShot: 0,
    pelletSpreadDeg: 0,
    damageHead: 0,
    damageBody: 0,
    damageLegs: 0,
    falloffStartM: 0,
    falloffEndM: 1,
    falloffMultiplier: 0,
    reloadTacticalSec: 0,
    reloadEmptySec: 0,
    reloadShellByShell: false,
    reloadShellSec: 0,
    cycleAction: 'none',
    cycleDurationSec: 0,
    hasScopeOverlay: false,
    equipTimeSec: 0.26,
    baseSpreadDeg: 0,
    movingSpreadDeg: 0,
    jumpSpreadDeg: 0,
    adsZoom: 1.0,
    adsZoomAlt: 1.0,
    adsSpreadScale: 1.0,
    moveSpeedScale: 1.1,
    adsMoveSpeedScale: 1.1,
    firstShotRecoverSec: 0.1,
    spamWindowSec: 0,
    spamBloomDeg: 0,
    maxSpamBloomDeg: 0,
    recoilResetSec: 0.1,
    cameraFollowRatio: 0,
    punchPitchDeg: 0,
    punchYawJitterDeg: 0,
    recoilJitterDeg: 0,
    pattern: ZERO_PATTERN,
  },
};

export const MELEE_CHARGE_MAX_SEC = 0.55;
export const MELEE_SLASH_DAMAGE = 50;
export const MELEE_STAB_MIN_DAMAGE = 65;
export const MELEE_STAB_MAX_DAMAGE = 90;
export const MELEE_BACKSTAB_DAMAGE = 150;

export interface WeaponSlotState {
  ammoInMag: number;
  reserveAmmo: number;
}

export interface PelletRayOffset {
  rayPitchOffsetRad: number;
  rayYawOffsetRad: number;
}

export interface ShotEvent {
  weaponId: WeaponId;
  shotIndex: number;
  rayPitchOffsetRad: number;
  rayYawOffsetRad: number;
  pellets: PelletRayOffset[];
  spreadDeg: number;
  isTracer: boolean;
  smokeWisp: boolean;
}

export interface MeleeStartEvent {
  weaponId: WeaponId;
  kind: Exclude<MeleeKind, 'none'>;
  chargeFrac: number;
  lungeMaxRangeM: number;
  lungeSpeed: number;
}

export interface MeleeEvent {
  weaponId: WeaponId;
  kind: Exclude<MeleeKind, 'none'>;
  reachM: number;
  damage: number;
  backstabDamage: number;
  arcHalfDeg: number;
  knockbackSpeed: number;
  chargeFrac: number;
  comboFlip: boolean;
  isFirstActiveTick: boolean;
}

export interface GrenadeThrowEvent {
  kind: GrenadeWeaponId;
  underhand: boolean;
  remainingFuseSec: number;
  overcookedInHand?: boolean;
}

export type ReloadCue = 'mag_out' | 'mag_in' | 'rack' | 'shell_in' | 'bolt_cycle' | 'pump_rack';

export interface WeaponStepEvents {
  shot: ShotEvent | null;
  meleeStarted: MeleeStartEvent | null;
  melee: MeleeEvent | null;
  meleeChargeReady: boolean;
  grenadePinPulled: boolean;
  grenadeCancelled: boolean;
  grenadeThrown: GrenadeThrowEvent | null;
  dryFire: boolean;
  equipped: WeaponId | null;
  reloadStarted: boolean;
  reloadEmpty: boolean;
  reloadCue: ReloadCue | null;
  reloadFinished: boolean;
  inspectStarted: boolean;
}

export interface WeaponState {
  active: WeaponId;
  loadout: PlayerLoadout;
  slots: Record<WeaponId, WeaponSlotState>;

  fireCooldownSec: number;
  equipTimerSec: number;
  equipDurationSec: number;
  reloadTimerSec: number;
  reloadDurationSec: number;
  reloadWasEmpty: boolean;
  reloadCueStage: number;

  // Bolt-action (AWM) / Pump-action (Remington 870) cycle animation timer
  cycleTimerSec: number;
  cycleDurationSec: number;

  // Sniper 2-stage zoom (0 = base 2.6x, 1 = high 4.4x)
  scopeZoomStage: 0 | 1;

  // Melee windup, active hit window, chargeable heavy stab, and quick-melee return state
  meleeTimerSec: number;
  meleeDurationSec: number;
  meleeKind: MeleeKind;
  meleeComboFlip: boolean;
  meleeHitWindowStartSec: number;
  meleeHitWindowEndSec: number;
  meleeHitResolved: boolean;
  meleeActiveTicks: number;
  meleeChargeSec: number;
  meleeChargeFrac: number;
  meleeSwingChargeFrac: number;
  meleeReturnWeapon: WeaponId | null;

  // Grenade cooking, throw animation & auto-return state
  grenadeCooking: boolean;
  grenadeCookUnderhand: boolean;
  grenadeFuseRemainingSec: number;
  grenadeFuseMaxSec: number;
  grenadePendingFuseSec: number;
  grenadeThrowTimerSec: number;
  grenadeThrowDurationSec: number;
  grenadeThrowUnderhand: boolean;
  grenadeThrowReleased: boolean;
  grenadeReturnWeapon: WeaponId | null;

  adsFraction: number;
  inspectTimerSec: number;
  inspectDurationSec: number;

  prevFireHeld: boolean;
  prevAdsHeld: boolean;
  prevReloadHeld: boolean;
  prevMeleeHeld: boolean;
  prevGrenadeHeld: boolean;
  prevZoomToggleHeld: boolean;
  timeSinceLastShotSec: number;
  shotsFiredInBurst: number;
  totalAutoShotsFired: number;

  recoilProgress: number;
  spamBloomDeg: number;

  camRecoilPitchDeg: number;
  camRecoilYawDeg: number;
  punchPitchDeg: number;
  punchPitchVel: number;
  punchYawDeg: number;
  punchYawVel: number;

  currentSpreadDeg: number;
}

function buildFreshSlots(): Record<WeaponId, WeaponSlotState> {
  const slots = {} as Record<WeaponId, WeaponSlotState>;
  for (const id of ALL_WEAPON_IDS) {
    const spec = WEAPONS[id];
    slots[id] = {
      ammoInMag: spec.magSize,
      reserveAmmo: spec.isGrenade ? 0 : spec.reserveMax,
    };
  }
  return slots;
}

export function createInitialWeaponState(
  initial: WeaponId = 'ak47',
  loadout: PlayerLoadout = DEFAULT_LOADOUT,
): WeaponState {
  const resolvedLoadout: PlayerLoadout = { ...loadout };
  return {
    active: initial,
    loadout: resolvedLoadout,
    slots: buildFreshSlots(),
    fireCooldownSec: 0,
    equipTimerSec: 0,
    equipDurationSec: WEAPONS[initial].equipTimeSec,
    reloadTimerSec: 0,
    reloadDurationSec: 0,
    reloadWasEmpty: false,
    reloadCueStage: 0,
    cycleTimerSec: 0,
    cycleDurationSec: 0,
    scopeZoomStage: 0,
    meleeTimerSec: 0,
    meleeDurationSec: 0,
    meleeKind: 'none',
    meleeComboFlip: false,
    meleeHitWindowStartSec: 0,
    meleeHitWindowEndSec: 0,
    meleeHitResolved: false,
    meleeActiveTicks: 0,
    meleeChargeSec: 0,
    meleeChargeFrac: 0,
    meleeSwingChargeFrac: 0,
    meleeReturnWeapon: null,
    grenadeCooking: false,
    grenadeCookUnderhand: false,
    grenadeFuseRemainingSec: 0,
    grenadeFuseMaxSec: 0,
    grenadePendingFuseSec: 0,
    grenadeThrowTimerSec: 0,
    grenadeThrowDurationSec: 0,
    grenadeThrowUnderhand: false,
    grenadeThrowReleased: false,
    grenadeReturnWeapon: null,
    adsFraction: 0,
    inspectTimerSec: 0,
    inspectDurationSec: 1.05,
    prevFireHeld: false,
    prevAdsHeld: false,
    prevReloadHeld: false,
    prevMeleeHeld: false,
    prevGrenadeHeld: false,
    prevZoomToggleHeld: false,
    timeSinceLastShotSec: 10,
    shotsFiredInBurst: 0,
    totalAutoShotsFired: 0,
    recoilProgress: 0,
    spamBloomDeg: 0,
    camRecoilPitchDeg: 0,
    camRecoilYawDeg: 0,
    punchPitchDeg: 0,
    punchPitchVel: 0,
    punchYawDeg: 0,
    punchYawVel: 0,
    currentSpreadDeg: WEAPONS[initial].baseSpreadDeg,
  };
}

export function cloneWeaponState(w: WeaponState): WeaponState {
  const slots = {} as Record<WeaponId, WeaponSlotState>;
  for (const id of ALL_WEAPON_IDS) {
    slots[id] = { ...w.slots[id] };
  }
  return {
    ...w,
    loadout: { ...w.loadout },
    slots,
  };
}

export function applyLoadoutToWeaponState(w: WeaponState, loadout: PlayerLoadout): WeaponState {
  const next = cloneWeaponState(w);
  const activeSlotNum = WEAPONS[next.active].slot;
  next.loadout = { ...loadout };
  // If the active weapon's slot changed to a different weapon in the new loadout, equip it cleanly
  let targetActive = next.active;
  if (activeSlotNum === 1) targetActive = loadout.primary;
  else if (activeSlotNum === 2) targetActive = loadout.secondary;
  else if (activeSlotNum === 4) targetActive = loadout.grenade;

  if (targetActive !== next.active) {
    next.active = targetActive;
    next.equipTimerSec = WEAPONS[targetActive].equipTimeSec;
    next.equipDurationSec = WEAPONS[targetActive].equipTimeSec;
    next.reloadTimerSec = 0;
    next.cycleTimerSec = 0;
    next.adsFraction = 0;
    next.recoilProgress = 0;
  }
  return next;
}

export function getWeaponForSlot(loadout: PlayerLoadout, slotNum: 1 | 2 | 3 | 4): WeaponId {
  if (slotNum === 1) return loadout.primary;
  if (slotNum === 2) return loadout.secondary;
  if (slotNum === 3) return 'knife';
  return loadout.grenade;
}

/**
 * Returns the player's logical selected weapon slot (ignoring transient quick-melee knife draws).
 */
export function getLogicalSelectedWeapon(w: WeaponState): WeaponId {
  return w.meleeReturnWeapon ?? w.active;
}

export function markMeleeHitResolved(w: WeaponState): void {
  w.meleeHitResolved = true;
}

export function applyWeaponCameraPunch(w: WeaponState, pitchDegVel: number, yawDegVel: number): void {
  w.punchPitchVel += pitchDegVel;
  w.punchYawVel += yawDegVel;
}

export function isSniperScopeActive(w: WeaponState): boolean {
  const spec = WEAPONS[w.active];
  return spec.hasScopeOverlay && w.adsFraction >= 0.85 && w.cycleTimerSec <= 0 && w.reloadTimerSec <= 0;
}

export function getActiveAdsZoom(w: WeaponState): number {
  const spec = WEAPONS[w.active];
  if (!spec.hasScopeOverlay) {
    return 1 + (spec.adsZoom - 1) * w.adsFraction;
  }
  const targetZoom = w.scopeZoomStage === 1 ? spec.adsZoomAlt : spec.adsZoom;
  return 1 + (targetZoom - 1) * w.adsFraction;
}

export function samplePattern(pattern: readonly RecoilPoint[], progress: number): RecoilPoint {
  if (progress <= 0) return pattern[0]!;
  const maxIdx = pattern.length - 1;
  if (progress >= maxIdx) return pattern[maxIdx]!;
  const lo = Math.floor(progress);
  const hi = Math.min(maxIdx, lo + 1);
  const t = progress - lo;
  const a = pattern[lo]!;
  const b = pattern[hi]!;
  return {
    pitchDeg: a.pitchDeg + (b.pitchDeg - a.pitchDeg) * t,
    yawDeg: a.yawDeg + (b.yawDeg - a.yawDeg) * t,
  };
}

export function computeWeaponSpreadDeg(
  spec: WeaponSpec,
  horizSpeed: number,
  grounded: boolean,
  adsFraction: number,
  spamBloomDeg: number,
  recoilProgress: number,
  tunables: MovementTunables,
): number {
  if (spec.isMeleeOnly || spec.isGrenade) return 0;

  let spread = spec.baseSpreadDeg;

  if (horizSpeed > tunables.accurateSpeedThreshold) {
    const moveRatio = clamp(
      (horizSpeed - tunables.accurateSpeedThreshold) /
        Math.max(0.1, tunables.runSpeed - tunables.accurateSpeedThreshold),
      0,
      1.2,
    );
    spread += spec.movingSpreadDeg * moveRatio;
  }

  if (!grounded) {
    spread += spec.jumpSpreadDeg;
  }

  if (recoilProgress > 0.5) {
    const bloomFrac = clamp((recoilProgress - 0.5) / 8, 0, 1);
    spread += bloomFrac * (spec.id === 'ak47' ? 0.65 : spec.id === 'mp5' ? 0.5 : 0.45);
  }

  spread += spamBloomDeg;

  const adsScale = 1 + (spec.adsSpreadScale - 1) * clamp(adsFraction, 0, 1);
  return spread * adsScale;
}

export function computeDamageForDistance(
  spec: WeaponSpec,
  zone: 'head' | 'body' | 'legs',
  distanceM: number,
): number {
  const base =
    zone === 'head'
      ? spec.damageHead
      : zone === 'body'
        ? spec.damageBody
        : spec.damageLegs;

  if (spec.falloffMultiplier >= 0.999 || distanceM <= spec.falloffStartM) {
    return base;
  }
  const t = clamp(
    (distanceM - spec.falloffStartM) / Math.max(0.001, spec.falloffEndM - spec.falloffStartM),
    0,
    1,
  );
  const mult = 1 + (spec.falloffMultiplier - 1) * clamp(t * 2, 0, 1);
  return Math.round(base * mult);
}

export function getWeaponMoveSpeedScale(state: WeaponState): number {
  const speedWeaponId = state.meleeReturnWeapon ?? state.active;
  const spec = WEAPONS[speedWeaponId];
  if (spec.isMeleeOnly) {
    return spec.moveSpeedScale - state.meleeChargeFrac * 0.06;
  }
  return spec.moveSpeedScale + (spec.adsMoveSpeedScale - spec.moveSpeedScale) * state.adsFraction;
}

export interface WeaponCommand {
  switchTo?: WeaponId | null;
  inspect?: boolean;
}

const ADS_DURATION_SEC = 0.11;
const SCOPE_ADS_DURATION_SEC = 0.15;

export function stepWeapon(
  prev: WeaponState,
  input: PlayerInput,
  command: WeaponCommand,
  playerVx: number,
  playerVz: number,
  grounded: boolean,
  tunables: MovementTunables,
  rng: SeededRng,
): { state: WeaponState; events: WeaponStepEvents } {
  const s = cloneWeaponState(prev);
  const events: WeaponStepEvents = {
    shot: null,
    meleeStarted: null,
    melee: null,
    meleeChargeReady: false,
    grenadePinPulled: false,
    grenadeCancelled: false,
    grenadeThrown: null,
    dryFire: false,
    equipped: null,
    reloadStarted: false,
    reloadEmpty: false,
    reloadCue: null,
    reloadFinished: false,
    inspectStarted: false,
  };

  const switchWeaponTo = (target: WeaponId, customEquipSec?: number): void => {
    s.active = target;
    const newSpec = WEAPONS[target];
    const eq = customEquipSec ?? newSpec.equipTimeSec;
    s.equipTimerSec = eq;
    s.equipDurationSec = eq;
    s.reloadTimerSec = 0;
    s.reloadDurationSec = 0;
    s.reloadCueStage = 0;
    s.cycleTimerSec = 0;
    s.cycleDurationSec = 0;
    s.meleeTimerSec = 0;
    s.meleeDurationSec = 0;
    s.meleeKind = 'none';
    s.meleeHitWindowStartSec = 0;
    s.meleeHitWindowEndSec = 0;
    s.meleeHitResolved = false;
    s.meleeActiveTicks = 0;
    s.meleeChargeSec = 0;
    s.meleeChargeFrac = 0;
    s.meleeSwingChargeFrac = 0;
    s.meleeReturnWeapon = null;
    s.grenadeCooking = false;
    s.grenadeCookUnderhand = false;
    s.grenadeFuseRemainingSec = 0;
    s.grenadeFuseMaxSec = 0;
    s.grenadePendingFuseSec = 0;
    s.grenadeThrowTimerSec = 0;
    s.grenadeThrowDurationSec = 0;
    s.grenadeThrowReleased = false;
    if (!newSpec.isGrenade) {
      s.grenadeReturnWeapon = null;
    }
    s.inspectTimerSec = 0;
    s.adsFraction = 0;
    s.recoilProgress = 0;
    s.spamBloomDeg = 0;
    s.shotsFiredInBurst = 0;
    s.fireCooldownSec = 0;
    events.equipped = target;
  };

  // 1. Manual weapon switch (also safely cancels any held/cooked grenade)
  if (command.switchTo && (command.switchTo !== s.active || s.meleeReturnWeapon !== null)) {
    const targetSpec = WEAPONS[command.switchTo];
    // Prevent switching to an empty grenade slot
    if (!targetSpec.isGrenade || s.slots[command.switchTo].ammoInMag > 0) {
      if (s.grenadeCooking) {
        events.grenadeCancelled = true;
      }
      if (targetSpec.isGrenade && !WEAPONS[s.active].isGrenade) {
        s.grenadeReturnWeapon = s.meleeReturnWeapon ?? s.active;
      }
      switchWeaponTo(command.switchTo);
    }
  }

  // 2. Timers
  s.fireCooldownSec = Math.max(0, s.fireCooldownSec - TICK_DT);
  s.timeSinceLastShotSec += TICK_DT;

  if (s.equipTimerSec > 0) {
    s.equipTimerSec = Math.max(0, s.equipTimerSec - TICK_DT);
  }
  if (s.inspectTimerSec > 0) {
    s.inspectTimerSec = Math.max(0, s.inspectTimerSec - TICK_DT);
  }
  if (s.cycleTimerSec > 0) {
    s.cycleTimerSec = Math.max(0, s.cycleTimerSec - TICK_DT);
  }

  // Grenade throw release progression & auto-return
  if (s.grenadeThrowTimerSec > 0) {
    s.grenadeThrowTimerSec = Math.max(0, s.grenadeThrowTimerSec - TICK_DT);
    const elapsed = s.grenadeThrowDurationSec - s.grenadeThrowTimerSec;
    if (!s.grenadeThrowReleased && elapsed >= 0.06) {
      s.grenadeThrowReleased = true;
      const gId = s.active;
      if (WEAPONS[gId].isGrenade && s.slots[gId].ammoInMag > 0) {
        s.slots[gId].ammoInMag -= 1;
        events.grenadeThrown = {
          kind: gId as GrenadeWeaponId,
          underhand: s.grenadeThrowUnderhand,
          remainingFuseSec: s.grenadePendingFuseSec > 0 ? s.grenadePendingFuseSec : getGrenadeFuseSec(gId as GrenadeWeaponId),
        };
      }
    }
    if (s.grenadeThrowTimerSec <= 0) {
      const ret = s.grenadeReturnWeapon ?? s.loadout.primary;
      s.grenadeReturnWeapon = null;
      switchWeaponTo(ret, 0.24);
    }
  }

  if (s.meleeTimerSec > 0) {
    s.meleeTimerSec = Math.max(0, s.meleeTimerSec - TICK_DT);
    if (s.meleeTimerSec <= 0) {
      s.meleeKind = 'none';
      s.meleeHitWindowStartSec = 0;
      s.meleeHitWindowEndSec = 0;
      s.meleeHitResolved = false;
      s.meleeActiveTicks = 0;
      s.meleeSwingChargeFrac = 0;

      if (s.meleeReturnWeapon !== null) {
        const ret = s.meleeReturnWeapon;
        s.active = ret;
        s.meleeReturnWeapon = null;
        s.equipTimerSec = 0.16;
        s.equipDurationSec = 0.16;
        s.fireCooldownSec = Math.max(s.fireCooldownSec, 0.12);
      }
    }
  }

  const fireHeld = (input.buttons & InputButton.FIRE) !== 0;
  const firePressed = fireHeld && !s.prevFireHeld;
  const adsHeld = (input.buttons & InputButton.ADS) !== 0;
  const adsPressed = adsHeld && !s.prevAdsHeld;
  const reloadHeld = (input.buttons & InputButton.RELOAD) !== 0;
  const reloadPressed = reloadHeld && !s.prevReloadHeld;
  const meleeHeld = (input.buttons & InputButton.MELEE) !== 0;
  const meleePressed = meleeHeld && !s.prevMeleeHeld;
  const grenadeHeld = (input.buttons & InputButton.GRENADE) !== 0;
  const grenadePressed = grenadeHeld && !s.prevGrenadeHeld;
  const zoomToggleHeld = (input.buttons & InputButton.ZOOM_TOGGLE) !== 0;
  const zoomTogglePressed = zoomToggleHeld && !s.prevZoomToggleHeld;

  // Grenade key (C by default): equip grenade into hand, or press again to cancel & stow back to gun!
  if (grenadePressed && s.meleeTimerSec <= 0 && s.grenadeThrowTimerSec <= 0) {
    const gId = s.loadout.grenade;
    if (s.active === gId) {
      events.grenadeCancelled = true;
      const ret = s.grenadeReturnWeapon ?? s.loadout.primary;
      s.grenadeReturnWeapon = null;
      switchWeaponTo(ret, 0.22);
    } else if (s.slots[gId].ammoInMag > 0) {
      s.grenadeReturnWeapon = s.active;
      switchWeaponTo(gId);
    }
  }

  // Sniper 2-stage zoom toggle when scoped
  if (zoomTogglePressed && WEAPONS[s.active].hasScopeOverlay && s.adsFraction > 0.5) {
    s.scopeZoomStage = s.scopeZoomStage === 0 ? 1 : 0;
  }

  const startMeleeSwing = (kind: Exclude<MeleeKind, 'none'>, chargeFrac: number): void => {
    s.reloadTimerSec = 0;
    s.reloadDurationSec = 0;
    s.reloadCueStage = 0;
    s.cycleTimerSec = 0;
    s.inspectTimerSec = 0;
    s.adsFraction = 0;
    s.grenadeCooking = false;
    s.grenadeFuseRemainingSec = 0;
    s.meleeKind = kind;
    s.meleeHitResolved = false;
    s.meleeActiveTicks = 0;
    s.meleeChargeSec = 0;
    s.meleeChargeFrac = 0;
    s.meleeSwingChargeFrac = clamp(chargeFrac, 0, 1);

    if (kind === 'quick_slash') {
      s.meleeComboFlip = false;
      s.meleeDurationSec = 0.46;
      s.meleeTimerSec = 0.46;
      s.meleeHitWindowStartSec = 0.09;
      s.meleeHitWindowEndSec = 0.19;
      s.punchYawVel += 10;
      s.punchPitchVel -= 4;
      events.meleeStarted = {
        weaponId: 'knife',
        kind: 'quick_slash',
        chargeFrac: 0,
        lungeMaxRangeM: 3.25,
        lungeSpeed: 8.6,
      };
    } else if (kind === 'slash') {
      s.meleeComboFlip = !s.meleeComboFlip;
      s.meleeDurationSec = 0.40;
      s.meleeTimerSec = 0.40;
      s.meleeHitWindowStartSec = 0.08;
      s.meleeHitWindowEndSec = 0.18;
      s.punchYawVel += s.meleeComboFlip ? 9 : -9;
      events.meleeStarted = {
        weaponId: 'knife',
        kind: 'slash',
        chargeFrac: 0,
        lungeMaxRangeM: 3.3,
        lungeSpeed: 8.8,
      };
    } else {
      const cf = s.meleeSwingChargeFrac;
      const dur = lerp(0.56, 0.66, cf);
      s.meleeDurationSec = dur;
      s.meleeTimerSec = dur;
      s.meleeHitWindowStartSec = 0.10;
      s.meleeHitWindowEndSec = 0.22;
      s.punchPitchVel += lerp(10, 16, cf);
      events.meleeStarted = {
        weaponId: 'knife',
        kind: 'stab',
        chargeFrac: cf,
        lungeMaxRangeM: lerp(3.45, 4.1, cf),
        lungeSpeed: lerp(9.2, 10.6, cf),
      };
    }
  };

  // 3. Melee input handling (F = quick knife draw-slash-return; Slot 3 = slash/charged stab)
  if (s.meleeTimerSec <= 0 && s.grenadeThrowTimerSec <= 0) {
    if (!WEAPONS[s.active].isMeleeOnly) {
      if (meleePressed) {
        s.meleeReturnWeapon = s.active;
        s.active = 'knife';
        s.equipTimerSec = 0;
        s.equipDurationSec = 0;
        startMeleeSwing('quick_slash', 0);
      }
    } else if (s.equipTimerSec <= 0 && s.meleeReturnWeapon === null) {
      if (firePressed || (fireHeld && s.meleeChargeSec <= 0) || meleePressed) {
        startMeleeSwing('slash', 0);
      } else if (adsHeld) {
        s.inspectTimerSec = 0;
        const prevFrac = s.meleeChargeFrac;
        s.meleeChargeSec = Math.min(MELEE_CHARGE_MAX_SEC, s.meleeChargeSec + TICK_DT);
        s.meleeChargeFrac = clamp(s.meleeChargeSec / MELEE_CHARGE_MAX_SEC, 0, 1);
        if (prevFrac < 1 && s.meleeChargeFrac >= 1) {
          events.meleeChargeReady = true;
        }
      } else if (s.meleeChargeSec > 0) {
        const effCharge = clamp(
          (s.meleeChargeSec - TICK_DT) / Math.max(0.01, MELEE_CHARGE_MAX_SEC - TICK_DT),
          0,
          1,
        );
        startMeleeSwing('stab', effCharge);
      }
    }
  }

  // 3b. Active melee hit-frame window emission
  if (s.meleeTimerSec > 0 && s.meleeKind !== 'none' && !s.meleeHitResolved) {
    const elapsed = s.meleeDurationSec - s.meleeTimerSec;
    if (elapsed >= s.meleeHitWindowStartSec && elapsed <= s.meleeHitWindowEndSec) {
      const isFirstActiveTick = s.meleeActiveTicks === 0;
      s.meleeActiveTicks += 1;

      if (s.meleeKind === 'stab') {
        const cf = s.meleeSwingChargeFrac;
        events.melee = {
          weaponId: 'knife',
          kind: 'stab',
          reachM: lerp(2.55, 3.05, cf),
          damage: Math.round(lerp(MELEE_STAB_MIN_DAMAGE, MELEE_STAB_MAX_DAMAGE, cf)),
          backstabDamage: MELEE_BACKSTAB_DAMAGE,
          arcHalfDeg: 14,
          knockbackSpeed: lerp(5.4, 8.2, cf),
          chargeFrac: cf,
          comboFlip: s.meleeComboFlip,
          isFirstActiveTick,
        };
      } else {
        events.melee = {
          weaponId: 'knife',
          kind: s.meleeKind,
          reachM: 2.55,
          damage: MELEE_SLASH_DAMAGE,
          backstabDamage: 0,
          arcHalfDeg: 28,
          knockbackSpeed: 4.2,
          chargeFrac: 0,
          comboFlip: s.meleeComboFlip,
          isFirstActiveTick,
        };
      }
    }
  }

  // 3c. Held grenade cooking, release-to-throw, R-to-cancel, and overcook detonation in hand!
  if (
    WEAPONS[s.active].isGrenade &&
    s.equipTimerSec <= 0 &&
    s.meleeTimerSec <= 0 &&
    s.grenadeThrowTimerSec <= 0 &&
    s.slots[s.active].ammoInMag > 0
  ) {
    const gId = s.active as GrenadeWeaponId;

    if (reloadPressed) {
      // Cancel throw (re-pin and return cleanly to primary/previous weapon without spending ammo)
      events.grenadeCancelled = true;
      const ret = s.grenadeReturnWeapon ?? s.loadout.primary;
      s.grenadeReturnWeapon = null;
      switchWeaponTo(ret, 0.22);
    } else if (!s.grenadeCooking) {
      if (firePressed || adsPressed) {
        const maxFuse = getGrenadeFuseSec(gId);
        s.grenadeCooking = true;
        s.grenadeCookUnderhand = adsPressed && !firePressed;
        s.grenadeFuseMaxSec = maxFuse;
        s.grenadeFuseRemainingSec = maxFuse;
        s.inspectTimerSec = 0;
        events.grenadePinPulled = true;
      }
    } else {
      // Currently cooking in hand!
      s.grenadeFuseRemainingSec = Math.max(0, s.grenadeFuseRemainingSec - TICK_DT);

      if (s.grenadeFuseRemainingSec <= 0) {
        // Held too long -> explodes right in your hand!
        s.slots[gId].ammoInMag -= 1;
        s.grenadeCooking = false;
        s.grenadeFuseRemainingSec = 0;
        events.grenadeThrown = {
          kind: gId,
          underhand: s.grenadeCookUnderhand,
          remainingFuseSec: 0,
          overcookedInHand: true,
        };
        const ret = s.grenadeReturnWeapon ?? s.loadout.primary;
        s.grenadeReturnWeapon = null;
        switchWeaponTo(ret, 0.28);
      } else if (!fireHeld && !adsHeld) {
        // Released mouse button -> throw immediately with the remaining cooked fuse!
        s.grenadeCooking = false;
        s.grenadeThrowUnderhand = s.grenadeCookUnderhand;
        s.grenadePendingFuseSec = Math.max(0.06, s.grenadeFuseRemainingSec);
        s.grenadeFuseRemainingSec = 0;
        s.grenadeThrowDurationSec = 0.22;
        s.grenadeThrowTimerSec = 0.22;
        s.grenadeThrowReleased = false;
        s.inspectTimerSec = 0;
        s.punchPitchVel -= 7;
      }
    }
  }

  const spec = WEAPONS[s.active];
  const slot = s.slots[s.active];

  // 4. Reload progression (firearms only; supports both magazine & shell-by-shell interruptible reload!)
  const wantReload = (input.buttons & InputButton.RELOAD) !== 0;
  if (
    !spec.isMeleeOnly &&
    !spec.isGrenade &&
    wantReload &&
    s.reloadTimerSec <= 0 &&
    s.equipTimerSec <= 0 &&
    s.meleeTimerSec <= 0 &&
    s.cycleTimerSec <= 0 &&
    slot.ammoInMag < spec.magSize &&
    slot.reserveAmmo > 0
  ) {
    const empty = slot.ammoInMag === 0;
    const dur = empty ? spec.reloadEmptySec : spec.reloadTacticalSec;
    s.reloadDurationSec = dur;
    s.reloadTimerSec = dur;
    s.reloadWasEmpty = empty;
    s.reloadCueStage = 0;
    s.inspectTimerSec = 0;
    events.reloadStarted = true;
    events.reloadEmpty = empty;
  }

  // Shell-by-shell interrupt: clicking Fire mid-reload cancels immediately if a shell is chambered!
  if (spec.reloadShellByShell && s.reloadTimerSec > 0 && firePressed && slot.ammoInMag > 0) {
    s.reloadTimerSec = 0;
    s.reloadDurationSec = 0;
    s.reloadCueStage = 0;
  }

  if (s.reloadTimerSec > 0) {
    s.reloadTimerSec = Math.max(0, s.reloadTimerSec - TICK_DT);
    const frac = 1 - s.reloadTimerSec / Math.max(0.01, s.reloadDurationSec);

    if (spec.reloadShellByShell) {
      if (s.reloadTimerSec <= 0) {
        if (slot.ammoInMag < spec.magSize && slot.reserveAmmo > 0) {
          slot.ammoInMag += 1;
          slot.reserveAmmo -= 1;
          events.reloadCue = 'shell_in';
        }
        if (slot.ammoInMag < spec.magSize && slot.reserveAmmo > 0) {
          // Chain next shell smoothly
          s.reloadDurationSec = spec.reloadShellSec;
          s.reloadTimerSec = spec.reloadShellSec;
          s.reloadWasEmpty = false;
        } else {
          s.reloadDurationSec = 0;
          s.reloadCueStage = 0;
          events.reloadFinished = true;
        }
      }
    } else {
      if (s.reloadCueStage === 0 && frac >= 0.16) {
        s.reloadCueStage = 1;
        events.reloadCue = 'mag_out';
      } else if (s.reloadCueStage === 1 && frac >= 0.56) {
        s.reloadCueStage = 2;
        events.reloadCue = 'mag_in';
      } else if (s.reloadWasEmpty && s.reloadCueStage === 2 && frac >= 0.78) {
        s.reloadCueStage = 3;
        events.reloadCue = 'rack';
      }

      if (s.reloadTimerSec <= 0) {
        const needed = spec.magSize - slot.ammoInMag;
        const take = Math.min(needed, slot.reserveAmmo);
        slot.ammoInMag += take;
        slot.reserveAmmo -= take;
        s.reloadCueStage = 0;
        events.reloadFinished = true;
      }
    }
  }

  // 5. Inspect (V)
  if (
    command.inspect &&
    s.equipTimerSec <= 0 &&
    s.reloadTimerSec <= 0 &&
    s.meleeTimerSec <= 0 &&
    s.meleeChargeSec <= 0 &&
    s.grenadeThrowTimerSec <= 0 &&
    s.cycleTimerSec <= 0 &&
    s.inspectTimerSec <= 0
  ) {
    s.inspectTimerSec = s.inspectDurationSec;
    events.inspectStarted = true;
  }

  // 6. ADS transition (firearms only; AWM temporarily unscopes during bolt cycle!)
  const wantAds =
    !spec.isMeleeOnly &&
    !spec.isGrenade &&
    adsHeld &&
    s.equipTimerSec <= 0 &&
    s.reloadTimerSec <= 0 &&
    s.meleeTimerSec <= 0 &&
    (!spec.hasScopeOverlay || s.cycleTimerSec <= 0);
  const adsStep = TICK_DT / (spec.hasScopeOverlay ? SCOPE_ADS_DURATION_SEC : ADS_DURATION_SEC);
  if (wantAds) {
    s.adsFraction = Math.min(1, s.adsFraction + adsStep);
    s.inspectTimerSec = 0;
  } else {
    s.adsFraction = Math.max(0, s.adsFraction - adsStep * 1.4);
  }

  // 7. Recoil & bloom recovery
  const intervalSec = 1 / spec.fireRate;
  if (s.timeSinceLastShotSec > intervalSec * 1.15) {
    const decayRate = spec.pattern.length / Math.max(0.05, spec.recoilResetSec);
    s.recoilProgress = Math.max(0, s.recoilProgress - decayRate * TICK_DT);
    if (s.recoilProgress <= 0.01) {
      s.recoilProgress = 0;
      s.shotsFiredInBurst = 0;
    }
  }

  if (s.timeSinceLastShotSec > spec.firstShotRecoverSec) {
    s.spamBloomDeg = 0;
    s.shotsFiredInBurst = 0;
  } else if (s.spamBloomDeg > 0 && s.timeSinceLastShotSec > spec.spamWindowSec * 0.5) {
    s.spamBloomDeg = Math.max(0, s.spamBloomDeg - (spec.maxSpamBloomDeg / 0.25) * TICK_DT);
  }

  // 8. Firearm firing logic
  const hSpeed = len2(playerVx, playerVz);
  const canFireNow =
    !spec.isMeleeOnly &&
    !spec.isGrenade &&
    s.equipTimerSec <= 0 &&
    s.reloadTimerSec <= 0 &&
    s.meleeTimerSec <= 0 &&
    s.cycleTimerSec <= 0 &&
    s.fireCooldownSec <= 1e-6;
  const triggerFire = spec.fireMode === 'auto' ? fireHeld : firePressed;

  if (canFireNow && triggerFire) {
    if (slot.ammoInMag > 0) {
      s.inspectTimerSec = 0;

      if (spec.spamWindowSec > 0 && s.timeSinceLastShotSec < spec.spamWindowSec) {
        s.spamBloomDeg = Math.min(spec.maxSpamBloomDeg, s.spamBloomDeg + spec.spamBloomDeg);
      }

      const spreadDeg = computeWeaponSpreadDeg(
        spec,
        hSpeed,
        grounded,
        s.adsFraction,
        s.spamBloomDeg,
        s.recoilProgress,
        tunables,
      );

      const shotIdx = Math.min(spec.pattern.length - 1, Math.floor(s.recoilProgress));
      const pat = samplePattern(spec.pattern, s.recoilProgress);
      const jitterPitch = (rng.next() * 2 - 1) * spec.recoilJitterDeg;
      const jitterYaw = (rng.next() * 2 - 1) * spec.recoilJitterDeg;

      const pelletCount = Math.max(1, spec.pelletsPerShot);
      const pellets: PelletRayOffset[] = [];
      for (let pIdx = 0; pIdx < pelletCount; pIdx++) {
        let pSpreadPitch = 0;
        let pSpreadYaw = 0;
        if (pelletCount === 1) {
          const angle = rng.next() * Math.PI * 2;
          const mag = Math.sqrt(rng.next()) * spreadDeg;
          pSpreadPitch = Math.sin(angle) * mag;
          pSpreadYaw = Math.cos(angle) * mag;
        } else {
          // Structured buckshot ring + seeded jitter so close-range pellets feel consistent & lethal
          const baseRadius = (spec.pelletSpreadDeg + spreadDeg * 0.45) * (1 - s.adsFraction * 0.2);
          if (pIdx === 0) {
            const a = rng.next() * Math.PI * 2;
            const m = rng.next() * baseRadius * 0.3;
            pSpreadPitch = Math.sin(a) * m;
            pSpreadYaw = Math.cos(a) * m;
          } else {
            const sectorAngle = ((pIdx - 1) / (pelletCount - 1)) * Math.PI * 2 + (rng.next() - 0.5) * 0.45;
            const mag = baseRadius * (0.45 + 0.55 * Math.sqrt(rng.next()));
            pSpreadPitch = Math.sin(sectorAngle) * mag;
            pSpreadYaw = Math.cos(sectorAngle) * mag;
          }
        }
        const totalPitchDeg = pat.pitchDeg + jitterPitch + pSpreadPitch;
        const totalYawDeg = -(pat.yawDeg + jitterYaw + pSpreadYaw);
        pellets.push({
          rayPitchOffsetRad: degToRad(totalPitchDeg),
          rayYawOffsetRad: degToRad(totalYawDeg),
        });
      }

      slot.ammoInMag -= 1;
      s.fireCooldownSec += intervalSec;
      s.timeSinceLastShotSec = 0;
      s.shotsFiredInBurst += 1;
      s.recoilProgress = Math.min(spec.pattern.length - 1, s.recoilProgress + 1);

      s.punchPitchVel += spec.punchPitchDeg * 28;
      s.punchYawVel += (rng.next() * 2 - 1) * spec.punchYawJitterDeg * 28;

      // Trigger bolt-action (AWM) or pump-action (Remington 870) mechanical cycle!
      if (spec.cycleAction !== 'none' && slot.ammoInMag > 0) {
        s.cycleDurationSec = spec.cycleDurationSec;
        s.cycleTimerSec = spec.cycleDurationSec;
        if (spec.hasScopeOverlay) {
          s.adsFraction = 0;
        }
        events.reloadCue = spec.cycleAction === 'bolt' ? 'bolt_cycle' : 'pump_rack';
      }

      let isTracer = false;
      if (spec.id === 'awm' || spec.id === 'deagle') {
        isTracer = true;
      } else if (spec.fireMode === 'auto') {
        s.totalAutoShotsFired += 1;
        isTracer = s.totalAutoShotsFired % 3 === 0;
      }

      const firstPellet = pellets[0]!;
      events.shot = {
        weaponId: spec.id,
        shotIndex: shotIdx,
        rayPitchOffsetRad: firstPellet.rayPitchOffsetRad,
        rayYawOffsetRad: firstPellet.rayYawOffsetRad,
        pellets,
        spreadDeg,
        isTracer,
        smokeWisp: (spec.id === 'ak47' || spec.id === 'mp5') && s.shotsFiredInBurst >= 6,
      };
    } else if (firePressed) {
      events.dryFire = true;
      s.fireCooldownSec = 0.2;
      if (slot.reserveAmmo > 0) {
        const dur = spec.reloadEmptySec;
        s.reloadDurationSec = dur;
        s.reloadTimerSec = dur;
        s.reloadWasEmpty = true;
        s.reloadCueStage = 0;
        events.reloadStarted = true;
        events.reloadEmpty = true;
      }
    }
  }

  // 9. Camera recoil follow + critically damped punch spring
  const patNow = samplePattern(spec.pattern, s.recoilProgress);
  const targetCamPitch = patNow.pitchDeg * spec.cameraFollowRatio;
  const targetCamYaw = -patNow.yawDeg * spec.cameraFollowRatio;
  const followAlpha = 1 - Math.exp(-TICK_DT * 28);
  s.camRecoilPitchDeg += (targetCamPitch - s.camRecoilPitchDeg) * followAlpha;
  s.camRecoilYawDeg += (targetCamYaw - s.camRecoilYawDeg) * followAlpha;

  const omega = 28;
  const springStep = (pos: number, vel: number): [number, number] => {
    const accel = -omega * omega * pos - 2 * omega * vel;
    const nextVel = vel + accel * TICK_DT;
    const nextPos = pos + nextVel * TICK_DT;
    if (Math.abs(nextPos) < 1e-4 && Math.abs(nextVel) < 1e-3) return [0, 0];
    return [nextPos, nextVel];
  };

  [s.punchPitchDeg, s.punchPitchVel] = springStep(s.punchPitchDeg, s.punchPitchVel);
  [s.punchYawDeg, s.punchYawVel] = springStep(s.punchYawDeg, s.punchYawVel);

  s.currentSpreadDeg = computeWeaponSpreadDeg(
    spec,
    hSpeed,
    grounded,
    s.adsFraction,
    s.spamBloomDeg,
    s.recoilProgress,
    tunables,
  );
  s.prevFireHeld = fireHeld;
  s.prevAdsHeld = adsHeld;
  s.prevReloadHeld = reloadHeld;
  s.prevMeleeHeld = meleeHeld;
  s.prevGrenadeHeld = grenadeHeld;
  s.prevZoomToggleHeld = zoomToggleHeld;

  return { state: s, events };
}

export function getCameraRecoilOffsetRad(w: WeaponState): { pitchRad: number; yawRad: number } {
  return {
    pitchRad: degToRad(w.camRecoilPitchDeg + w.punchPitchDeg),
    yawRad: degToRad(w.camRecoilYawDeg + w.punchYawDeg),
  };
}

export function refillReserveAmmo(w: WeaponState): void {
  for (const id of ALL_WEAPON_IDS) {
    const spec = WEAPONS[id];
    if (!spec.isMeleeOnly && !spec.isGrenade) {
      w.slots[id].reserveAmmo = spec.reserveMax;
    }
  }
}

export function refillGrenadeAmmo(w: WeaponState): void {
  for (const gId of GRENADE_WEAPONS) {
    w.slots[gId].ammoInMag = 1;
  }
}
