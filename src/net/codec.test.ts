import { describe, expect, it } from 'vitest';
import { ALL_WEAPON_IDS, InputButton, quantizePitch, quantizeYaw } from '../sim';
import {
  InputSamplePacket,
  PacketType,
  decodePacket,
  encodeInputPacket,
  encodePingPacket,
  encodeSnapshotPacket,
} from './codec';
import { NetPlayerFlags, NetPlayerSnapshot } from './protocol';

describe('net/ binary DataView packet codec', () => {
  it('roundtrips 3x redundant INPUT packets under 60 bytes', () => {
    const samples: InputSamplePacket[] = [
      {
        input: {
          tick: 101,
          moveForward: 1,
          moveRight: -1,
          yawQ: quantizeYaw(1.23),
          pitchQ: quantizePitch(-0.35),
          buttons: InputButton.JUMP | InputButton.FIRE,
        },
        weaponSlot: 0,
        interpTick: 96,
      },
      {
        input: {
          tick: 102,
          moveForward: 1,
          moveRight: 0,
          yawQ: quantizeYaw(1.25),
          pitchQ: quantizePitch(-0.34),
          buttons: InputButton.MELEE,
        },
        weaponSlot: 6,
        interpTick: 97,
      },
      {
        input: {
          tick: 103,
          moveForward: 0,
          moveRight: 1,
          yawQ: quantizeYaw(-2.1),
          pitchQ: quantizePitch(0.5),
          buttons: InputButton.CROUCH | InputButton.LEAN_LEFT,
        },
        weaponSlot: 5,
        interpTick: 98,
      },
    ];

    const buf = encodeInputPacket(99, samples);
    expect(buf.byteLength).toBeLessThan(60);

    const decoded = decodePacket(buf);
    expect(decoded).not.toBeNull();
    expect(decoded?.type).toBe(PacketType.INPUT);
    if (decoded?.type !== PacketType.INPUT) return;

    expect(decoded.ackSnapTick).toBe(99);
    expect(decoded.samples).toEqual(samples);
  });

  it('encodes a 10-player SNAPSHOT under 300 bytes with 1 mm position precision and all 10 weapon IDs', () => {
    const players: NetPlayerSnapshot[] = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      team: i % 2 === 0 ? 'red' : 'blue',
      alive: i !== 7,
      hp: i === 7 ? 0 : 100 - i * 7,
      weapon: ALL_WEAPON_IDS[i % ALL_WEAPON_IDS.length]!,
      flags: NetPlayerFlags.GROUNDED | (i === 2 ? NetPlayerFlags.ADS : 0),
      x: -54.123 + i * 11.345,
      y: i * 0.456,
      z: 42.987 - i * 8.111,
      vx: -4.25 + i * 0.9,
      vy: 1.5,
      vz: 6.75 - i * 1.1,
      yawQ: quantizeYaw(i * 0.5 - 2.0),
      pitchQ: quantizePitch((i - 5) * 0.15),
      lean: i === 3 ? -0.85 : i === 4 ? 0.65 : 0,
      crouch: i === 5 ? 0.72 : 0,
    }));

    const buf = encodeSnapshotPacket(4096, 2048, players);
    expect(buf.byteLength).toBeLessThan(300);

    const decoded = decodePacket(buf);
    expect(decoded?.type).toBe(PacketType.SNAPSHOT);
    if (decoded?.type !== PacketType.SNAPSHOT) return;

    expect(decoded.serverTick).toBe(4096);
    expect(decoded.lastProcessedInputTick).toBe(2048);
    expect(decoded.players.length).toBe(10);

    for (let i = 0; i < 10; i++) {
      const a = players[i]!;
      const b = decoded.players[i]!;
      expect(b.id).toBe(a.id);
      expect(b.team).toBe(a.team);
      expect(b.alive).toBe(a.alive);
      expect(b.hp).toBe(a.hp);
      expect(b.weapon).toBe(a.weapon);
      expect(b.flags).toBe(a.flags);
      expect(b.x).toBeCloseTo(a.x, 3);
      expect(b.y).toBeCloseTo(a.y, 3);
      expect(b.z).toBeCloseTo(a.z, 3);
      expect(b.vx).toBeCloseTo(a.vx, 2);
      expect(b.vy).toBeCloseTo(a.vy, 2);
      expect(b.vz).toBeCloseTo(a.vz, 2);
      expect(b.yawQ).toBe(a.yawQ);
      expect(b.pitchQ).toBe(a.pitchQ);
      expect(b.lean).toBeCloseTo(a.lean, 2);
      expect(b.crouch).toBeCloseTo(a.crouch, 2);
    }
  });

  it('roundtrips PING/PONG and rejects truncated, malformed, or oversized packets', () => {
    const ping = encodePingPacket(PacketType.PING, 12345.678);
    const decodedPing = decodePacket(ping);
    expect(decodedPing).toEqual({ type: PacketType.PING, clientTimeMs: 12345.678 });

    expect(decodePacket(new ArrayBuffer(0))).toBeNull();
    expect(decodePacket(new ArrayBuffer(3))).toBeNull();
    expect(decodePacket(new ArrayBuffer(4096))).toBeNull();

    // Unknown packet type
    const bad = new ArrayBuffer(12);
    new DataView(bad).setUint8(0, 99);
    expect(decodePacket(bad)).toBeNull();
  });
});
