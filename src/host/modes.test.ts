import { describe, expect, it } from 'vitest';
import {
  TICK_RATE,
  createDefaultTunables,
  createNeutralInput,
  createSeededMap,
  createTacticalArenaMap,
} from '../sim';
import { ReliableMessage } from '../net/protocol';
import { HostServer } from './HostServer';
import { GUN_GAME_LADDER, getDefaultMatchRules } from './modes';

function makeHost(mode: 'tdm' | 'ffa' | 'koth' | 'gungame' | 'duel', scoreLimit?: number) {
  const world = createTacticalArenaMap();
  const tunables = createDefaultTunables();
  const events: ReliableMessage[] = [];
  const rules = getDefaultMatchRules(mode);
  if (scoreLimit !== undefined) rules.scoreLimit = scoreLimit;

  const host = new HostServer(
    world,
    'tactical',
    'MOD3S1',
    'Host',
    'red',
    tunables,
    {
      sendBinaryTo: () => {},
      sendReliableTo: () => {},
      broadcastReliable: (msg) => events.push(msg),
      onLocalEvent: (msg) => events.push(msg),
    },
    undefined,
    { rules, initialPhase: 'lobby' },
  );

  const p2 = host.addRemotePlayer('Rival')!;
  return { host, p2, world, events };
}

describe('host/ authoritative 5 game modes & pickups', () => {
  it('runs TDM match lifecycle: lobby -> countdown -> playing -> score limit victory', () => {
    const { host, p2 } = makeHost('tdm', 2);
    expect(host.getMatchState().phase).toBe('lobby');

    host.startMatch(false);
    expect(host.getMatchState().phase).toBe('countdown');

    // Step 3.1 s past countdown -> enters playing!
    for (let t = 1; t <= TICK_RATE * 3 + 8; t++) {
      host.stepTick(createNeutralInput(t), {});
    }
    expect(host.getMatchState().phase).toBe('playing');

    // Score 2 kills for Red -> triggers RED TEAM WINS match_end!
    const players = (host as unknown as { players: Map<number, any> }).players;
    const p1Rec = players.get(1);
    const p2Rec = players.get(p2);

    host.applyAuthoritativeDamage(p1Rec, p2, 'head', 160, 0, 1.5, 0, 'ak47');
    expect(host.getMatchState().scoreRed).toBe(1);
    expect(host.getMatchState().phase).toBe('playing');

    // Revive p2 and score 2nd kill -> match_end!
    p2Rec.alive = true;
    p2Rec.hp = 100;
    host.applyAuthoritativeDamage(p1Rec, p2, 'head', 160, 0, 1.5, 0, 'ak47');
    expect(host.getMatchState().scoreRed).toBe(2);
    expect(host.getMatchState().phase).toBe('match_end');
    expect(host.getMatchState().winnerTeam).toBe('red');
  });

  it('runs FFA where everyone is hostile and individual score limit wins', () => {
    const { host, p2 } = makeHost('ffa', 2);
    host.startMatch(true);
    const players = (host as unknown as { players: Map<number, any> }).players;
    const p1Rec = players.get(1);
    const p2Rec = players.get(p2);

    // Even if both had team 'red', FFA treats them as hostile
    p2Rec.team = 'red';
    host.applyAuthoritativeDamage(p1Rec, p2, 'head', 160, 0, 1.5, 0, 'ak47');
    expect(host.getMatchState().leaderScore).toBe(1);

    p2Rec.alive = true;
    p2Rec.hp = 100;
    host.applyAuthoritativeDamage(p1Rec, p2, 'head', 160, 0, 1.5, 0, 'ak47');
    expect(host.getMatchState().phase).toBe('match_end');
    expect(host.getMatchState().winnerLabel).toContain('HOST WINS');
  });

  it('runs KOTH hill capture, contested pause, point scoring, and victory', () => {
    const { host, p2, world } = makeHost('koth', 3);
    host.startMatch(true);
    const hill = world.hillZones[0]!;
    const players = (host as unknown as { players: Map<number, any> }).players;
    const p1Rec = players.get(1);
    const p2Rec = players.get(p2);

    // Place both Red & Blue inside the hill -> CONTESTED (0 pts!)
    p1Rec.state.x = hill.x;
    p1Rec.state.z = hill.z;
    p2Rec.state.x = hill.x + 1.5;
    p2Rec.state.z = hill.z;
    for (let t = 1; t <= TICK_RATE + 10; t++) {
      host.stepTick(createNeutralInput(t), {});
    }
    expect(host.getMatchState().hillContested).toBe(true);
    expect(host.getMatchState().scoreRed).toBe(0);
    expect(host.getMatchState().scoreBlue).toBe(0);

    // Move Blue outside the hill -> Red captures & earns 3 points over 3.2 s -> RED TEAM WINS!
    p2Rec.state.x = hill.x + 30;
    p2Rec.state.z = hill.z + 30;
    for (let t = 100; t <= 100 + TICK_RATE * 3 + 20; t++) {
      host.stepTick(createNeutralInput(t), {});
    }
    expect(host.getMatchState().phase).toBe('match_end');
    expect(host.getMatchState().winnerTeam).toBe('red');
    expect(host.getMatchState().scoreRed).toBeGreaterThanOrEqual(3);
  });

  it('runs Gun Game weapon ladder promotion, knife demotion, and final knife win', () => {
    const { host, p2, events } = makeHost('gungame');
    host.startMatch(true);
    const players = (host as unknown as { players: Map<number, any> }).players;
    const p1Rec = players.get(1);
    const p2Rec = players.get(p2);

    expect(p1Rec.weapon.active).toBe(GUN_GAME_LADDER[0]); // mp5

    // Advance p1 through tiers 0..5
    for (let tier = 0; tier < GUN_GAME_LADDER.length - 1; tier++) {
      p2Rec.alive = true;
      p2Rec.hp = 100;
      const w = GUN_GAME_LADDER[tier]!;
      host.applyAuthoritativeDamage(p1Rec, p2, 'head', 250, 0, 1.5, 0, w);
      expect(p1Rec.gunGameTier).toBe(tier + 1);
      expect(p1Rec.weapon.active).toBe(GUN_GAME_LADDER[tier + 1]);
    }

    // Verify weapon_override was emitted
    expect(events.some((e) => e.type === 'weapon_override' && e.weapon === 'knife')).toBe(true);

    // Give p2 tier 2, then p1 knives p2 -> p2 demotes to tier 1 AND p1 wins Gun Game!
    p2Rec.alive = true;
    p2Rec.hp = 100;
    p2Rec.gunGameTier = 2;
    host.applyAuthoritativeDamage(p1Rec, p2, 'body', 150, 0, 1.2, 0, 'knife', 'stab', true);
    expect(p2Rec.gunGameTier).toBe(1);
    expect(host.getMatchState().phase).toBe('match_end');
    expect(host.getMatchState().winnerLabel).toContain('GUN GAME');
  });

  it('runs 1v1 Arena Duels mirrored rounds, round_end pause, and Bo3/Bo9 series win', () => {
    const { host, p2 } = makeHost('duel', 2);
    host.startMatch(true);
    const players = (host as unknown as { players: Map<number, any> }).players;
    const p1Rec = players.get(1);

    expect(host.getMatchState().roundNumber).toBe(1);
    expect(host.getMatchState().forcedWeapon).toBe('ak47');

    // Kill p2 -> Red wins Round 1 -> enters round_end pause
    host.applyAuthoritativeDamage(p1Rec, p2, 'head', 160, 0, 1.5, 0, 'ak47');
    expect(host.getMatchState().scoreRed).toBe(1);
    expect(host.getMatchState().phase).toBe('round_end');

    // Advance past 2.4s round_end + 3.0s countdown -> Round 2 starts with mirrored AWM!
    for (let t = 1; t <= TICK_RATE * 6; t++) {
      host.stepTick(createNeutralInput(t), {});
    }
    expect(host.getMatchState().roundNumber).toBe(2);
    expect(host.getMatchState().phase).toBe('playing');
    expect(host.getMatchState().forcedWeapon).toBe('awm');

    // Kill p2 again -> Red wins series 2-0!
    host.applyAuthoritativeDamage(p1Rec, p2, 'head', 250, 0, 1.5, 0, 'awm');
    expect(host.getMatchState().scoreRed).toBe(2);
    expect(host.getMatchState().phase).toBe('match_end');
  });

  it('collects Health pickups authoritatively on a seeded map and broadcasts pickup_collected', () => {
    const world = createSeededMap({ seed: 'HEAL-1', gridSize: 3, pickupsEnabled: true });
    const tunables = createDefaultTunables();
    const events: ReliableMessage[] = [];
    const host = new HostServer(world, 'seeded', 'PK1234', 'Host', 'red', tunables, {
      sendBinaryTo: () => {},
      sendReliableTo: () => {},
      broadcastReliable: (msg) => events.push(msg),
      onLocalEvent: (msg) => events.push(msg),
    });

    const healthPad = host.getPickups().find((p) => p.kind === 'health')!;
    expect(healthPad).toBeDefined();

    // Injure host to 50 HP and position directly on Health pad -> heals +35 to 85 HP!
    const players = (host as unknown as { players: Map<number, any> }).players;
    const p1 = players.get(1);
    p1.hp = 50;
    p1.state.x = healthPad.x;
    p1.state.y = healthPad.y;
    p1.state.z = healthPad.z;

    host.stepTick(createNeutralInput(1), {});
    expect(p1.hp).toBe(85);
    expect(healthPad.respawnTimerSec).toBeGreaterThan(20);
    expect(events.some((e) => e.type === 'pickup_collected' && e.kind === 'health')).toBe(true);
  });
});
