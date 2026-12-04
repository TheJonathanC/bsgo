import { clamp, wrapAngle } from './math';

export const TICK_RATE = 64;
export const TICK_DT = 1 / TICK_RATE;

export const InputButton = {
  JUMP: 1 << 0,
  CROUCH: 1 << 1,
  WALK: 1 << 2,
  LEAN_LEFT: 1 << 3,
  LEAN_RIGHT: 1 << 4,
  FIRE: 1 << 5,
  ADS: 1 << 6,
  RELOAD: 1 << 7,
  MELEE: 1 << 8,
  GRENADE: 1 << 9,
  ZOOM_TOGGLE: 1 << 10,
} as const;

export type AxisInput = -1 | 0 | 1;

/**
 * Quantized player input for a single 64 Hz simulation tick.
 * Host and client compute bit-identical results from the same PlayerInput.
 */
export interface PlayerInput {
  tick: number;
  moveForward: AxisInput; // +1 forward (W), -1 backward (S)
  moveRight: AxisInput;   // +1 right (D), -1 left (A)
  yawQ: number;           // uint16 in [0, 65535], representing [0, 2*PI)
  pitchQ: number;         // int16 in [-MAX_PITCH_Q, +MAX_PITCH_Q]
  buttons: number;        // bitmask of InputButton
}

const ANGLE_UNITS = 65536;
const TWO_PI = Math.PI * 2;
const MAX_PITCH_RAD = (89 * Math.PI) / 180;
const MAX_PITCH_Q = Math.floor((MAX_PITCH_RAD / TWO_PI) * ANGLE_UNITS);

export function quantizeYaw(rad: number): number {
  const wrapped = wrapAngle(rad);
  return Math.round((wrapped / TWO_PI) * ANGLE_UNITS) & 0xffff;
}

export function dequantizeYaw(q: number): number {
  return ((q & 0xffff) / ANGLE_UNITS) * TWO_PI;
}

export function quantizePitch(rad: number): number {
  const clamped = clamp(rad, -MAX_PITCH_RAD, MAX_PITCH_RAD);
  return clamp(Math.round((clamped / TWO_PI) * ANGLE_UNITS), -MAX_PITCH_Q, MAX_PITCH_Q);
}

export function dequantizePitch(q: number): number {
  const clamped = clamp(Math.trunc(q), -MAX_PITCH_Q, MAX_PITCH_Q);
  return (clamped / ANGLE_UNITS) * TWO_PI;
}

export function quantizeAxis(v: number): AxisInput {
  if (v > 0) return 1;
  if (v < 0) return -1;
  return 0;
}

export function createNeutralInput(tick = 0): PlayerInput {
  return {
    tick,
    moveForward: 0,
    moveRight: 0,
    yawQ: 0,
    pitchQ: 0,
    buttons: 0,
  };
}
