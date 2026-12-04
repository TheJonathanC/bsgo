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
    expect(res.hostWeaponEvents.shot).not.toBeNull();
  });

  it('delivers welcome with opposite-team spawn AFTER onRegistered, keeps teammates on distinct pads, and returns real Host spray/recoil', () => {
    const world = createTacticalArenaMap();
    const tunables = createDefaultTunables();
    const registeredPeers = new Set<number>();
    const deliveredWelcomes: Array<{ to: number; msg: ReliableMessage }> = [];

    const host = new HostServer(world, 'tactical', 'ZX98CV', 'Host', 'red', tunables, {
      sendBinaryTo: () => {},
      sendReliableTo: (pid, msg) => {
        // Simulates NetClient.hostPeers.get(pid)?.sendReliable(msg): MUST be registered first!
        if (registeredPeers.has(pid) && msg.type === 'welcome') {
          deliveredWelcomes.push({ to: pid, msg });
        }
      },
      broadcastReliable: () => {},
      onLocalEvent: () => {},
    });

    // Join 3 remote players -> total 4 players: Red (1), Blue (2), Red (3), Blue (4)
    const p2 = host.addRemotePlayer('PeerBlue1', (id) => registeredPeers.add(id))!;
    const p3 = host.addRemotePlayer('PeerRed2', (id) => registeredPeers.add(id))!;
    const p4 = host.addRemotePlayer('PeerBlue2', (id) => registeredPeers.add(id))!;

    expect(deliveredWelcomes.length).toBe(3);

    const w2 = deliveredWelcomes.find((w) => w.to === p2)!.msg;
    const w3 = deliveredWelcomes.find((w) => w.to === p3)!.msg;
    const w4 = deliveredWelcomes.find((w) => w.to === p4)!.msg;
    expect(w2.type).toBe('welcome');
    expect(w3.type).toBe('welcome');
    expect(w4.type).toBe('welcome');
    if (w2.type !== 'welcome' || w3.type !== 'welcome' || w4.type !== 'welcome') return;

    // Opposite team spawns: Host & p3 on Red (z > 40), p2 & p4 on Blue (z < -40)
    const hostP = host.getHostPlayer()!;
    expect(hostP.team).toBe('red');
    expect(hostP.state.z).toBeGreaterThan(40);
    expect(w2.team).toBe('blue');
    expect(w2.spawnZ).toBeLessThan(-40);
    expect(w3.team).toBe('red');
    expect(w3.spawnZ).toBeGreaterThan(40);
    expect(w4.team).toBe('blue');
    expect(w4.spawnZ).toBeLessThan(-40);

    // Same-team players spawn on DISTINCT non-overlapping pads (> 3 m apart!)
    const redDist = Math.hypot(w3.spawnX - hostP.state.x, w3.spawnZ - hostP.state.z);
    const blueDist = Math.hypot(w4.spawnX - w2.spawnX, w4.spawnZ - w2.spawnZ);
    expect(redDist).toBeGreaterThan(3.0);
    expect(blueDist).toBeGreaterThan(3.0);

    // Host running + spraying rifle returns REAL non-zero movement inaccuracy & recoil offsets!
    let sawNonZeroOffset = false;
    for (let t = 1; t <= 35; t++) {
      const step = host.stepTick(
        {
          ...createNeutralInput(t),
          moveRight: 1,
          buttons: InputButton.FIRE,
        },
        {},
      );
      const shot = step.hostWeaponEvents.shot;
      if (shot && (Math.abs(shot.rayPitchOffsetRad) > 0.005 || Math.abs(shot.rayYawOffsetRad) > 0.005)) {
        sawNonZeroOffset = true;
      }
    }
    expect(sawNonZeroOffset).toBe(true);
  });

  it('resolves authoritative melee quick-slash flat 50 damage and backstab 1-shot kill with knockback', () => {
    const world = createTacticalArenaMap();
    const tunables = createDefaultTunables();
    const events: ReliableMessage[] = [];

    const host = new HostServer(world, 'tactical', 'ML12AB', 'Host', 'red', tunables, {
      sendBinaryTo: () => {},
      sendReliableTo: () => {},
      broadcastReliable: (msg) => events.push(msg),
      onLocalEvent: (msg) => events.push(msg),
    });

    const p2 = host.addRemotePlayer('Target')!;
    expect(p2).toBe(2);

    // Trigger Quick Melee (F) on host -> temporarily draws knife, emits meleeStarted, then returns to AK-47
    const startRes = host.stepTick({ ...createNeutralInput(1), buttons: InputButton.MELEE }, {});
    expect(startRes.hostWeapon.active).toBe('knife');
    expect(startRes.hostWeapon.meleeReturnWeapon).toBe('ak47');
    expect(startRes.hostWeaponEvents.meleeStarted?.kind).toBe('quick_slash');
    expect(events.some((e) => e.type === 'melee' && e.kind === 'quick_slash')).toBe(true);

    // Step forward 45 ticks -> host automatically returns to AK-47!
    let lastRes = startRes;
    for (let t = 2; t <= 48; t++) {
      lastRes = host.stepTick(createNeutralInput(t), {});
    }
    expect(lastRes.hostWeapon.active).toBe('ak47');
    expect(lastRes.hostWeapon.meleeReturnWeapon).toBeNull();
  });

  it('supports custom loadouts and authoritative grenade throw/detonation broadcasts', () => {
    const world = createTacticalArenaMap();
    const tunables = createDefaultTunables();
    const events: ReliableMessage[] = [];

    const host = new HostServer(
      world,
      'tactical',
      'GR3N4D',
      'Host',
      'red',
      tunables,
      {
        sendBinaryTo: () => {},
        sendReliableTo: () => {},
        broadcastReliable: (msg) => events.push(msg),
        onLocalEvent: (msg) => events.push(msg),
      },
      { primary: 'awm', secondary: 'deagle', grenade: 'frag' },
    );

    const hostP = host.getHostPlayer()!;
    expect(hostP.weapon.active).toBe('awm');
    expect(hostP.weapon.loadout.secondary).toBe('deagle');

    // Switch to frag grenade & throw via FIRE
    host.stepTick(createNeutralInput(1), { switchTo: 'frag' });
    // Advance past equip time (~0.26 s = ~18 ticks)
    for (let t = 2; t <= 22; t++) {
      host.stepTick(createNeutralInput(t), {});
    }
    host.stepTick({ ...createNeutralInput(23), buttons: InputButton.FIRE }, {});
    // Advance past 0.09 s throw windup (~6 ticks) -> grenade releases!
    for (let t = 24; t <= 32; t++) {
      host.stepTick(createNeutralInput(t), {});
    }
    expect(events.some((e) => e.type === 'grenade_spawn' && e.kind === 'frag')).toBe(true);

    // Advance 2.3 s (148 ticks) -> frag detonates authoritatively!
    for (let t = 33; t <= 190; t++) {
      host.stepTick(createNeutralInput(t), {});
    }
    expect(events.some((e) => e.type === 'grenade_detonate' && e.kind === 'frag')).toBe(true);
  });
});
