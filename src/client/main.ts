import * as THREE from 'three';
import './ui/styles.css';
import {
  ActiveGrenade,
  ActiveSmokeCloud,
  ArmoryPanel,
  ArmoryWeaponId,
  DEFAULT_MAP_CONFIG,
  GrenadeKind,
  HEALTH_PICKUP_AMOUNT,
  HitZone,
  MapConfig,
  PickupRuntimeState,
  SMOKE_DURATION_SEC,
  SMOKE_RADIUS,
  SeededRng,
  ShotEvent,
  TICK_DT,
  WEAPONS,
  applyAmmoPickupToWeapon,
  applyLoadoutToWeaponState,
  applyMeleeKnockback,
  applyMeleeLunge,
  applyWeaponCameraPunch,
  clamp,
  clonePlayerState,
  computeFlashBlindSec,
  computeFragSplashDamage,
  createDefaultTunables,
  createInitialPlayerState,
  createInitialWeaponState,
  createPickupRuntimeStates,
  createThrownGrenade,
  createWorldFromConfig,
  findMeleeLungeTarget,
  getActiveAdsZoom,
  getCameraPose,
  getCameraRecoilOffsetRad,
  getGrenadeFuseSec,
  getLogicalSelectedWeapon,
  getWeaponMoveSpeedScale,
  interpolatePlayerState,
  isPlayerWithinPickup,
  len2,
  markMeleeHitResolved,
  predictGrenadeTrajectory,
  raycastArmoryPanels,
  raycastWorld,
  refillGrenadeAmmo,
  refillReserveAmmo,
  resolveHitscanShot,
  resolveMeleeAttack,
  sanitizeMapConfig,
  stepGrenades,
  stepPickupTimers,
  stepPlayer,
  stepRangeDummies,
  stepSmokeClouds,
  stepWeapon,
} from '../sim';
import { MatchPhase, MatchRules, MatchStateSnapshot, getDefaultMatchRules, isTeamMode } from '../host/modes';
import { ReliableMessage } from '../net/protocol';
import { LocalAccountProvider } from './account/AccountProvider';
import { SoundEngine } from './audio/SoundEngine';
import { InputManager } from './input/InputManager';
import { NetClient } from './net/NetClient';
import { EffectsManager } from './render/EffectsManager';
import { SceneRenderer } from './render/SceneRenderer';
import { ViewmodelRenderer } from './render/ViewmodelRenderer';
import { loadSettings, saveSettings } from './settings';
import { DebugOverlay } from './ui/DebugOverlay';
import { Hud } from './ui/Hud';
import { MenuHub } from './ui/MenuHub';
import { SettingsModal } from './ui/SettingsModal';

const MAX_TICKS_PER_FRAME = 4;

function mapConfigKey(c: MapConfig): string {
  return `${c.preset}|${c.seed}|${c.gridSize}|${c.spawnLayout}|${c.timeOfDay}|${c.pickupsEnabled ? 1 : 0}`;
}

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) throw new Error('Missing #app root element');

  const settings = loadSettings();
  const account = new LocalAccountProvider(settings.playerName, settings.loadout);
  const profile = account.getProfile();
  if (profile.displayName !== settings.playerName) {
    settings.playerName = profile.displayName;
    saveSettings(settings);
  }

  const tunables = createDefaultTunables();
  const simRng = new SeededRng(0x5eed1337);

  // Check optional URL ?seed=... parameter for instant shared seeded map preview
  let currentMapConfig: MapConfig = { ...DEFAULT_MAP_CONFIG };
  try {
    const params = new URLSearchParams(window.location.search);
    const urlSeed = params.get('seed');
    if (urlSeed) {
      currentMapConfig = sanitizeMapConfig({ ...currentMapConfig, preset: 'seeded', seed: urlSeed });
    }
  } catch {
    // ignore URL errors
  }

  let currentRules: MatchRules = getDefaultMatchRules('tdm');
  let currentSpawnSide: 'red' | 'blue' = 'red';

  let { world, dummies } = createWorldFromConfig(currentMapConfig);
  let activePickups: PickupRuntimeState[] = createPickupRuntimeStates(world.pickups);
  let soloHp = 100;
  let soloAlive = true;
  let soloRespawnTimerSec = 0;

  const getActiveSpawn = () => {
    const list = currentSpawnSide === 'blue' ? world.blueSpawns : world.redSpawns;
    return list[0] ?? world.spawn;
  };

  const makeSpawnState = () => {
    const sp = getActiveSpawn();
    const base = createInitialPlayerState(world);
    base.x = sp.x;
    base.y = sp.y;
    base.z = sp.z;
    base.yaw = sp.yaw;
    return base;
  };

  const renderer = new SceneRenderer(root, world, dummies, settings);
  const viewmodel = new ViewmodelRenderer(renderer.renderer);
  viewmodel.setTimeOfDay(world.timeOfDay);
  viewmodel.setFlashlightEnabled(renderer.isFlashlightEnabled());
  const effects = new EffectsManager(renderer.scene);
  const sound = new SoundEngine();
  sound.setVolume(settings.masterVolume);

  window.addEventListener('resize', () => {
    viewmodel.resize(window.innerWidth / Math.max(window.innerHeight, 1));
  });

  let prevState = makeSpawnState();
  let currState = clonePlayerState(prevState);
  let currWeapon = createInitialWeaponState(settings.loadout.primary, settings.loadout);
  let simTick = 0;
  let accumulator = 0;
  let lastFrameMs = performance.now();
  const startTimeMs = lastFrameMs;

  // Client visual + solo-sim active thrown grenades & smoke clouds
  const activeGrenades: ActiveGrenade[] = [];
  const activeSmokeClouds: ActiveSmokeCloud[] = [];
  let nextLocalGrenadeId = 1;
  let soloGrenadeRefillTimerSec = 0;
  let lastMatchPhase: MatchPhase = 'playing';
  let lastCountdownBeep = -1;

  // Continuous Source-style stair camera smoother + landing dip + run FOV kick + death fall anim
  let smoothCameraFeetY = currState.y;
  let smoothSpeedFov = 0;
  let landDipY = 0;
  let landDipVel = 0;
  let deathAnimTime = 0;
  let deathRollSign = 1;

  const muzzleWorldScratch = new THREE.Vector3();
  const ejectWorldScratch = new THREE.Vector3();
  const hitPointScratch = new THREE.Vector3();
  const hitNormalScratch = new THREE.Vector3();
  const remoteOriginScratch = new THREE.Vector3();
  const remoteDirScratch = new THREE.Vector3();
  const camRightScratch = new THREE.Vector3();
  const camUpScratch = new THREE.Vector3();
  const camFwdScratch = new THREE.Vector3();

  const snapLocalTo = (x: number, y: number, z: number, yaw: number): void => {
    const fresh = createInitialPlayerState(world);
    fresh.x = x;
    fresh.y = y;
    fresh.z = z;
    fresh.yaw = yaw;
    prevState = fresh;
    currState = clonePlayerState(fresh);
    currWeapon = createInitialWeaponState(settings.loadout.primary, settings.loadout);
    soloHp = 100;
    soloAlive = true;
    soloRespawnTimerSec = 0;
    smoothCameraFeetY = currState.y;
    landDipY = 0;
    landDipVel = 0;
    deathAnimTime = 0;
    hud.hideDeathScreen();
    input.setOrientation(yaw, 0);
  };

  const resetToSpawn = (): void => {
    const sp = getActiveSpawn();
    snapLocalTo(sp.x, sp.y, sp.z, sp.yaw);
  };

  const applyMapConfig = (nextRaw: MapConfig, notifyHost = false): void => {
    const nextCfg = sanitizeMapConfig(nextRaw);
    if (mapConfigKey(nextCfg) === mapConfigKey(currentMapConfig)) return;
    currentMapConfig = nextCfg;
    const next = createWorldFromConfig(nextCfg);
    world = next.world;
    dummies = next.dummies;
    activePickups = createPickupRuntimeStates(world.pickups);
    activeGrenades.length = 0;
    activeSmokeClouds.length = 0;
    effects.clearDecals();
    renderer.loadWorld(world, dummies);
    viewmodel.setTimeOfDay(world.timeOfDay);
    viewmodel.setFlashlightEnabled(renderer.isFlashlightEnabled());
    hud.setFlashlightState(renderer.isFlashlightEnabled(), world.timeOfDay === 'night');
    hud.setMapSelection(nextCfg.preset);
    resetToSpawn();
    if (notifyHost && net.getMode() === 'host') {
      net.onHostMapChanged(world, nextCfg.preset, nextCfg);
    }
  };

  const handleMatchStateUpdate = (ms: MatchStateSnapshot): void => {
    const prevPhase = lastMatchPhase;
    lastMatchPhase = ms.phase;

    if (ms.phase === 'countdown') {
      const secInt = Math.max(1, Math.ceil(ms.countdownSec));
      if (secInt !== lastCountdownBeep) {
        lastCountdownBeep = secInt;
        sound.playCountdownTick(false);
      }
    } else if (prevPhase === 'countdown' && ms.phase === 'playing') {
      lastCountdownBeep = -1;
      sound.playCountdownTick(true);
    }

    if (net.getMode() !== 'solo') {
      if (ms.phase === 'lobby') {
        if (document.pointerLockElement) document.exitPointerLock();
        menuHub.setMode('lobby');
      } else if (ms.phase === 'match_end') {
        if (document.pointerLockElement) document.exitPointerLock();
        if (prevPhase !== 'match_end') {
          const myTeam = net.getLocalTeam();
          const won =
            ms.winnerTeam !== 'none'
              ? ms.winnerTeam === myTeam
              : ms.leaderName.toLowerCase() === settings.playerName.toLowerCase();
          account.recordMatchResult(won);
          menuHub.refreshProfile();
        }
        menuHub.setMode('match_end');
      } else if (prevPhase === 'lobby' || prevPhase === 'match_end') {
        // Match just started from lobby or rematch!
        menuHub.setMode('hidden');
        hud.setPaused(false);
        input.requestPointerLock();
      }
    }
  };

  const handleReliableNetEvent = (msg: ReliableMessage): void => {
    const localId = net.getLocalPlayerId();

    if (msg.type === 'shot') {
      if (msg.shooterId !== localId) {
        const dx = msg.ox - currState.x;
        const dy = msg.oy - (currState.y + 1.5);
        const dz = msg.oz - currState.z;
        const dist = Math.hypot(dx, dy, dz);
        const yaw = input.getLiveYaw();
        const rightX = Math.cos(yaw);
        const rightZ = -Math.sin(yaw);
        const horizDist = Math.max(0.5, Math.hypot(dx, dz));
        const pan = clamp((dx * rightX + dz * rightZ) / horizDist, -1, 1);
        sound.playRemoteGunshot(msg.weapon, dist, pan);

        hitPointScratch.set(msg.hx, msg.hy, msg.hz);
        hitNormalScratch.set(msg.nx, msg.ny, msg.nz);
        remoteOriginScratch.set(msg.ox, msg.oy - 0.14, msg.oz);
        remoteDirScratch.subVectors(hitPointScratch, remoteOriginScratch);
        if (remoteDirScratch.lengthSq() > 0.01) {
          remoteDirScratch.normalize();
          remoteOriginScratch.addScaledVector(remoteDirScratch, 0.45);
        }

        effects.spawnRemoteMuzzleFlash(remoteOriginScratch, hitPointScratch);
        effects.spawnTracer(remoteOriginScratch, hitPointScratch, true);

        if (msg.hitWorld) {
          effects.spawnImpact(hitPointScratch, hitNormalScratch, msg.surface, false);
          effects.spawnBulletDecal(hitPointScratch, hitNormalScratch);
        }
      }
    } else if (msg.type === 'melee') {
      if (msg.attackerId !== localId) {
        const isHeavy = msg.kind === 'stab';
        if (msg.hitWorld) {
          hitPointScratch.set(msg.hx, msg.hy, msg.hz);
          hitNormalScratch.set(msg.nx, msg.ny, msg.nz);
          effects.spawnImpact(hitPointScratch, hitNormalScratch, msg.surface, false);
          sound.playMeleeHit(isHeavy, false);
        } else {
          sound.playMeleeSwing(isHeavy, msg.chargeFrac ?? 0);
        }
      }
    } else if (msg.type === 'hit') {
      hitPointScratch.set(msg.hx, msg.hy, msg.hz);
      hitNormalScratch.set(0, 1, 0);
      effects.spawnImpact(hitPointScratch, hitNormalScratch, 'concrete', true);

      if (msg.attackerId === localId && msg.victimId !== localId) {
        if (msg.meleeKind) {
          const isBackstab = Boolean(msg.backstab);
          sound.playMeleeHit(msg.meleeKind === 'stab', isBackstab);
          applyWeaponCameraPunch(currWeapon, isBackstab ? -14 : -7, msg.meleeKind === 'stab' ? 4 : 8);
        }
        if (!msg.meleeKind && msg.zone === 'head') sound.playHitHead();
        else if (!msg.meleeKind) sound.playHitBody();
        if (msg.killed) sound.playKillConfirm();

        hud.triggerHitmarker(msg.zone, msg.killed, Boolean(msg.backstab));
      }
      if (msg.victimId === localId) {
        const isSelfHit = msg.attackerId === localId;
        const isHs = !msg.meleeKind && msg.zone === 'head';
        const isCrit = isHs || Boolean(msg.backstab) || msg.damage >= 75;
        hud.triggerDamageTaken(msg.ax, msg.az, msg.damage, isCrit);
        sound.playDamaged(isCrit);
        landDipVel -= isCrit ? 1.85 : msg.meleeKind ? 1.35 : 0.95;
        if (msg.meleeKind) {
          const yaw = input.getLiveYaw();
          const sideDot = (msg.ax - currState.x) * Math.cos(yaw) + (msg.az - currState.z) * -Math.sin(yaw);
          applyWeaponCameraPunch(currWeapon, msg.backstab ? 18 : 11, sideDot >= 0 ? -16 : 16);
        }

        if (msg.killed) {
          sound.playDeath();
          deathAnimTime = 0;
          const yaw = input.getLiveYaw();
          const sideDot = (msg.ax - currState.x) * Math.cos(yaw) + (msg.az - currState.z) * -Math.sin(yaw);
          deathRollSign = sideDot >= 0 ? -1 : 1;
          hud.showDeathScreen({
            killerName: isSelfHit ? 'Yourself' : msg.attackerName,
            killerTeam: msg.attackerTeam,
            weapon: msg.weapon,
            meleeKind: msg.meleeKind,
            headshot: isHs,
            backstab: msg.backstab,
            damage: msg.damage,
            respawnSec: 3.0,
          });
        }
      }
    } else if (msg.type === 'kill') {
      hud.pushKillFeed(msg.event);
      if (msg.event.attackerId === localId && msg.event.victimId !== localId) {
        account.recordKill({
          weapon: msg.event.weapon,
          headshot: msg.event.headshot,
          melee: Boolean(msg.event.meleeKind) || msg.event.weapon === 'knife',
          backstab: Boolean(msg.event.backstab),
          grenade: msg.event.weapon === 'frag',
        });
      }
      if (msg.event.victimId === localId) {
        account.recordDeath();
      }
    } else if (msg.type === 'weapon_override') {
      if (msg.playerId === localId) {
        currWeapon = createInitialWeaponState(msg.weapon, currWeapon.loadout);
        sound.playEquip(msg.weapon);
      }
    } else if (msg.type === 'pickup_sync') {
      for (const item of msg.pickups) {
        const p = activePickups.find((pk) => pk.id === item.id);
        if (p) p.respawnTimerSec = item.respawnTimerSec;
      }
    } else if (msg.type === 'pickup_collected') {
      const p = activePickups.find((pk) => pk.id === msg.pickupId);
      if (p) p.respawnTimerSec = msg.respawnSec;
      if (msg.playerId === localId) {
        sound.playPickup(msg.kind);
        hud.triggerPickupToast(msg.kind);
        account.recordPickup();
        if (msg.kind === 'ammo' && net.getMode() === 'client') {
          applyAmmoPickupToWeapon(currWeapon);
        }
      }
    } else if (msg.type === 'grenade_spawn') {
      activeGrenades.push({
        id: msg.id,
        kind: msg.kind,
        ownerId: msg.ownerId,
        ownerTeam: msg.ownerTeam,
        x: msg.x,
        y: msg.y,
        z: msg.z,
        vx: msg.vx,
        vy: msg.vy,
        vz: msg.vz,
        fuseSec: msg.fuseSec,
        bounces: 0,
        settled: false,
      });
      sound.playGrenadeThrow();
    } else if (msg.type === 'grenade_detonate') {
      const idx = activeGrenades.findIndex((g) => g.id === msg.id);
      if (idx >= 0) activeGrenades.splice(idx, 1);

      const dist = Math.hypot(msg.x - currState.x, msg.y - (currState.y + 1.2), msg.z - currState.z);
      hitPointScratch.set(msg.x, msg.y, msg.z);
      if (msg.kind === 'frag') {
        effects.spawnExplosion(hitPointScratch);
        sound.playFragExplosion(dist);
        if (dist < 17) {
          const shake = clamp(1 - dist / 17, 0, 1);
          applyWeaponCameraPunch(currWeapon, -shake * 16, (Math.random() - 0.5) * shake * 14);
          landDipVel -= shake * 2.1;
        }
      } else if (msg.kind === 'smoke') {
        activeSmokeClouds.push({
          id: msg.id,
          x: msg.x,
          y: msg.y,
          z: msg.z,
          radius: SMOKE_RADIUS,
          remainingSec: SMOKE_DURATION_SEC,
          maxDurationSec: SMOKE_DURATION_SEC,
        });
        sound.playSmokePop(dist);
      } else if (msg.kind === 'flash') {
        effects.spawnFlashPop(hitPointScratch);
        sound.playFlashBang(dist, 0);
      }
    } else if (msg.type === 'flash_blind') {
      if (msg.victimId === localId && msg.durationSec > 0.1) {
        hud.triggerFlashBlind(msg.durationSec);
        sound.playFlashBang(1, msg.durationSec);
      }
    }
  };

  const net = new NetClient(tunables, {
    onStatusChange: (status) => {
      hud.updateNetStatus(status);
      menuHub.updateNetStatus(status);
      currentSpawnSide = status.team;
    },
    onMapChange: (mapId, mapCfg) => {
      applyMapConfig(mapCfg ?? { ...currentMapConfig, preset: mapId }, false);
    },
    onMatchStateChange: (ms) => {
      handleMatchStateUpdate(ms);
    },
    onReliableEvent: handleReliableNetEvent,
    onLocalRespawn: (x, y, z, yaw) => {
      snapLocalTo(x, y, z, yaw);
    },
  });

  let hoveredArmoryPanel: ArmoryPanel | null = null;
  let armoryFlashPanelId: string | null = null;
  let armoryFlashTimerSec = 0;
  let pendingArmorySwitch: ArmoryWeaponId | null = null;

  const equipWeaponFromArmory = (weaponId: ArmoryWeaponId, panelId: string): void => {
    const spec = WEAPONS[weaponId];
    const nextLoadout = { ...settings.loadout };
    if (spec.slot === 1) {
      nextLoadout.primary = weaponId as typeof nextLoadout.primary;
    } else if (spec.slot === 2) {
      nextLoadout.secondary = weaponId as typeof nextLoadout.secondary;
    } else if (spec.slot === 4) {
      nextLoadout.grenade = weaponId as typeof nextLoadout.grenade;
    }

    settings.loadout = nextLoadout;
    saveSettings(settings);
    account.updateFavoriteLoadout(nextLoadout);
    currWeapon = applyLoadoutToWeaponState(currWeapon, nextLoadout);
    if (net.getMode() === 'solo') {
      // Top up freshly chosen weapon/grenade so switching on the range is immediately ready to fire
      currWeapon.slots[weaponId].ammoInMag = spec.magSize;
      if (!spec.isGrenade) {
        currWeapon.slots[weaponId].reserveAmmo = spec.reserveMax;
      }
    }
    pendingArmorySwitch = weaponId;
    input.updateSettings(settings);
    net.setLocalLoadout(nextLoadout);
    menuHub.updateSettings(settings);

    armoryFlashPanelId = panelId;
    armoryFlashTimerSec = 0.28;
    sound.playEquip(weaponId);
    hud.triggerArmoryToast(spec.name);
  };

  const debugOverlay = new DebugOverlay(root);

  const input = new InputManager(renderer.getCanvas(), settings, {
    onPointerLockChange: (locked) => {
      if (locked) {
        if (settingsModal.isVisible()) settingsModal.hide();
        menuHub.setMode('hidden');
        hud.setPaused(false);
      } else {
        hud.setPaused(true);
        if (!settingsModal.isVisible()) {
          const ms = net.getMatchState();
          if (net.getMode() !== 'solo' && ms.phase === 'lobby') {
            menuHub.setMode('lobby');
          } else if (net.getMode() !== 'solo' && ms.phase === 'match_end') {
            menuHub.setMode('match_end');
          } else if (menuHub.getVisibleMode() === 'hidden') {
            menuHub.setMode('pause');
          }
        }
      }
    },
    onToggleDebug: () => {
      debugOverlay.toggle();
    },
    onToggleFlashlight: () => {
      const on = renderer.toggleFlashlight();
      viewmodel.setFlashlightEnabled(on);
      hud.setFlashlightState(on, world.timeOfDay === 'night');
      sound.playFlashlightToggle();
    },
    onInteract: () => {
      if (hoveredArmoryPanel && !menuHub.isMenuOrbitActive()) {
        equipWeaponFromArmory(hoveredArmoryPanel.weaponId, hoveredArmoryPanel.id);
      }
    },
    onScoreboard: (held) => {
      hud.setScoreboardHeld(held);
    },
    onUserGesture: () => {
      sound.unlock();
    },
    onMouseDelta: (dx, dy) => {
      viewmodel.addMouseSway(dx, dy);
    },
  });

  input.setOrientation(currState.yaw, 0);

  let modeBeforeSettings: 'hidden' | 'main' | 'lobby' | 'pause' | 'match_end' = 'main';

  const settingsModal = new SettingsModal(root, settings, {
    onUpdate: (updated) => {
      saveSettings(updated);
      input.updateSettings(updated);
      renderer.applySettings(updated);
      sound.setVolume(updated.masterVolume);
      hud.applySettings(updated);
      hud.setFlashlightState(renderer.isFlashlightEnabled(), world.timeOfDay === 'night');
      menuHub.updateSettings(updated);
    },
    onBeginKeyCapture: (cb) => input.beginKeyCapture(cb),
    onCancelKeyCapture: () => input.cancelKeyCapture(),
    onClose: () => {
      menuHub.setMode(modeBeforeSettings);
      hud.setPaused(!input.isPointerLocked());
    },
  });

  const hud = new Hud(root, settings, currentMapConfig.preset, {
    onPlay: () => {
      menuHub.setMode('hidden');
      input.requestFullscreenAndPlay();
    },
    onOpenSettings: () => {
      modeBeforeSettings = menuHub.getVisibleMode();
      menuHub.setMode('hidden');
      settingsModal.show();
    },
    onSelectMap: (mapId) => {
      applyMapConfig({ ...currentMapConfig, preset: mapId }, true);
    },
    onChangePlayerName: (name) => {
      settings.playerName = name;
      saveSettings(settings);
      account.updateIdentity(name);
      menuHub.refreshProfile();
    },
    onChangeLoadout: (loadout) => {
      settings.loadout = { ...loadout };
      saveSettings(settings);
      account.updateFavoriteLoadout(loadout);
      currWeapon = applyLoadoutToWeaponState(currWeapon, settings.loadout);
      input.updateSettings(settings);
      net.setLocalLoadout(settings.loadout);
    },
    onHostRoom: () => {
      void net
        .startHosting(
          world,
          currentMapConfig.preset,
          settings.playerName,
          currentSpawnSide,
          settings.loadout,
          currentMapConfig,
          currentRules,
          'lobby',
        )
        .then(() => menuHub.setMode('lobby'))
        .catch(() => {});
    },
    onJoinRoom: (code) => {
      void net.joinRoom(code, settings.playerName, settings.loadout).catch(() => {});
    },
    onLeaveRoom: () => {
      void net.leaveSession().then(() => {
        menuHub.setMode('main');
      });
    },
    onSwapTeam: () => {
      net.requestSwapTeam();
    },
  });
  hud.setFlashlightState(renderer.isFlashlightEnabled(), world.timeOfDay === 'night');

  const menuHub = new MenuHub(root, settings, account, currentMapConfig, currentRules, net.getStatus(), {
    onPlaySolo: (mapCfg, rules) => {
      currentRules = { ...rules };
      applyMapConfig(mapCfg, false);
      menuHub.setMode('hidden');
      input.requestFullscreenAndPlay();
    },
    onHostRoom: (mapCfg, rules) => {
      currentRules = { ...rules };
      applyMapConfig(mapCfg, false);
      void net
        .startHosting(
          world,
          currentMapConfig.preset,
          settings.playerName,
          currentSpawnSide,
          settings.loadout,
          currentMapConfig,
          currentRules,
          'lobby',
        )
        .then(() => {
          menuHub.setMode('lobby');
        })
        .catch(() => {});
    },
    onJoinRoom: (code) => {
      void net.joinRoom(code, settings.playerName, settings.loadout).catch(() => {});
    },
    onLeaveRoom: () => {
      void net.leaveSession().then(() => {
        menuHub.setMode('main');
      });
    },
    onSwapTeam: () => {
      net.requestSwapTeam();
    },
    onStartMatch: () => {
      net.startHostMatch();
      menuHub.setMode('hidden');
      input.requestFullscreenAndPlay();
    },
    onReturnToLobby: () => {
      if (document.pointerLockElement) document.exitPointerLock();
      net.returnHostToLobby();
      menuHub.setMode('lobby');
    },
    onHostConfigChange: (mapCfg, rules) => {
      currentRules = { ...rules };
      const mapChanged = mapConfigKey(mapCfg) !== mapConfigKey(currentMapConfig);
      if (mapChanged) {
        applyMapConfig(mapCfg, true);
      }
      net.configureHostMatch(rules, currentMapConfig);
    },
    onPreviewMapChange: (mapCfg) => {
      applyMapConfig(mapCfg, false);
    },
    onChangeLoadout: (loadout) => {
      settings.loadout = { ...loadout };
      saveSettings(settings);
      account.updateFavoriteLoadout(loadout);
      currWeapon = applyLoadoutToWeaponState(currWeapon, settings.loadout);
      input.updateSettings(settings);
      net.setLocalLoadout(settings.loadout);
    },
    onProfileUpdated: (displayName) => {
      settings.playerName = displayName;
      saveSettings(settings);
      hud.applySettings(settings);
    },
    onOpenSettings: () => {
      modeBeforeSettings = menuHub.getVisibleMode();
      menuHub.setMode('hidden');
      settingsModal.show();
    },
    onResumeMatch: () => {
      menuHub.setMode('hidden');
      input.requestFullscreenAndPlay();
    },
  });

  renderer.getCanvas().addEventListener('mousedown', () => {
    if (!input.isPointerLocked() && !settingsModal.isVisible() && !menuHub.isBlockingInput()) {
      input.requestPointerLock();
    }
  });

  function spawnLocalFireVfx(shot: ShotEvent, checkDummies: boolean): void {
    sound.playGunshot(shot.weaponId);
    viewmodel.triggerFire(shot.weaponId);

    const baseYaw = input.getLiveYaw();
    const basePitch = input.getLivePitch();
    const eyePose = getCameraPose(currState, tunables, baseYaw, basePitch);

    renderer.camera.position.set(eyePose.x, eyePose.y, eyePose.z);
    renderer.camera.rotation.set(basePitch, baseYaw, eyePose.roll, 'YXZ');
    renderer.camera.updateMatrixWorld();

    viewmodel.getWorldAttachPoint(shot.weaponId, 'muzzle', renderer.camera, muzzleWorldScratch);
    viewmodel.getWorldAttachPoint(shot.weaponId, 'eject', renderer.camera, ejectWorldScratch);

    camRightScratch.set(1, 0, 0).applyQuaternion(renderer.camera.quaternion);
    camUpScratch.set(0, 1, 0).applyQuaternion(renderer.camera.quaternion);
    camFwdScratch.set(0, 0, -1).applyQuaternion(renderer.camera.quaternion);

    effects.spawnCasing(ejectWorldScratch, camRightScratch, camUpScratch, camFwdScratch, shot.weaponId);
    if (shot.smokeWisp) {
      effects.spawnBarrelSmoke(muzzleWorldScratch);
    }

    const pellets =
      shot.pellets.length > 0
        ? shot.pellets
        : [{ rayPitchOffsetRad: shot.rayPitchOffsetRad, rayYawOffsetRad: shot.rayYawOffsetRad }];

    let bestDummyZone: HitZone | null = null;
    let anyDummyKilled = false;
    let hitArmoryPanel: ArmoryPanel | null = null;

    for (let i = 0; i < pellets.length; i++) {
      const pellet = pellets[i]!;
      const shotPitch = basePitch + pellet.rayPitchOffsetRad;
      const shotYaw = baseYaw + pellet.rayYawOffsetRad;
      const cosP = Math.cos(shotPitch);
      const dirX = -Math.sin(shotYaw) * cosP;
      const dirY = Math.sin(shotPitch);
      const dirZ = -Math.cos(shotYaw) * cosP;

      const hit = resolveHitscanShot(
        eyePose.x,
        eyePose.y,
        eyePose.z,
        dirX,
        dirY,
        dirZ,
        shot.weaponId,
        world,
        checkDummies ? dummies : [],
      );

      // Interactive Armory Wall: shooting any weapon plaque switches directly to that weapon!
      if (!hitArmoryPanel && world.armoryPanels.length > 0 && i === 0) {
        const armHit = raycastArmoryPanels(
          eyePose.x,
          eyePose.y,
          eyePose.z,
          dirX,
          dirY,
          dirZ,
          hit.distance + 0.2,
          world.armoryPanels,
        );
        if (armHit) {
          hitArmoryPanel = armHit.panel;
        }
      }

      hitPointScratch.set(hit.x, hit.y, hit.z);
      hitNormalScratch.set(hit.nx, hit.ny, hit.nz);

      if (shot.isTracer && (i === 0 || i % 2 === 0)) {
        effects.spawnTracer(muzzleWorldScratch, hitPointScratch);
      }

      if (hit.hitKind === 'world') {
        if (i < 4 || pellets.length === 1) {
          effects.spawnImpact(hitPointScratch, hitNormalScratch, hit.surface, false);
        }
        effects.spawnBulletDecal(hitPointScratch, hitNormalScratch);
      } else if (checkDummies && hit.hitKind === 'dummy' && hit.hitZone) {
        effects.spawnImpact(hitPointScratch, hitNormalScratch, 'concrete', true);
        if (hit.hitZone === 'head' || !bestDummyZone) {
          bestDummyZone = hit.hitZone;
        }
        if (hit.killed) anyDummyKilled = true;
      }
    }

    if (hitArmoryPanel) {
      equipWeaponFromArmory(hitArmoryPanel.weaponId, hitArmoryPanel.id);
    }

    if (bestDummyZone) {
      if (bestDummyZone === 'head') sound.playHitHead();
      else sound.playHitBody();
      if (anyDummyKilled) sound.playKillConfirm();
      hud.triggerHitmarker(bestDummyZone, anyDummyKilled);
    }
  }

  function frame(nowMs: number): void {
    const rawFrameMs = nowMs - lastFrameMs;
    lastFrameMs = nowMs;
    const frameSec = Math.min(rawFrameMs / 1000, 0.1);
    const elapsedSec = (nowMs - startTimeMs) / 1000;
    accumulator += frameSec;

    const netMode = net.getMode();
    const ms = net.getMatchState();
    const useDummies = netMode === 'solo' || (netMode === 'host' && net.getPeerCount() === 0 && ms.phase === 'playing');
    renderer.setDummiesVisible(useDummies);

    let ticksThisFrame = 0;
    while (accumulator >= TICK_DT && ticksThisFrame < MAX_TICKS_PER_FRAME) {
      prevState = currState;
      simTick++;

      input.setWeaponContext(getLogicalSelectedWeapon(currWeapon), currWeapon.adsFraction, currWeapon.loadout);
      const { input: tickInput, weaponCmd } = input.sampleTickInput(simTick);
      if (pendingArmorySwitch) {
        weaponCmd.switchTo = pendingArmorySwitch;
        pendingArmorySwitch = null;
      }

      if (netMode === 'host') {
        const hostStep = net.stepHostTick(tickInput, weaponCmd);
        if (hostStep) {
          currState = hostStep.hostState;
          currWeapon = hostStep.hostWeapon;
          const wEvents = hostStep.hostWeaponEvents;

          if (useDummies) stepRangeDummies(dummies);

          if (wEvents.equipped) sound.playEquip(wEvents.equipped);
          if (wEvents.dryFire) sound.playDryFire();
          if (wEvents.reloadCue) sound.playReloadCue(wEvents.reloadCue, currWeapon.active);
          if (wEvents.meleeChargeReady) sound.playMeleeChargeReady();
          if (wEvents.grenadePinPulled) sound.playGrenadePinPull();
          if (wEvents.grenadeCancelled) sound.playGrenadeCancel();

          if (wEvents.shot) {
            spawnLocalFireVfx(wEvents.shot, useDummies);
          }

          if (wEvents.meleeStarted) {
            const started = wEvents.meleeStarted;
            sound.playMeleeSwing(started.kind === 'stab', started.chargeFrac);
          }

          if (wEvents.melee && useDummies) {
            const melee = wEvents.melee;
            const isHeavy = melee.kind === 'stab';
            const baseYaw = input.getLiveYaw();
            const basePitch = input.getLivePitch();
            const eyePose = getCameraPose(currState, tunables, baseYaw, basePitch);
            const cosP = Math.cos(basePitch);
            const hit = resolveMeleeAttack(
              eyePose.x,
              eyePose.y,
              eyePose.z,
              -Math.sin(baseYaw) * cosP,
              Math.sin(basePitch),
              -Math.cos(baseYaw) * cosP,
              melee,
              world,
              dummies,
            );
            if (hit.hitKind === 'dummy' && hit.hitZone) {
              markMeleeHitResolved(currWeapon);
              hitPointScratch.set(hit.x, hit.y, hit.z);
              hitNormalScratch.set(hit.nx, hit.ny, hit.nz);
              effects.spawnImpact(hitPointScratch, hitNormalScratch, 'concrete', true);
              sound.playMeleeHit(isHeavy, Boolean(hit.backstab));
              applyWeaponCameraPunch(currWeapon, hit.backstab ? -14 : -7, isHeavy ? 4 : 8);
              if (hit.killed) sound.playKillConfirm();
              hud.triggerHitmarker(hit.hitZone, hit.killed, Boolean(hit.backstab));
            } else if (hit.hitKind === 'world' && melee.isFirstActiveTick) {
              hitPointScratch.set(hit.x, hit.y, hit.z);
              hitNormalScratch.set(hit.nx, hit.ny, hit.nz);
              effects.spawnImpact(hitPointScratch, hitNormalScratch, hit.surface, false);
              sound.playMeleeHit(isHeavy, false);
            }
          }
        }
      } else {
        const freezeClient =
          netMode === 'client' && (ms.phase === 'countdown' || ms.phase === 'lobby' || ms.phase === 'match_end');
        const effectiveInput = freezeClient
          ? { ...tickInput, moveForward: 0 as const, moveRight: 0 as const, buttons: 0 }
          : tickInput;
        const effectiveCmd = freezeClient ? {} : weaponCmd;

        const aliveLocal = netMode === 'solo' ? soloAlive : net.isLocalAlive();
        const moveScale = getWeaponMoveSpeedScale(currWeapon);

        if (netMode === 'solo' && !soloAlive) {
          soloRespawnTimerSec -= TICK_DT;
          if (soloRespawnTimerSec <= 0) {
            resetToSpawn();
          }
        }

        if (aliveLocal && !menuHub.isMenuOrbitActive()) {
          currState = stepPlayer(prevState, effectiveInput, world, tunables, moveScale);
        }

        if (useDummies) {
          stepRangeDummies(dummies);
        }

        const wRes =
          aliveLocal && !menuHub.isMenuOrbitActive()
            ? stepWeapon(
                currWeapon,
                effectiveInput,
                effectiveCmd,
                currState.vx,
                currState.vz,
                currState.grounded,
                tunables,
                simRng,
              )
            : {
                state: currWeapon,
                events: {
                  shot: null,
                  meleeStarted: null,
                  melee: null,
                  meleeChargeReady: false,
                  grenadePinPulled: false,
                  grenadeCancelled: false,
                  grenadeThrown: null,
                  reloadStarted: false,
                  reloadEmpty: false,
                  reloadCue: null,
                  reloadFinished: false,
                  dryFire: false,
                  equipped: null,
                  inspectStarted: false,
                },
              };

        currWeapon = wRes.state;
        const wEvents = wRes.events;

        if (wEvents.meleeStarted && useDummies) {
          const started = wEvents.meleeStarted;
          const baseYaw = input.getLiveYaw();
          const basePitch = input.getLivePitch();
          const eyePose = getCameraPose(currState, tunables, baseYaw, basePitch);
          const cosP = Math.cos(basePitch);
          const lunge = findMeleeLungeTarget(
            eyePose.x,
            eyePose.y,
            eyePose.z,
            -Math.sin(baseYaw) * cosP,
            Math.sin(basePitch),
            -Math.cos(baseYaw) * cosP,
            started.lungeMaxRangeM,
            world,
            dummies,
          );
          if (lunge) {
            currState = applyMeleeLunge(currState, lunge.dirX, lunge.dirZ, started.lungeSpeed);
          }
        }

        if (netMode === 'client') {
          currState = net.sendClientInputAndReconcile(
            effectiveInput,
            getLogicalSelectedWeapon(currWeapon),
            moveScale,
            currState,
            world,
          );
        }

        const activeSpec = WEAPONS[currWeapon.active];
        const activeSlot = currWeapon.slots[currWeapon.active];
        if (
          netMode === 'solo' &&
          !currentMapConfig.pickupsEnabled &&
          !activeSpec.isMeleeOnly &&
          !activeSpec.isGrenade &&
          activeSlot.reserveAmmo < activeSpec.magSize &&
          currWeapon.reloadTimerSec <= 0
        ) {
          refillReserveAmmo(currWeapon);
        }

        if (wEvents.equipped) sound.playEquip(wEvents.equipped);
        if (wEvents.dryFire) sound.playDryFire();
        if (wEvents.reloadCue) sound.playReloadCue(wEvents.reloadCue, currWeapon.active);
        if (wEvents.meleeChargeReady) sound.playMeleeChargeReady();
        if (wEvents.grenadePinPulled) sound.playGrenadePinPull();
        if (wEvents.grenadeCancelled) sound.playGrenadeCancel();

        if (wEvents.meleeStarted) {
          const started = wEvents.meleeStarted;
          sound.playMeleeSwing(started.kind === 'stab', started.chargeFrac);
        }

        if (wEvents.grenadeThrown && netMode === 'solo') {
          const thrown = wEvents.grenadeThrown;
          const baseYaw = input.getLiveYaw();
          const basePitch = input.getLivePitch();
          const eyePose = getCameraPose(currState, tunables, baseYaw, basePitch);
          const cosP = Math.cos(basePitch);
          const dirX = -Math.sin(baseYaw) * cosP;
          const dirY = Math.sin(basePitch);
          const dirZ = -Math.cos(baseYaw) * cosP;
          if (thrown.overcookedInHand || thrown.remainingFuseSec <= 0.01) {
            // Held until fuse ran out -> detonates right in hand on this tick!
            activeGrenades.push({
              id: nextLocalGrenadeId++,
              kind: thrown.kind,
              ownerId: 1,
              ownerTeam: currentSpawnSide,
              x: eyePose.x + dirX * 0.25,
              y: eyePose.y - 0.12,
              z: eyePose.z + dirZ * 0.25,
              vx: 0,
              vy: 0,
              vz: 0,
              fuseSec: 0,
              bounces: 0,
              settled: true,
            });
          } else {
            activeGrenades.push(
              createThrownGrenade(
                nextLocalGrenadeId++,
                thrown.kind,
                1,
                currentSpawnSide,
                eyePose.x,
                eyePose.y,
                eyePose.z,
                dirX,
                dirY,
                dirZ,
                currState.vx,
                currState.vz,
                thrown.underhand,
                thrown.remainingFuseSec,
              ),
            );
            sound.playGrenadeThrow();
          }
          soloGrenadeRefillTimerSec = 3.2;
        }

        if (wEvents.melee && useDummies) {
          const melee = wEvents.melee;
          const isHeavy = melee.kind === 'stab';
          const baseYaw = input.getLiveYaw();
          const basePitch = input.getLivePitch();
          const eyePose = getCameraPose(currState, tunables, baseYaw, basePitch);
          const cosP = Math.cos(basePitch);
          const hit = resolveMeleeAttack(
            eyePose.x,
            eyePose.y,
            eyePose.z,
            -Math.sin(baseYaw) * cosP,
            Math.sin(basePitch),
            -Math.cos(baseYaw) * cosP,
            melee,
            world,
            dummies,
          );
          hitPointScratch.set(hit.x, hit.y, hit.z);
          hitNormalScratch.set(hit.nx, hit.ny, hit.nz);
          if (hit.hitKind === 'dummy' && hit.hitZone) {
            markMeleeHitResolved(currWeapon);
            effects.spawnImpact(hitPointScratch, hitNormalScratch, 'concrete', true);
            sound.playMeleeHit(isHeavy, Boolean(hit.backstab));
            applyWeaponCameraPunch(currWeapon, hit.backstab ? -14 : -7, isHeavy ? 4 : 8);
            if (hit.killed) sound.playKillConfirm();
            hud.triggerHitmarker(hit.hitZone, hit.killed, Boolean(hit.backstab));
          } else if (hit.hitKind === 'world' && melee.isFirstActiveTick) {
            effects.spawnImpact(hitPointScratch, hitNormalScratch, hit.surface, false);
            sound.playMeleeHit(isHeavy, false);
          }
        }

        if (wEvents.shot) {
          spawnLocalFireVfx(wEvents.shot, useDummies);
        }

        // Step local pickup pads in Solo mode (and visual cooldown decay on Client)
        if (activePickups.length > 0) {
          stepPickupTimers(activePickups, TICK_DT);
          if (netMode === 'solo' && soloAlive && !menuHub.isMenuOrbitActive()) {
            for (const pk of activePickups) {
              if (!isPlayerWithinPickup(currState.x, currState.y, currState.z, pk)) continue;
              let consumed = false;
              if (pk.kind === 'health' && soloHp < 100) {
                soloHp = Math.min(100, soloHp + HEALTH_PICKUP_AMOUNT);
                consumed = true;
              } else if (pk.kind === 'ammo') {
                consumed = applyAmmoPickupToWeapon(currWeapon);
              }
              if (consumed) {
                pk.respawnTimerSec = pk.maxRespawnSec;
                sound.playPickup(pk.kind);
                hud.triggerPickupToast(pk.kind);
                account.recordPickup();
              }
            }
          }
        }
      }

      // Step active grenades & smoke clouds
      if (activeGrenades.length > 0) {
        if (netMode !== 'solo') {
          for (const g of activeGrenades) {
            if (g.fuseSec < 0.08) g.fuseSec = 0.08;
          }
        }
        const gRes = stepGrenades(activeGrenades, world, TICK_DT);
        for (const b of gRes.bounces) {
          const dist = Math.hypot(b.x - currState.x, b.y - (currState.y + 1.2), b.z - currState.z);
          sound.playGrenadeBounce(dist);
        }
        if (netMode === 'solo') {
          for (const det of gRes.detonations) {
            const dist = Math.hypot(det.x - currState.x, det.y - (currState.y + 1.2), det.z - currState.z);
            hitPointScratch.set(det.x, det.y, det.z);
            if (det.kind === 'frag') {
              effects.spawnExplosion(hitPointScratch);
              sound.playFragExplosion(dist);
              if (dist < 17) {
                const shake = clamp(1 - dist / 17, 0, 1);
                applyWeaponCameraPunch(currWeapon, -shake * 16, (Math.random() - 0.5) * shake * 14);
                landDipVel -= shake * 2.1;
              }
              const selfDmg = computeFragSplashDamage(det.x, det.y, det.z, currState.x, currState.y, currState.z, world);
              if (selfDmg > 0 && soloAlive) {
                const kbDx = currState.x - det.x;
                const kbDz = currState.z - det.z;
                currState = applyMeleeKnockback(currState, kbDx, kbDz, Math.min(9.5, 3.2 + selfDmg * 0.05), 3.1);
                soloHp = Math.max(0, soloHp - selfDmg);
                hud.triggerDamageTaken(det.x, det.z, selfDmg, selfDmg >= 75);
                sound.playDamaged(selfDmg >= 75);
                if (soloHp <= 0) {
                  soloAlive = false;
                  soloRespawnTimerSec = 2.4;
                  deathAnimTime = 0;
                  const yaw = input.getLiveYaw();
                  const sideDot = (det.x - currState.x) * Math.cos(yaw) + (det.z - currState.z) * -Math.sin(yaw);
                  deathRollSign = sideDot >= 0 ? -1 : 1;
                  sound.playDeath();
                  hud.showDeathScreen({
                    killerName: 'Yourself',
                    killerTeam: currentSpawnSide,
                    weapon: 'frag',
                    headshot: false,
                    damage: selfDmg,
                    respawnSec: 2.4,
                  });
                }
              }
              let hitAnyDummy = false;
              let killedAnyDummy = false;
              for (const d of dummies) {
                if (!d.alive) continue;
                const dmg = computeFragSplashDamage(det.x, det.y, det.z, d.x, d.y, d.z, world);
                if (dmg > 0) {
                  hitAnyDummy = true;
                  d.hp = Math.max(0, d.hp - dmg);
                  d.hitFlashSec = 0.16;
                  if (d.hp <= 0) {
                    d.alive = false;
                    d.respawnTimerSec = 2.0;
                    killedAnyDummy = true;
                  }
                }
              }
              if (hitAnyDummy) {
                sound.playHitBody();
                if (killedAnyDummy) sound.playKillConfirm();
                hud.triggerHitmarker('body', killedAnyDummy);
              }
            } else if (det.kind === 'smoke') {
              activeSmokeClouds.push({
                id: det.id,
                x: det.x,
                y: det.y,
                z: det.z,
                radius: SMOKE_RADIUS,
                remainingSec: SMOKE_DURATION_SEC,
                maxDurationSec: SMOKE_DURATION_SEC,
              });
              sound.playSmokePop(dist);
            } else if (det.kind === 'flash') {
              effects.spawnFlashPop(hitPointScratch);
              const baseYaw = input.getLiveYaw();
              const basePitch = input.getLivePitch();
              const eyePose = getCameraPose(currState, tunables, baseYaw, basePitch);
              const cosP = Math.cos(basePitch);
              const blindSec = computeFlashBlindSec(
                det.x,
                det.y,
                det.z,
                eyePose.x,
                eyePose.y,
                eyePose.z,
                -Math.sin(baseYaw) * cosP,
                Math.sin(basePitch),
                -Math.cos(baseYaw) * cosP,
                world,
              );
              sound.playFlashBang(dist, blindSec);
              if (blindSec > 0.1) hud.triggerFlashBlind(blindSec);
            }
          }
        }
      }
      if (activeSmokeClouds.length > 0) {
        stepSmokeClouds(activeSmokeClouds, TICK_DT);
      }

      if (netMode === 'solo' && soloGrenadeRefillTimerSec > 0) {
        soloGrenadeRefillTimerSec -= TICK_DT;
        if (soloGrenadeRefillTimerSec <= 0) {
          refillGrenadeAmmo(currWeapon);
        }
      }

      // Movement audio & landing camera dip
      if (!menuHub.isMenuOrbitActive()) {
        if (currState.jumpedThisTick) {
          sound.playJump();
          smoothCameraFeetY = currState.y;
        }
        if (currState.landedThisTick) {
          sound.playLand(currState.groundSurface, currState.landImpactSpeed);
          landDipVel -= Math.min(1.5, currState.landImpactSpeed * 0.22);
        }
        if (currState.footstepThisTick) sound.playFootstep(currState.groundSurface);
      }

      accumulator -= TICK_DT;
      ticksThisFrame++;
    }

    if (accumulator > TICK_DT * MAX_TICKS_PER_FRAME) {
      accumulator = 0;
    }

    const dipOmega = 32;
    const dipAccel = -dipOmega * dipOmega * landDipY - 2 * dipOmega * landDipVel;
    landDipVel += dipAccel * frameSec;
    landDipY += landDipVel * frameSec;

    const alpha = accumulator / TICK_DT;
    const interpState = interpolatePlayerState(prevState, currState, alpha);

    const recon = net.getReconcileOffset();
    if (currState.grounded) {
      const diff = interpState.y - smoothCameraFeetY;
      if (Math.abs(diff) > 0.65) {
        smoothCameraFeetY = interpState.y;
      } else {
        const smoothAlpha = 1 - Math.exp(-frameSec * 12);
        smoothCameraFeetY += diff * smoothAlpha;
        smoothCameraFeetY = clamp(smoothCameraFeetY, interpState.y - 0.45, interpState.y + 0.45);
      }
    } else {
      const airAlpha = 1 - Math.exp(-frameSec * 45);
      smoothCameraFeetY += (interpState.y - smoothCameraFeetY) * airAlpha;
    }

    const camRecoil = getCameraRecoilOffsetRad(currWeapon);
    const liveYaw = input.getLiveYaw() + camRecoil.yawRad;
    const livePitch = Math.max(-1.55, Math.min(1.55, input.getLivePitch() + camRecoil.pitchRad));
    const smoothedInterp = {
      ...interpState,
      x: interpState.x + recon.x,
      y: smoothCameraFeetY + recon.y,
      z: interpState.z + recon.z,
    };
    const pose = getCameraPose(smoothedInterp, tunables, liveYaw, livePitch);
    pose.y += landDipY;

    const isAliveNow = netMode === 'solo' ? soloAlive : net.isLocalAlive();
    if (!isAliveNow) {
      deathAnimTime += frameSec;
      const t = clamp(deathAnimTime / 0.44, 0, 1);
      const fallFrac = 1 - (1 - t) ** 3;
      const bounce = t > 0.72 ? Math.sin(((t - 0.72) / 0.28) * Math.PI) * 0.05 : 0;
      pose.y = Math.max(currState.y + 0.22, pose.y - fallFrac * 1.3 + bounce);
      pose.roll += deathRollSign * fallFrac * 0.58;
      pose.pitch = clamp(pose.pitch + fallFrac * 0.18, -1.2, 0.95);
    } else {
      deathAnimTime = 0;
    }

    const hSpeed = len2(currState.vx, currState.vz);
    const speedRatio = Math.max(
      0,
      (hSpeed - tunables.walkSpeed) / Math.max(1, tunables.runSpeed - tunables.walkSpeed),
    );
    const targetSpeedFov = isAliveNow && currWeapon.adsFraction < 0.1 ? Math.min(6.2, speedRatio * 4.5) : 0;
    smoothSpeedFov += (targetSpeedFov - smoothSpeedFov) * (1 - Math.exp(-frameSec * 12));

    const menuOrbit = menuHub.isMenuOrbitActive();
    const targetZoom = menuOrbit ? 1.0 : getActiveAdsZoom(currWeapon);
    const zoom = isAliveNow && !menuOrbit ? 1 + (targetZoom - 1) * currWeapon.adsFraction : 1.0;
    renderer.setZoomAndSpeedFov(zoom, menuOrbit ? 0 : smoothSpeedFov);

    // Sync dummies, remote players, projectiles, glowing pickups & KOTH hill beacon
    if (useDummies) {
      renderer.syncDummies(dummies);
    }
    const remotePlayers = net.updateVisualsAndGetRemotePlayers(frameSec, nowMs);
    renderer.syncRemotePlayers(remotePlayers, net.getLocalTeam(), pose, world, !isTeamMode(ms.mode));
    renderer.syncProjectiles(activeGrenades, activeSmokeClouds);

    // Translucent live trajectory arc + bounce & drop preview while holding/cooking a grenade
    const activeWSpec = WEAPONS[currWeapon.active];
    const showGrenadePreview =
      isAliveNow &&
      !menuOrbit &&
      activeWSpec.isGrenade &&
      currWeapon.slots[currWeapon.active].ammoInMag > 0 &&
      currWeapon.grenadeThrowTimerSec <= 0;
    if (showGrenadePreview) {
      const gKind = currWeapon.active as GrenadeKind;
      const cosP = Math.cos(pose.pitch);
      const dirX = -Math.sin(pose.yaw) * cosP;
      const dirY = Math.sin(pose.pitch);
      const dirZ = -Math.cos(pose.yaw) * cosP;
      const remFuse = currWeapon.grenadeCooking
        ? Math.max(0.05, currWeapon.grenadeFuseRemainingSec)
        : getGrenadeFuseSec(gKind);
      const fuseFrac =
        currWeapon.grenadeCooking && currWeapon.grenadeFuseMaxSec > 0
          ? currWeapon.grenadeFuseRemainingSec / currWeapon.grenadeFuseMaxSec
          : 1;
      const preview = predictGrenadeTrajectory(
        gKind,
        pose.x,
        pose.y,
        pose.z,
        dirX,
        dirY,
        dirZ,
        currState.vx,
        currState.vz,
        currWeapon.grenadeCooking ? currWeapon.grenadeCookUnderhand : false,
        world,
        remFuse,
      );
      renderer.syncGrenadeTrajectory(preview, gKind, currWeapon.grenadeCooking, fuseFrac, pose);
    } else {
      renderer.syncGrenadeTrajectory(null, 'frag', false, 1);
    }

    // Interactive Armory Wall hover detection & highlight sync
    if (armoryFlashTimerSec > 0) {
      armoryFlashTimerSec = Math.max(0, armoryFlashTimerSec - frameSec);
      if (armoryFlashTimerSec <= 0) armoryFlashPanelId = null;
    }
    if (isAliveNow && !menuOrbit && world.armoryPanels.length > 0) {
      const cosP = Math.cos(pose.pitch);
      const dirX = -Math.sin(pose.yaw) * cosP;
      const dirY = Math.sin(pose.pitch);
      const dirZ = -Math.cos(pose.yaw) * cosP;
      const armHit = raycastArmoryPanels(pose.x, pose.y, pose.z, dirX, dirY, dirZ, 18, world.armoryPanels);
      if (armHit) {
        const wallCheck = raycastWorld(pose.x, pose.y, pose.z, dirX, dirY, dirZ, armHit.distance - 0.08, world);
        hoveredArmoryPanel = wallCheck.hit ? null : armHit.panel;
      } else {
        hoveredArmoryPanel = null;
      }
      renderer.syncArmoryPanels(settings.loadout, hoveredArmoryPanel?.id ?? null, armoryFlashPanelId);
      if (hoveredArmoryPanel) {
        const wId = hoveredArmoryPanel.weaponId;
        const already =
          settings.loadout.primary === wId ||
          settings.loadout.secondary === wId ||
          settings.loadout.grenade === wId;
        hud.setArmoryPrompt(WEAPONS[wId].name, already);
      } else {
        hud.setArmoryPrompt(null);
      }
    } else {
      hoveredArmoryPanel = null;
      if (world.armoryPanels.length > 0) {
        renderer.syncArmoryPanels(settings.loadout, null, null);
      }
      hud.setArmoryPrompt(null);
    }

    const pickupsToRender = netMode === 'host' ? net.getHostPickups() : activePickups;
    renderer.syncPickups(pickupsToRender, elapsedSec);

    const activeHill =
      netMode !== 'solo' && ms.mode === 'koth' && world.hillZones.length > 0
        ? world.hillZones[ms.activeHillIndex % world.hillZones.length] ?? null
        : null;
    renderer.syncHillZone(activeHill, ms.hillOwner, ms.hillContested, elapsedSec);

    effects.update(frameSec);

    const rightX = Math.cos(liveYaw);
    const rightZ = -Math.sin(liveYaw);
    const strafeRightVel = currState.vx * rightX + currState.vz * rightZ;
    viewmodel.update(frameSec, currWeapon, hSpeed, currState.grounded, strafeRightVel);

    // Pass 1: Orbiting 3D menu backdrop OR First-Person World
    const renderStats = menuOrbit ? renderer.renderMenuOrbit(elapsedSec) : renderer.render(pose);
    // Pass 2: First-person procedural weapon/knife viewmodel
    if (isAliveNow && !menuOrbit) {
      viewmodel.render(renderer.renderer);
    }

    const displayHp = netMode === 'solo' ? soloHp : net.getLocalHp();
    hud.update(currState, currWeapon, tunables);
    hud.updateCombatFx(frameSec, currState.x, currState.z, liveYaw, displayHp, isAliveNow);
    hud.updateHealthAndNet(
      displayHp,
      isAliveNow,
      net.getLocalTeam(),
      netMode !== 'solo',
      net.getPingMs(),
      netMode === 'client',
    );
    hud.updateMatchState(ms, world);

    let aimDistance: number | null = null;
    if (debugOverlay.isVisible() && !menuOrbit) {
      const cosP = Math.cos(pose.pitch);
      const dirX = -Math.sin(pose.yaw) * cosP;
      const dirY = Math.sin(pose.pitch);
      const dirZ = -Math.cos(pose.yaw) * cosP;
      const aimHit = raycastWorld(pose.x, pose.y, pose.z, dirX, dirY, dirZ, 160, world);
      aimDistance = aimHit.hit ? aimHit.distance : null;
    }

    debugOverlay.update(
      {
        frameMs: rawFrameMs,
        ticksThisFrame,
        rawMouse: input.isRawMouseActive(),
        renderStats,
        state: currState,
        weapon: currWeapon,
        aimDistance,
        netMode,
        peerCount: net.getPeerCount(),
        pingMs: net.getPingMs(),
      },
      nowMs,
    );

    window.requestAnimationFrame(frame);
  }

  window.requestAnimationFrame(frame);
}

bootstrap();
