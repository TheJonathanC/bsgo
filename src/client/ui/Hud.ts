import { MovementTunables, PlayerState, len2 } from '../../sim';
import { ClientSettings, formatKeyCode } from '../settings';

export interface HudCallbacks {
  onResume: () => void;
  onPlayFullscreen: () => void;
  onOpenSettings: () => void;
  onOpenTunables: () => void;
  onResetSpawn: () => void;
}

export class Hud {
  private readonly crosshairEl: HTMLDivElement;
  private readonly chTop: HTMLDivElement;
  private readonly chBottom: HTMLDivElement;
  private readonly chLeft: HTMLDivElement;
  private readonly chRight: HTMLDivElement;
  private readonly chDot: HTMLDivElement;

  private readonly speedValEl: HTMLDivElement;
  private readonly stanceValEl: HTMLDivElement;
  private readonly surfaceValEl: HTMLDivElement;
  private readonly accuracyPillEl: HTMLDivElement;
  private readonly counterStrafeToastEl: HTMLDivElement;
  private readonly pauseOverlayEl: HTMLDivElement;
  private readonly controlsSummaryEl: HTMLDivElement;

  private settings: ClientSettings;

  // Counter-strafe stop-time tracker (measures real ms from direction reversal to <= accurate threshold)
  private prevVelX = 0;
  private prevVelZ = 0;
  private brakingStartMs: number | null = null;
  private toastHideTimer: number | null = null;

  constructor(root: HTMLElement, settings: ClientSettings, callbacks: HudCallbacks) {
    this.settings = settings;

    // Crosshair
    this.crosshairEl = document.createElement('div');
    this.crosshairEl.className = 'crosshair';
    this.chTop = this.makeChPart('ch-line');
    this.chBottom = this.makeChPart('ch-line');
    this.chLeft = this.makeChPart('ch-line');
    this.chRight = this.makeChPart('ch-line');
    this.chDot = this.makeChPart('ch-dot');
    this.crosshairEl.append(this.chTop, this.chBottom, this.chLeft, this.chRight, this.chDot);

    // Top-right hotkey hints
    const corners = document.createElement('div');
    corners.className = 'hud-corners';
    corners.innerHTML = `
      <span><span class="hud-key">F3</span>Perf</span>
      <span><span class="hud-key">F4</span>Tunables</span>
      <span><span class="hud-key">ESC</span>Menu</span>
    `;

    // Counter-strafe stop-time toast
    this.counterStrafeToastEl = document.createElement('div');
    this.counterStrafeToastEl.className = 'counter-strafe-toast';

    // Bottom minimal movement telemetry strip
    const bottom = document.createElement('div');
    bottom.className = 'hud-bottom';

    const speedMetric = document.createElement('div');
    speedMetric.className = 'hud-metric';
    this.speedValEl = document.createElement('div');
    this.speedValEl.className = 'hud-metric-val';
    this.speedValEl.textContent = '0.00';
    const speedLbl = document.createElement('div');
    speedLbl.className = 'hud-metric-lbl';
    speedLbl.textContent = 'm/s';
    speedMetric.append(this.speedValEl, speedLbl);

    const stanceMetric = document.createElement('div');
    stanceMetric.className = 'hud-metric';
    this.stanceValEl = document.createElement('div');
    this.stanceValEl.className = 'hud-metric-val';
    this.stanceValEl.style.fontSize = '14px';
    this.stanceValEl.textContent = 'STAND';
    const stanceLbl = document.createElement('div');
    stanceLbl.className = 'hud-metric-lbl';
    stanceLbl.textContent = 'stance';
    stanceMetric.append(this.stanceValEl, stanceLbl);

    const surfaceMetric = document.createElement('div');
    surfaceMetric.className = 'hud-metric';
    this.surfaceValEl = document.createElement('div');
    this.surfaceValEl.className = 'hud-metric-val';
    this.surfaceValEl.style.fontSize = '14px';
    this.surfaceValEl.textContent = 'CONCRETE';
    const surfaceLbl = document.createElement('div');
    surfaceLbl.className = 'hud-metric-lbl';
    surfaceLbl.textContent = 'surface';
    surfaceMetric.append(this.surfaceValEl, surfaceLbl);

    this.accuracyPillEl = document.createElement('div');
    this.accuracyPillEl.className = 'hud-pill accurate';
    this.accuracyPillEl.textContent = 'ACCURATE';

    const div1 = document.createElement('div');
    div1.className = 'hud-divider';
    const div2 = document.createElement('div');
    div2.className = 'hud-divider';
    const div3 = document.createElement('div');
    div3.className = 'hud-divider';

    bottom.append(speedMetric, div1, this.accuracyPillEl, div2, stanceMetric, div3, surfaceMetric);

    // Pause / Click-to-play overlay
    this.pauseOverlayEl = document.createElement('div');
    this.pauseOverlayEl.className = 'pause-overlay';

    const card = document.createElement('div');
    card.className = 'pause-card';
    card.innerHTML = `
      <div class="pause-badge">Phase 1 · Movement Test Gym</div>
      <h1 class="pause-title">BSGO — Bean FPS</h1>
      <p class="pause-sub">
        64 Hz deterministic movement sandbox. Test counter-strafing, midair strafing,
        stairs &amp; curbs, 46° ramp limits, crouch-jumps, low ceilings, and Q/E leaning.
      </p>
    `;

    const actions = document.createElement('div');
    actions.className = 'pause-actions';

    const fullscreenBtn = document.createElement('button');
    fullscreenBtn.className = 'btn btn-primary';
    fullscreenBtn.textContent = 'Play Fullscreen (Locks Browser Shortcuts)';
    fullscreenBtn.addEventListener('click', callbacks.onPlayFullscreen);

    const resumeBtn = document.createElement('button');
    resumeBtn.className = 'btn';
    resumeBtn.textContent = 'Play Windowed (Lock Mouse)';
    resumeBtn.addEventListener('click', callbacks.onResume);

    const row = document.createElement('div');
    row.className = 'btn-row';

    const settingsBtn = document.createElement('button');
    settingsBtn.className = 'btn';
    settingsBtn.textContent = 'Settings & Keybinds';
    settingsBtn.addEventListener('click', callbacks.onOpenSettings);

    const tunablesBtn = document.createElement('button');
    tunablesBtn.className = 'btn';
    tunablesBtn.textContent = 'Live Tunables (F4)';
    tunablesBtn.addEventListener('click', callbacks.onOpenTunables);

    row.append(settingsBtn, tunablesBtn);

    const resetBtn = document.createElement('button');
    resetBtn.className = 'btn';
    resetBtn.textContent = 'Reset to Spawn';
    resetBtn.addEventListener('click', () => {
      callbacks.onResetSpawn();
      callbacks.onResume();
    });

    actions.append(fullscreenBtn, resumeBtn, row, resetBtn);

    this.controlsSummaryEl = document.createElement('div');
    this.controlsSummaryEl.className = 'controls-summary';

    card.append(actions, this.controlsSummaryEl);
    this.pauseOverlayEl.appendChild(card);

    root.append(
      this.crosshairEl,
      corners,
      this.counterStrafeToastEl,
      bottom,
      this.pauseOverlayEl,
    );

    this.applySettings(settings);
  }

  private makeChPart(className: string): HTMLDivElement {
    const el = document.createElement('div');
    el.className = className;
    return el;
  }

  applySettings(settings: ClientSettings): void {
    this.settings = settings;
    this.updateCrosshair(0, true);
    const kb = settings.keybinds;
    this.controlsSummaryEl.innerHTML = `
      <div><strong>${formatKeyCode(kb.forward)}${formatKeyCode(kb.left)}${formatKeyCode(kb.backward)}${formatKeyCode(kb.right)}</strong> Move</div>
      <div><strong>${formatKeyCode(kb.jump)}</strong> Jump</div>
      <div><strong>${formatKeyCode(kb.crouch)}</strong> Crouch (${settings.crouchMode})</div>
      <div><strong>${formatKeyCode(kb.walk)}</strong> Walk (silent)</div>
      <div><strong>${formatKeyCode(kb.leanLeft)} / ${formatKeyCode(kb.leanRight)}</strong> Lean (${settings.leanMode})</div>
      <div><strong>${formatKeyCode(kb.resetPos)}</strong> Reset Spawn</div>
    `;
  }

  setPaused(paused: boolean): void {
    this.pauseOverlayEl.classList.toggle('hidden', !paused);
  }

  update(state: PlayerState, tunables: MovementTunables, nowMs: number): void {
    const hSpeed = len2(state.vx, state.vz);
    this.speedValEl.textContent = hSpeed.toFixed(2);

    const isAccurate = state.grounded && hSpeed <= tunables.accurateSpeedThreshold;
    this.accuracyPillEl.textContent = isAccurate ? 'ACCURATE' : state.grounded ? 'MOVING' : 'AIRBORNE';
    this.accuracyPillEl.classList.toggle('accurate', isAccurate);
    this.accuracyPillEl.classList.toggle('moving', !isAccurate);

    let stance = 'STAND';
    if (!state.grounded) stance = state.crouchFraction > 0.3 ? 'AIR CROUCH' : 'AIR';
    else if (state.crouchFraction > 0.3) stance = 'CROUCH';
    else if (Math.abs(state.leanEffective) > 0.1) {
      stance = state.leanEffective > 0 ? 'LEAN R' : 'LEAN L';
    } else if (hSpeed > 0.2 && hSpeed <= tunables.walkSpeed + 0.15) {
      stance = 'WALK';
    } else if (hSpeed > tunables.walkSpeed + 0.15) {
      stance = 'RUN';
    }
    this.stanceValEl.textContent = stance;
    this.surfaceValEl.textContent = state.groundSurface.toUpperCase();

    // Dynamic crosshair spread preview
    const spreadFrac = !state.grounded
      ? 1.6
      : Math.min(1, Math.max(0, (hSpeed - tunables.accurateSpeedThreshold) / tunables.runSpeed));
    this.updateCrosshair(spreadFrac, isAccurate);

    // Measure counter-strafe stop time when rapidly braking from > 5.0 m/s to <= accurate threshold
    const prevSpeed = len2(this.prevVelX, this.prevVelZ);
    const accel = (hSpeed - prevSpeed) * 60;
    if (state.grounded && prevSpeed > 5.2 && accel < -25 && this.brakingStartMs === null) {
      this.brakingStartMs = nowMs;
    }
    if (this.brakingStartMs !== null) {
      if (!state.grounded || hSpeed > prevSpeed + 0.5) {
        this.brakingStartMs = null;
      } else if (hSpeed <= tunables.accurateSpeedThreshold + 0.25) {
        const stopMs = Math.round(nowMs - this.brakingStartMs);
        this.brakingStartMs = null;
        if (stopMs >= 30 && stopMs <= 260) {
          this.showCounterStrafeToast(stopMs);
        }
      }
    }
    this.prevVelX = state.vx;
    this.prevVelZ = state.vz;
  }

  private showCounterStrafeToast(ms: number): void {
    this.counterStrafeToastEl.textContent = `COUNTER-STRAFE STOP · ${ms} ms`;
    this.counterStrafeToastEl.classList.add('visible');
    if (this.toastHideTimer !== null) window.clearTimeout(this.toastHideTimer);
    this.toastHideTimer = window.setTimeout(() => {
      this.counterStrafeToastEl.classList.remove('visible');
    }, 1100);
  }

  private updateCrosshair(spreadFrac: number, isAccurate: boolean): void {
    const ch = this.settings.crosshair;
    const dynGap = ch.dynamicMovement ? Math.round(spreadFrac * 18) : 0;
    const gap = ch.gap + dynGap;
    const len = ch.length;
    const thick = ch.thickness;
    const shadow = ch.outline ? '0 0 0 1px rgba(0,0,0,0.85)' : 'none';
    const color = ch.color;

    const styleLine = (el: HTMLDivElement, x: number, y: number, w: number, h: number): void => {
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      el.style.background = color;
      el.style.boxShadow = shadow;
      el.style.transform = `translate(${x}px, ${y}px)`;
      el.style.opacity = isAccurate ? '1' : '0.88';
    };

    styleLine(this.chTop, -thick / 2, -(gap + len), thick, len);
    styleLine(this.chBottom, -thick / 2, gap, thick, len);
    styleLine(this.chLeft, -(gap + len), -thick / 2, len, thick);
    styleLine(this.chRight, gap, -thick / 2, len, thick);

    this.chDot.style.display = ch.dot ? 'block' : 'none';
    if (ch.dot) {
      const d = Math.max(2, thick);
      styleLine(this.chDot, -d / 2, -d / 2, d, d);
    }
  }
}
