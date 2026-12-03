import * as THREE from 'three';
import './ui/styles.css';
import {
  SeededRng,
  TICK_DT,
  WEAPONS,
  clonePlayerState,
  createDefaultTunables,
  createInitialPlayerState,
  createInitialWeaponState,
  createRangeDummies,
  createTestBoxMap,
  getCameraPose,
  getCameraRecoilOffsetRad,
  getWeaponMoveSpeedScale,
  interpolatePlayerState,
  len2,
  raycastWorld,
  refillReserveAmmo,
  resolveHitscanShot,
  stepPlayer,
  stepRangeDummies,
  stepWeapon,
} from '../sim';
import { SoundEngine } from './audio/SoundEngine';
import { InputManager } from './input/InputManager';
import { EffectsManager } from './render/EffectsManager';
import { SceneRenderer } from './render/SceneRenderer';
import { ViewmodelRenderer } from './render/ViewmodelRenderer';
import { loadSettings, saveSettings } from './settings';
import { DebugOverlay } from './ui/DebugOverlay';
import { Hud } from './ui/Hud';
import { SettingsModal } from './ui/SettingsModal';
import { TunablesPanel } from './ui/TunablesPanel';

const MAX_TICKS_PER_FRAME = 4;

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) throw new Error('Missing #app root element');

  const settings = loadSettings();
  const tunables = createDefaultTunables();
  const world = createTestBoxMap();
  const dummies = createRangeDummies();
  const simRng = new SeededRng(0x5eed1337);

  const renderer = new SceneRenderer(root, world, dummies, settings);
  const viewmodel = new ViewmodelRenderer(renderer.renderer);
  const effects = new EffectsManager(renderer.scene);
  const sound = new SoundEngine();
  sound.setVolume(settings.masterVolume);

  window.addEventListener('resize', () => {
    viewmodel.resize(window.innerWidth / Math.max(window.innerHeight, 1));
  });

  let prevState = createInitialPlayerState(world);
  let currState = clonePlayerState(prevState);
  let currWeapon = createInitialWeaponState('rifle');
  let simTick = 0;
  let accumulator = 0;
  let lastFrameMs = performance.now();
  let smoothSpeedFov = 0;
  let landDipY = 0;
  let landDipVel = 0;

  const muzzleWorldScratch = new THREE.Vector3();
  const ejectWorldScratch = new THREE.Vector3();
  const hitPointScratch = new THREE.Vector3();
  const hitNormalScratch = new THREE.Vector3();
  const camRightScratch = new THREE.Vector3();
  const camUpScratch = new THREE.Vector3();
  const camFwdScratch = new THREE.Vector3();

  const resetToSpawn = (): void => {
    prevState = createInitialPlayerState(world);
    currState = clonePlayerState(prevState);
    currWeapon = createInitialWeaponState(currWeapon.active);
    input.setOrientation(world.spawn.yaw, 0);
  };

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
      resetToSpawn();
    },
    onUserGesture: () => {
      sound.unlock();
    },
    onMouseDelta: (dx, dy) => {
      viewmodel.addMouseSway(dx, dy);
    },
  });

  input.setOrientation(world.spawn.yaw, 0);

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

  const hud = new Hud(root, settings, {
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
      resetToSpawn();
    },
  });

  renderer.getCanvas().addEventListener('mousedown', () => {
    if (!input.isPointerLocked() && !settingsModal.isVisible() && !tunablesPanel.isVisible()) {
      input.requestPointerLock();
    }
  });

  function frame(nowMs: number): void {
    const rawFrameMs = nowMs - lastFrameMs;
    lastFrameMs = nowMs;
    const frameSec = Math.min(rawFrameMs / 1000, 0.1);
    accumulator += frameSec;

    let ticksThisFrame = 0;
    while (accumulator >= TICK_DT && ticksThisFrame < MAX_TICKS_PER_FRAME) {
      prevState = currState;
      simTick++;

      input.setWeaponContext(currWeapon.active, currWeapon.adsFraction);
      const { input: tickInput, weaponCmd } = input.sampleTickInput(simTick);

      // 1. Step movement (with rifle ADS speed multiplier)
      const moveScale = getWeaponMoveSpeedScale(currWeapon);
      currState = stepPlayer(prevState, tickInput, world, tunables, moveScale);

      // 2. Step range dummies (strafing + respawn timers)
      stepRangeDummies(dummies);

      // 3. Step weapons (fire rate, recoil, spread, reload, equip, ADS)
      const wRes = stepWeapon(
        currWeapon,
        tickInput,
        weaponCmd,
        currState.vx,
        currState.vz,
        currState.grounded,
        tunables,
        simRng,
      );
      currWeapon = wRes.state;
      const wEvents = wRes.events;

      // Infinite reserve refresh in Firing Range so playtesting never runs dry
      const activeSlot = currWeapon.slots[currWeapon.active];
      if (activeSlot.reserveAmmo < WEAPONS[currWeapon.active].magSize && currWeapon.reloadTimerSec <= 0) {
        refillReserveAmmo(currWeapon);
      }

      // 4. Movement audio & crisp landing dip
      if (currState.jumpedThisTick) sound.playJump();
      if (currState.landedThisTick) {
        sound.playLand(currState.groundSurface, currState.landImpactSpeed);
        landDipVel -= Math.min(1.4, currState.landImpactSpeed * 0.22);
      }
      if (currState.footstepThisTick) sound.playFootstep(currState.groundSurface);

      // 5. Weapon audio, hitscan & VFX
      if (wEvents.equipped) {
        sound.playEquip(wEvents.equipped);
      }
      if (wEvents.dryFire) {
        sound.playDryFire();
      }
      if (wEvents.reloadCue) {
        sound.playReloadCue(wEvents.reloadCue, currWeapon.active);
      }
      if (wEvents.shot) {
        const shot = wEvents.shot;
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
          dummies,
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
        } else if (hit.hitKind === 'dummy' && hit.hitZone) {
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

      accumulator -= TICK_DT;
      ticksThisFrame++;
    }

    if (accumulator > TICK_DT * MAX_TICKS_PER_FRAME) {
      accumulator = 0;
    }

    // Critically damped landing camera dip spring (~100 ms recovery)
    const dipOmega = 32;
    const dipAccel = -dipOmega * dipOmega * landDipY - 2 * dipOmega * landDipVel;
    landDipVel += dipAccel * frameSec;
    landDipY += landDipVel * frameSec;

    const alpha = accumulator / TICK_DT;
    const interpState = interpolatePlayerState(prevState, currState, alpha);

    // Apply live mouse yaw/pitch + weapon camera recoil (~60% pattern + critically damped punch)
    const camRecoil = getCameraRecoilOffsetRad(currWeapon);
    const liveYaw = input.getLiveYaw() + camRecoil.yawRad;
    const livePitch = Math.max(-1.55, Math.min(1.55, input.getLivePitch() + camRecoil.pitchRad));
    const pose = getCameraPose(interpState, tunables, liveYaw, livePitch);
    pose.y += landDipY;

    // Smooth ADS FOV zoom + dynamic run-speed FOV kick (+2.0° at sprint/run)
    const hSpeed = len2(currState.vx, currState.vz);
    const targetSpeedFov =
      currWeapon.adsFraction < 0.1
        ? Math.min(2.2, Math.max(0, (hSpeed - tunables.walkSpeed) / Math.max(1, tunables.runSpeed - tunables.walkSpeed)) * 2.2)
        : 0;
    smoothSpeedFov += (targetSpeedFov - smoothSpeedFov) * (1 - Math.exp(-frameSec * 12));

    const activeSpec = WEAPONS[currWeapon.active];
    const zoom = 1 + (activeSpec.adsZoom - 1) * currWeapon.adsFraction;
    renderer.setZoomAndSpeedFov(zoom, smoothSpeedFov);

    // Sync dummies, VFX, and spring-animated viewmodel
    renderer.syncDummies(dummies);
    effects.update(frameSec);

    const rightX = Math.cos(liveYaw);
    const rightZ = -Math.sin(liveYaw);
    const strafeRightVel = currState.vx * rightX + currState.vz * rightZ;
    viewmodel.update(frameSec, currWeapon, hSpeed, currState.grounded, strafeRightVel);

    // Pass 1: World + dummies + VFX
    const renderStats = renderer.render(pose);
    // Pass 2: Depth-cleared FOV 54° procedural gun viewmodel
    viewmodel.render(renderer.renderer);

    hud.update(currState, currWeapon, tunables, nowMs);

    let aimDistance: number | null = null;
    if (debugOverlay.isVisible()) {
      const cosP = Math.cos(pose.pitch);
      const dirX = -Math.sin(pose.yaw) * cosP;
      const dirY = Math.sin(pose.pitch);
      const dirZ = -Math.cos(pose.yaw) * cosP;
      const aimHit = raycastWorld(pose.x, pose.y, pose.z, dirX, dirY, dirZ, 120, world);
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
      },
      nowMs,
    );

    window.requestAnimationFrame(frame);
  }

  window.requestAnimationFrame(frame);
}

bootstrap();
