import {
  DEFAULT_LOADOUT,
  DEFAULT_MAP_CONFIG,
  MapConfig,
  MovementTunables,
  PickupRuntimeState,
  PlayerInput,
  PlayerLoadout,
  PlayerState,
  WeaponCommand,
  WeaponId,
  World,
  clamp,
  dequantizePitch,
  dequantizeYaw,
  sanitizeMapConfig,
  stepPlayer,
} from '../../sim';
import { HostServer } from '../../host/HostServer';
import {
  MatchPhase,
  MatchRules,
  MatchStateSnapshot,
  createInitialMatchState,
  getDefaultMatchRules,
} from '../../host/modes';
import { SignalingClient } from '../../net/SignalingClient';
import { WebRtcPeer } from '../../net/WebRtcPeer';
import {
  InputSamplePacket,
  PacketType,
  decodePacket,
  encodeInputPacket,
  encodePingPacket,
} from '../../net/codec';
import {
  KillFeedEvent,
  NET_PROTOCOL_VERSION,
  NetMapId,
  NetPlayerFlags,
  NetPlayerSnapshot,
  ReliableMessage,
  RosterEntry,
  TeamId,
  weaponIdToCode,
} from '../../net/protocol';

export type NetMode = 'solo' | 'host' | 'client';

export interface InterpolatedRemotePlayer {
  id: number;
  name: string;
  team: TeamId;
  alive: boolean;
  hp: number;
  weapon: WeaponId;
  meleeActive: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  lean: number;
  crouch: number;
  hitFlashSec: number;
}

export interface NetClientCallbacks {
  onStatusChange: (status: NetStatusSnapshot) => void;
  onMapChange: (mapId: NetMapId, mapConfig?: MapConfig) => void;
  onMatchStateChange?: (state: MatchStateSnapshot) => void;
  onReliableEvent: (msg: ReliableMessage) => void;
  onLocalRespawn: (x: number, y: number, z: number, yaw: number) => void;
}

export interface NetStatusSnapshot {
  mode: NetMode;
  roomCode: string | null;
  playerId: number;
  team: TeamId;
  pingMs: number;
  statusText: string;
  roster: RosterEntry[];
  connecting: boolean;
  matchState: MatchStateSnapshot;
}

interface BufferedSnapshot {
  receivedMs: number;
  serverTick: number;
  players: Map<number, NetPlayerSnapshot>;
}

interface PendingLocalInput {
  sample: InputSamplePacket;
  moveScale: number;
}

const INTERP_DELAY_MS = 65; // ~2 snapshots at 32 Hz
const MAX_EXTRAPOLATE_MS = 150;

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

/**
 * Unified multiplayer session manager for BSGO:
 * - `solo`: zero network overhead
 * - `host`: runs authoritative HostServer, polls /api/signal for joiners, manages star WebRTC peers
 * - `client`: joins room via /api/join + /api/signal, sends 64 Hz redundant binary inputs,
 *   runs client-side prediction + smooth reconciliation, and interpolates remote beans at 65 ms delay
 */
export class NetClient {
  private readonly signaling = new SignalingClient();
  private readonly callbacks: NetClientCallbacks;
  private readonly tunables: MovementTunables;

  private mode: NetMode = 'solo';
  private connecting = false;
  private roomCode: string | null = null;
  private hostSecret: string | null = null;
  private localPlayerId = 1;
  private localTeam: TeamId = 'red';
  private localHp = 100;
  private localAlive = true;
  private pingMs = 0;
  private statusText = '';
  private roster: RosterEntry[] = [];
  private killFeed: KillFeedEvent[] = [];
  private matchState: MatchStateSnapshot = createInitialMatchState(
    getDefaultMatchRules('tdm'),
    DEFAULT_MAP_CONFIG,
    'playing',
  );

  // Host state
  private hostServer: HostServer | null = null;
  private readonly hostPeers = new Map<number, WebRtcPeer>();
  private readonly pendingOfferIds = new Set<string>();
  private pollTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private iceServers: RTCIceServer[] = [];

  // Client state
  private clientPeer: WebRtcPeer | null = null;
  private pingTimer: number | null = null;
  private welcomeReceived = false;
  private netInputTick = 0;
  private lastAckSnapTick = 0;
  private lastServerTick = 0;
  private readonly recentInputs: InputSamplePacket[] = [];
  private readonly pendingInputs: PendingLocalInput[] = [];
  private readonly snapshotBuffer: BufferedSnapshot[] = [];
  private readonly hitFlashes = new Map<number, number>();
  private latestHostSnapshots: NetPlayerSnapshot[] = [];

  // Smooth reconciliation offset (blends small < 0.35m prediction errors over ~100 ms)
  private reconOffsetX = 0;
  private reconOffsetY = 0;
  private reconOffsetZ = 0;

  // Pending authoritative correction to apply on next reconcile
  private pendingCorrection: { tick: number; snap: NetPlayerSnapshot } | null = null;

  constructor(tunables: MovementTunables, callbacks: NetClientCallbacks) {
    this.tunables = tunables;
    this.callbacks = callbacks;
  }

  getMode(): NetMode {
    return this.mode;
  }

  getLocalPlayerId(): number {
    return this.localPlayerId;
  }

  getLocalTeam(): TeamId {
    return this.localTeam;
  }

  getLocalHp(): number {
    return this.localHp;
  }

  isLocalAlive(): boolean {
    return this.localAlive;
  }

  getPingMs(): number {
    return this.pingMs;
  }

  getRoomCode(): string | null {
    return this.roomCode;
  }

  getPeerCount(): number {
    if (this.mode === 'host') return this.hostPeers.size;
    if (this.mode === 'client') return Math.max(0, this.roster.length - 1);
    return 0;
  }

  getRoster(): RosterEntry[] {
    return this.roster;
  }

  getKillFeed(): KillFeedEvent[] {
    return this.killFeed;
  }

  getReconcileOffset(): { x: number; y: number; z: number } {
    return { x: this.reconOffsetX, y: this.reconOffsetY, z: this.reconOffsetZ };
  }

  getMatchState(): MatchStateSnapshot {
    return this.matchState;
  }

  getHostPickups(): readonly PickupRuntimeState[] {
    return this.hostServer ? this.hostServer.getPickups() : [];
  }

  getStatus(): NetStatusSnapshot {
    return {
      mode: this.mode,
      roomCode: this.roomCode,
      playerId: this.localPlayerId,
      team: this.localTeam,
      pingMs: this.pingMs,
      statusText: this.statusText,
      roster: this.roster,
      connecting: this.connecting,
      matchState: this.matchState,
    };
  }

  /**
   * Starts hosting a new multiplayer room (creates code via /api/room, starts HostServer & offer polling).
   */
  async startHosting(
    world: World,
    mapId: NetMapId,
    playerName: string,
    team: TeamId,
    loadout: PlayerLoadout = DEFAULT_LOADOUT,
    mapConfig?: MapConfig,
    rules?: Partial<MatchRules>,
    initialPhase: MatchPhase = 'lobby',
  ): Promise<string> {
    await this.leaveSession();
    this.connecting = true;
    this.statusText = 'Creating room…';
    this.emitStatus();

    try {
      this.iceServers = await this.signaling.getIceServers();
      const created = await this.signaling.createRoom(playerName, mapId, 10);

      this.mode = 'host';
      this.roomCode = created.code;
      this.hostSecret = created.hostSecret;
      this.localPlayerId = 1;
      this.localTeam = team;
      this.localHp = 100;
      this.localAlive = true;
      this.pingMs = 0;

      const resolvedMapCfg = sanitizeMapConfig(mapConfig ?? world.mapConfig ?? { ...DEFAULT_MAP_CONFIG, preset: mapId });

      this.hostServer = new HostServer(
        world,
        mapId,
        created.code,
        playerName,
        team,
        this.tunables,
        {
          sendBinaryTo: (pid, buf) => {
            this.hostPeers.get(pid)?.sendBinary(buf);
          },
          sendReliableTo: (pid, msg) => {
            this.hostPeers.get(pid)?.sendReliable(msg);
          },
          broadcastReliable: (msg) => {
            for (const peer of this.hostPeers.values()) {
              peer.sendReliable(msg);
            }
          },
          onLocalEvent: (msg) => this.handleIncomingReliable(msg),
        },
        loadout,
        {
          mapConfig: resolvedMapCfg,
          rules,
          initialPhase,
        },
      );

      this.roster = this.hostServer.getRoster();
      this.matchState = this.hostServer.getMatchState();
      this.connecting = false;
      this.statusText = '';
      this.callbacks.onMatchStateChange?.(this.matchState);
      this.emitStatus();

      // Poll for joining peers every 1.5 s
      this.pollTimer = window.setInterval(() => {
        void this.pollIncomingOffers();
      }, 1500);

      // Keep room alive in Redis every 55 s
      this.heartbeatTimer = window.setInterval(() => {
        if (this.roomCode && this.hostSecret) {
          void this.signaling.refreshRoom(this.roomCode, this.hostSecret).catch(() => {});
        }
      }, 55000);

      // Best-effort cleanup on tab close
      window.addEventListener('beforeunload', this.handleBeforeUnload);

      // Snap local player to host's assigned spawn
      const hp = this.hostServer.getHostPlayer();
      if (hp) {
        this.callbacks.onLocalRespawn(hp.state.x, hp.state.y, hp.state.z, hp.state.yaw);
      }

      return created.code;
    } catch (err) {
      this.connecting = false;
      this.statusText = 'Couldn\'t create a room. Try again.';
      this.emitStatus();
      throw err;
    }
  }

  /**
   * Joins an existing room by 6-char code via /api/join -> WebRTC Offer -> /api/signal -> Answer.
   */
  async joinRoom(
    rawCode: string,
    playerName: string,
    loadout: PlayerLoadout = DEFAULT_LOADOUT,
  ): Promise<void> {
    const code = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (code.length !== 6) {
      this.statusText = 'Enter a 6-character code.';
      this.emitStatus();
      throw new Error('Room code must be 6 characters.');
    }

    await this.leaveSession();
    this.localPlayerId = 0;
    this.welcomeReceived = false;
    this.netInputTick = 0;
    this.connecting = true;
    this.statusText = 'Joining…';
    this.emitStatus();

    try {
      this.iceServers = await this.signaling.getIceServers();
      const joined = await this.signaling.joinRoom(code, playerName);

      this.statusText = `Connecting to ${joined.hostName}…`;
      this.emitStatus();

      let connectedResolve: (() => void) | null = null;
      let connectedReject: ((err: Error) => void) | null = null;
      const connectedPromise = new Promise<void>((resolve, reject) => {
        connectedResolve = resolve;
        connectedReject = reject;
      });

      const peer = new WebRtcPeer(this.iceServers, {
        onOpen: () => {
          peer.sendReliable({
            type: 'hello',
            protocol: NET_PROTOCOL_VERSION,
            name: playerName,
            loadout,
          });
          connectedResolve?.();
        },
        onClose: () => {
          if (this.connecting) {
            connectedReject?.(new Error('WebRTC connection closed during handshake.'));
          } else if (this.mode === 'client') {
            this.statusText = 'Disconnected from host.';
            void this.leaveSession(false);
          }
        },
        onBinary: (buf) => this.handleClientBinary(buf),
        onReliable: (msg) => this.handleIncomingReliable(msg),
      });

      this.clientPeer = peer;
      const offerSdp = await peer.createOffer();
      await this.signaling.postOffer(joined.joinTicket, offerSdp);

      // Poll for host answer up to 20 seconds
      let answerSdp: string | null = null;
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline && this.clientPeer === peer) {
        answerSdp = await this.signaling.pollAnswer(joined.code, joined.joinTicket);
        if (answerSdp) break;
        await new Promise((r) => window.setTimeout(r, 450));
      }

      if (!answerSdp) {
        throw new Error('Timed out waiting for host to answer.');
      }

      await peer.applyAnswer(answerSdp);

      // Wait for both DataChannels to open (up to 12 s)
      await Promise.race([
        connectedPromise,
        new Promise<never>((_, reject) =>
          window.setTimeout(() => reject(new Error('WebRTC ICE connection timed out.')), 12000),
        ),
      ]);

      this.mode = 'client';
      this.roomCode = joined.code;
      this.connecting = false;
      this.statusText = '';
      this.callbacks.onMapChange(joined.mapId);
      this.emitStatus();

      // Send periodic binary PING every 1.0 s for live RTT display
      this.pingTimer = window.setInterval(() => {
        this.clientPeer?.sendBinary(encodePingPacket(PacketType.PING, performance.now()));
      }, 1000);
      this.clientPeer.sendBinary(encodePingPacket(PacketType.PING, performance.now()));
    } catch (err) {
      this.connecting = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.statusText = `Couldn't join: ${msg}`;
      this.cleanupTransportOnly();
      this.emitStatus();
      throw err;
    }
  }

  async leaveSession(resetStatus = true): Promise<void> {
    window.removeEventListener('beforeunload', this.handleBeforeUnload);

    if (this.mode === 'host' && this.roomCode && this.hostSecret) {
      for (const peer of this.hostPeers.values()) {
        peer.sendReliable({ type: 'host_closing', reason: 'Host closed the room.' });
      }
      await this.signaling.closeRoom(this.roomCode, this.hostSecret);
    }

    this.cleanupTransportOnly();
    this.mode = 'solo';
    this.connecting = false;
    this.roomCode = null;
    this.hostSecret = null;
    this.localPlayerId = 1;
    this.localHp = 100;
    this.localAlive = true;
    this.pingMs = 0;
    this.roster = [];
    this.killFeed = [];
    this.matchState = createInitialMatchState(getDefaultMatchRules('tdm'), DEFAULT_MAP_CONFIG, 'playing');
    if (resetStatus) this.statusText = '';
    this.callbacks.onMatchStateChange?.(this.matchState);
    this.emitStatus();
  }

  onHostMapChanged(world: World, mapId: NetMapId, mapConfig?: MapConfig): void {
    if (this.mode !== 'host' || !this.hostServer) return;
    this.hostServer.setWorld(world, mapId, mapConfig);
    this.matchState = this.hostServer.getMatchState();
    this.callbacks.onMatchStateChange?.(this.matchState);
    if (this.roomCode && this.hostSecret) {
      void this.signaling.refreshRoom(this.roomCode, this.hostSecret, mapId).catch(() => {});
    }
  }

  configureHostMatch(rulesPatch: Partial<MatchRules>, mapConfig?: Partial<MapConfig>): void {
    if (this.mode !== 'host' || !this.hostServer) return;
    this.hostServer.configureMatch(rulesPatch, mapConfig);
    this.matchState = this.hostServer.getMatchState();
    this.callbacks.onMatchStateChange?.(this.matchState);
    this.emitStatus();
  }

  startHostMatch(): void {
    if (this.mode !== 'host' || !this.hostServer) return;
    this.hostServer.startMatch(false);
    this.matchState = this.hostServer.getMatchState();
    this.callbacks.onMatchStateChange?.(this.matchState);
    this.emitStatus();
  }

  returnHostToLobby(): void {
    if (this.mode !== 'host' || !this.hostServer) return;
    this.hostServer.returnToLobby();
    this.matchState = this.hostServer.getMatchState();
    this.callbacks.onMatchStateChange?.(this.matchState);
    this.emitStatus();
  }

  requestSwapTeam(): void {
    if (this.mode === 'host' && this.hostServer) {
      this.hostServer.swapPlayerTeam(1);
      const hp = this.hostServer.getHostPlayer();
      if (hp) {
        this.localTeam = hp.team;
        this.emitStatus();
      }
    } else if (this.mode === 'client' && this.clientPeer) {
      this.clientPeer.sendReliable({ type: 'swap_team' });
    }
  }

  setLocalLoadout(loadout: PlayerLoadout): void {
    if (this.mode === 'host' && this.hostServer) {
      this.hostServer.setPlayerLoadout(1, loadout);
    } else if (this.mode === 'client' && this.clientPeer) {
      this.clientPeer.sendReliable({ type: 'set_loadout', loadout });
    }
  }

  /**
   * Host mode: runs authoritative 64 Hz tick for host + all connected peers.
   */
  stepHostTick(hostInput: PlayerInput, hostWeaponCmd: WeaponCommand) {
    if (!this.hostServer) return null;
    const res = this.hostServer.stepTick(hostInput, hostWeaponCmd);
    this.latestHostSnapshots = res.snapshots;
    const hostP = this.hostServer.getHostPlayer();
    if (hostP) {
      this.localHp = hostP.hp;
      this.localAlive = hostP.alive;
      this.localTeam = hostP.team;
    }
    return res;
  }

  /**
   * Client mode: records local predicted input, transmits 3× redundant binary INPUT packet,
   * and applies host reconciliation if a newer authoritative snapshot arrived.
   */
  sendClientInputAndReconcile(
    tickInput: PlayerInput,
    activeWeapon: WeaponId,
    moveScale: number,
    currState: PlayerState,
    world: World,
  ): PlayerState {
    if (this.mode !== 'client' || !this.clientPeer || !this.welcomeReceived || this.localPlayerId <= 0) {
      return currState;
    }

    const netTick = ++this.netInputTick;
    const stampedInput: PlayerInput = { ...tickInput, tick: netTick };

    const sample: InputSamplePacket = {
      input: stampedInput,
      weaponSlot: weaponIdToCode(activeWeapon),
      interpTick: Math.max(1, this.lastServerTick - 4),
    };

    this.recentInputs.push(sample);
    if (this.recentInputs.length > 3) this.recentInputs.shift();

    this.pendingInputs.push({ sample, moveScale });
    if (this.pendingInputs.length > 128) this.pendingInputs.shift();

    // Send unreliable binary input bundle (up to last 3 redundant ticks)
    this.clientPeer.sendBinary(encodeInputPacket(this.lastAckSnapTick, this.recentInputs));

    // Reconcile if host snapshot arrived (skip initial ackTick === 0 snapshot before first input)
    if (this.pendingCorrection) {
      const { tick: ackTick, snap } = this.pendingCorrection;
      this.pendingCorrection = null;

      if (ackTick === 0) {
        return currState;
      }

      // Drop all inputs acknowledged by host
      while (this.pendingInputs.length > 0 && this.pendingInputs[0]!.sample.input.tick <= ackTick) {
        this.pendingInputs.shift();
      }

      // Rewind to host's authoritative state at ackTick and replay unacknowledged inputs
      let replay: PlayerState = {
        ...currState,
        tick: ackTick,
        x: snap.x,
        y: snap.y,
        z: snap.z,
        vx: snap.vx,
        vy: snap.vy,
        vz: snap.vz,
        yaw: dequantizeYaw(snap.yawQ),
        pitch: dequantizePitch(snap.pitchQ),
        crouchFraction: snap.crouch,
        leanEffective: snap.lean,
        grounded: (snap.flags & 1) !== 0,
      };

      for (const pending of this.pendingInputs) {
        replay = stepPlayer(replay, pending.sample.input, world, this.tunables, pending.moveScale);
      }

      const errX = currState.x - replay.x;
      const errY = currState.y - replay.y;
      const errZ = currState.z - replay.z;
      const errDist = Math.hypot(errX, errY, errZ);

      if (errDist > 0.02) {
        if (errDist < 0.45) {
          // Smoothly decay visual discrepancy over ~100 ms (zero micro-stutter)
          this.reconOffsetX += errX;
          this.reconOffsetY += errY;
          this.reconOffsetZ += errZ;
        } else {
          // Large teleport / respawn -> snap immediately
          this.reconOffsetX = 0;
          this.reconOffsetY = 0;
          this.reconOffsetZ = 0;
        }
        return replay;
      }
    }

    return currState;
  }

  /**
   * Decays visual reconciliation error & hit flashes every render frame, and returns interpolated remote players.
   */
  updateVisualsAndGetRemotePlayers(frameSec: number, nowMs: number): InterpolatedRemotePlayer[] {
    const decay = Math.exp(-frameSec * 22);
    this.reconOffsetX *= decay;
    this.reconOffsetY *= decay;
    this.reconOffsetZ *= decay;

    for (const [id, t] of this.hitFlashes) {
      const next = Math.max(0, t - frameSec);
      if (next <= 0) this.hitFlashes.delete(id);
      else this.hitFlashes.set(id, next);
    }

    const nameMap = new Map<number, string>();
    for (const r of this.roster) nameMap.set(r.id, r.name);

    // Host renders remote peers directly from its authoritative snapshots
    if (this.mode === 'host') {
      const out: InterpolatedRemotePlayer[] = [];
      for (const s of this.latestHostSnapshots) {
        if (s.id === this.localPlayerId) continue;
        out.push({
          id: s.id,
          name: nameMap.get(s.id) ?? `Player ${s.id}`,
          team: s.team,
          alive: s.alive,
          hp: s.hp,
          weapon: s.weapon,
          meleeActive: (s.flags & NetPlayerFlags.MELEE) !== 0,
          x: s.x,
          y: s.y,
          z: s.z,
          yaw: dequantizeYaw(s.yawQ),
          pitch: dequantizePitch(s.pitchQ),
          lean: s.lean,
          crouch: s.crouch,
          hitFlashSec: this.hitFlashes.get(s.id) ?? 0,
        });
      }
      return out;
    }

    // Client interpolates remote players ~65 ms in the past (with <= 150 ms extrapolation cap)
    if (this.mode === 'client' && this.snapshotBuffer.length > 0) {
      const renderMs = nowMs - INTERP_DELAY_MS;

      let prev = this.snapshotBuffer[0]!;
      let next = this.snapshotBuffer[this.snapshotBuffer.length - 1]!;

      for (let i = 0; i < this.snapshotBuffer.length - 1; i++) {
        const a = this.snapshotBuffer[i]!;
        const b = this.snapshotBuffer[i + 1]!;
        if (a.receivedMs <= renderMs && b.receivedMs >= renderMs) {
          prev = a;
          next = b;
          break;
        }
      }

      const out: InterpolatedRemotePlayer[] = [];

      if (renderMs >= next.receivedMs) {
        // Slight extrapolation up to 150 ms if packets paused, then freeze
        const extrapSec = Math.min(MAX_EXTRAPOLATE_MS, Math.max(0, renderMs - next.receivedMs)) / 1000;
        for (const s of next.players.values()) {
          if (s.id === this.localPlayerId) continue;
          out.push({
            id: s.id,
            name: nameMap.get(s.id) ?? `Player ${s.id}`,
            team: s.team,
            alive: s.alive,
            hp: s.hp,
            weapon: s.weapon,
            meleeActive: (s.flags & NetPlayerFlags.MELEE) !== 0,
            x: s.x + s.vx * extrapSec,
            y: s.y + s.vy * extrapSec,
            z: s.z + s.vz * extrapSec,
            yaw: dequantizeYaw(s.yawQ),
            pitch: dequantizePitch(s.pitchQ),
            lean: s.lean,
            crouch: s.crouch,
            hitFlashSec: this.hitFlashes.get(s.id) ?? 0,
          });
        }
      } else {
        const span = Math.max(1, next.receivedMs - prev.receivedMs);
        const alpha = clamp((renderMs - prev.receivedMs) / span, 0, 1);

        for (const b of next.players.values()) {
          if (b.id === this.localPlayerId) continue;
          const a = prev.players.get(b.id) ?? b;
          const yawA = dequantizeYaw(a.yawQ);
          const yawB = dequantizeYaw(b.yawQ);
          const pitchA = dequantizePitch(a.pitchQ);
          const pitchB = dequantizePitch(b.pitchQ);

          out.push({
            id: b.id,
            name: nameMap.get(b.id) ?? `Player ${b.id}`,
            team: b.team,
            alive: b.alive,
            hp: b.hp,
            weapon: b.weapon,
            meleeActive: (b.flags & NetPlayerFlags.MELEE) !== 0,
            x: a.x + (b.x - a.x) * alpha,
            y: a.y + (b.y - a.y) * alpha,
            z: a.z + (b.z - a.z) * alpha,
            yaw: lerpAngle(yawA, yawB, alpha),
            pitch: pitchA + (pitchB - pitchA) * alpha,
            lean: a.lean + (b.lean - a.lean) * alpha,
            crouch: a.crouch + (b.crouch - a.crouch) * alpha,
            hitFlashSec: this.hitFlashes.get(b.id) ?? 0,
          });
        }
      }

      return out;
    }

    return [];
  }

  private async pollIncomingOffers(): Promise<void> {
    if (this.mode !== 'host' || !this.roomCode || !this.hostSecret || !this.hostServer) return;
    try {
      const offers = await this.signaling.pollOffers(this.roomCode, this.hostSecret);
      for (const offer of offers) {
        if (this.pendingOfferIds.has(offer.peerId)) continue;
        this.pendingOfferIds.add(offer.peerId);
        void this.acceptJoiningPeer(offer.peerId, offer.playerName, offer.sdp);
      }
    } catch {
      // Transient polling failure; retry next tick
    }
  }

  private async acceptJoiningPeer(peerId: string, playerName: string, offerSdp: string): Promise<void> {
    if (!this.hostServer || !this.roomCode || !this.hostSecret) return;
    let assignedId: number | null = null;

    const peer = new WebRtcPeer(this.iceServers, {
      onOpen: () => {
        if (!this.hostServer) {
          peer.close();
          return;
        }
        // Register peer in hostPeers BEFORE HostServer sends the `welcome` packet!
        assignedId = this.hostServer.addRemotePlayer(playerName, (id) => {
          assignedId = id;
          this.hostPeers.set(id, peer);
        });
        if (assignedId === null) {
          peer.close();
          return;
        }
        this.emitStatus();
      },
      onClose: () => {
        if (assignedId !== null) {
          this.hostPeers.delete(assignedId);
          this.hostServer?.removeRemotePlayer(assignedId);
          this.emitStatus();
        }
      },
      onBinary: (buf) => {
        if (assignedId !== null) {
          this.hostServer?.handleRemoteBinary(assignedId, buf);
        }
      },
      onReliable: (msg) => {
        if (assignedId !== null) {
          this.hostServer?.handleRemoteReliable(assignedId, msg);
        }
      },
    });

    try {
      const answerSdp = await peer.acceptOfferAndCreateAnswer(offerSdp);
      await this.signaling.postAnswer(this.roomCode, this.hostSecret, peerId, answerSdp);
    } catch {
      peer.close();
    }
  }

  private handleClientBinary(buffer: ArrayBuffer): void {
    const decoded = decodePacket(buffer);
    if (!decoded) return;

    if (decoded.type === PacketType.PONG) {
      const rtt = Math.max(1, Math.round(performance.now() - decoded.clientTimeMs));
      this.pingMs = this.pingMs === 0 ? rtt : Math.round(this.pingMs * 0.7 + rtt * 0.3);
      return;
    }

    if (decoded.type === PacketType.SNAPSHOT) {
      // Never apply snapshots before `welcome` assigns our true playerId and team spawn!
      if (!this.welcomeReceived || this.localPlayerId <= 0) return;
      if (decoded.serverTick <= this.lastServerTick) return;
      this.lastServerTick = decoded.serverTick;
      this.lastAckSnapTick = decoded.serverTick;

      const map = new Map<number, NetPlayerSnapshot>();
      for (const p of decoded.players) {
        map.set(p.id, p);
        if (p.id === this.localPlayerId) {
          this.localHp = p.hp;
          this.localAlive = p.alive;
          this.localTeam = p.team;
          this.pendingCorrection = { tick: decoded.lastProcessedInputTick, snap: p };
        }
      }

      this.snapshotBuffer.push({
        receivedMs: performance.now(),
        serverTick: decoded.serverTick,
        players: map,
      });
      if (this.snapshotBuffer.length > 24) {
        this.snapshotBuffer.splice(0, this.snapshotBuffer.length - 24);
      }
    }
  }

  private handleIncomingReliable(msg: ReliableMessage): void {
    if (msg.type === 'welcome') {
      this.localPlayerId = msg.playerId;
      this.localTeam = msg.team;
      this.localHp = 100;
      this.localAlive = true;
      this.welcomeReceived = true;
      this.netInputTick = 0;
      this.lastServerTick = 0;
      this.lastAckSnapTick = 0;
      this.pendingInputs.length = 0;
      this.recentInputs.length = 0;
      this.snapshotBuffer.length = 0;
      this.pendingCorrection = null;
      this.reconOffsetX = 0;
      this.reconOffsetY = 0;
      this.reconOffsetZ = 0;
      this.roster = msg.roster;
      this.statusText = '';
      if (msg.matchState) {
        this.matchState = msg.matchState;
        this.callbacks.onMatchStateChange?.(msg.matchState);
      }
      this.callbacks.onMapChange(msg.mapId, msg.mapConfig);
      // Immediately place joining player in their own assigned team spawn pad!
      this.callbacks.onLocalRespawn(msg.spawnX, msg.spawnY, msg.spawnZ, msg.spawnYaw);
      this.emitStatus();
    } else if (msg.type === 'match_state') {
      this.matchState = msg.state;
      this.callbacks.onMatchStateChange?.(msg.state);
      this.emitStatus();
    } else if (msg.type === 'roster') {
      this.roster = msg.roster;
      const mine = msg.roster.find((r) => r.id === this.localPlayerId);
      if (mine) this.localTeam = mine.team;
      this.emitStatus();
    } else if (msg.type === 'hit') {
      this.hitFlashes.set(msg.victimId, 0.14);
      if (msg.victimId === this.localPlayerId) {
        this.localHp = msg.victimHp;
        if (msg.killed) this.localAlive = false;
      }
    } else if (msg.type === 'kill') {
      this.killFeed.unshift(msg.event);
      if (this.killFeed.length > 5) this.killFeed.pop();
    } else if (msg.type === 'respawn') {
      if (msg.playerId === this.localPlayerId) {
        this.localHp = 100;
        this.localAlive = true;
        this.pendingInputs.length = 0;
        this.reconOffsetX = 0;
        this.reconOffsetY = 0;
        this.reconOffsetZ = 0;
        this.callbacks.onLocalRespawn(msg.x, msg.y, msg.z, msg.yaw);
      }
    } else if (msg.type === 'map_change') {
      this.callbacks.onMapChange(msg.mapId, msg.mapConfig);
    } else if (msg.type === 'host_closing') {
      this.statusText = msg.reason;
      void this.leaveSession(false);
    }

    this.callbacks.onReliableEvent(msg);
  }

  private readonly handleBeforeUnload = (): void => {
    if (this.mode === 'host' && this.roomCode && this.hostSecret) {
      void this.signaling.closeRoom(this.roomCode, this.hostSecret);
    }
  };

  private cleanupTransportOnly(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const peer of this.hostPeers.values()) {
      peer.close();
    }
    this.hostPeers.clear();
    this.pendingOfferIds.clear();
    this.hostServer = null;

    if (this.clientPeer) {
      this.clientPeer.close();
      this.clientPeer = null;
    }

    this.welcomeReceived = false;
    this.netInputTick = 0;
    this.recentInputs.length = 0;
    this.pendingInputs.length = 0;
    this.snapshotBuffer.length = 0;
    this.latestHostSnapshots = [];
    this.pendingCorrection = null;
    this.lastServerTick = 0;
    this.lastAckSnapTick = 0;
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange(this.getStatus());
  }
}
