import { HitZone, MeleeKind, MovementTunables, PlayerState, WEAPONS, WeaponId, WeaponState, len2 } from '../../sim';
import { KillFeedEvent, TeamId } from '../../net/protocol';
import { APP_BUILD_LABEL, APP_VERSION } from '../../version';
import { NetStatusSnapshot } from '../net/NetClient';
import { ClientSettings, formatKeyCode, sanitizePlayerName } from '../settings';

export type MapId = 'tactical' | 'gym';
export type SpawnSide = 'red' | 'blue';

export interface DeathInfo {
  killerName: string;
  killerTeam: TeamId;
  weapon: WeaponId;
  meleeKind?: MeleeKind;
  headshot: boolean;
  damage: number;
  respawnSec: number;
}

interface HitDirEntry {
  el: HTMLDivElement;
  ax: number;
  az: number;
  age: number;
  maxAge: number;
}

export interface HudCallbacks {
  onResume: () => void;
  onPlayFullscreen: () => void;
  onOpenSettings: () => void;
  onOpenTunables: () => void;
  onResetSpawn: () => void;
  onSelectMap: (mapId: MapId) => void;
  onSelectSpawnSide: (side: SpawnSide) => void;
  onChangePlayerName: (name: string) => void;
  onHostRoom: () => void;
  onJoinRoom: (code: string) => void;
  onLeaveRoom: () => void;
  onSwapTeam: () => void;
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
  private readonly damageVignetteEl: HTMLDivElement;
  private readonly hitDirLayerEl: HTMLDivElement;
  private readonly netBadgeEl: HTMLDivElement;
  private readonly killFeedEl: HTMLDivElement;

  // Rich Death Screen overlay
  private readonly deathOverlayEl: HTMLDivElement;
  private readonly deathKillerEl: HTMLDivElement;
  private readonly deathMetaEl: HTMLDivElement;
  private readonly deathTimerEl: HTMLDivElement;
  private readonly deathBarFillEl: HTMLDivElement;

  private readonly healthValEl: HTMLDivElement;
  private readonly healthFillEl: HTMLDivElement;
  private readonly healthTeamLblEl: HTMLDivElement;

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

  // Multiplayer Lobby controls
  private readonly mpStatusEl: HTMLDivElement;
  private readonly mpNameInput: HTMLInputElement;
  private readonly mpCodeInput: HTMLInputElement;
  private readonly mpHostBtn: HTMLButtonElement;
  private readonly mpJoinBtn: HTMLButtonElement;
  private readonly mpRoomBarEl: HTMLDivElement;
  private readonly mpRoomCodeEl: HTMLSpanElement;
  private readonly mpCopyBtn: HTMLButtonElement;
  private readonly mpRosterEl: HTMLDivElement;
  private readonly mpJoinRowEl: HTMLDivElement;

  private settings: ClientSettings;

  private prevVelX = 0;
  private prevVelZ = 0;
  private brakingStartMs: number | null = null;
  private toastHideTimer: number | null = null;
  private hitmarkerHideTimer: number | null = null;

  // Combat feedback state
  private damageFlashAlpha = 0;
  private readonly hitDirs: HitDirEntry[] = [];
  private deathTimerRemaining = 0;
  private deathTimerTotal = 3.0;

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

    // Damage numbers, directional hit arcs & red edge vignette
    this.damageLayerEl = document.createElement('div');
    this.damageLayerEl.className = 'damage-layer';

    this.damageVignetteEl = document.createElement('div');
    this.damageVignetteEl.className = 'damage-vignette';

    this.hitDirLayerEl = document.createElement('div');
    this.hitDirLayerEl.className = 'hit-dir-layer';

    // Top-left version watermark + live net/ping badge
    const versionEl = document.createElement('div');
    versionEl.className = 'hud-version';
    versionEl.textContent = `BSGO ${APP_VERSION}`;

    this.netBadgeEl = document.createElement('div');
    this.netBadgeEl.className = 'hud-net-badge hidden';

    // Top-right hotkey hints + kill feed
    const corners = document.createElement('div');
    corners.className = 'hud-corners';
    corners.innerHTML = `
      <span><span class="hud-key">V</span>Bonk</span>
      <span><span class="hud-key">F3</span>Perf</span>
      <span><span class="hud-key">F4</span>Tunables</span>
      <span><span class="hud-key">ESC</span>Menu</span>
    `;

    this.killFeedEl = document.createElement('div');
    this.killFeedEl.className = 'hud-killfeed';

    // Rich Death Overlay Card
    this.deathOverlayEl = document.createElement('div');
    this.deathOverlayEl.className = 'death-overlay hidden';
    const deathCard = document.createElement('div');
    deathCard.className = 'death-card';
    const deathKicker = document.createElement('div');
    deathKicker.className = 'death-kicker';
    deathKicker.textContent = 'ELIMINATED BY';
    this.deathKillerEl = document.createElement('div');
    this.deathKillerEl.className = 'death-killer';
    this.deathKillerEl.textContent = 'ENEMY';
    this.deathMetaEl = document.createElement('div');
    this.deathMetaEl.className = 'death-meta';
    this.deathMetaEl.textContent = 'AK-VANDAL';
    this.deathTimerEl = document.createElement('div');
    this.deathTimerEl.className = 'death-timer-label';
    this.deathTimerEl.textContent = 'Respawning in 3.0s';
    const deathBarTrack = document.createElement('div');
    deathBarTrack.className = 'death-bar-track';
    this.deathBarFillEl = document.createElement('div');
    this.deathBarFillEl.className = 'death-bar-fill';
    deathBarTrack.appendChild(this.deathBarFillEl);
    deathCard.append(deathKicker, this.deathKillerEl, this.deathMetaEl, this.deathTimerEl, deathBarTrack);
    this.deathOverlayEl.appendChild(deathCard);

    // Counter-strafe stop-time toast
    this.counterStrafeToastEl = document.createElement('div');
    this.counterStrafeToastEl.className = 'counter-strafe-toast';

    // Bottom-left Health Card
    const healthCard = document.createElement('div');
    healthCard.className = 'hud-health';
    const hTop = document.createElement('div');
    hTop.className = 'hud-health-top';
    this.healthTeamLblEl = document.createElement('div');
    this.healthTeamLblEl.className = 'hud-health-lbl';
    this.healthTeamLblEl.textContent = 'HEALTH';
    this.healthValEl = document.createElement('div');
    this.healthValEl.className = 'hud-health-val';
    this.healthValEl.textContent = '100';
    hTop.append(this.healthTeamLblEl, this.healthValEl);

    const hTrack = document.createElement('div');
    hTrack.className = 'hud-health-track';
    this.healthFillEl = document.createElement('div');
    this.healthFillEl.className = 'hud-health-fill';
    hTrack.appendChild(this.healthFillEl);
    healthCard.append(hTop, hTrack);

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

    // Pause / Lobby overlay
    this.pauseOverlayEl = document.createElement('div');
    this.pauseOverlayEl.className = 'pause-overlay';

    const card = document.createElement('div');
    card.className = 'pause-card';
    card.innerHTML = `
      <div class="pause-badge">${APP_VERSION} · ${APP_BUILD_LABEL}</div>
      <h1 class="pause-title">BSGO — Bean FPS</h1>
      <p class="pause-sub">
        Fast 64 Hz movement, wider 112° FOV, 3-lane Tactical Arena, AK-Vandal, Glock-17,
        Knife (3), Quick Melee Bonk (V), and direct WebRTC multiplayer rooms.
      </p>
    `;

    // =========================================================================
    // Multiplayer Room Panel
    // =========================================================================
    const mpPanel = document.createElement('div');
    mpPanel.className = 'mp-panel';

    const mpHeader = document.createElement('div');
    mpHeader.className = 'mp-header';
    const mpTitle = document.createElement('span');
    mpTitle.className = 'mp-title';
    mpTitle.textContent = 'Multiplayer · WebRTC P2P';
    this.mpStatusEl = document.createElement('div');
    this.mpStatusEl.className = 'mp-status';
    this.mpStatusEl.textContent = 'Solo Sandbox';
    mpHeader.append(mpTitle, this.mpStatusEl);

    const nameRow = document.createElement('div');
    nameRow.className = 'mp-row';
    this.mpNameInput = document.createElement('input');
    this.mpNameInput.type = 'text';
    this.mpNameInput.maxLength = 16;
    this.mpNameInput.placeholder = 'Your player name';
    this.mpNameInput.className = 'mp-input';
    this.mpNameInput.value = settings.playerName;
    this.mpNameInput.addEventListener('change', () => {
      const clean = sanitizePlayerName(this.mpNameInput.value);
      this.mpNameInput.value = clean;
      callbacks.onChangePlayerName(clean);
    });

    this.mpHostBtn = document.createElement('button');
    this.mpHostBtn.className = 'btn mp-btn-sm';
    this.mpHostBtn.textContent = 'Host Room';
    this.mpHostBtn.addEventListener('click', () => {
      const clean = sanitizePlayerName(this.mpNameInput.value);
      this.mpNameInput.value = clean;
      callbacks.onChangePlayerName(clean);
      callbacks.onHostRoom();
    });
    nameRow.append(this.mpNameInput, this.mpHostBtn);

    // Join row (hidden once connected)
    this.mpJoinRowEl = document.createElement('div');
    this.mpJoinRowEl.className = 'mp-row';
    this.mpJoinRowEl.style.marginBottom = '0';

    const urlRoomCode = new URLSearchParams(window.location.search).get('room') ?? '';
    this.mpCodeInput = document.createElement('input');
    this.mpCodeInput.type = 'text';
    this.mpCodeInput.maxLength = 6;
    this.mpCodeInput.placeholder = 'ROOM CODE';
    this.mpCodeInput.className = 'mp-input mp-code-input';
    this.mpCodeInput.value = urlRoomCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    this.mpCodeInput.addEventListener('input', () => {
      this.mpCodeInput.value = this.mpCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    });

    this.mpJoinBtn = document.createElement('button');
    this.mpJoinBtn.className = 'btn mp-btn-sm';
    this.mpJoinBtn.textContent = 'Join Room';
    this.mpJoinBtn.addEventListener('click', () => {
      const clean = sanitizePlayerName(this.mpNameInput.value);
      this.mpNameInput.value = clean;
      callbacks.onChangePlayerName(clean);
      callbacks.onJoinRoom(this.mpCodeInput.value);
    });
    this.mpJoinRowEl.append(this.mpCodeInput, this.mpJoinBtn);

    // Active room bar (shown when hosting or joined)
    this.mpRoomBarEl = document.createElement('div');
    this.mpRoomBarEl.className = 'mp-room-bar';
    this.mpRoomBarEl.style.display = 'none';

    this.mpRoomCodeEl = document.createElement('span');
    this.mpRoomCodeEl.className = 'mp-room-code';
    this.mpRoomCodeEl.textContent = '------';

    const roomBtns = document.createElement('div');
    roomBtns.style.display = 'flex';
    roomBtns.style.gap = '6px';

    this.mpCopyBtn = document.createElement('button');
    this.mpCopyBtn.className = 'btn mp-btn-sm';
    this.mpCopyBtn.textContent = 'Copy Invite';
    this.mpCopyBtn.addEventListener('click', () => {
      const code = this.mpRoomCodeEl.textContent ?? '';
      const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${code}`;
      void navigator.clipboard?.writeText(inviteUrl).then(() => {
        this.mpCopyBtn.textContent = 'Copied!';
        window.setTimeout(() => {
          this.mpCopyBtn.textContent = 'Copy Invite';
        }, 1400);
      });
    });

    const swapTeamBtn = document.createElement('button');
    swapTeamBtn.className = 'btn mp-btn-sm';
    swapTeamBtn.textContent = 'Swap Team';
    swapTeamBtn.addEventListener('click', callbacks.onSwapTeam);

    const leaveBtn = document.createElement('button');
    leaveBtn.className = 'btn mp-btn-sm';
    leaveBtn.textContent = 'Leave';
    leaveBtn.addEventListener('click', callbacks.onLeaveRoom);

    roomBtns.append(this.mpCopyBtn, swapTeamBtn, leaveBtn);
    this.mpRoomBarEl.append(this.mpRoomCodeEl, roomBtns);

    this.mpRosterEl = document.createElement('div');
    this.mpRosterEl.className = 'mp-roster';

    mpPanel.append(mpHeader, nameRow, this.mpJoinRowEl, this.mpRoomBarEl, this.mpRosterEl);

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

    card.append(mpPanel, mapRow, actions, this.controlsSummaryEl);
    this.pauseOverlayEl.appendChild(card);

    root.append(
      this.damageVignetteEl,
      this.crosshairEl,
      this.hitmarkerEl,
      this.hitDirLayerEl,
      this.damageLayerEl,
      versionEl,
      this.netBadgeEl,
      corners,
      this.killFeedEl,
      this.deathOverlayEl,
      this.counterStrafeToastEl,
      healthCard,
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

  setMapSelection(mapId: MapId): void {
    this.mapSelectEl.value = mapId;
  }

  setSpawnSideSelection(side: SpawnSide): void {
    this.sideSelectEl.value = side;
  }

  updateNetStatus(status: NetStatusSnapshot): void {
    this.mpStatusEl.textContent = status.statusText;
    this.mpHostBtn.disabled = status.connecting;
    this.mpJoinBtn.disabled = status.connecting;

    const inRoom = status.mode !== 'solo' && status.roomCode !== null;
    this.mpRoomBarEl.style.display = inRoom ? 'flex' : 'none';
    this.mpJoinRowEl.style.display = inRoom ? 'none' : 'flex';
    this.mpHostBtn.style.display = inRoom ? 'none' : 'inline-block';
    this.mapSelectEl.disabled = status.mode === 'client';

    if (inRoom && status.roomCode) {
      this.mpRoomCodeEl.textContent = status.roomCode;
      this.netBadgeEl.classList.remove('hidden');
      const roleTag = status.mode === 'host' ? 'HOST' : 'PEER';
      const pingTag = status.mode === 'host' ? '0 ms' : `${status.pingMs} ms`;
      this.netBadgeEl.textContent = `${roleTag} · ${status.roomCode} · ${status.roster.length}P · ${pingTag}`;
    } else {
      this.netBadgeEl.classList.add('hidden');
    }

    // Roster rows
    this.mpRosterEl.innerHTML = '';
    for (const r of status.roster) {
      const item = document.createElement('div');
      item.className = 'mp-roster-item';
      const left = document.createElement('span');
      const dot = document.createElement('span');
      dot.className = `mp-team-dot ${r.team}`;
      left.appendChild(dot);
      left.append(document.createTextNode(`${r.name}${r.isHost ? ' (HOST)' : ''}`));

      const right = document.createElement('span');
      right.style.color = '#9fb2c9';
      right.textContent = `${r.kills}K / ${r.deaths}D`;
      item.append(left, right);
      this.mpRosterEl.appendChild(item);
    }
  }

  pushKillFeed(event: KillFeedEvent): void {
    const row = document.createElement('div');
    row.className = 'kf-row';

    const atk = document.createElement('span');
    atk.className = event.attackerTeam === 'blue' ? 'kf-blue' : 'kf-red';
    atk.textContent = event.attackerName;

    const wep = document.createElement('span');
    wep.className = 'kf-weapon';
    wep.textContent = event.meleeKind ? event.meleeKind.toUpperCase() : WEAPONS[event.weapon].name;

    const vic = document.createElement('span');
    vic.className = event.victimTeam === 'blue' ? 'kf-blue' : 'kf-red';
    vic.textContent = event.victimName;

    row.append(atk, wep);
    if (event.headshot) {
      const hs = document.createElement('span');
      hs.className = 'kf-hs';
      hs.textContent = '★';
      row.appendChild(hs);
    }
    row.appendChild(vic);

    this.killFeedEl.prepend(row);
    while (this.killFeedEl.children.length > 5) {
      this.killFeedEl.lastElementChild?.remove();
    }
    window.setTimeout(() => row.remove(), 6000);
  }

  triggerDamageTaken(attackerX: number, attackerZ: number, damage: number, isHeadshot: boolean): void {
    // Flash screen-edge crimson vignette (stronger for big hits / headshots)
    const boost = Math.min(1, 0.42 + (damage / 100) * 0.55 + (isHeadshot ? 0.2 : 0));
    this.damageFlashAlpha = Math.max(this.damageFlashAlpha, boost);

    // Spawn directional hit chevron pointing toward attacker world (ax, az)
    const el = document.createElement('div');
    el.className = 'hit-dir-arc';
    this.hitDirLayerEl.appendChild(el);
    this.hitDirs.push({
      el,
      ax: attackerX,
      az: attackerZ,
      age: 0,
      maxAge: 0.95,
    });
    if (this.hitDirs.length > 6) {
      const oldest = this.hitDirs.shift();
      oldest?.el.remove();
    }
  }

  showDeathScreen(info: DeathInfo): void {
    this.deathKillerEl.textContent = info.killerName;
    this.deathKillerEl.className = `death-killer ${info.killerTeam}`;

    const weaponLabel = info.meleeKind ? info.meleeKind.toUpperCase() : WEAPONS[info.weapon].name;
    this.deathMetaEl.innerHTML = info.headshot
      ? `<span>${weaponLabel}</span><span class="hs-tag">★ HEADSHOT</span><span>-${info.damage} HP</span>`
      : `<span>${weaponLabel}</span><span>-${info.damage} HP</span>`;

    this.deathTimerTotal = Math.max(0.5, info.respawnSec);
    this.deathTimerRemaining = this.deathTimerTotal;
    this.deathTimerEl.textContent = `Respawning in ${this.deathTimerRemaining.toFixed(1)}s`;
    this.deathBarFillEl.style.width = '100%';
    this.deathOverlayEl.classList.remove('hidden');
  }

  hideDeathScreen(): void {
    this.deathTimerRemaining = 0;
    this.deathOverlayEl.classList.add('hidden');
  }

  updateCombatFx(frameSec: number, playerX: number, playerZ: number, camYaw: number, hp: number, alive: boolean): void {
    // 1. Decay damage vignette flash + soft low-HP red edge glow when < 35 HP
    this.damageFlashAlpha = Math.max(0, this.damageFlashAlpha - frameSec * 2.1);
    const lowHpBase = alive && hp > 0 && hp < 35 ? ((35 - hp) / 35) * 0.34 : 0;
    const vignetteOpacity = alive ? Math.min(0.95, Math.max(this.damageFlashAlpha, lowHpBase)) : 0;
    this.damageVignetteEl.style.opacity = vignetteOpacity.toFixed(3);

    // 2. Rotate & fade live directional hit chevrons relative to player's live camera yaw
    if (this.hitDirs.length > 0) {
      const fwdX = -Math.sin(camYaw);
      const fwdZ = -Math.cos(camYaw);
      const rightX = Math.cos(camYaw);
      const rightZ = -Math.sin(camYaw);

      for (let i = this.hitDirs.length - 1; i >= 0; i--) {
        const entry = this.hitDirs[i]!;
        entry.age += frameSec;
        if (entry.age >= entry.maxAge) {
          entry.el.remove();
          this.hitDirs.splice(i, 1);
          continue;
        }
        const dx = entry.ax - playerX;
        const dz = entry.az - playerZ;
        const dotFwd = dx * fwdX + dz * fwdZ;
        const dotRight = dx * rightX + dz * rightZ;
        const deg = (Math.atan2(dotRight, dotFwd) * 180) / Math.PI;
        const alpha = 1 - (entry.age / entry.maxAge) ** 1.4;
        entry.el.style.transform = `rotate(${deg.toFixed(1)}deg)`;
        entry.el.style.opacity = alpha.toFixed(3);
      }
    }

    // 3. Death screen live respawn countdown bar
    if (!alive) {
      this.crosshairEl.style.visibility = 'hidden';
      if (this.deathOverlayEl.classList.contains('hidden')) {
        this.deathOverlayEl.classList.remove('hidden');
      }
      this.deathTimerRemaining = Math.max(0, this.deathTimerRemaining - frameSec);
      this.deathTimerEl.textContent =
        this.deathTimerRemaining > 0.05
          ? `Respawning in ${this.deathTimerRemaining.toFixed(1)}s`
          : 'Deploying...';
      const pct = Math.min(100, Math.max(0, (this.deathTimerRemaining / this.deathTimerTotal) * 100));
      this.deathBarFillEl.style.width = `${pct.toFixed(1)}%`;
    } else {
      this.crosshairEl.style.visibility = 'visible';
      if (!this.deathOverlayEl.classList.contains('hidden')) {
        this.deathOverlayEl.classList.add('hidden');
      }
    }
  }

  updateHealthAndNet(hp: number, alive: boolean, team: 'red' | 'blue', inRoom: boolean, pingMs: number, roomCode: string | null, mode: 'solo' | 'host' | 'client', playerCount: number): void {
    const clamped = Math.max(0, Math.min(100, Math.round(hp)));
    this.healthValEl.textContent = String(clamped);
    this.healthFillEl.style.width = `${clamped}%`;
    this.healthFillEl.style.background = clamped > 55 ? '#34d399' : clamped > 25 ? '#fbbf24' : '#f87171';
    this.healthTeamLblEl.textContent = inRoom ? `${team.toUpperCase()} TEAM · HP` : 'HEALTH';
    if (alive && !this.deathOverlayEl.classList.contains('hidden')) {
      this.hideDeathScreen();
    }

    if (inRoom && roomCode) {
      const roleTag = mode === 'host' ? 'HOST' : 'PEER';
      const pingTag = mode === 'host' ? '0 ms' : `${pingMs} ms`;
      this.netBadgeEl.textContent = `${roleTag} · ${roomCode} · ${playerCount}P · ${pingTag}`;
    }
  }

  applySettings(settings: ClientSettings): void {
    this.settings = settings;
    this.mpNameInput.value = settings.playerName;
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
    if (state.grounded && prevSpeed > 5.8 && accel < -25 && this.brakingStartMs === null) {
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
