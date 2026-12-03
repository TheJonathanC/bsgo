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

interface NavigatorWithKeyboardLock extends Navigator {
  keyboard?: {
    lock?: (keyCodes?: string[]) => Promise<void>;
    unlock?: () => void;
  };
}

const LOCKED_KEYBOARD_CODES = [
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyQ',
  'KeyE',
  'KeyR',
  'KeyF',
  'KeyT',
  'KeyC',
  'Space',
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'Tab',
  'Digit1',
  'Digit2',
  'F3',
  'F4',
];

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
  private keyboardLocked = false;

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

    // Capture phase prevents browser/Vivaldi page shortcuts from firing before the game handles keys
    window.addEventListener('keydown', this.handleKeyDown, { capture: true, passive: false });
    window.addEventListener('keyup', this.handleKeyUp, { capture: true, passive: false });
    window.addEventListener('keypress', this.handleKeyPress, { capture: true, passive: false });
    window.addEventListener('contextmenu', this.handleContextMenu, { capture: true });
    window.addEventListener('wheel', this.handleWheel, { capture: true, passive: false });
    window.addEventListener('mousedown', this.handleMouseDown, { capture: true });
    window.addEventListener('auxclick', this.handleAuxClick, { capture: true });
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('fullscreenchange', this.handleFullscreenChange);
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

  isKeyboardLocked(): boolean {
    return this.keyboardLocked;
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

  /**
   * Enters Fullscreen, engages the Keyboard Lock API (blocking browser-reserved Ctrl+W / Ctrl+T / Ctrl+R),
   * and acquires raw Pointer Lock.
   */
  requestFullscreenAndPlay(): void {
    this.callbacks.onUserGesture();
    const root = document.documentElement;
    if (!document.fullscreenElement && root.requestFullscreen) {
      void root
        .requestFullscreen()
        .then(() => this.tryLockKeyboard())
        .catch(() => {
          // Proceed with pointer lock even if fullscreen was declined
        })
        .finally(() => {
          this.requestPointerLock();
        });
    } else {
      void this.tryLockKeyboard();
      this.requestPointerLock();
    }
  }

  private async tryLockKeyboard(): Promise<void> {
    const nav = navigator as NavigatorWithKeyboardLock;
    if (!nav.keyboard?.lock) return;
    try {
      await nav.keyboard.lock(LOCKED_KEYBOARD_CODES);
      this.keyboardLocked = true;
    } catch {
      this.keyboardLocked = false;
    }
  }

  private unlockKeyboard(): void {
    const nav = navigator as NavigatorWithKeyboardLock;
    try {
      nav.keyboard?.unlock?.();
    } catch {
      // Ignore
    }
    this.keyboardLocked = false;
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

  private isTypingInEditableElement(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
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

  private handleContextMenu = (e: MouseEvent): void => {
    // Always suppress browser right-click menu on the game page
    e.preventDefault();
  };

  private handleWheel = (e: WheelEvent): void => {
    if (this.pointerLocked) {
      e.preventDefault();
    }
  };

  private handleMouseDown = (e: MouseEvent): void => {
    if (this.pointerLocked && (e.button === 1 || e.button === 2 || e.button === 3 || e.button === 4)) {
      e.preventDefault();
    }
  };

  private handleAuxClick = (e: MouseEvent): void => {
    if (this.pointerLocked) {
      e.preventDefault();
    }
  };

  private handleKeyPress = (e: KeyboardEvent): void => {
    if (this.pointerLocked || !this.isTypingInEditableElement(e.target)) {
      e.preventDefault();
      e.stopPropagation();
    }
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
      e.stopPropagation();
      this.callbacks.onToggleDebug();
      return;
    }
    if (e.code === 'F4') {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onToggleTunables();
      return;
    }

    // Block all browser shortcuts (Find, Save, Quick Commands, Tab, Space, Ctrl+*, Alt+*, single-key shortcuts)
    // whenever pointer-locked or whenever focus is not inside a text/number input.
    if (this.pointerLocked) {
      if (e.code !== 'Escape') {
        e.preventDefault();
        e.stopPropagation();
      }
    } else {
      if (!this.isTypingInEditableElement(e.target) && e.code !== 'Escape' && e.code !== 'F12' && e.code !== 'F5') {
        e.preventDefault();
      }
      return;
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
    if (this.pointerLocked && e.code !== 'Escape') {
      e.preventDefault();
      e.stopPropagation();
    }
    this.keysDown.delete(e.code);
  };

  private handleBlur = (): void => {
    this.keysDown.clear();
    this.jumpQueued = false;
  };

  private handleFullscreenChange = (): void => {
    if (document.fullscreenElement) {
      void this.tryLockKeyboard();
    } else {
      this.unlockKeyboard();
    }
  };

  private handlePointerLockChange = (): void => {
    const locked = document.pointerLockElement === this.canvas;
    this.pointerLocked = locked;
    if (!locked) {
      this.keysDown.clear();
      this.jumpQueued = false;
    } else if (document.fullscreenElement) {
      void this.tryLockKeyboard();
    }
    this.callbacks.onPointerLockChange(locked);
  };

  dispose(): void {
    this.unlockKeyboard();
    window.removeEventListener('keydown', this.handleKeyDown, { capture: true });
    window.removeEventListener('keyup', this.handleKeyUp, { capture: true });
    window.removeEventListener('keypress', this.handleKeyPress, { capture: true });
    window.removeEventListener('contextmenu', this.handleContextMenu, { capture: true });
    window.removeEventListener('wheel', this.handleWheel, { capture: true });
    window.removeEventListener('mousedown', this.handleMouseDown, { capture: true });
    window.removeEventListener('auxclick', this.handleAuxClick, { capture: true });
    window.removeEventListener('blur', this.handleBlur);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
    document.removeEventListener('mousemove', this.handleMouseMove);
  }
}
