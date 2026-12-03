import {
  InputButton,
  PlayerInput,
  clamp,
  quantizeAxis,
  quantizePitch,
  quantizeYaw,
  wrapAngle,
} from '../../sim';
import { BindAction, ClientSettings, getRadiansPerMouseCount } from '../settings';

const MAX_PITCH_RAD = (89 * Math.PI) / 180;

export interface InputCallbacks {
  onPointerLockChange: (locked: boolean) => void;
  onToggleDebug: () => void;
  onToggleTunables: () => void;
  onResetPosition: () => void;
  onUserGesture: () => void;
}

export class InputManager {
  private readonly canvas: HTMLCanvasElement;
  private settings: ClientSettings;
  private readonly callbacks: InputCallbacks;

  private readonly keysDown = new Set<string>();
  private pointerLocked = false;
  private rawMouseSupported = false;

  // Live unquantized camera orientation updated immediately on every mousemove event
  private yaw = 0;
  private pitch = 0;

  // Toggle states for crouch & lean when user chooses 'toggle' mode
  private crouchToggled = false;
  private leanToggleState: -1 | 0 | 1 = 0;

  // Jump buffering so quick presses right before landing feel crisp
  private jumpQueued = false;

  // Optional rebind capture callback
  private rebindListener: ((code: string) => void) | null = null;

  constructor(canvas: HTMLCanvasElement, settings: ClientSettings, callbacks: InputCallbacks) {
    this.canvas = canvas;
    this.settings = settings;
    this.callbacks = callbacks;

    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('mousemove', this.handleMouseMove);
  }

  updateSettings(settings: ClientSettings): void {
    this.settings = settings;
    if (settings.crouchMode === 'hold') this.crouchToggled = false;
    if (settings.leanMode === 'hold') this.leanToggleState = 0;
  }

  setOrientation(yaw: number, pitch: number): void {
    this.yaw = wrapAngle(yaw);
    this.pitch = clamp(pitch, -MAX_PITCH_RAD, MAX_PITCH_RAD);
  }

  getLiveYaw(): number {
    return this.yaw;
  }

  getLivePitch(): number {
    return this.pitch;
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  isRawMouseActive(): boolean {
    return this.rawMouseSupported && this.pointerLocked;
  }

  requestPointerLock(): void {
    this.callbacks.onUserGesture();
    const el = this.canvas as HTMLCanvasElement & {
      requestPointerLock: (options?: { unadjustedMovement?: boolean }) => Promise<void> | void;
    };

    try {
      const maybePromise = el.requestPointerLock({ unadjustedMovement: true });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise
          .then(() => {
            this.rawMouseSupported = true;
          })
          .catch(() => {
            this.rawMouseSupported = false;
            try {
              this.canvas.requestPointerLock();
            } catch {
              // Ignore if user cancelled lock
            }
          });
      } else {
        this.rawMouseSupported = true;
      }
    } catch {
      this.rawMouseSupported = false;
      this.canvas.requestPointerLock();
    }
  }

  exitPointerLock(): void {
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
  }

  beginKeyCapture(onCapture: (code: string) => void): void {
    this.rebindListener = onCapture;
  }

  cancelKeyCapture(): void {
    this.rebindListener = null;
  }

  private isActionDown(action: BindAction): boolean {
    return this.keysDown.has(this.settings.keybinds[action]);
  }

  /**
   * Produces a quantized PlayerInput snapshot for the next 64 Hz simulation tick.
   */
  sampleTickInput(tick: number): PlayerInput {
    if (!this.pointerLocked) {
      this.jumpQueued = false;
      return {
        tick,
        moveForward: 0,
        moveRight: 0,
        yawQ: quantizeYaw(this.yaw),
        pitchQ: quantizePitch(this.pitch),
        buttons: 0,
      };
    }

    const fwd = (this.isActionDown('forward') ? 1 : 0) - (this.isActionDown('backward') ? 1 : 0);
    const right = (this.isActionDown('right') ? 1 : 0) - (this.isActionDown('left') ? 1 : 0);

    let buttons = 0;

    if (this.isActionDown('jump') || this.jumpQueued) {
      buttons |= InputButton.JUMP;
      this.jumpQueued = false;
    }

    const crouchActive =
      this.settings.crouchMode === 'toggle'
        ? this.crouchToggled
        : this.isActionDown('crouch');
    if (crouchActive) {
      buttons |= InputButton.CROUCH;
    }

    if (this.isActionDown('walk')) {
      buttons |= InputButton.WALK;
    }

    if (this.settings.leanMode === 'toggle') {
      if (this.leanToggleState < 0) buttons |= InputButton.LEAN_LEFT;
      if (this.leanToggleState > 0) buttons |= InputButton.LEAN_RIGHT;
    } else {
      if (this.isActionDown('leanLeft')) buttons |= InputButton.LEAN_LEFT;
      if (this.isActionDown('leanRight')) buttons |= InputButton.LEAN_RIGHT;
    }

    return {
      tick,
      moveForward: quantizeAxis(fwd),
      moveRight: quantizeAxis(right),
      yawQ: quantizeYaw(this.yaw),
      pitchQ: quantizePitch(this.pitch),
      buttons,
    };
  }

  private handleMouseMove = (e: MouseEvent): void => {
    if (!this.pointerLocked) return;

    // Guard against occasional browser spikes on initial pointer lock acquisition
    const dx = clamp(e.movementX, -400, 400);
    const dy = clamp(e.movementY, -400, 400);
    const radPerCount = getRadiansPerMouseCount(this.settings);

    this.yaw = wrapAngle(this.yaw - dx * radPerCount);
    this.pitch = clamp(this.pitch - dy * radPerCount, -MAX_PITCH_RAD, MAX_PITCH_RAD);
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (this.rebindListener) {
      e.preventDefault();
      e.stopPropagation();
      const cb = this.rebindListener;
      this.rebindListener = null;
      if (e.code !== 'Escape') {
        cb(e.code);
      }
      return;
    }

    if (e.code === 'F3') {
      e.preventDefault();
      this.callbacks.onToggleDebug();
      return;
    }
    if (e.code === 'F4') {
      e.preventDefault();
      this.callbacks.onToggleTunables();
      return;
    }

    if (!this.pointerLocked) return;

    // Prevent browser shortcuts (Space scroll, Ctrl+W/R/etc. where possible) while locked
    if (e.code === 'Space' || e.code === 'Tab' || e.code === 'AltLeft') {
      e.preventDefault();
    }

    const wasDown = this.keysDown.has(e.code);
    this.keysDown.add(e.code);

    if (!wasDown) {
      if (e.code === this.settings.keybinds.jump) {
        this.jumpQueued = true;
      }
      if (e.code === this.settings.keybinds.crouch && this.settings.crouchMode === 'toggle') {
        this.crouchToggled = !this.crouchToggled;
      }
      if (this.settings.leanMode === 'toggle') {
        if (e.code === this.settings.keybinds.leanLeft) {
          this.leanToggleState = this.leanToggleState === -1 ? 0 : -1;
        } else if (e.code === this.settings.keybinds.leanRight) {
          this.leanToggleState = this.leanToggleState === 1 ? 0 : 1;
        }
      }
      if (e.code === this.settings.keybinds.resetPos) {
        this.callbacks.onResetPosition();
      }
    }
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keysDown.delete(e.code);
  };

  private handleBlur = (): void => {
    this.keysDown.clear();
    this.jumpQueued = false;
  };

  private handlePointerLockChange = (): void => {
    const locked = document.pointerLockElement === this.canvas;
    this.pointerLocked = locked;
    if (!locked) {
      this.keysDown.clear();
      this.jumpQueued = false;
    }
    this.callbacks.onPointerLockChange(locked);
  };

  dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('mousemove', this.handleMouseMove);
  }
}
