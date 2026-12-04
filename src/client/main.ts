import * as THREE from 'three';
import './ui/styles.css';
import {
  BeanDummy,
  SeededRng,
  TICK_DT,
  WEAPONS,
  World,
  clamp,
  clonePlayerState,
  createDefaultTunables,
  createInitialPlayerState,
  createInitialWeaponState,
  createRangeDummies,
  createTacticalArenaMap,
  createTacticalMapDummies,
  createTestBoxMap,
  getCameraPose,
  getCameraRecoilOffsetRad,
  getWeaponMoveSpeedScale,
  interpolatePlayerState,
  len2,
  raycastWorld,
  refillReserveAmmo,
  resolveHitscanShot,
  resolveMeleeAttack,
  stepPlayer,
  stepRangeDummies,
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
import { Hud, MapId, SpawnSide } from './ui/Hud';
import { SettingsModal } from './ui/SettingsModal';
import { TunablesPanel } from './ui/TunablesPanel';

const MAX_TICKS_PER_FRAME = 4;

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) throw new Error('Missing #app root element');

  const settings = loadSettings();
  const tunables = createDefaultTunables();
  const simRng = new SeededRng(0x5eed1337);

  let currentMapId: MapId = 'tactical';
  let currentSpawnSide: SpawnSide = 'red';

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
  let currWeapon = createInitialWeaponState('rifle');
  let simTick = 0;
  let accumulator = 0;
  let lastFrameMs = performance.now();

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
    currWeapon = createInitialWeaponState('rifle');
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
        const isHeavy = msg.kind === 'bonk' || msg.kind === 'stab';
        sound.playMeleeSwing(isHeavy);
        if (msg.hitWorld) {
          hitPointScratch.set(msg.hx, msg.hy, msg.hz);
          hitNormalScratch.set(msg.nx, msg.ny, msg.nz);
          effects.spawnImpact(hitPointScratch, hitNormalScratch, msg.surface, false);
          sound.playMeleeHit(msg.kind === 'bonk', isHeavy);
        }
      }
    } else if (msg.type === 'hit') {
      hitPointScratch.set(msg.hx, msg.hy, msg.hz);
      hitNormalScratch.set(0, 1, 0);
      effects.spawnImpact(hitPointScratch, hitNormalScratch, 'concrete', true);

      if (msg.attackerId === localId) {
        if (msg.meleeKind) {
          sound.playMeleeHit(msg.meleeKind === 'bonk', msg.meleeKind !== 'slash');
        }
        if (msg.zone === 'head') sound.playHitHead();
        else if (!msg.meleeKind) sound.playHitBody();
        if (msg.killed) sound.playKillConfirm();

        hud.triggerHitmarker(msg.zone, msg.killed);
        const proj = renderer.projectToScreen(msg.hx, msg.hy, msg.hz);
        if (proj.visible) {
          hud.spawnDamageNumber(proj.x, proj.y, msg.damage, msg.zone, msg.killed);
        }
      } else if (msg.victimId === localId) {
        const isHs = msg.zone === 'head';
        hud.triggerDamageTaken(msg.ax, msg.az, msg.damage, isHs);
        sound.playDamaged(isHs);
        // Visceral camera impact flinch
        landDipVel -= isHs ? 1.55 : 0.95;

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
            damage: msg.damage,
            respawnSec: 3.0,
          });
        }
      }
    } else if (msg.type === 'kill') {
      hud.pushKillFeed(msg.event);
    }
  };

  const net = new NetClient(tunables, {
    onStatusChange: (status) => {
      hud.updateNetStatus(status);
      currentSpawnSide = status.team;
      hud.setSpawnSideSelection(status.team);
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

  const tunablesPanel = new TunablesPanel(root, tunables, {
    onChange: () => {
      // Live tunables take effect on the very next 64 Hz tick
    },
    onClose: () => {
      hud.setPaused(!input.isPointerLocked() && !settingsModal.isVisible());
    },
  });

  const input = new InputManager(renderer.getCanvas(), settings, {
    onPointerLockChange: (locked) => {
      if (locked) {
        hud.setPaused(false);
        if (tunablesPanel.isVisible()) tunablesPanel.hide();
        if (settingsModal.isVisible()) settingsModal.hide();
      } else {
        hud.setPaused(!settingsModal.isVisible() && !tunablesPanel.isVisible());
      }
    },
    onToggleDebug: () => {
      debugOverlay.toggle();
    },
    onToggleTunables: () => {
      if (tunablesPanel.isVisible()) {
        tunablesPanel.hide();
      } else {
        input.exitPointerLock();
        hud.setPaused(false);
        tunablesPanel.show();
      }
    },
    onResetPosition: () => {
      if (net.getMode() === 'solo') resetToSpawn();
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
      hud.setPaused(!input.isPointerLocked() && !tunablesPanel.isVisible());
    },
  });

  const hud = new Hud(root, settings, currentMapId, currentSpawnSide, {
    onResume: () => {
      input.requestPointerLock();
    },
    onPlayFullscreen: () => {
      input.requestFullscreenAndPlay();
    },
    onOpenSettings: () => {
      hud.setPaused(false);
      settingsModal.show();
    },
    onOpenTunables: () => {
      hud.setPaused(false);
      tunablesPanel.show();
    },
    onResetSpawn: () => {
      if (net.getMode() === 'solo') resetToSpawn();
    },
    onSelectMap: (mapId) => {
      switchMap(mapId, true);
    },
    onSelectSpawnSide: (side) => {
      currentSpawnSide = side;
      if (net.getMode() === 'solo') {
        resetToSpawn();
      } else if (net.getLocalTeam() !== side) {
        net.requestSwapTeam();
      }
    },
    onChangePlayerName: (name) => {
      settings.playerName = name;
      saveSettings(settings);
    },
    onHostRoom: () => {
      void net.startHosting(world, currentMapId, settings.playerName, currentSpawnSide).catch(() => {});
    },
    onJoinRoom: (code) => {
      void net.joinRoom(code, settings.playerName).catch(() => {});
    },
    onLeaveRoom: () => {
      void net.leaveSession();
    },
    onSwapTeam: () => {
      net.requestSwapTeam();
    },
  });

  renderer.getCanvas().addEventListener('mousedown', () => {
    if (!input.isPointerLocked() && !settingsModal.isVisible() && !tunablesPanel.isVisible()) {
      input.requestPointerLock();
    }
  });

  function spawnLocalFireVfx(
    shot: { weaponId: 'rifle' | 'pistol' | 'knife'; rayPitchOffsetRad: number; rayYawOffsetRad: number; isTracer: boolean; smokeWisp: boolean },
    checkDummies: boolean,
  ): void {
    sound.playGunshot(shot.weaponId);
    viewmodel.triggerFire(shot.weaponId);

    const baseYaw = input.getLiveYaw();
    const basePitch = input.getLivePitch();
    const shotPitch = basePitch + shot.rayPitchOffsetRad;
    const shotYaw = baseYaw + shot.rayYawOffsetRad;

    const eyePose = getCameraPose(currState, tunables, baseYaw, basePitch);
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

    renderer.camera.position.set(eyePose.x, eyePose.y, eyePose.z);
    renderer.camera.rotation.set(basePitch, baseYaw, eyePose.roll, 'YXZ');
    renderer.camera.updateMatrixWorld();

    viewmodel.getWorldAttachPoint(shot.weaponId, 'muzzle', renderer.camera, muzzleWorldScratch);
    viewmodel.getWorldAttachPoint(shot.weaponId, 'eject', renderer.camera, ejectWorldScratch);

    camRightScratch.set(1, 0, 0).applyQuaternion(renderer.camera.quaternion);
    camUpScratch.set(0, 1, 0).applyQuaternion(renderer.camera.quaternion);
    camFwdScratch.set(0, 0, -1).applyQuaternion(renderer.camera.quaternion);

    effects.spawnCasing(ejectWorldScratch, camRightScratch, camUpScratch, camFwdScratch, shot.weaponId);

    hitPointScratch.set(hit.x, hit.y, hit.z);
    hitNormalScratch.set(hit.nx, hit.ny, hit.nz);

    if (shot.isTracer) {
      effects.spawnTracer(muzzleWorldScratch, hitPointScratch);
    }
    if (shot.smokeWisp) {
      effects.spawnBarrelSmoke(muzzleWorldScratch);
    }

    if (hit.hitKind === 'world') {
      effects.spawnImpact(hitPointScratch, hitNormalScratch, hit.surface, false);
      effects.spawnBulletDecal(hitPointScratch, hitNormalScratch);
    } else if (checkDummies && hit.hitKind === 'dummy' && hit.hitZone) {
      effects.spawnImpact(hitPointScratch, hitNormalScratch, 'concrete', true);
      if (hit.hitZone === 'head') sound.playHitHead();
      else sound.playHitBody();
      if (hit.killed) sound.playKillConfirm();

      hud.triggerHitmarker(hit.hitZone, hit.killed);
      const proj = renderer.projectToScreen(hit.x, hit.y, hit.z);
      if (proj.visible) {
        hud.spawnDamageNumber(proj.x, proj.y, hit.damage, hit.hitZone, hit.killed);
      }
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

      input.setWeaponContext(currWeapon.active, currWeapon.adsFraction);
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

          if (wEvents.shot) {
            // Exact spray pattern + recoil + movement/jump inaccuracy from HostServer!
            spawnLocalFireVfx(wEvents.shot, useDummies);
          }

          if (wEvents.melee) {
            const melee = wEvents.melee;
            const isHeavy = melee.kind === 'bonk' || melee.kind === 'stab';
            sound.playMeleeSwing(isHeavy);
            if (useDummies) {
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
                hitPointScratch.set(hit.x, hit.y, hit.z);
                hitNormalScratch.set(hit.nx, hit.ny, hit.nz);
                effects.spawnImpact(hitPointScratch, hitNormalScratch, 'concrete', true);
                sound.playMeleeHit(melee.kind === 'bonk', isHeavy);
                if (hit.hitZone === 'head') sound.playHitHead();
                if (hit.killed) sound.playKillConfirm();
                hud.triggerHitmarker(hit.hitZone, hit.killed);
                const proj = renderer.projectToScreen(hit.x, hit.y, hit.z);
                if (proj.visible) {
                  hud.spawnDamageNumber(proj.x, proj.y, hit.damage, hit.hitZone, hit.killed);
                }
              } else if (hit.hitKind === 'world') {
                hitPointScratch.set(hit.x, hit.y, hit.z);
                hitNormalScratch.set(hit.nx, hit.ny, hit.nz);
                effects.spawnImpact(hitPointScratch, hitNormalScratch, hit.surface, false);
                sound.playMeleeHit(melee.kind === 'bonk', isHeavy);
              }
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
          : { state: currWeapon, events: { shot: null, melee: null, reloadStarted: false, reloadEmpty: false, reloadCue: null, dryFire: false, equipped: null } };

        currWeapon = wRes.state;
        const wEvents = wRes.events;

        if (netMode === 'client') {
          currState = net.sendClientInputAndReconcile(
            tickInput,
            currWeapon.active,
            moveScale,
            currState,
            world,
          );
        }

        const activeSpec = WEAPONS[currWeapon.active];
        const activeSlot = currWeapon.slots[currWeapon.active];
        if (!activeSpec.isMeleeOnly && activeSlot.reserveAmmo < activeSpec.magSize && currWeapon.reloadTimerSec <= 0) {
          refillReserveAmmo(currWeapon);
        }

        if (wEvents.equipped) sound.playEquip(wEvents.equipped);
        if (wEvents.dryFire) sound.playDryFire();
        if (wEvents.reloadCue) sound.playReloadCue(wEvents.reloadCue, currWeapon.active);

        if (wEvents.melee) {
          const melee = wEvents.melee;
          const isHeavy = melee.kind === 'bonk' || melee.kind === 'stab';
          sound.playMeleeSwing(isHeavy);

          if (useDummies) {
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
              effects.spawnImpact(hitPointScratch, hitNormalScratch, 'concrete', true);
              sound.playMeleeHit(melee.kind === 'bonk', isHeavy);
              if (hit.hitZone === 'head') sound.playHitHead();
              if (hit.killed) sound.playKillConfirm();
              hud.triggerHitmarker(hit.hitZone, hit.killed);
              const proj = renderer.projectToScreen(hit.x, hit.y, hit.z);
              if (proj.visible) {
                hud.spawnDamageNumber(proj.x, proj.y, hit.damage, hit.hitZone, hit.killed);
              }
            } else if (hit.hitKind === 'world') {
              effects.spawnImpact(hitPointScratch, hitNormalScratch, hit.surface, false);
              sound.playMeleeHit(melee.kind === 'bonk', isHeavy);
            }
          }
        }

        if (wEvents.shot) {
          spawnLocalFireVfx(wEvents.shot, useDummies);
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

    const activeSpec = WEAPONS[currWeapon.active];
    const zoom = isAliveNow ? 1 + (activeSpec.adsZoom - 1) * currWeapon.adsFraction : 1.0;
    renderer.setZoomAndSpeedFov(zoom, smoothSpeedFov);

    // Sync practice dummies OR remote multiplayer beans
    if (useDummies) {
      renderer.syncDummies(dummies);
    }
    const remotePlayers = net.updateVisualsAndGetRemotePlayers(frameSec, nowMs);
    renderer.syncRemotePlayers(remotePlayers, net.getLocalTeam(), pose, world);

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

    hud.update(currState, currWeapon, tunables, nowMs);
    hud.updateCombatFx(frameSec, currState.x, currState.z, liveYaw, net.getLocalHp(), isAliveNow);
    hud.updateHealthAndNet(
      net.getLocalHp(),
      isAliveNow,
      net.getLocalTeam(),
      netMode !== 'solo',
      net.getPingMs(),
      net.getRoomCode(),
      netMode,
      Math.max(1, net.getRoster().length),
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
