import { HitZone, MovementTunables, PlayerState, WEAPONS, WeaponState, len2 } from '../../sim';
import { APP_BUILD_LABEL, APP_VERSION } from '../../version';
import { ClientSettings, formatKeyCode } from '../settings';

export type MapId = 'tactical' | 'gym';
export type SpawnSide = 'red' | 'blue';

export interface HudCallbacks {
  onResume: () => void;
  onPlayFullscreen: () => void;
  onOpenSettings: () => void;
  onOpenTunables: () => void;
  onResetSpawn: () => void;
  onSelectMap: (mapId: MapId) => void;
  onSelectSpawnSide: (side: SpawnSide) => void;
}

export class Hud {
  private readonly crosshairEl: HTMLDivElement;
  private readonly chTop: HTMLDivElement;
  private readonly chBottom: HTMLDivElement;
  private readonly chLeft: HTMLDivElement;
  private readonly chRight: HTMLDivElement;
  private readonly chDot: HTMLDivElement;

  private readonly hitmarkerEl: HTMLDivElement;
  private readonly damageLayerEl: HTMLDivElement;

  private readonly speedValEl: HTMLDivElement;
  private readonly stanceValEl: HTMLDivElement;
  private readonly surfaceValEl: HTMLDivElement;
  private readonly accuracyPillEl: HTMLDivElement;
  private readonly counterStrafeToastEl: HTMLDivElement;

  private readonly weaponNameEl: HTMLDivElement;
  private readonly slot1El: HTMLSpanElement;
  private readonly slot2El: HTMLSpanElement;
  private readonly slot3El: HTMLSpanElement;
  private readonly ammoMagEl: HTMLSpanElement;
  private readonly ammoResEl: HTMLSpanElement;
  private readonly reloadTrackEl: HTMLDivElement;
  private readonly reloadFillEl: HTMLDivElement;

  private readonly pauseOverlayEl: HTMLDivElement;
  private readonly controlsSummaryEl: HTMLDivElement;
  private readonly mapSelectEl: HTMLSelectElement;
  private readonly sideSelectEl: HTMLSelectElement;

  private settings: ClientSettings;

  private prevVelX = 0;
  private prevVelZ = 0;
  private brakingStartMs: number | null = null;
  private toastHideTimer: number | null = null;
  private hitmarkerHideTimer: number | null = null;

  constructor(
    root: HTMLElement,
    settings: ClientSettings,
    initialMap: MapId,
    initialSide: SpawnSide,
    callbacks: HudCallbacks,
  ) {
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

    // Hitmarker
    this.hitmarkerEl = document.createElement('div');
    this.hitmarkerEl.className = 'hitmarker';
    this.hitmarkerEl.innerHTML = `
      <span class="hm-tick hm-tl"></span>
      <span class="hm-tick hm-tr"></span>
      <span class="hm-tick hm-bl"></span>
      <span class="hm-tick hm-br"></span>
    `;

    // Damage numbers layer
    this.damageLayerEl = document.createElement('div');
    this.damageLayerEl.className = 'damage-layer';

    // Top-left version watermark
    const versionEl = document.createElement('div');
    versionEl.className = 'hud-version';
    versionEl.textContent = `BSGO ${APP_VERSION}`;

    // Top-right hotkey hints
    const corners = document.createElement('div');
    corners.className = 'hud-corners';
    corners.innerHTML = `
      <span><span class="hud-key">V</span>Bonk</span>
      <span><span class="hud-key">F3</span>Perf</span>
      <span><span class="hud-key">F4</span>Tunables</span>
      <span><span class="hud-key">ESC</span>Menu</span>
    `;

    // Counter-strafe stop-time toast
    this.counterStrafeToastEl = document.createElement('div');
    this.counterStrafeToastEl.className = 'counter-strafe-toast';

    // Bottom-center movement telemetry strip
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

    // Bottom-right Weapon & Ammo card (1: Rifle, 2: Pistol, 3: Knife)
    const weaponCard = document.createElement('div');
    weaponCard.className = 'hud-weapon';

    const wTop = document.createElement('div');
    wTop.className = 'hud-weapon-top';
    this.weaponNameEl = document.createElement('div');
    this.weaponNameEl.className = 'hud-weapon-name';
    this.weaponNameEl.textContent = 'AK-VANDAL';

    const slots = document.createElement('div');
    slots.className = 'hud-weapon-slots';
    this.slot1El = document.createElement('span');
    this.slot1El.className = 'hud-slot active';
    this.slot1El.textContent = '1';
    this.slot2El = document.createElement('span');
    this.slot2El.className = 'hud-slot';
    this.slot2El.textContent = '2';
    this.slot3El = document.createElement('span');
    this.slot3El.className = 'hud-slot';
    this.slot3El.textContent = '3';
    slots.append(this.slot1El, this.slot2El, this.slot3El);
    wTop.append(this.weaponNameEl, slots);

    const ammoRow = document.createElement('div');
    ammoRow.className = 'hud-ammo-row';
    this.ammoMagEl = document.createElement('span');
    this.ammoMagEl.className = 'hud-ammo-mag';
    this.ammoMagEl.textContent = '30';
    this.ammoResEl = document.createElement('span');
    this.ammoResEl.className = 'hud-ammo-reserve';
    this.ammoResEl.textContent = '/ 90';
    ammoRow.append(this.ammoMagEl, this.ammoResEl);

    this.reloadTrackEl = document.createElement('div');
    this.reloadTrackEl.className = 'hud-reload-track';
    this.reloadFillEl = document.createElement('div');
    this.reloadFillEl.className = 'hud-reload-fill';
    this.reloadTrackEl.appendChild(this.reloadFillEl);

    weaponCard.append(wTop, ammoRow, this.reloadTrackEl);

    // Pause / Click-to-play overlay
    this.pauseOverlayEl = document.createElement('div');
    this.pauseOverlayEl.className = 'pause-overlay';

    const card = document.createElement('div');
    card.className = 'pause-card';
    card.innerHTML = `
      <div class="pause-badge">${APP_VERSION} · ${APP_BUILD_LABEL}</div>
      <h1 class="pause-title">BSGO — Bean FPS</h1>
      <p class="pause-sub">
        3-lane tactical arena (Blue &amp; Red spawns, A Industrial, Mid Bridge, B City/Heaven),
        AK-Vandal, Glock-17, Tactical Knife (3), and Quick Melee gun bonk (V).
      </p>
    `;

    // Map & Spawn Side selectors
    const mapRow = document.createElement('div');
    mapRow.className = 'btn-row';
    mapRow.style.marginBottom = '12px';

    this.mapSelectEl = document.createElement('select');
    this.mapSelectEl.className = 'setting-select';
    this.mapSelectEl.style.padding = '8px 10px';
    this.mapSelectEl.innerHTML = `
      <option value="tactical">Map: Tactical Arena (3-Lane)</option>
      <option value="gym">Map: Movement Gym &amp; Range</option>
    `;
    this.mapSelectEl.value = initialMap;
    this.mapSelectEl.addEventListener('change', () => {
      callbacks.onSelectMap(this.mapSelectEl.value as MapId);
    });

    this.sideSelectEl = document.createElement('select');
    this.sideSelectEl.className = 'setting-select';
    this.sideSelectEl.style.padding = '8px 10px';
    this.sideSelectEl.innerHTML = `
      <option value="red">Spawn: Red Side (South)</option>
      <option value="blue">Spawn: Blue Side (North)</option>
    `;
    this.sideSelectEl.value = initialSide;
    this.sideSelectEl.addEventListener('change', () => {
      callbacks.onSelectSpawnSide(this.sideSelectEl.value as SpawnSide);
    });

    mapRow.append(this.mapSelectEl, this.sideSelectEl);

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

    card.append(mapRow, actions, this.controlsSummaryEl);
    this.pauseOverlayEl.appendChild(card);

    root.append(
      this.crosshairEl,
      this.hitmarkerEl,
      this.damageLayerEl,
      versionEl,
      corners,
      this.counterStrafeToastEl,
      bottom,
      weaponCard,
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
    this.updateCrosshair(0.25, true, 0);
    const kb = settings.keybinds;
    this.controlsSummaryEl.innerHTML = `
      <div><strong>LMB / RMB</strong> Fire / ADS (or Slash / Stab)</div>
      <div><strong>${formatKeyCode(kb.slot1)}/${formatKeyCode(kb.slot2)}/${formatKeyCode(kb.slot3)}</strong> AK / Glock / Knife</div>
      <div><strong>${formatKeyCode(kb.melee)}</strong> Quick Melee (Gun Bonk)</div>
      <div><strong>${formatKeyCode(kb.reload)} / ${formatKeyCode(kb.inspect)}</strong> Reload / Inspect</div>
      <div><strong>${formatKeyCode(kb.leanLeft)} / ${formatKeyCode(kb.leanRight)}</strong> Lean (${settings.leanMode})</div>
      <div><strong>${formatKeyCode(kb.resetPos)}</strong> Reset Spawn</div>
    `;
  }

  setPaused(paused: boolean): void {
    this.pauseOverlayEl.classList.toggle('hidden', !paused);
  }

  triggerHitmarker(zone: HitZone, killed: boolean): void {
    this.hitmarkerEl.classList.remove('visible', 'headshot', 'kill');
    void this.hitmarkerEl.offsetWidth;
    this.hitmarkerEl.classList.add('visible');
    if (zone === 'head') this.hitmarkerEl.classList.add('headshot');
    if (killed) this.hitmarkerEl.classList.add('kill');

    if (this.hitmarkerHideTimer !== null) window.clearTimeout(this.hitmarkerHideTimer);
    this.hitmarkerHideTimer = window.setTimeout(() => {
      this.hitmarkerEl.classList.remove('visible', 'headshot', 'kill');
    }, killed ? 190 : 120);
  }

  spawnDamageNumber(screenX: number, screenY: number, damage: number, zone: HitZone, killed: boolean): void {
    const el = document.createElement('div');
    el.className = 'damage-num';
    if (zone === 'head') el.classList.add('headshot');
    if (killed) el.classList.add('kill');
    el.textContent = zone === 'head' ? `-${damage} HS` : `-${damage}`;
    const jitterX = (Math.random() - 0.5) * 18;
    el.style.left = `${screenX + jitterX}px`;
    el.style.top = `${screenY - 12}px`;
    this.damageLayerEl.appendChild(el);
    window.setTimeout(() => el.remove(), 660);
  }

  update(state: PlayerState, weapon: WeaponState, tunables: MovementTunables, nowMs: number): void {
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
    } else if (weapon.adsFraction > 0.5) {
      stance = 'ADS';
    } else if (hSpeed > 0.2 && hSpeed <= tunables.walkSpeed + 0.15) {
      stance = 'WALK';
    } else if (hSpeed > tunables.walkSpeed + 0.15) {
      stance = weapon.active === 'knife' ? 'SPRINT' : 'RUN';
    }
    this.stanceValEl.textContent = stance;
    this.surfaceValEl.textContent = state.groundSurface.toUpperCase();

    // Weapon & ammo HUD
    const spec = WEAPONS[weapon.active];
    const slot = weapon.slots[weapon.active];
    this.weaponNameEl.textContent =
      weapon.reloadTimerSec > 0
        ? 'RELOADING...'
        : weapon.equipTimerSec > 0
          ? 'EQUIPPING...'
          : spec.name;
    this.slot1El.classList.toggle('active', weapon.active === 'rifle');
    this.slot2El.classList.toggle('active', weapon.active === 'pistol');
    this.slot3El.classList.toggle('active', weapon.active === 'knife');

    if (spec.isMeleeOnly) {
      this.ammoMagEl.textContent = 'MELEE';
      this.ammoMagEl.style.fontSize = '20px';
      this.ammoMagEl.classList.remove('low');
      this.ammoResEl.textContent = 'LMB / RMB';
    } else {
      this.ammoMagEl.style.fontSize = '28px';
      this.ammoMagEl.textContent = String(slot.ammoInMag);
      this.ammoMagEl.classList.toggle('low', slot.ammoInMag <= Math.ceil(spec.magSize * 0.22));
      this.ammoResEl.textContent = `/ ${slot.reserveAmmo}`;
    }

    if (weapon.reloadTimerSec > 0 && weapon.reloadDurationSec > 0) {
      const pct = Math.min(100, Math.max(0, (1 - weapon.reloadTimerSec / weapon.reloadDurationSec) * 100));
      this.reloadTrackEl.classList.add('active');
      this.reloadFillEl.style.width = `${pct.toFixed(1)}%`;
    } else {
      this.reloadTrackEl.classList.remove('active');
      this.reloadFillEl.style.width = '0%';
    }

    this.updateCrosshair(weapon.currentSpreadDeg, isAccurate, weapon.adsFraction);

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

  private updateCrosshair(spreadDeg: number, isAccurate: boolean, adsFraction: number): void {
    const ch = this.settings.crosshair;
    this.crosshairEl.style.opacity = String(1 - adsFraction * 0.65);

    const extraDeg = Math.max(0, spreadDeg - 0.3);
    const dynGap = ch.dynamicMovement ? Math.min(34, Math.round(extraDeg * 4.2)) : 0;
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
