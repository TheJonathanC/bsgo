import {
  ActiveGrenade,
  ActiveSmokeCloud,
  BeanDummy,
  DEFAULT_LOADOUT,
  GrenadeThrowEvent,
  HitZone,
  MeleeEvent,
  MeleeKind,
  MeleeStartEvent,
  MovementTunables,
  PlayerInput,
  PlayerLoadout,
  PlayerState,
  SMOKE_DURATION_SEC,
  SMOKE_RADIUS,
  SeededRng,
  ShotEvent,
  SpawnPoint,
  TICK_DT,
  TICK_RATE,
  WEAPONS,
  WeaponCommand,
  WeaponId,
  WeaponState,
  WeaponStepEvents,
  World,
  applyLoadoutToWeaponState,
  applyMeleeKnockback,
  applyMeleeLunge,
  clamp,
  computeFlashBlindSec,
  computeFragSplashDamage,
  createInitialPlayerState,
  createInitialWeaponState,
  createNeutralInput,
  createThrownGrenade,
  dequantizePitch,
  dequantizeYaw,
  findMeleeLungeTarget,
  getCameraPose,
  getWeaponMoveSpeedScale,
  markMeleeHitResolved,
  quantizePitch,
  quantizeYaw,
  raycastWorld,
  refillReserveAmmo,
  resolveHitscanShot,
  resolveMeleeAttack,
  stepGrenades,
  stepPlayer,
  stepSmokeClouds,
  stepWeapon,
} from '../sim';
import {
  InputSamplePacket,
  PacketType,
  decodePacket,
  encodePingPacket,
  encodeSnapshotPacket,
} from '../net/codec';
import {
  KillFeedEvent,
  NET_PROTOCOL_VERSION,
  NetMapId,
  NetPlayerFlags,
  NetPlayerSnapshot,
  ReliableMessage,
  RosterEntry,
  TeamId,
  codeToWeaponId,
  weaponIdToCode,
} from '../net/protocol';

const MAX_PLAYERS = 10;
const RESPAWN_DELAY_SEC = 3.0;
const HISTORY_TICKS = TICK_RATE; // 64 ticks = 1.0 s lag-comp buffer
const MAX_LAG_COMP_TICKS = Math.round(0.2 * TICK_RATE); // 200 ms cap
const MAX_INPUT_PACKETS_PER_SEC = 95;

interface HistoricalPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  lean: number;
  crouch: number;
  alive: boolean;
}

interface HostPlayer {
  id: number;
  name: string;
  team: TeamId;
  isHost: boolean;
  loadout: PlayerLoadout;
  state: PlayerState;
  weapon: WeaponState;
  hp: number;
  alive: boolean;
  respawnTimerSec: number;
  kills: number;
  deaths: number;
  pingMs: number;
  lastProcessedInputTick: number;
  pendingInputs: InputSamplePacket[];
  lastWeaponSlot: number;
  packetWindowSec: number;
  packetCountInWindow: number;
  rng: SeededRng;
}

export interface HostTransportHooks {
  sendBinaryTo: (playerId: number, data: ArrayBuffer) => void;
  sendReliableTo: (playerId: number, msg: ReliableMessage) => void;
  broadcastReliable: (msg: ReliableMessage) => void;
  onLocalEvent: (msg: ReliableMessage) => void;
}

/**
 * Authoritative 64 Hz host simulation (pure TypeScript + sim/, zero DOM/Three.js dependencies).
 * Designed to run inside the host's browser now and drop into a Cloudflare Durable Object unchanged later.
 */
export class HostServer {
  private world: World;
  private mapId: NetMapId;
  private roomCode: string;
  private readonly tunables: MovementTunables;
  private readonly hooks: HostTransportHooks;

  private readonly players = new Map<number, HostPlayer>();
  private readonly history = new Map<number, Map<number, HistoricalPose>>();
  private readonly grenades: ActiveGrenade[] = [];
  private readonly smokeClouds: ActiveSmokeCloud[] = [];
  private nextPlayerId = 2; // 1 is always the host
  private nextGrenadeId = 1;
  private serverTick = 0;

  constructor(
    world: World,
    mapId: NetMapId,
    roomCode: string,
    hostName: string,
    hostTeam: TeamId,
    tunables: MovementTunables,
    hooks: HostTransportHooks,
    hostLoadout: PlayerLoadout = DEFAULT_LOADOUT,
  ) {
    this.world = world;
    this.mapId = mapId;
    this.roomCode = roomCode;
    this.tunables = tunables;
    this.hooks = hooks;

    this.spawnPlayerRecord(1, hostName, hostTeam, true, hostLoadout);
  }

  getServerTick(): number {
    return this.serverTick;
  }

  getHostPlayer(): { state: PlayerState; weapon: WeaponState; hp: number; alive: boolean; team: TeamId } | null {
    const p = this.players.get(1);
    if (!p) return null;
    return { state: p.state, weapon: p.weapon, hp: p.hp, alive: p.alive, team: p.team };
  }

  getRoster(): RosterEntry[] {
    const list: RosterEntry[] = [];
    for (const p of this.players.values()) {
      list.push({
        id: p.id,
        name: p.name,
        team: p.team,
        kills: p.kills,
        deaths: p.deaths,
        pingMs: p.pingMs,
        isHost: p.isHost,
      });
    }
    return list;
  }

  getPlayerCount(): number {
    return this.players.size;
  }

  setPlayerLoadout(playerId: number, loadout: PlayerLoadout): void {
    const p = this.players.get(playerId);
    if (!p) return;
    p.loadout = { ...loadout };
    p.weapon = applyLoadoutToWeaponState(p.weapon, loadout);
    p.lastWeaponSlot = weaponIdToCode(p.weapon.active);
  }

  setWorld(world: World, mapId: NetMapId): void {
    this.world = world;
    this.mapId = mapId;
    this.history.clear();
    this.grenades.length = 0;
    this.smokeClouds.length = 0;
    for (const p of this.players.values()) {
      this.respawnPlayer(p);
    }
    this.emitReliableToAll({ type: 'map_change', mapId });
    this.broadcastRoster();
  }

  /**
   * Registers a newly connected WebRTC peer, auto-balancing Red/Blue teams and deduplicating names.
   * Calls `onRegistered(id)` BEFORE sending the `welcome` packet so transport maps are ready!
   */
  addRemotePlayer(rawName: string, onRegistered?: (id: number) => void): number | null {
    if (this.players.size >= MAX_PLAYERS) return null;

    const id = this.nextPlayerId++;
    const name = this.dedupeName(rawName);
    const team = this.pickBalancedTeam();
    const player = this.spawnPlayerRecord(id, name, team, false);

    onRegistered?.(id);

    const welcome: ReliableMessage = {
      type: 'welcome',
      protocol: NET_PROTOCOL_VERSION,
      playerId: id,
      team,
      mapId: this.mapId,
      roomCode: this.roomCode,
      spawnX: player.state.x,
      spawnY: player.state.y,
      spawnZ: player.state.z,
      spawnYaw: player.state.yaw,
      roster: this.getRoster(),
    };
    this.hooks.sendReliableTo(id, welcome);
    this.broadcastRoster();
    return id;
  }

  removeRemotePlayer(playerId: number): void {
    if (playerId === 1) return;
    if (this.players.delete(playerId)) {
      this.broadcastRoster();
    }
  }

  updatePeerPing(playerId: number, pingMs: number): void {
    const p = this.players.get(playerId);
    if (p) p.pingMs = Math.round(clamp(pingMs, 0, 999));
  }

  swapPlayerTeam(playerId: number): void {
    const p = this.players.get(playerId);
    if (!p) return;
    p.team = p.team === 'red' ? 'blue' : 'red';
    this.respawnPlayer(p);
    this.broadcastRoster();
  }

  /**
   * Handles a binary packet received from a remote peer on the unreliable DataChannel.
   */
  handleRemoteBinary(playerId: number, buffer: ArrayBuffer): void {
    const p = this.players.get(playerId);
    if (!p) return;

    const decoded = decodePacket(buffer);
    if (!decoded) return; // Drop malformed/oversized packet

    if (decoded.type === PacketType.PING) {
      this.hooks.sendBinaryTo(playerId, encodePingPacket(PacketType.PONG, decoded.clientTimeMs));
      return;
    }

    if (decoded.type === PacketType.INPUT) {
      p.packetCountInWindow++;
      if (p.packetCountInWindow > MAX_INPUT_PACKETS_PER_SEC) {
        return; // Rate-limit excess input spam
      }

      for (const sample of decoded.samples) {
        if (sample.input.tick <= p.lastProcessedInputTick) continue;
        // Avoid duplicates already queued
        if (p.pendingInputs.some((q) => q.input.tick === sample.input.tick)) continue;
        p.pendingInputs.push(sample);
      }

      // Keep queue bounded & chronologically sorted
      p.pendingInputs.sort((a, b) => a.input.tick - b.input.tick);
      if (p.pendingInputs.length > 16) {
        p.pendingInputs.splice(0, p.pendingInputs.length - 16);
      }
    }
  }

  handleRemoteReliable(playerId: number, msg: ReliableMessage): void {
    const p = this.players.get(playerId);
    if (!p) return;
    if (msg.type === 'hello') {
      p.name = this.dedupeName(msg.name, playerId);
      if (msg.loadout) {
        this.setPlayerLoadout(playerId, msg.loadout);
      }
      this.broadcastRoster();
    } else if (msg.type === 'swap_team') {
      this.swapPlayerTeam(playerId);
    } else if (msg.type === 'set_loadout') {
      this.setPlayerLoadout(playerId, msg.loadout);
    }
  }

  /**
   * Advances the authoritative 64 Hz host tick.
   * Host's own input is applied directly; remote peers' queued inputs are simulated authoritatively.
   */
  stepTick(hostInput: PlayerInput, hostWeaponCmd: WeaponCommand): {
    hostState: PlayerState;
    hostWeapon: WeaponState;
    hostWeaponEvents: WeaponStepEvents;
    hostShotFired: boolean;
    hostMeleeFired: boolean;
    snapshots: NetPlayerSnapshot[];
  } {
    this.serverTick++;

    let hostWeaponEvents: WeaponStepEvents = {
      shot: null,
      meleeStarted: null,
      melee: null,
      meleeChargeReady: false,
      grenadeThrown: null,
      reloadStarted: false,
      reloadEmpty: false,
      reloadFinished: false,
      reloadCue: null,
      dryFire: false,
      equipped: null,
      inspectStarted: false,
    };

    for (const p of this.players.values()) {
      // Reset per-second packet rate window
      p.packetWindowSec += TICK_DT;
      if (p.packetWindowSec >= 1.0) {
        p.packetWindowSec = 0;
        p.packetCountInWindow = 0;
      }

      // Handle dead respawn timer
      if (!p.alive) {
        p.respawnTimerSec -= TICK_DT;
        if (p.respawnTimerSec <= 0) {
          this.respawnPlayer(p);
        }
        continue;
      }

      // Host runs 1 tick; remote peers drain up to 2 queued samples if latency buffer grew > 4 ticks
      const stepsToRun = p.isHost ? 1 : p.pendingInputs.length > 4 ? 2 : 1;

      for (let s = 0; s < stepsToRun; s++) {
        if (!p.alive) break;

        let tickInput: PlayerInput;
        let weaponCmd: WeaponCommand = {};
        let interpTick = this.serverTick;

        if (p.isHost) {
          tickInput = hostInput;
          weaponCmd = hostWeaponCmd;
          p.lastProcessedInputTick = hostInput.tick;
        } else {
          const nextSample = p.pendingInputs.shift();
          if (nextSample) {
            tickInput = nextSample.input;
            interpTick = nextSample.interpTick;
            p.lastProcessedInputTick = nextSample.input.tick;
            if (nextSample.weaponSlot !== p.lastWeaponSlot) {
              p.lastWeaponSlot = nextSample.weaponSlot;
              weaponCmd = { switchTo: codeToWeaponId(nextSample.weaponSlot) };
            }
          } else {
            // No packet arrived this tick -> hold yaw/pitch with neutral movement (prevents runaway velocity)
            tickInput = {
              ...createNeutralInput(p.lastProcessedInputTick),
              yawQ: quantizeYaw(p.state.yaw),
              pitchQ: quantizePitch(p.state.pitch),
            };
          }
        }

        const moveScale = getWeaponMoveSpeedScale(p.weapon);
        p.state = stepPlayer(p.state, tickInput, this.world, this.tunables, moveScale);

        const wRes = stepWeapon(
          p.weapon,
          tickInput,
          weaponCmd,
          p.state.vx,
          p.state.vz,
          p.state.grounded,
          this.tunables,
          p.rng,
        );
        p.weapon = wRes.state;
        if (p.isHost) {
          hostWeaponEvents = wRes.events;
        }

        // Auto-refill reserve ammo on reload finish / idle so skirmishes stay fast
        const spec = WEAPONS[p.weapon.active];
        const slot = p.weapon.slots[p.weapon.active];
        if (!spec.isMeleeOnly && !spec.isGrenade && slot.reserveAmmo < spec.magSize && p.weapon.reloadTimerSec <= 0) {
          refillReserveAmmo(p.weapon);
        }

        if (wRes.events.shot) {
          this.resolveAuthoritativeShot(p, tickInput, wRes.events.shot, interpTick);
        }

        if (wRes.events.meleeStarted) {
          this.handleAuthoritativeMeleeStart(p, tickInput, wRes.events.meleeStarted, interpTick);
        }

        if (wRes.events.melee) {
          this.resolveAuthoritativeMelee(p, tickInput, wRes.events.melee, interpTick);
        }

        if (wRes.events.grenadeThrown) {
          this.handleAuthoritativeGrenadeThrow(p, tickInput, wRes.events.grenadeThrown);
        }
      }
    }

    // Step authoritative thrown grenades & smoke clouds
    if (this.grenades.length > 0) {
      const gRes = stepGrenades(this.grenades, this.world, TICK_DT);
      for (const det of gRes.detonations) {
        this.resolveAuthoritativeGrenadeDetonation(det);
      }
    }
    if (this.smokeClouds.length > 0) {
      stepSmokeClouds(this.smokeClouds, TICK_DT);
    }

    // Prevent living players from ever overlapping / entangling on the same coordinates
    this.resolvePlayerSeparation();

    // Record lag-compensation hitbox history for this tick
    this.recordHistory(this.serverTick);

    const snapshots = this.buildSnapshots();

    // Broadcast 32 Hz binary snapshots (every 2nd tick) to every connected peer
    if (this.serverTick % 2 === 0) {
      for (const p of this.players.values()) {
        if (p.isHost) continue;
        const pkt = encodeSnapshotPacket(this.serverTick, p.lastProcessedInputTick, snapshots);
        this.hooks.sendBinaryTo(p.id, pkt);
      }
    }

    const hostP = this.players.get(1)!;
    return {
      hostState: hostP.state,
      hostWeapon: hostP.weapon,
      hostWeaponEvents,
      hostShotFired: hostWeaponEvents.shot !== null,
      hostMeleeFired: hostWeaponEvents.meleeStarted !== null || hostWeaponEvents.melee !== null,
      snapshots,
    };
  }

  private handleAuthoritativeGrenadeThrow(
    thrower: HostPlayer,
    input: PlayerInput,
    thrown: GrenadeThrowEvent,
  ): void {
    const baseYaw = dequantizeYaw(input.yawQ);
    const basePitch = dequantizePitch(input.pitchQ);
    const eye = getCameraPose(thrower.state, this.tunables, baseYaw, basePitch);
    const cosP = Math.cos(basePitch);
    const dirX = -Math.sin(baseYaw) * cosP;
    const dirY = Math.sin(basePitch);
    const dirZ = -Math.cos(baseYaw) * cosP;

    const g = createThrownGrenade(
      this.nextGrenadeId++,
      thrown.kind,
      thrower.id,
      thrower.team,
      eye.x,
      eye.y,
      eye.z,
      dirX,
      dirY,
      dirZ,
      thrower.state.vx,
      thrower.state.vz,
      thrown.underhand,
    );
    this.grenades.push(g);

    this.emitReliableToAll({
      type: 'grenade_spawn',
      id: g.id,
      ownerId: g.ownerId,
      ownerTeam: g.ownerTeam,
      kind: g.kind,
      x: g.x,
      y: g.y,
      z: g.z,
      vx: g.vx,
      vy: g.vy,
      vz: g.vz,
      fuseSec: g.fuseSec,
    });
  }

  private resolveAuthoritativeGrenadeDetonation(det: {
    id: number;
    kind: 'frag' | 'smoke' | 'flash';
    ownerId: number;
    ownerTeam: TeamId;
    x: number;
    y: number;
    z: number;
  }): void {
    this.emitReliableToAll({
      type: 'grenade_detonate',
      id: det.id,
      kind: det.kind,
      x: det.x,
      y: det.y,
      z: det.z,
    });

    if (det.kind === 'smoke') {
      this.smokeClouds.push({
        id: det.id,
        x: det.x,
        y: det.y,
        z: det.z,
        radius: SMOKE_RADIUS,
        remainingSec: SMOKE_DURATION_SEC,
        maxDurationSec: SMOKE_DURATION_SEC,
      });
      return;
    }

    const owner = this.players.get(det.ownerId);

    if (det.kind === 'frag' && owner) {
      for (const victim of this.players.values()) {
        if (!victim.alive) continue;
        // Self-damage allowed, friendly fire off
        if (victim.id !== owner.id && victim.team === owner.team) continue;
        const dmg = computeFragSplashDamage(
          det.x,
          det.y,
          det.z,
          victim.state.x,
          victim.state.y,
          victim.state.z,
          this.world,
        );
        if (dmg > 0) {
          const kbDx = victim.state.x - det.x;
          const kbDz = victim.state.z - det.z;
          victim.state = applyMeleeKnockback(victim.state, kbDx, kbDz, Math.min(8.5, 3.0 + dmg * 0.05), 2.8);
          this.applyAuthoritativeDamage(
            owner,
            victim.id,
            'body',
            dmg,
            victim.state.x,
            victim.state.y + 1.0,
            victim.state.z,
            'frag',
          );
        }
      }
      return;
    }

    if (det.kind === 'flash') {
      for (const p of this.players.values()) {
        if (!p.alive) continue;
        const eye = getCameraPose(p.state, this.tunables, p.state.yaw, p.state.pitch);
        const cosP = Math.cos(p.state.pitch);
        const lookX = -Math.sin(p.state.yaw) * cosP;
        const lookY = Math.sin(p.state.pitch);
        const lookZ = -Math.cos(p.state.yaw) * cosP;
        const blindSec = computeFlashBlindSec(
          det.x,
          det.y,
          det.z,
          eye.x,
          eye.y,
          eye.z,
          lookX,
          lookY,
          lookZ,
          this.world,
        );
        if (blindSec > 0.15) {
          this.emitReliableToAll({
            type: 'flash_blind',
            victimId: p.id,
            durationSec: blindSec,
          });
        }
      }
    }
  }

  private resolveAuthoritativeShot(
    shooter: HostPlayer,
    input: PlayerInput,
    shot: ShotEvent,
    interpTick: number,
  ): void {
    const baseYaw = dequantizeYaw(input.yawQ);
    const basePitch = dequantizePitch(input.pitchQ);
    const eye = getCameraPose(shooter.state, this.tunables, baseYaw, basePitch);

    // Rewind enemy hitboxes up to 200 ms for lag compensation
    const targetTick = shooter.isHost
      ? this.serverTick
      : clamp(interpTick, Math.max(1, this.serverTick - MAX_LAG_COMP_TICKS), this.serverTick);
    const enemyProxies = this.buildRewoundEnemyProxies(shooter, targetTick);

    // Aggregate hits per victim across multi-pellet blasts (e.g. Remington 870)
    const pelletHits = new Map<
      number,
      { damage: number; bestZone: HitZone; hx: number; hy: number; hz: number }
    >();

    const pellets = shot.pellets.length > 0
      ? shot.pellets
      : [{ rayPitchOffsetRad: shot.rayPitchOffsetRad, rayYawOffsetRad: shot.rayYawOffsetRad }];

    for (let i = 0; i < pellets.length; i++) {
      const pOff = pellets[i]!;
      const shotYaw = baseYaw + pOff.rayYawOffsetRad;
      const shotPitch = basePitch + pOff.rayPitchOffsetRad;
      const cosP = Math.cos(shotPitch);
      const dirX = -Math.sin(shotYaw) * cosP;
      const dirY = Math.sin(shotPitch);
      const dirZ = -Math.cos(shotYaw) * cosP;

      const res = resolveHitscanShot(
        eye.x,
        eye.y,
        eye.z,
        dirX,
        dirY,
        dirZ,
        shot.weaponId,
        this.world,
        enemyProxies,
      );

      // Broadcast primary shot ray (and up to 4 world pellet impacts for shotgun spread visual fidelity)
      if (i === 0 || (i < 4 && res.hitKind === 'world')) {
        this.emitReliableToAll({
          type: 'shot',
          shooterId: shooter.id,
          weapon: shot.weaponId,
          ox: eye.x,
          oy: eye.y,
          oz: eye.z,
          hx: res.x,
          hy: res.y,
          hz: res.z,
          nx: res.nx,
          ny: res.ny,
          nz: res.nz,
          hitWorld: res.hitKind === 'world',
          surface: res.surface,
          isTracer: i === 0 ? shot.isTracer : false,
        });
      }

      if (res.hitKind === 'dummy' && res.dummyId !== null && res.hitZone) {
        const existing = pelletHits.get(res.dummyId);
        if (existing) {
          existing.damage += res.damage;
          if (res.hitZone === 'head') existing.bestZone = 'head';
          else if (res.hitZone === 'body' && existing.bestZone === 'legs') existing.bestZone = 'body';
        } else {
          pelletHits.set(res.dummyId, {
            damage: res.damage,
            bestZone: res.hitZone,
            hx: res.x,
            hy: res.y,
            hz: res.z,
          });
        }
      }
    }

    for (const [victimId, agg] of pelletHits) {
      this.applyAuthoritativeDamage(
        shooter,
        victimId,
        agg.bestZone,
        agg.damage,
        agg.hx,
        agg.hy,
        agg.hz,
        shot.weaponId,
      );
    }
  }

  private handleAuthoritativeMeleeStart(
    attacker: HostPlayer,
    input: PlayerInput,
    started: MeleeStartEvent,
    interpTick: number,
  ): void {
    const baseYaw = dequantizeYaw(input.yawQ);
    const basePitch = dequantizePitch(input.pitchQ);
    const eye = getCameraPose(attacker.state, this.tunables, baseYaw, basePitch);
    const cosP = Math.cos(basePitch);
    const dirX = -Math.sin(baseYaw) * cosP;
    const dirY = Math.sin(basePitch);
    const dirZ = -Math.cos(baseYaw) * cosP;

    const targetTick = attacker.isHost
      ? this.serverTick
      : clamp(interpTick, Math.max(1, this.serverTick - MAX_LAG_COMP_TICKS), this.serverTick);
    const enemyProxies = this.buildRewoundEnemyProxies(attacker, targetTick);
    const lunge = findMeleeLungeTarget(
      eye.x,
      eye.y,
      eye.z,
      dirX,
      dirY,
      dirZ,
      started.lungeMaxRangeM,
      this.world,
      enemyProxies,
    );
    if (lunge) {
      attacker.state = applyMeleeLunge(attacker.state, lunge.dirX, lunge.dirZ, started.lungeSpeed);
    }

    // Broadcast swing start so remote peers hear the blade whoosh immediately
    this.emitReliableToAll({
      type: 'melee',
      attackerId: attacker.id,
      kind: started.kind,
      weapon: started.weaponId,
      chargeFrac: started.chargeFrac,
      hitWorld: false,
      hx: eye.x,
      hy: eye.y,
      hz: eye.z,
      nx: 0,
      ny: 1,
      nz: 0,
      surface: 'concrete',
    });
  }

  private resolveAuthoritativeMelee(
    attacker: HostPlayer,
    input: PlayerInput,
    melee: MeleeEvent,
    interpTick: number,
  ): void {
    const baseYaw = dequantizeYaw(input.yawQ);
    const basePitch = dequantizePitch(input.pitchQ);
    const eye = getCameraPose(attacker.state, this.tunables, baseYaw, basePitch);
    const cosP = Math.cos(basePitch);
    const dirX = -Math.sin(baseYaw) * cosP;
    const dirY = Math.sin(basePitch);
    const dirZ = -Math.cos(baseYaw) * cosP;

    const targetTick = attacker.isHost
      ? this.serverTick
      : clamp(interpTick, Math.max(1, this.serverTick - MAX_LAG_COMP_TICKS), this.serverTick);
    const enemyProxies = this.buildRewoundEnemyProxies(attacker, targetTick);

    const res = resolveMeleeAttack(
      eye.x,
      eye.y,
      eye.z,
      dirX,
      dirY,
      dirZ,
      melee,
      this.world,
      enemyProxies,
    );

    if (res.hitKind === 'dummy' && res.dummyId !== null && res.hitZone) {
      // Lock swing so it cannot double-hit on subsequent ticks of the active hit window
      markMeleeHitResolved(attacker.weapon);
      const victim = this.players.get(res.dummyId);
      if (victim && victim.alive) {
        victim.state = applyMeleeKnockback(victim.state, dirX, dirZ, melee.knockbackSpeed, 1.9);
      }
      this.applyAuthoritativeDamage(
        attacker,
        res.dummyId,
        res.hitZone,
        res.damage,
        res.x,
        res.y,
        res.z,
        melee.weaponId,
        melee.kind,
        Boolean(res.backstab),
      );
      return;
    }

    if (res.hitKind === 'world' && melee.isFirstActiveTick) {
      this.emitReliableToAll({
        type: 'melee',
        attackerId: attacker.id,
        kind: melee.kind,
        weapon: melee.weaponId,
        chargeFrac: melee.chargeFrac,
        hitWorld: true,
        hx: res.x,
        hy: res.y,
        hz: res.z,
        nx: res.nx,
        ny: res.ny,
        nz: res.nz,
        surface: res.surface,
      });
    }
  }

  private applyAuthoritativeDamage(
    attacker: HostPlayer,
    victimId: number,
    zone: HitZone,
    damage: number,
    hx: number,
    hy: number,
    hz: number,
    weapon: WeaponId,
    meleeKind?: Exclude<MeleeKind, 'none'>,
    backstab = false,
  ): void {
    const victim = this.players.get(victimId);
    if (!victim || !victim.alive) return;

    victim.hp = Math.max(0, victim.hp - damage);
    const killed = victim.hp <= 0;

    if (killed) {
      victim.alive = false;
      victim.respawnTimerSec = RESPAWN_DELAY_SEC;
      victim.deaths++;
      attacker.kills++;
    }

    const isHeadshot = !meleeKind && zone === 'head';

    this.emitReliableToAll({
      type: 'hit',
      attackerId: attacker.id,
      attackerName: attacker.name,
      attackerTeam: attacker.team,
      victimId: victim.id,
      zone: meleeKind ? 'body' : zone,
      damage,
      killed,
      victimHp: victim.hp,
      ax: attacker.state.x,
      ay: attacker.state.y + 1.5,
      az: attacker.state.z,
      hx,
      hy,
      hz,
      weapon,
      meleeKind,
      backstab: backstab || undefined,
    });

    if (killed) {
      const event: KillFeedEvent = {
        attackerId: attacker.id,
        attackerName: attacker.name,
        attackerTeam: attacker.team,
        victimId: victim.id,
        victimName: victim.name,
        victimTeam: victim.team,
        weapon,
        meleeKind,
        headshot: isHeadshot,
        backstab: backstab || undefined,
        timestampMs: Date.now(),
      };
      this.emitReliableToAll({ type: 'kill', event });
      this.broadcastRoster();
    }
  }

  /**
   * Builds BeanDummy-compatible hitbox proxies for all living enemies at `targetTick` (lag-compensated).
   */
  private buildRewoundEnemyProxies(shooter: HostPlayer, targetTick: number): BeanDummy[] {
    const tickFrame = this.history.get(targetTick);
    const proxies: BeanDummy[] = [];

    for (const p of this.players.values()) {
      if (p.id === shooter.id || !p.alive) continue;
      // Friendly fire off by default (team-based match)
      if (p.team === shooter.team) continue;

      const hist = tickFrame?.get(p.id);
      const px = hist ? hist.x : p.state.x;
      const py = hist ? hist.y : p.state.y;
      const pz = hist ? hist.z : p.state.z;
      const yaw = hist ? hist.yaw : p.state.yaw;
      const lean = hist ? hist.lean : p.state.leanEffective;
      const crouch = hist ? hist.crouch : p.state.crouchFraction;

      // Apply lean sideways offset so leaning peeks expose a realistic shifted upper body/head
      const leanOffset = lean * this.tunables.leanDistance * 0.65;
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);

      proxies.push({
        id: p.id,
        label: p.name,
        baseX: px,
        baseY: py,
        baseZ: pz,
        x: px + rightX * leanOffset,
        y: py - crouch * 0.45,
        z: pz + rightZ * leanOffset,
        yaw,
        hp: p.hp,
        maxHp: 100,
        alive: true,
        respawnTimerSec: 0,
        strafeAmp: 0,
        strafeSpeed: 0,
        strafePhase: 0,
        hitFlashSec: 0,
        flinchAngle: 0,
        color: p.team === 'blue' ? 0x3b82f6 : 0xef4444,
      });
    }

    return proxies;
  }

  private recordHistory(tick: number): void {
    const frame = new Map<number, HistoricalPose>();
    for (const p of this.players.values()) {
      frame.set(p.id, {
        x: p.state.x,
        y: p.state.y,
        z: p.state.z,
        yaw: p.state.yaw,
        lean: p.state.leanEffective,
        crouch: p.state.crouchFraction,
        alive: p.alive,
      });
    }
    this.history.set(tick, frame);

    const expireTick = tick - HISTORY_TICKS - 4;
    if (expireTick > 0) {
      this.history.delete(expireTick);
    }
  }

  private buildSnapshots(): NetPlayerSnapshot[] {
    const out: NetPlayerSnapshot[] = [];
    for (const p of this.players.values()) {
      let flags = 0;
      if (p.state.grounded) flags |= NetPlayerFlags.GROUNDED;
      if (p.weapon.adsFraction > 0.35) flags |= NetPlayerFlags.ADS;
      if (p.weapon.reloadTimerSec > 0) flags |= NetPlayerFlags.RELOADING;
      if (p.weapon.meleeTimerSec > 0) flags |= NetPlayerFlags.MELEE;

      out.push({
        id: p.id,
        team: p.team,
        alive: p.alive,
        hp: p.hp,
        weapon: p.weapon.active,
        flags,
        x: p.state.x,
        y: p.state.y,
        z: p.state.z,
        vx: p.state.vx,
        vy: p.state.vy,
        vz: p.state.vz,
        yawQ: quantizeYaw(p.state.yaw),
        pitchQ: quantizePitch(p.state.pitch),
        lean: p.state.leanEffective,
        crouch: p.state.crouchFraction,
      });
    }
    return out;
  }

  private spawnPlayerRecord(
    id: number,
    name: string,
    team: TeamId,
    isHost: boolean,
    loadout: PlayerLoadout = DEFAULT_LOADOUT,
  ): HostPlayer {
    const sp = this.pickBestSpawn(team, id);
    const state = createInitialPlayerState(this.world);
    state.x = sp.x;
    state.y = sp.y;
    state.z = sp.z;
    state.yaw = sp.yaw;

    const cleanLoadout = { ...loadout };
    const weapon = createInitialWeaponState(cleanLoadout.primary, cleanLoadout);

    const player: HostPlayer = {
      id,
      name,
      team,
      isHost,
      loadout: cleanLoadout,
      state,
      weapon,
      hp: 100,
      alive: true,
      respawnTimerSec: 0,
      kills: 0,
      deaths: 0,
      pingMs: 0,
      lastProcessedInputTick: 0,
      pendingInputs: [],
      lastWeaponSlot: weaponIdToCode(weapon.active),
      packetWindowSec: 0,
      packetCountInWindow: 0,
      rng: new SeededRng(0x5eed0000 ^ (id * 7919)),
    };
    this.players.set(id, player);
    return player;
  }

  private respawnPlayer(p: HostPlayer): void {
    const sp = this.pickBestSpawn(p.team, p.id);
    const fresh = createInitialPlayerState(this.world);
    fresh.x = sp.x;
    fresh.y = sp.y;
    fresh.z = sp.z;
    fresh.yaw = sp.yaw;
    p.state = fresh;
    p.weapon = createInitialWeaponState(p.loadout.primary, p.loadout);
    p.hp = 100;
    p.alive = true;
    p.respawnTimerSec = 0;
    p.lastWeaponSlot = weaponIdToCode(p.weapon.active);

    this.emitReliableToAll({
      type: 'respawn',
      playerId: p.id,
      x: sp.x,
      y: sp.y,
      z: sp.z,
      yaw: sp.yaw,
    });
  }

  private resolvePlayerSeparation(): void {
    const list = Array.from(this.players.values());
    const minDist = this.tunables.capsuleRadius * 2 + 0.04; // 0.74 m min center-to-center

    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (!a.alive) continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j]!;
        if (!b.alive) continue;
        if (Math.abs(a.state.y - b.state.y) > 1.65) continue;

        let dx = b.state.x - a.state.x;
        let dz = b.state.z - a.state.z;
        let dist = Math.hypot(dx, dz);
        if (dist >= minDist) continue;

        if (dist < 1e-4) {
          dx = 1;
          dz = 0;
          dist = 1;
        }
        const overlap = (minDist - dist) * 0.5;
        const nx = dx / dist;
        const nz = dz / dist;
        a.state.x -= nx * overlap;
        a.state.z -= nz * overlap;
        b.state.x += nx * overlap;
        b.state.z += nz * overlap;
      }
    }
  }

  private pickBestSpawn(team: TeamId, excludePlayerId: number): SpawnPoint {
    const pool = team === 'blue' ? this.world.blueSpawns : this.world.redSpawns;
    const candidates = pool.length > 0 ? pool : [this.world.spawn];

    let best = candidates[0]!;
    let bestScore = -1e12;

    for (const sp of candidates) {
      let minAnyDistSq = 1e9;
      let minEnemyDistSq = 1e9;
      for (const other of this.players.values()) {
        if (other.id === excludePlayerId || !other.alive) continue;
        const dx = sp.x - other.state.x;
        const dz = sp.z - other.state.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < minAnyDistSq) minAnyDistSq = dSq;
        if (other.team !== team && dSq < minEnemyDistSq) minEnemyDistSq = dSq;
      }

      // Strongly forbid spawning within 2.5 m of any occupied player (teammate OR enemy)
      const occupiedPenalty = minAnyDistSq < 6.25 ? -100000 : 0;

      // Bonus if no enemy has clear LOS to this spawn
      let exposed = false;
      for (const other of this.players.values()) {
        if (other.id === excludePlayerId || !other.alive || other.team === team) continue;
        const dx = sp.x - other.state.x;
        const dz = sp.z - other.state.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.5) {
          const hit = raycastWorld(
            other.state.x,
            other.state.y + 1.5,
            other.state.z,
            dx / dist,
            0,
            dz / dist,
            dist,
            this.world,
          );
          if (!hit.hit) {
            exposed = true;
            break;
          }
        }
      }

      const score =
        occupiedPenalty +
        (exposed ? 0 : 10000) +
        Math.min(minEnemyDistSq, 4000) +
        Math.min(minAnyDistSq, 400);
      if (score > bestScore) {
        bestScore = score;
        best = sp;
      }
    }

    return best;
  }

  private pickBalancedTeam(): TeamId {
    let red = 0;
    let blue = 0;
    for (const p of this.players.values()) {
      if (p.team === 'red') red++;
      else blue++;
    }
    return blue < red ? 'blue' : 'red';
  }

  private dedupeName(raw: string, ignoreId?: number): string {
    const base = raw.replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 14) || 'Player';
    const exists = (candidate: string): boolean => {
      for (const p of this.players.values()) {
        if (p.id !== ignoreId && p.name.toLowerCase() === candidate.toLowerCase()) return true;
      }
      return false;
    };
    if (!exists(base)) return base;
    for (let n = 2; n <= 99; n++) {
      const candidate = `${base}#${n}`;
      if (!exists(candidate)) return candidate;
    }
    return `${base}#${Date.now() % 100}`;
  }

  private emitReliableToAll(msg: ReliableMessage): void {
    this.hooks.broadcastReliable(msg);
    this.hooks.onLocalEvent(msg);
  }

  private broadcastRoster(): void {
    this.emitReliableToAll({ type: 'roster', roster: this.getRoster() });
  }
}
