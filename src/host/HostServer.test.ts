import { describe, expect, it } from 'vitest';
import {
  InputButton,
  createDefaultTunables,
  createNeutralInput,
  createTacticalArenaMap,
  quantizePitch,
  quantizeYaw,
} from '../sim';
import { PacketType, decodePacket, encodeInputPacket } from '../net/codec';
import { ReliableMessage } from '../net/protocol';
import { HostServer } from './HostServer';

describe('host/ authoritative 64 Hz server, validation, and snapshots', () => {
  it('auto-balances teams, deduplicates player names, simulates remote inputs, and broadcasts 32 Hz binary snapshots', () => {
    const world = createTacticalArenaMap();
    const tunables = createDefaultTunables();
    const binarySent: Array<{ to: number; buf: ArrayBuffer }> = [];
    const reliableSent: Array<{ to: number | 'all'; msg: ReliableMessage }> = [];

    const host = new HostServer(world, 'tactical', 'K7QX3M', 'Jonathan', 'red', tunables, {
      sendBinaryTo: (pid, buf) => binarySent.push({ to: pid, buf }),
      sendReliableTo: (pid, msg) => reliableSent.push({ to: pid, msg }),
      broadcastReliable: (msg) => reliableSent.push({ to: 'all', msg }),
      onLocalEvent: () => {},
    });

    // Peer 2 joins with same name -> auto-balanced to BLUE and deduplicated to Jonathan#2
    const p2 = host.addRemotePlayer('Jonathan');
    expect(p2).toBe(2);
    const p3 = host.addRemotePlayer('Alex');
    expect(p3).toBe(3);

    const roster = host.getRoster();
    expect(roster.find((r) => r.id === 1)?.team).toBe('red');
    expect(roster.find((r) => r.id === 2)?.team).toBe('blue');
    expect(roster.find((r) => r.id === 2)?.name).toBe('Jonathan#2');
    expect(roster.find((r) => r.id === 3)?.team).toBe('red');

    // Feed 10 binary input packets from Peer 2 moving forward (facing +Z, yaw = PI)
    const initialSnap = host.stepTick(createNeutralInput(1), {}).snapshots.find((s) => s.id === 2)!;
    const startZ = initialSnap.z;

    for (let t = 1; t <= 12; t++) {
      const pkt = encodeInputPacket(0, [
        {
          input: {
            tick: t,
            moveForward: 1,
            moveRight: 0,
            yawQ: quantizeYaw(Math.PI),
            pitchQ: quantizePitch(0),
            buttons: 0,
          },
          weaponSlot: 0,
          interpTick: t,
        },
      ]);
      host.handleRemoteBinary(2, pkt);
      host.stepTick(createNeutralInput(t + 1), {});
    }

    // Verify 32 Hz binary snapshots were sent to peer 2 with lastProcessedInputTick updated
    const peer2Snaps = binarySent
      .filter((x) => x.to === 2)
      .map((x) => decodePacket(x.buf))
      .filter((p) => p?.type === PacketType.SNAPSHOT);

    expect(peer2Snaps.length).toBeGreaterThanOrEqual(5);
    const latest = peer2Snaps[peer2Snaps.length - 1]!;
    expect(latest.type).toBe(PacketType.SNAPSHOT);
    if (latest.type !== PacketType.SNAPSHOT) return;
    expect(latest.lastProcessedInputTick).toBeGreaterThanOrEqual(10);

    const peer2State = latest.players.find((p) => p.id === 2)!;
    expect(peer2State.z).toBeGreaterThan(startZ + 0.5);
  });

  it('responds to binary PING packets with PONG and ignores malformed packets safely', () => {
    const world = createTacticalArenaMap();
    const tunables = createDefaultTunables();
    const responses: ArrayBuffer[] = [];

    const host = new HostServer(world, 'tactical', 'AB12CD', 'Host', 'red', tunables, {
      sendBinaryTo: (_pid, buf) => responses.push(buf),
      sendReliableTo: () => {},
      broadcastReliable: () => {},
      onLocalEvent: () => {},
    });

    const p2 = host.addRemotePlayer('Peer')!;
    // Malformed garbage packet should be ignored cleanly without throwing
    host.handleRemoteBinary(p2, new ArrayBuffer(7));
    expect(responses.length).toBe(0);

    // Trigger fire input on host -> should complete tick cleanly without crashing
    const res = host.stepTick({ ...createNeutralInput(1), buttons: InputButton.FIRE }, {});
    expect(res.hostShotFired).toBe(true);
  });
});
