import './ui/styles.css';
import {
  TICK_DT,
  clonePlayerState,
  createDefaultTunables,
  createInitialPlayerState,
  createTestBoxMap,
  getCameraPose,
  interpolatePlayerState,
  raycastWorld,
  stepPlayer,
} from '../sim';
import { SoundEngine } from './audio/SoundEngine';
import { InputManager } from './input/InputManager';
import { SceneRenderer } from './render/SceneRenderer';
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

  const renderer = new SceneRenderer(root, world, settings);
  const sound = new SoundEngine();
  sound.setVolume(settings.masterVolume);

  let prevState = createInitialPlayerState(world);
  let currState = clonePlayerState(prevState);
  let simTick = 0;
  let accumulator = 0;
  let lastFrameMs = performance.now();

  const resetToSpawn = (): void => {
    prevState = createInitialPlayerState(world);
    currState = clonePlayerState(prevState);
    input.setOrientation(world.spawn.yaw, 0);
  };

  const debugOverlay = new DebugOverlay(root);

  const tunablesPanel = new TunablesPanel(root, tunables, {
    onChange: () => {
      // Live tunables take effect immediately on the very next 64 Hz tick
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

  // Also allow clicking directly on the canvas when menus are closed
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
      const tickInput = input.sampleTickInput(simTick);
      currState = stepPlayer(prevState, tickInput, world, tunables);

      // Emit synthesized movement audio on exact sim tick events
      if (currState.jumpedThisTick) {
        sound.playJump();
      }
      if (currState.landedThisTick) {
        sound.playLand(currState.groundSurface, currState.landImpactSpeed);
      }
      if (currState.footstepThisTick) {
        sound.playFootstep(currState.groundSurface);
      }

      accumulator -= TICK_DT;
      ticksThisFrame++;
    }

    // Clamp residual accumulator if we hit MAX_TICKS_PER_FRAME so simulation never spirals
    if (accumulator > TICK_DT * MAX_TICKS_PER_FRAME) {
      accumulator = 0;
    }

    const alpha = accumulator / TICK_DT;
    const interpState = interpolatePlayerState(prevState, currState, alpha);

    // Apply live mouse yaw/pitch immediately for minimum input-to-photon latency
    const pose = getCameraPose(
      interpState,
      tunables,
      input.getLiveYaw(),
      input.getLivePitch(),
    );

    const renderStats = renderer.render(pose);
    hud.update(currState, tunables, nowMs);

    if (debugOverlay.isVisible()) {
      const cosP = Math.cos(pose.pitch);
      const dirX = -Math.sin(pose.yaw) * cosP;
      const dirY = Math.sin(pose.pitch);
      const dirZ = -Math.cos(pose.yaw) * cosP;
      const aimHit = raycastWorld(pose.x, pose.y, pose.z, dirX, dirY, dirZ, 120, world);

      debugOverlay.update(
        {
          frameMs: rawFrameMs,
          ticksThisFrame,
          rawMouse: input.isRawMouseActive(),
          renderStats,
          state: currState,
          aimDistance: aimHit.hit ? aimHit.distance : null,
        },
        nowMs,
      );
    } else {
      debugOverlay.update(
        {
          frameMs: rawFrameMs,
          ticksThisFrame,
          rawMouse: input.isRawMouseActive(),
          renderStats,
          state: currState,
          aimDistance: null,
        },
        nowMs,
      );
    }

    window.requestAnimationFrame(frame);
  }

  window.requestAnimationFrame(frame);
}

bootstrap();
