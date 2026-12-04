import {
  DEFAULT_LOADOUT,
  GRENADE_WEAPONS,
  PRIMARY_WEAPONS,
  PlayerLoadout,
  SECONDARY_WEAPONS,
} from '../sim';

export type SensGame = 'valorant' | 'cs2';
export type HoldOrToggle = 'hold' | 'toggle';
export type ShadowQuality = 'off' | 'low' | 'high';

export type BindAction =
  | 'forward'
  | 'backward'
  | 'left'
  | 'right'
  | 'jump'
  | 'crouch'
  | 'walk'
  | 'leanLeft'
  | 'leanRight'
  | 'reload'
  | 'inspect'
  | 'melee'
  | 'grenade'
  | 'flashlight'
  | 'slot1'
  | 'slot2'
  | 'slot3'
  | 'slot4';

export interface CrosshairSettings {
  color: string;
  length: number;
  thickness: number;
  gap: number;
  outline: boolean;
  dot: boolean;
  dynamicMovement: boolean;
}

export interface ClientSettings {
  playerName: string;
  loadout: PlayerLoadout;
  sensGame: SensGame;
  sensitivity: number;
  scopedMultiplier: number;
  fov: number; // Horizontal FOV in degrees (75..125, default 112)
  fovMigratedV5?: boolean;
  meleeKeysMigratedV6?: boolean;
  grenadeKeyMigratedV8?: boolean;
  renderScale: number; // 0.5..1.0
  shadows: ShadowQuality;
  crouchMode: HoldOrToggle;
  leanMode: HoldOrToggle;
  masterVolume: number; // 0..1
  crosshair: CrosshairSettings;
  keybinds: Record<BindAction, string>;
}

const STORAGE_KEY = 'bsgo.settings.v1';

export const DEFAULT_KEYBINDS: Record<BindAction, string> = {
  forward: 'KeyW',
  backward: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  jump: 'Space',
  crouch: 'ControlLeft',
  walk: 'ShiftLeft',
  leanLeft: 'KeyQ',
  leanRight: 'KeyE',
  reload: 'KeyR',
  inspect: 'KeyV',
  melee: 'KeyF',
  grenade: 'KeyC',
  flashlight: 'KeyT',
  slot1: 'Digit1',
  slot2: 'Digit2',
  slot3: 'Digit3',
  slot4: 'Digit4',
};

export const BIND_LABELS: Record<BindAction, string> = {
  forward: 'Forward',
  backward: 'Back',
  left: 'Left',
  right: 'Right',
  jump: 'Jump',
  crouch: 'Crouch',
  walk: 'Walk',
  leanLeft: 'Lean left',
  leanRight: 'Lean right',
  reload: 'Reload / Cancel Throw',
  inspect: 'Inspect',
  melee: 'Quick melee',
  grenade: 'Grenade',
  flashlight: 'Flashlight',
  slot1: 'Primary',
  slot2: 'Secondary',
  slot3: 'Knife',
  slot4: 'Grenade slot',
};

export function sanitizePlayerName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Player';
  const cleaned = raw.replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 16);
  return cleaned.length >= 2 ? cleaned : 'Player';
}

export function sanitizeLoadout(raw: Partial<PlayerLoadout> | undefined): PlayerLoadout {
  return {
    primary:
      raw?.primary && (PRIMARY_WEAPONS as readonly string[]).includes(raw.primary)
        ? raw.primary
        : DEFAULT_LOADOUT.primary,
    secondary:
      raw?.secondary && (SECONDARY_WEAPONS as readonly string[]).includes(raw.secondary)
        ? raw.secondary
        : DEFAULT_LOADOUT.secondary,
    grenade:
      raw?.grenade && (GRENADE_WEAPONS as readonly string[]).includes(raw.grenade)
        ? raw.grenade
        : DEFAULT_LOADOUT.grenade,
  };
}

export function createDefaultSettings(): ClientSettings {
  const suffix = Math.floor(100 + Math.random() * 900);
  return {
    playerName: `Player${suffix}`,
    loadout: { ...DEFAULT_LOADOUT },
    sensGame: 'valorant',
    sensitivity: 0.35,
    scopedMultiplier: 1.0,
    fov: 112,
    fovMigratedV5: true,
    meleeKeysMigratedV6: true,
    grenadeKeyMigratedV8: true,
    renderScale: 1.0,
    shadows: 'high',
    crouchMode: 'hold',
    leanMode: 'hold',
    masterVolume: 0.7,
    crosshair: {
      color: '#5ef2c2',
      length: 6,
      thickness: 2,
      gap: 3,
      outline: true,
      dot: false,
      dynamicMovement: true,
    },
    keybinds: { ...DEFAULT_KEYBINDS },
  };
}

export function loadSettings(): ClientSettings {
  const defaults = createDefaultSettings();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<ClientSettings>;
    const merged: ClientSettings = {
      ...defaults,
      ...parsed,
      playerName: parsed.playerName ? sanitizePlayerName(parsed.playerName) : defaults.playerName,
      loadout: sanitizeLoadout(parsed.loadout),
      crosshair: { ...defaults.crosshair, ...(parsed.crosshair ?? {}) },
      keybinds: { ...defaults.keybinds, ...(parsed.keybinds ?? {}) },
    };
    if (!parsed.fovMigratedV5 && merged.fov === 103) {
      merged.fov = 112;
      merged.fovMigratedV5 = true;
    }
    if (!parsed.meleeKeysMigratedV6) {
      if (merged.keybinds.inspect === 'KeyF' && merged.keybinds.melee === 'KeyV') {
        merged.keybinds.melee = 'KeyF';
        merged.keybinds.inspect = 'KeyV';
      }
      merged.meleeKeysMigratedV6 = true;
    }
    if (!parsed.grenadeKeyMigratedV8) {
      if (merged.keybinds.grenade === 'KeyG') {
        merged.keybinds.grenade = 'KeyC';
      }
      merged.grenadeKeyMigratedV8 = true;
    }
    return merged;
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: ClientSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

/**
 * Converts Valorant or CS2 sensitivity into radians per mouse count.
 * Valorant yaw = 0.07 deg/count; CS2 sens / 3.18 = Valorant sens (0.022 deg/count).
 */
export function getRadiansPerMouseCount(settings: ClientSettings): number {
  const valorantSens =
    settings.sensGame === 'cs2' ? settings.sensitivity / 3.18 : settings.sensitivity;
  const degPerCount = valorantSens * 0.07;
  return (degPerCount * Math.PI) / 180;
}

export function formatKeyCode(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code === 'Space') return 'SPACE';
  if (code === 'ControlLeft') return 'L-CTRL';
  if (code === 'ControlRight') return 'R-CTRL';
  if (code === 'ShiftLeft') return 'L-SHIFT';
  if (code === 'ShiftRight') return 'R-SHIFT';
  if (code === 'AltLeft') return 'L-ALT';
  if (code === 'AltRight') return 'R-ALT';
  return code.toUpperCase();
}
