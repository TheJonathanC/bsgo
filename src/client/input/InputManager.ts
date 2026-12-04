import {
  DEFAULT_LOADOUT,
  InputButton,
  PlayerInput,
  PlayerLoadout,
  WEAPONS,
  WeaponCommand,
  WeaponId,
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
  'KeyG',
  'KeyC',
  'KeyT',
  'KeyV',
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
  'Digit3',
  'Digit4',
  'F3',
];

export interface InputCallbacks {
  onPointerLockChange: (locked: boolean) => void;
  onToggleDebug: () => void;
  onToggleFlashlight?: () => void;
  onInteract?: () => void;
  onScoreboard: (held: boolean) => void;
  onUserGesture: () => void;
  onMouseDelta?: (dx: number, dy: number) => void;
}

export class InputManager {
  private readonly canvas: HTMLCanvasElement;
  private settings: ClientSettings;
  private readonly callbacks: InputCallbacks;

  private readonly keysDown = new Set<string>();
  private mouseLeftDown = false;
  private mouseRightDown = false;
  private pointerLocked = false;
  private rawMouseSupported = false;
  private keyboardLocked = false;

  // Live unquantized camera orientation updated immediately on every mousemove event
  private yaw = 0;
  private pitch = 0;
  private adsActiveFraction = 0;

  // Toggle states for crouch & lean when user chooses 'toggle' mode
  private crouchToggled = false;
  private leanToggleState: -1 | 0 | 1 = 0;

  // One-shot queued commands consumed on the next 64 Hz sim tick
  private jumpQueued = false;
  private fireQueued = false;
  private reloadQueued = false;
  private inspectQueued = false;
  private meleeQueued = false;
  private grenadeQueued = false;
  private zoomToggleQueued = false;
  private pendingSwitch: WeaponId | null = null;
  private currentWeapon: WeaponId = 'ak47';
  private activeLoadout: PlayerLoadout = { ...DEFAULT_LOADOUT };

  // Optional rebind capture callback
  private rebindListener: ((code: string) => void) | null = null;

  constructor(canvas: HTMLCanvasElement, settings: ClientSettings, callbacks: InputCallbacks) {
    this.canvas = canvas;
    this.settings = settings;
    this.callbacks = callbacks;
    this.activeLoadout = { ...settings.loadout };

    window.addEventListener('keydown', this.handleKeyDown, { capture: true, passive: false });
    window.addEventListener('keyup', this.handleKeyUp, { capture: true, passive: false });
    window.addEventListener('keypress', this.handleKeyPress, { capture: true, passive: false });
    window.addEventListener('contextmenu', this.handleContextMenu, { capture: true });
    window.addEventListener('wheel', this.handleWheel, { capture: true, passive: false });
    window.addEventListener('mousedown', this.handleMouseDown, { capture: true });
    window.addEventListener('mouseup', this.handleMouseUp, { capture: true });
    window.addEventListener('auxclick', this.handleAuxClick, { capture: true });
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('fullscreenchange', this.handleFullscreenChange);
    document.addEventListener('mousemove', this.handleMouseMove);
  }

  updateSettings(settings: ClientSettings): void {
    this.settings = settings;
    this.activeLoadout = { ...settings.loadout };
    if (settings.crouchMode === 'hold') this.crouchToggled = false;
    if (settings.leanMode === 'hold') this.leanToggleState = 0;
  }

  setWeaponContext(activeWeapon: WeaponId, adsFraction: number, loadout?: PlayerLoadout): void {
    this.currentWeapon = activeWeapon;
    this.adsActiveFraction = adsFraction;
    if (loadout) this.activeLoadout = loadout;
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
   * Produces a quantized PlayerInput and one-shot WeaponCommand for the next 64 Hz tick.
   */
  sampleTickInput(tick: number): { input: PlayerInput; weaponCmd: WeaponCommand } {
    if (!this.pointerLocked) {
      this.jumpQueued = false;
      this.fireQueued = false;
      this.reloadQueued = false;
      this.inspectQueued = false;
      this.meleeQueued = false;
      this.pendingSwitch = null;
      return {
        input: {
          tick,
          moveForward: 0,
          moveRight: 0,
          yawQ: quantizeYaw(this.yaw),
          pitchQ: quantizePitch(this.pitch),
          buttons: 0,
        },
        weaponCmd: {},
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

    if (this.mouseLeftDown || this.fireQueued) {
      buttons |= InputButton.FIRE;
      this.fireQueued = false;
    }

    if (this.mouseRightDown) {
      buttons |= InputButton.ADS;
    }

    if (this.isActionDown('reload') || this.reloadQueued) {
      buttons |= InputButton.RELOAD;
      this.reloadQueued = false;
    }

    if (this.isActionDown('melee') || this.meleeQueued) {
      buttons |= InputButton.MELEE;
      this.meleeQueued = false;
    }

    if (this.isActionDown('grenade') || this.grenadeQueued) {
      buttons |= InputButton.GRENADE;
      this.grenadeQueued = false;
    }

    if (this.zoomToggleQueued) {
      buttons |= InputButton.ZOOM_TOGGLE;
      this.zoomToggleQueued = false;
    }

    const weaponCmd: WeaponCommand = {
      switchTo: this.pendingSwitch,
      inspect: this.inspectQueued,
    };
    this.pendingSwitch = null;
    this.inspectQueued = false;

    return {
      input: {
        tick,
        moveForward: quantizeAxis(fwd),
        moveRight: quantizeAxis(right),
        yawQ: quantizeYaw(this.yaw),
        pitchQ: quantizePitch(this.pitch),
        buttons,
      },
      weaponCmd,
    };
  }

  private handleMouseMove = (e: MouseEvent): void => {
    if (!this.pointerLocked) return;

    const dx = clamp(e.movementX, -400, 400);
    const dy = clamp(e.movementY, -400, 400);
    const baseRadPerCount = getRadiansPerMouseCount(this.settings);
    const spec = WEAPONS[this.currentWeapon];
    const scopeSensDamp = spec.hasScopeOverlay ? 1 - this.adsActiveFraction * 0.55 : 1;
    const adsScale = (1 + (this.settings.scopedMultiplier - 1) * this.adsActiveFraction) * scopeSensDamp;
    const radPerCount = baseRadPerCount * adsScale;

    this.yaw = wrapAngle(this.yaw - dx * radPerCount);
    this.pitch = clamp(this.pitch - dy * radPerCount, -MAX_PITCH_RAD, MAX_PITCH_RAD);
    this.callbacks.onMouseDelta?.(dx, dy);
  };

  private handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private handleWheel = (e: WheelEvent): void => {
    if (!this.pointerLocked) return;
    e.preventDefault();
    if (Math.abs(e.deltaY) >= 4) {
      // While scoped with AWM, mouse wheel toggles 2.6x <-> 4.4x magnification!
      if (WEAPONS[this.currentWeapon].hasScopeOverlay && this.adsActiveFraction > 0.5) {
        this.zoomToggleQueued = true;
        return;
      }
      const order: WeaponId[] = [
        this.activeLoadout.primary,
        this.activeLoadout.secondary,
        'knife',
        this.activeLoadout.grenade,
      ];
      const idx = order.indexOf(this.currentWeapon);
      const safeIdx = idx >= 0 ? idx : 0;
      const step = e.deltaY > 0 ? 1 : -1;
      const next = order[(safeIdx + step + order.length) % order.length]!;
      this.pendingSwitch = next;
    }
  };

  private handleMouseDown = (e: MouseEvent): void => {
    if (!this.pointerLocked) return;
    if (e.button === 0) {
      this.mouseLeftDown = true;
      this.fireQueued = true;
      e.preventDefault();
    } else if (e.button === 2) {
      this.mouseRightDown = true;
      e.preventDefault();
    } else if (e.button === 1) {
      if (WEAPONS[this.currentWeapon].hasScopeOverlay && this.adsActiveFraction > 0.5) {
        this.zoomToggleQueued = true;
      }
      e.preventDefault();
    } else if (e.button === 3 || e.button === 4) {
      e.preventDefault();
    }
  };

  private handleMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) this.mouseLeftDown = false;
    else if (e.button === 2) this.mouseRightDown = false;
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

    if (e.code === 'F3' && import.meta.env.DEV) {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onToggleDebug();
      return;
    }

    if (this.pointerLocked) {
      if (e.code !== 'Escape') {
        e.preventDefault();
        e.stopPropagation();
      }
    } else {
      if (
        !this.isTypingInEditableElement(e.target) &&
        e.code !== 'Escape' &&
        e.code !== 'F12' &&
        e.code !== 'F5'
      ) {
        e.preventDefault();
      }
      return;
    }

    const wasDown = this.keysDown.has(e.code);
    this.keysDown.add(e.code);

    if (e.code === 'Tab' && !wasDown) {
      this.callbacks.onScoreboard(true);
    }

    if (!wasDown) {
      if (e.code === this.settings.keybinds.jump) {
        this.jumpQueued = true;
      }
      if (e.code === this.settings.keybinds.reload) {
        this.reloadQueued = true;
      }
      if (e.code === this.settings.keybinds.inspect) {
        this.inspectQueued = true;
      }
      if (e.code === this.settings.keybinds.melee) {
        this.meleeQueued = true;
      }
      if (e.code === this.settings.keybinds.grenade) {
        this.grenadeQueued = true;
      }
      if (e.code === this.settings.keybinds.flashlight) {
        this.callbacks.onToggleFlashlight?.();
      }
      if (e.code === 'KeyG' && this.settings.keybinds.grenade !== 'KeyG') {
        this.callbacks.onInteract?.();
      }
      if (e.code === this.settings.keybinds.slot1) {
        this.pendingSwitch = this.activeLoadout.primary;
      }
      if (e.code === this.settings.keybinds.slot2) {
        this.pendingSwitch = this.activeLoadout.secondary;
      }
      if (e.code === this.settings.keybinds.slot3) {
        this.pendingSwitch = 'knife';
      }
      if (e.code === this.settings.keybinds.slot4) {
        this.pendingSwitch = this.activeLoadout.grenade;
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
    }
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    if (this.pointerLocked && e.code !== 'Escape') {
      e.preventDefault();
      e.stopPropagation();
    }
    if (e.code === 'Tab') this.callbacks.onScoreboard(false);
    this.keysDown.delete(e.code);
  };

  private handleBlur = (): void => {
    this.keysDown.clear();
    this.callbacks.onScoreboard(false);
    this.mouseLeftDown = false;
    this.mouseRightDown = false;
    this.jumpQueued = false;
    this.fireQueued = false;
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
      this.callbacks.onScoreboard(false);
      this.mouseLeftDown = false;
      this.mouseRightDown = false;
      this.jumpQueued = false;
      this.fireQueued = false;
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
    window.removeEventListener('mouseup', this.handleMouseUp, { capture: true });
    window.removeEventListener('auxclick', this.handleAuxClick, { capture: true });
    window.removeEventListener('blur', this.handleBlur);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
    document.removeEventListener('mousemove', this.handleMouseMove);
  }
}
