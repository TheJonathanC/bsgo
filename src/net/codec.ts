import { PlayerInput, WeaponId, clamp } from '../sim';
import {
  NetPlayerSnapshot,
  WEAPON_CODE_COUNT,
  codeToTeam,
  codeToWeaponId,
  teamToCode,
  weaponIdToCode,
} from './protocol';

export const enum PacketType {
  INPUT = 1,
  SNAPSHOT = 2,
  PING = 3,
  PONG = 4,
}

export interface InputSamplePacket {
  input: PlayerInput;
  /** Desired active weapon slot (0 = rifle, 1 = pistol, 2 = knife) */
  weaponSlot: number;
  /** Client's rendered server tick at time of input (for lag compensation) */
  interpTick: number;
}

export interface DecodedInputPacket {
  type: PacketType.INPUT;
  ackSnapTick: number;
  samples: InputSamplePacket[];
}

export interface DecodedSnapshotPacket {
  type: PacketType.SNAPSHOT;
  serverTick: number;
  lastProcessedInputTick: number;
  players: NetPlayerSnapshot[];
}

export interface DecodedPingPacket {
  type: PacketType.PING | PacketType.PONG;
  clientTimeMs: number;
}

export type DecodedPacket = DecodedInputPacket | DecodedSnapshotPacket | DecodedPingPacket;

// Fixed binary byte sizes
const INPUT_HEADER_BYTES = 6; // type(1) + ackSnapTick(4) + count(1)
const INPUT_SAMPLE_BYTES = 17; // tick(4) + interpTick(4) + fwd(1) + right(1) + yawQ(2) + pitchQ(2) + buttons(2) + weaponSlot(1)

const SNAP_HEADER_BYTES = 10; // type(1) + serverTick(4) + lastProcessedInputTick(4) + count(1)
const SNAP_PLAYER_BYTES = 28; // id(1)+teamAliveHp(1+1)+weaponFlags(1)+x(4)+y(4)+z(4)+vx(2)+vy(2)+vz(2)+yawQ(2)+pitchQ(2)+lean(1)+crouch(1)

const MAX_INPUT_SAMPLES = 4;
const MAX_SNAPSHOT_PLAYERS = 16;

/**
 * Encodes 1..4 redundant client inputs into a compact binary buffer (~23 bytes single, ~57 bytes 3× redundant).
 */
export function encodeInputPacket(
  ackSnapTick: number,
  samples: readonly InputSamplePacket[],
): ArrayBuffer {
  const count = Math.min(MAX_INPUT_SAMPLES, samples.length);
  const buf = new ArrayBuffer(INPUT_HEADER_BYTES + count * INPUT_SAMPLE_BYTES);
  const dv = new DataView(buf);

  dv.setUint8(0, PacketType.INPUT);
  dv.setUint32(1, ackSnapTick >>> 0, true);
  dv.setUint8(5, count);

  let off = INPUT_HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    const s = samples[i]!;
    dv.setUint32(off, s.input.tick >>> 0, true);
    dv.setUint32(off + 4, s.interpTick >>> 0, true);
    dv.setInt8(off + 8, s.input.moveForward);
    dv.setInt8(off + 9, s.input.moveRight);
    dv.setUint16(off + 10, s.input.yawQ & 0xffff, true);
    dv.setInt16(off + 12, clamp(s.input.pitchQ, -32768, 32767), true);
    dv.setUint16(off + 14, s.input.buttons & 0xffff, true);
    dv.setUint8(off + 16, s.weaponSlot & 0xff);
    off += INPUT_SAMPLE_BYTES;
  }

  return buf;
}

/**
 * Encodes a full world snapshot (28 bytes per player → 290 bytes for 10 players).
 * Positions quantized to 1 mm (i32); velocities to 1 cm/s (i16); angles to 1/65536 turn.
 */
export function encodeSnapshotPacket(
  serverTick: number,
  lastProcessedInputTick: number,
  players: readonly NetPlayerSnapshot[],
): ArrayBuffer {
  const count = Math.min(MAX_SNAPSHOT_PLAYERS, players.length);
  const buf = new ArrayBuffer(SNAP_HEADER_BYTES + count * SNAP_PLAYER_BYTES);
  const dv = new DataView(buf);

  dv.setUint8(0, PacketType.SNAPSHOT);
  dv.setUint32(1, serverTick >>> 0, true);
  dv.setUint32(5, lastProcessedInputTick >>> 0, true);
  dv.setUint8(9, count);

  let off = SNAP_HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    const p = players[i]!;
    dv.setUint8(off, p.id & 0xff);
    // Pack team (bit 0) + alive (bit 1) + weapon (bits 2..3) + flags (bits 4..7) into 1 byte?
    // Even cleaner: byte+1 = (team & 1) | ((alive ? 1 : 0) << 1) | ((weaponCode & 3) << 2) | ((flags & 0xf) << 4)
    // and byte+2 = hp (0..255), byte+3 = crouch (0..100)
    const wCode = weaponIdToCode(p.weapon);
    const packedState =
      (teamToCode(p.team) & 1) |
      ((p.alive ? 1 : 0) << 1) |
      ((wCode & 3) << 2) |
      ((p.flags & 0x0f) << 4);
    dv.setUint8(off + 1, packedState);
    dv.setUint8(off + 2, clamp(Math.round(p.hp), 0, 255));
    dv.setUint8(off + 3, clamp(Math.round(p.crouch * 100), 0, 100));

    dv.setInt32(off + 4, Math.round(p.x * 1000), true);
    dv.setInt32(off + 8, Math.round(p.y * 1000), true);
    dv.setInt32(off + 12, Math.round(p.z * 1000), true);

    dv.setInt16(off + 16, clamp(Math.round(p.vx * 100), -32767, 32767), true);
    dv.setInt16(off + 18, clamp(Math.round(p.vy * 100), -32767, 32767), true);
    dv.setInt16(off + 20, clamp(Math.round(p.vz * 100), -32767, 32767), true);

    dv.setUint16(off + 22, p.yawQ & 0xffff, true);
    dv.setInt16(off + 24, clamp(p.pitchQ, -32768, 32767), true);
    dv.setInt8(off + 26, clamp(Math.round(p.lean * 100), -100, 100));
    dv.setUint8(off + 27, wCode & 0xff);
    off += SNAP_PLAYER_BYTES;
  }

  return buf;
}

export function encodePingPacket(type: PacketType.PING | PacketType.PONG, clientTimeMs: number): ArrayBuffer {
  const buf = new ArrayBuffer(9);
  const dv = new DataView(buf);
  dv.setUint8(0, type);
  dv.setFloat64(1, clientTimeMs, true);
  return buf;
}

/**
 * Safely decodes any binary packet from an unreliable DataChannel.
 * Returns null for malformed, truncated, or oversized payloads (host validation).
 */
export function decodePacket(data: ArrayBuffer): DecodedPacket | null {
  if (data.byteLength < 1 || data.byteLength > 2048) return null;
  const dv = new DataView(data);
  const type = dv.getUint8(0);

  if (type === PacketType.INPUT) {
    if (data.byteLength < INPUT_HEADER_BYTES) return null;
    const ackSnapTick = dv.getUint32(1, true);
    const count = dv.getUint8(5);
    if (count < 1 || count > MAX_INPUT_SAMPLES) return null;
    const expectedLen = INPUT_HEADER_BYTES + count * INPUT_SAMPLE_BYTES;
    if (data.byteLength !== expectedLen) return null;

    const samples: InputSamplePacket[] = [];
    let off = INPUT_HEADER_BYTES;
    for (let i = 0; i < count; i++) {
      const tick = dv.getUint32(off, true);
      const interpTick = dv.getUint32(off + 4, true);
      const rawFwd = dv.getInt8(off + 8);
      const rawRight = dv.getInt8(off + 9);
      const moveForward: -1 | 0 | 1 = rawFwd > 0 ? 1 : rawFwd < 0 ? -1 : 0;
      const moveRight: -1 | 0 | 1 = rawRight > 0 ? 1 : rawRight < 0 ? -1 : 0;
      const yawQ = dv.getUint16(off + 10, true);
      const pitchQ = dv.getInt16(off + 12, true);
      const buttons = dv.getUint16(off + 14, true);
      const weaponSlot = dv.getUint8(off + 16);

      samples.push({
        input: { tick, moveForward, moveRight, yawQ, pitchQ, buttons },
        weaponSlot: weaponSlot < WEAPON_CODE_COUNT ? weaponSlot : 0,
        interpTick,
      });
      off += INPUT_SAMPLE_BYTES;
    }

    return { type: PacketType.INPUT, ackSnapTick, samples };
  }

  if (type === PacketType.SNAPSHOT) {
    if (data.byteLength < SNAP_HEADER_BYTES) return null;
    const serverTick = dv.getUint32(1, true);
    const lastProcessedInputTick = dv.getUint32(5, true);
    const count = dv.getUint8(9);
    if (count > MAX_SNAPSHOT_PLAYERS) return null;
    const expectedLen = SNAP_HEADER_BYTES + count * SNAP_PLAYER_BYTES;
    if (data.byteLength !== expectedLen) return null;

    const players: NetPlayerSnapshot[] = [];
    let off = SNAP_HEADER_BYTES;
    for (let i = 0; i < count; i++) {
      const id = dv.getUint8(off);
      const packedState = dv.getUint8(off + 1);
      const hp = dv.getUint8(off + 2);
      const crouchPct = dv.getUint8(off + 3);

      const team = codeToTeam(packedState & 1);
      const alive = ((packedState >> 1) & 1) === 1;
      const fullWeaponCode = dv.getUint8(off + 27);
      const weapon: WeaponId = codeToWeaponId(fullWeaponCode);
      const flags = (packedState >> 4) & 0x0f;

      players.push({
        id,
        team,
        alive,
        hp,
        weapon,
        flags,
        x: dv.getInt32(off + 4, true) / 1000,
        y: dv.getInt32(off + 8, true) / 1000,
        z: dv.getInt32(off + 12, true) / 1000,
        vx: dv.getInt16(off + 16, true) / 100,
        vy: dv.getInt16(off + 18, true) / 100,
        vz: dv.getInt16(off + 20, true) / 100,
        yawQ: dv.getUint16(off + 22, true),
        pitchQ: dv.getInt16(off + 24, true),
        lean: dv.getInt8(off + 26) / 100,
        crouch: clamp(crouchPct / 100, 0, 1),
      });
      off += SNAP_PLAYER_BYTES;
    }

    return { type: PacketType.SNAPSHOT, serverTick, lastProcessedInputTick, players };
  }

  if (type === PacketType.PING || type === PacketType.PONG) {
    if (data.byteLength !== 9) return null;
    return { type, clientTimeMs: dv.getFloat64(1, true) };
  }

  return null;
}
