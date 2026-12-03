export interface MovementTunables {
  // Ground speeds (m/s)
  runSpeed: number;
  walkSpeed: number;
  crouchSpeed: number;

  // Ground accel / friction (Quake/Source model)
  groundAccel: number;
  friction: number;
  stopSpeed: number;

  // Jump & air
  jumpVelocity: number;
  gravity: number;
  airAccel: number;
  airMaxSpeed: number;
  landingPenaltyMinAirTime: number;
  landingSpeedRetention: number;

  // Geometry traversal
  stepHeight: number;
  maxWalkableSlopeDeg: number;
  skinWidth: number;

  // Bean capsule dimensions (m)
  capsuleRadius: number;
  standingHeight: number;
  crouchedHeight: number;
  standingEyeHeight: number;
  crouchedEyeHeight: number;
  crouchDuration: number;

  // Lean / peek
  leanDistance: number;
  leanRollDeg: number;
  leanDuration: number;

  // Accuracy indicator threshold
  accurateSpeedThreshold: number;
}

export type TunableKey = keyof MovementTunables;

export interface TunableSpec {
  key: TunableKey;
  label: string;
  group: 'Speed' | 'Ground' | 'Air & Jump' | 'Traversal' | 'Bean & Peek';
  unit: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
}

export const TUNABLE_SPECS: readonly TunableSpec[] = [
  { key: 'runSpeed', label: 'Run speed', group: 'Speed', unit: 'm/s', min: 3.0, max: 13.0, step: 0.05, defaultValue: 8.6 },
  { key: 'walkSpeed', label: 'Walk speed', group: 'Speed', unit: 'm/s', min: 1.5, max: 7.5, step: 0.05, defaultValue: 4.9 },
  { key: 'crouchSpeed', label: 'Crouch speed', group: 'Speed', unit: 'm/s', min: 1.0, max: 6.0, step: 0.05, defaultValue: 3.85 },

  { key: 'groundAccel', label: 'Ground accel', group: 'Ground', unit: '', min: 4.0, max: 28.0, step: 0.5, defaultValue: 16.5 },
  { key: 'friction', label: 'Friction', group: 'Ground', unit: '', min: 1.0, max: 16.0, step: 0.25, defaultValue: 7.5 },
  { key: 'stopSpeed', label: 'Stop speed', group: 'Ground', unit: 'm/s', min: 0.2, max: 5.0, step: 0.1, defaultValue: 2.5 },

  { key: 'jumpVelocity', label: 'Jump velocity', group: 'Air & Jump', unit: 'm/s', min: 2.5, max: 11.0, step: 0.1, defaultValue: 6.8 },
  { key: 'gravity', label: 'Gravity', group: 'Air & Jump', unit: 'm/s²', min: 8.0, max: 35.0, step: 0.5, defaultValue: 22.5 },
  { key: 'airAccel', label: 'Air accel', group: 'Air & Jump', unit: '', min: 0.0, max: 18.0, step: 0.25, defaultValue: 9.5 },
  { key: 'airMaxSpeed', label: 'Air max speed', group: 'Air & Jump', unit: 'm/s', min: 0.0, max: 6.0, step: 0.1, defaultValue: 3.5 },
  { key: 'landingPenaltyMinAirTime', label: 'Landing penalty air time', group: 'Air & Jump', unit: 's', min: 0.1, max: 1.0, step: 0.05, defaultValue: 0.35 },
  { key: 'landingSpeedRetention', label: 'Landing speed retention', group: 'Air & Jump', unit: '×', min: 0.4, max: 1.0, step: 0.02, defaultValue: 0.9 },

  { key: 'stepHeight', label: 'Step height', group: 'Traversal', unit: 'm', min: 0.04, max: 0.64, step: 0.02, defaultValue: 0.4 },
  { key: 'maxWalkableSlopeDeg', label: 'Max walkable slope', group: 'Traversal', unit: '°', min: 20, max: 65, step: 1, defaultValue: 46 },
  { key: 'skinWidth', label: 'Skin width', group: 'Traversal', unit: 'm', min: 0.002, max: 0.03, step: 0.002, defaultValue: 0.01 },

  { key: 'capsuleRadius', label: 'Capsule radius', group: 'Bean & Peek', unit: 'm', min: 0.2, max: 0.5, step: 0.01, defaultValue: 0.35 },
  { key: 'standingHeight', label: 'Standing height', group: 'Bean & Peek', unit: 'm', min: 1.4, max: 2.1, step: 0.02, defaultValue: 1.8 },
  { key: 'crouchedHeight', label: 'Crouched height', group: 'Bean & Peek', unit: 'm', min: 0.9, max: 1.5, step: 0.02, defaultValue: 1.3 },
  { key: 'standingEyeHeight', label: 'Standing eye height', group: 'Bean & Peek', unit: 'm', min: 1.2, max: 1.9, step: 0.02, defaultValue: 1.62 },
  { key: 'crouchedEyeHeight', label: 'Crouched eye height', group: 'Bean & Peek', unit: 'm', min: 0.7, max: 1.36, step: 0.02, defaultValue: 1.12 },
  { key: 'crouchDuration', label: 'Crouch transition', group: 'Bean & Peek', unit: 's', min: 0.04, max: 0.3, step: 0.01, defaultValue: 0.08 },
  { key: 'leanDistance', label: 'Lean offset', group: 'Bean & Peek', unit: 'm', min: 0.1, max: 0.6, step: 0.01, defaultValue: 0.35 },
  { key: 'leanRollDeg', label: 'Lean roll', group: 'Bean & Peek', unit: '°', min: 0, max: 20, step: 0.5, defaultValue: 8.0 },
  { key: 'leanDuration', label: 'Lean transition', group: 'Bean & Peek', unit: 's', min: 0.04, max: 0.3, step: 0.01, defaultValue: 0.085 },
  { key: 'accurateSpeedThreshold', label: 'Accurate dead zone', group: 'Bean & Peek', unit: 'm/s', min: 0.05, max: 0.5, step: 0.05, defaultValue: 0.1 },
];

export function createDefaultTunables(): MovementTunables {
  const out = {} as Record<TunableKey, number>;
  for (const spec of TUNABLE_SPECS) {
    out[spec.key] = spec.defaultValue;
  }
  return out as MovementTunables;
}
