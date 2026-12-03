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
  | 'slot1'
  | 'slot2'
  | 'slot3'
  | 'resetPos';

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
  sensGame: SensGame;
  sensitivity: number;
  scopedMultiplier: number;
  fov: number; // Horizontal FOV in degrees (75..125, default 112)
  fovMigratedV5?: boolean;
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
  inspect: 'KeyF',
  melee: 'KeyV',
  slot1: 'Digit1',
  slot2: 'Digit2',
  slot3: 'Digit3',
  resetPos: 'KeyT',
};

export const BIND_LABELS: Record<BindAction, string> = {
  forward: 'Move Forward',
  backward: 'Move Backward',
  left: 'Strafe Left',
  right: 'Strafe Right',
  jump: 'Jump',
  crouch: 'Crouch',
  walk: 'Walk (Slow)',
  leanLeft: 'Lean Left',
  leanRight: 'Lean Right',
  reload: 'Reload',
  inspect: 'Inspect',
  melee: 'Quick Melee / Bonk',
  slot1: 'Weapon 1 (Rifle)',
  slot2: 'Weapon 2 (Pistol)',
  slot3: 'Weapon 3 (Knife)',
  resetPos: 'Reset to Spawn',
};

export function sanitizePlayerName(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 16);
  return cleaned.length >= 2 ? cleaned : 'Bean';
}

export function createDefaultSettings(): ClientSettings {
  const suffix = Math.floor(10 + Math.random() * 89);
  return {
    playerName: `Bean_${suffix}`,
    sensGame: 'valorant',
    sensitivity: 0.35,
    scopedMultiplier: 1.0,
    fov: 112,
    fovMigratedV5: true,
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
      crosshair: { ...defaults.crosshair, ...(parsed.crosshair ?? {}) },
      keybinds: { ...defaults.keybinds, ...(parsed.keybinds ?? {}) },
    };
    // One-time bump for returning players still on the old 103° default so they feel the wider v0.5 FOV
    if (!parsed.fovMigratedV5 && merged.fov === 103) {
      merged.fov = 112;
      merged.fovMigratedV5 = true;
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
