import * as THREE from 'three';
import './ui/styles.css';
import {
  ActiveGrenade,
  ActiveSmokeCloud,
  BeanDummy,
  HitZone,
  SMOKE_DURATION_SEC,
  SMOKE_RADIUS,
  SeededRng,
  ShotEvent,
  TICK_DT,
  WEAPONS,
  World,
  applyLoadoutToWeaponState,
  applyMeleeLunge,
  applyWeaponCameraPunch,
  clamp,
  clonePlayerState,
  computeFlashBlindSec,
  computeFragSplashDamage,
  createDefaultTunables,
  createInitialPlayerState,
  createInitialWeaponState,
  createRangeDummies,
  createTacticalArenaMap,
  createTacticalMapDummies,
  createTestBoxMap,
  createThrownGrenade,
  findMeleeLungeTarget,
  getActiveAdsZoom,
  getCameraPose,
  getCameraRecoilOffsetRad,
  getLogicalSelectedWeapon,
  getWeaponMoveSpeedScale,
  interpolatePlayerState,
  len2,
  markMeleeHitResolved,
  raycastWorld,
  refillGrenadeAmmo,
  refillReserveAmmo,
  resolveHitscanShot,
  resolveMeleeAttack,
  stepGrenades,
  stepPlayer,
  stepRangeDummies,
  stepSmokeClouds,
  stepWeapon,
} from '../sim';
import { ReliableMessage } from '../net/protocol';
import { SoundEngine } from './audio/SoundEngine';
import { InputManager } from './input/InputManager';
import { NetClient } from './net/NetClient';
import { EffectsManager } from './render/EffectsManager';
import { SceneRenderer } from './render/SceneRenderer';
import { ViewmodelRenderer } from './render/ViewmodelRenderer';
import { loadSettings, saveSettings } from './settings';
import { DebugOverlay } from './ui/DebugOverlay';
import { Hud, MapId } from './ui/Hud';
import { SettingsModal } from './ui/SettingsModal';

const MAX_TICKS_PER_FRAME = 4;

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) throw new Error('Missing #app root element');

  const settings = loadSettings();
  const tunables = createDefaultTunables();
  const simRng = new SeededRng(0x5eed1337);

  let currentMapId: MapId = 'tactical';
  let currentSpawnSide: 'red' | 'blue' = 'red';

  const buildMapBundle = (mapId: MapId): { world: World; dummies: BeanDummy[] } => {
    if (mapId === 'tactical') {
      return { world: createTacticalArenaMap(), dummies: createTacticalMapDummies() };
    }
    return { world: createTestBoxMap(), dummies: createRangeDummies() };
  };

  let { world, dummies } = buildMapBundle(currentMapId);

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

  // Client visual + solo-sim active thrown grenades & smoke clouds
  const activeGrenades: ActiveGrenade[] = [];
  const activeSmokeClouds: ActiveSmokeCloud[] = [];
  let nextLocalGrenadeId = 1;
  let soloGrenadeRefillTimerSec = 0;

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

  const switchMap = (mapId: MapId, notifyHost = true): void => {
    if (mapId === currentMapId) return;
    currentMapId = mapId;
    const next = buildMapBundle(mapId);
    world = next.world;
    dummies = next.dummies;
    activeGrenades.length = 0;
    activeSmokeClouds.length = 0;
    effects.clearDecals();
    renderer.loadWorld(world, dummies);
    hud.setMapSelection(mapId);
    resetToSpawn();
    if (notifyHost && net.getMode() === 'host') {
      net.onHostMapChanged(world, mapId);
    }
  };

  const handleReliableNetEvent = (msg: ReliableMessage): void => {
    const localId = net.getLocalPlayerId();

    if (msg.type === 'shot') {
      // Remote shooter VFX & spatialized sound (local shooter already played zero-latency VFX)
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
          // Offset slightly forward to the remote player's gun barrel tip
          remoteOriginScratch.addScaledVector(remoteDirScratch, 0.45);
        }

        // Always show bright 3rd-person muzzle flash + bullet tracer for OTHER players' shots!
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

      if (msg.attackerId === localId) {
        if (msg.meleeKind) {
          const isBackstab = Boolean(msg.backstab);
          sound.playMeleeHit(msg.meleeKind === 'stab', isBackstab);
          applyWeaponCameraPunch(currWeapon, isBackstab ? -14 : -7, msg.meleeKind === 'stab' ? 4 : 8);
        }
        if (!msg.meleeKind && msg.zone === 'head') sound.playHitHead();
        else if (!msg.meleeKind) sound.playHitBody();
        if (msg.killed) sound.playKillConfirm();

        hud.triggerHitmarker(msg.zone, msg.killed, Boolean(msg.backstab));
      } else if (msg.victimId === localId) {
        const isHs = !msg.meleeKind && msg.zone === 'head';
        const isCrit = isHs || Boolean(msg.backstab);
        hud.triggerDamageTaken(msg.ax, msg.az, msg.damage, isCrit);
        sound.playDamaged(isCrit);
        // Visceral camera impact flinch + melee hitstun punch
        landDipVel -= isCrit ? 1.65 : msg.meleeKind ? 1.35 : 0.95;
        if (msg.meleeKind) {
          const yaw = input.getLiveYaw();
          const sideDot = (msg.ax - currState.x) * Math.cos(yaw) + (msg.az - currState.z) * -Math.sin(yaw);
          applyWeaponCameraPunch(currWeapon, msg.backstab ? 18 : 11, sideDot >= 0 ? -16 : 16);
        }

        if (msg.killed) {
          sound.playDeath();
          deathAnimTime = 0;
          // Roll camera away from the incoming shot side
          const yaw = input.getLiveYaw();
          const sideDot = (msg.ax - currState.x) * Math.cos(yaw) + (msg.az - currState.z) * -Math.sin(yaw);
          deathRollSign = sideDot >= 0 ? -1 : 1;
          hud.showDeathScreen({
            killerName: msg.attackerName,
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
        if (dist < 14) {
          const shake = clamp(1 - dist / 14, 0, 1);
          applyWeaponCameraPunch(currWeapon, -shake * 9, (Math.random() - 0.5) * shake * 10);
          landDipVel -= shake * 1.1;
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
      currentSpawnSide = status.team;
    },
    onMapChange: (mapId) => {
      switchMap(mapId, false);
    },
    onReliableEvent: handleReliableNetEvent,
    onLocalRespawn: (x, y, z, yaw) => {
      snapLocalTo(x, y, z, yaw);
    },
  });

  const debugOverlay = new DebugOverlay(root);

  const input = new InputManager(renderer.getCanvas(), settings, {
    onPointerLockChange: (locked) => {
      if (locked) {
        if (settingsModal.isVisible()) settingsModal.hide();
        hud.setPaused(false);
      } else {
        hud.setPaused(!settingsModal.isVisible());
      }
    },
    onToggleDebug: () => {
      debugOverlay.toggle();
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

  const settingsModal = new SettingsModal(root, settings, {
    onUpdate: (updated) => {
      saveSettings(updated);
      input.updateSettings(updated);
      renderer.applySettings(updated);
      sound.setVolume(updated.masterVolume);
      hud.applySettings(updated);
    },
    onBeginKeyCapture: (cb) => input.beginKeyCapture(cb),
    onCancelKeyCapture: () => input.cancelKeyCapture(),
    onClose: () => {
      hud.setPaused(!input.isPointerLocked());
    },
  });

  const hud = new Hud(root, settings, currentMapId, {
    onPlay: () => {
      input.requestFullscreenAndPlay();
    },
    onOpenSettings: () => {
      settingsModal.show();
    },
    onSelectMap: (mapId) => {
      switchMap(mapId, true);
    },
    onChangePlayerName: (name) => {
      settings.playerName = name;
      saveSettings(settings);
    },
    onChangeLoadout: (loadout) => {
      settings.loadout = { ...loadout };
      saveSettings(settings);
      currWeapon = applyLoadoutToWeaponState(currWeapon, settings.loadout);
      input.updateSettings(settings);
      net.setLocalLoadout(settings.loadout);
    },
    onHostRoom: () => {
      void net
        .startHosting(world, currentMapId, settings.playerName, currentSpawnSide, settings.loadout)
        .catch(() => {});
    },
    onJoinRoom: (code) => {
      void net.joinRoom(code, settings.playerName, settings.loadout).catch(() => {});
    },
    onLeaveRoom: () => {
      void net.leaveSession();
    },
    onSwapTeam: () => {
      net.requestSwapTeam();
    },
  });

  renderer.getCanvas().addEventListener('mousedown', () => {
    if (!input.isPointerLocked() && !settingsModal.isVisible()) {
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
    accumulator += frameSec;

    const netMode = net.getMode();
    const useDummies = netMode === 'solo' || (netMode === 'host' && net.getPeerCount() === 0);
    renderer.setDummiesVisible(useDummies);

    let ticksThisFrame = 0;
    while (accumulator >= TICK_DT && ticksThisFrame < MAX_TICKS_PER_FRAME) {
      prevState = currState;
      simTick++;

      input.setWeaponContext(getLogicalSelectedWeapon(currWeapon), currWeapon.adsFraction, currWeapon.loadout);
      const { input: tickInput, weaponCmd } = input.sampleTickInput(simTick);

      if (netMode === 'host') {
        // Host runs authoritative sim for itself + all peers using full WeaponTickEvents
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

          if (wEvents.shot) {
            // Exact spray pattern + recoil + movement/jump inaccuracy from HostServer!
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
        // Solo sandbox OR Multiplayer Client (zero-latency client-side prediction + host reconciliation!)
        const aliveLocal = netMode === 'solo' || net.isLocalAlive();
        const moveScale = getWeaponMoveSpeedScale(currWeapon);

        if (aliveLocal) {
          currState = stepPlayer(prevState, tickInput, world, tunables, moveScale);
        }

        if (useDummies) {
          stepRangeDummies(dummies);
        }

        const wRes = aliveLocal
          ? stepWeapon(
              currWeapon,
              tickInput,
              weaponCmd,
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
            tickInput,
            getLogicalSelectedWeapon(currWeapon),
            moveScale,
            currState,
            world,
          );
        }

        const activeSpec = WEAPONS[currWeapon.active];
        const activeSlot = currWeapon.slots[currWeapon.active];
        if (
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
          activeGrenades.push(
            createThrownGrenade(
              nextLocalGrenadeId++,
              thrown.kind,
              1,
              currentSpawnSide,
              eyePose.x,
              eyePose.y,
              eyePose.z,
              -Math.sin(baseYaw) * cosP,
              Math.sin(basePitch),
              -Math.cos(baseYaw) * cosP,
              currState.vx,
              currState.vz,
              thrown.underhand,
            ),
          );
          sound.playGrenadeThrow();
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
      }

      // Step active grenades & smoke clouds (authoritative in solo, visual interpolation in multiplayer)
      if (activeGrenades.length > 0) {
        if (netMode !== 'solo') {
          // Keep visual grenades alive until authoritative 'grenade_detonate' arrives from host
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
              if (dist < 14) {
                const shake = clamp(1 - dist / 14, 0, 1);
                applyWeaponCameraPunch(currWeapon, -shake * 9, (Math.random() - 0.5) * shake * 10);
                landDipVel -= shake * 1.1;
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
      if (currState.jumpedThisTick) {
        sound.playJump();
        smoothCameraFeetY = currState.y;
      }
      if (currState.landedThisTick) {
        sound.playLand(currState.groundSurface, currState.landImpactSpeed);
        landDipVel -= Math.min(1.5, currState.landImpactSpeed * 0.22);
      }
      if (currState.footstepThisTick) sound.playFootstep(currState.groundSurface);

      accumulator -= TICK_DT;
      ticksThisFrame++;
    }

    if (accumulator > TICK_DT * MAX_TICKS_PER_FRAME) {
      accumulator = 0;
    }

    // Critically damped landing camera dip spring
    const dipOmega = 32;
    const dipAccel = -dipOmega * dipOmega * landDipY - 2 * dipOmega * landDipVel;
    landDipVel += dipAccel * frameSec;
    landDipY += landDipVel * frameSec;

    const alpha = accumulator / TICK_DT;
    const interpState = interpolatePlayerState(prevState, currState, alpha);

    // Smooth stair camera + client reconciliation blend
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

    const isAliveNow = netMode === 'solo' || net.isLocalAlive();
    if (!isAliveNow) {
      deathAnimTime += frameSec;
      const t = clamp(deathAnimTime / 0.44, 0, 1);
      // Smooth cubic fall to floor with subtle settle bounce
      const fallFrac = 1 - (1 - t) ** 3;
      const bounce = t > 0.72 ? Math.sin(((t - 0.72) / 0.28) * Math.PI) * 0.05 : 0;
      pose.y = Math.max(currState.y + 0.22, pose.y - fallFrac * 1.3 + bounce);
      pose.roll += deathRollSign * fallFrac * 0.58; // ~33 deg floor roll
      pose.pitch = clamp(pose.pitch + fallFrac * 0.18, -1.2, 0.95);
    } else {
      deathAnimTime = 0;
    }

    // Wider dynamic run-speed FOV kick (+4.5° at run speed, up to +6.2° knife-sprint!)
    const hSpeed = len2(currState.vx, currState.vz);
    const speedRatio = Math.max(
      0,
      (hSpeed - tunables.walkSpeed) / Math.max(1, tunables.runSpeed - tunables.walkSpeed),
    );
    const targetSpeedFov = isAliveNow && currWeapon.adsFraction < 0.1 ? Math.min(6.2, speedRatio * 4.5) : 0;
    smoothSpeedFov += (targetSpeedFov - smoothSpeedFov) * (1 - Math.exp(-frameSec * 12));

    const targetZoom = getActiveAdsZoom(currWeapon);
    const zoom = isAliveNow ? 1 + (targetZoom - 1) * currWeapon.adsFraction : 1.0;
    renderer.setZoomAndSpeedFov(zoom, smoothSpeedFov);

    // Sync practice dummies, remote multiplayer beans, & tactical grenades/smokes
    if (useDummies) {
      renderer.syncDummies(dummies);
    }
    const remotePlayers = net.updateVisualsAndGetRemotePlayers(frameSec, nowMs);
    renderer.syncRemotePlayers(remotePlayers, net.getLocalTeam(), pose, world);
    renderer.syncProjectiles(activeGrenades, activeSmokeClouds);

    effects.update(frameSec);

    const rightX = Math.cos(liveYaw);
    const rightZ = -Math.sin(liveYaw);
    const strafeRightVel = currState.vx * rightX + currState.vz * rightZ;
    viewmodel.update(frameSec, currWeapon, hSpeed, currState.grounded, strafeRightVel);

    // Pass 1: World + beans + VFX
    const renderStats = renderer.render(pose);
    // Pass 2: Depth-cleared FOV 54° procedural weapon/knife viewmodel (hide while dead)
    if (isAliveNow) {
      viewmodel.render(renderer.renderer);
    }

    hud.update(currState, currWeapon, tunables);
    hud.updateCombatFx(frameSec, currState.x, currState.z, liveYaw, net.getLocalHp(), isAliveNow);
    hud.updateHealthAndNet(
      net.getLocalHp(),
      isAliveNow,
      net.getLocalTeam(),
      netMode !== 'solo',
      net.getPingMs(),
      netMode === 'client',
    );

    let aimDistance: number | null = null;
    if (debugOverlay.isVisible()) {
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
