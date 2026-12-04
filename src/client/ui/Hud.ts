import {
  GRENADE_WEAPONS,
  HitZone,
  MapPresetId,
  MeleeKind,
  MovementTunables,
  PRIMARY_WEAPONS,
  PickupKind,
  PlayerLoadout,
  PlayerState,
  SECONDARY_WEAPONS,
  WEAPONS,
  WeaponId,
  WeaponState,
  World,
  isSniperScopeActive,
  len2,
} from '../../sim';
import {
  GAME_MODES,
  GUN_GAME_LADDER,
  MatchStateSnapshot,
  isTeamMode,
} from '../../host/modes';
import { KillFeedEvent, RosterEntry, TeamId } from '../../net/protocol';
import { APP_VERSION } from '../../version';
import { NetStatusSnapshot } from '../net/NetClient';
import { ClientSettings, formatKeyCode, sanitizePlayerName } from '../settings';

export type MapId = MapPresetId;

export interface DeathInfo {
  killerName: string;
  killerTeam: TeamId;
  weapon: WeaponId;
  meleeKind?: MeleeKind;
  headshot: boolean;
  backstab?: boolean;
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
  onPlay: () => void;
  onOpenSettings: () => void;
  onSelectMap: (mapId: MapId) => void;
  onChangePlayerName: (name: string) => void;
  onChangeLoadout: (loadout: PlayerLoadout) => void;
  onHostRoom: () => void;
  onJoinRoom: (code: string) => void;
  onLeaveRoom: () => void;
  onSwapTeam: () => void;
}

const MAP_LABELS: Record<MapId, string> = {
  tactical: 'Arena',
  seeded: 'Seeded',
  gym: 'Range',
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function weaponLabel(weapon: WeaponId, meleeKind?: MeleeKind): string {
  if (meleeKind && meleeKind !== 'none') return WEAPONS.knife.name;
  return WEAPONS[weapon].name;
}

export class Hud {
  // Crosshair, scope & combat overlays
  private readonly crosshairEl: HTMLDivElement;
  private readonly chTop: HTMLDivElement;
  private readonly chBottom: HTMLDivElement;
  private readonly chLeft: HTMLDivElement;
  private readonly chRight: HTMLDivElement;
  private readonly chDot: HTMLDivElement;
  private readonly scopeOverlayEl: HTMLDivElement;
  private readonly scopeZoomEl: HTMLDivElement;
  private readonly flashOverlayEl: HTMLDivElement;
  private readonly hitmarkerEl: HTMLDivElement;
  private readonly meleeChargeTrackEl: HTMLDivElement;
  private readonly meleeChargeFillEl: HTMLDivElement;
  private readonly grenadeCookEl: HTMLDivElement;
  private readonly grenadeCookTrackEl: HTMLDivElement;
  private readonly grenadeCookFillEl: HTMLDivElement;
  private readonly grenadeCookHintEl: HTMLDivElement;
  private readonly armoryPromptEl: HTMLDivElement;
  private readonly flashlightBadgeEl: HTMLDivElement;
  private readonly damageVignetteEl: HTMLDivElement;
  private readonly hitDirLayerEl: HTMLDivElement;

  // In-game HUD
  private readonly hudEl: HTMLDivElement;
  private readonly healthEl: HTMLDivElement;
  private readonly healthLabelEl: HTMLDivElement;
  private readonly healthValEl: HTMLDivElement;
  private readonly healthFillEl: HTMLDivElement;
  private readonly weaponNameEl: HTMLDivElement;
  private readonly slotEls: Record<1 | 2 | 3 | 4, HTMLSpanElement>;
  private readonly ammoRowEl: HTMLDivElement;
  private readonly ammoMagEl: HTMLSpanElement;
  private readonly ammoResEl: HTMLSpanElement;
  private readonly reloadHintEl: HTMLDivElement;
  private readonly reloadTrackEl: HTMLDivElement;
  private readonly reloadFillEl: HTMLDivElement;
  private readonly scoreEl: HTMLDivElement;
  private readonly scoreRedEl: HTMLSpanElement;
  private readonly scoreBlueEl: HTMLSpanElement;
  private readonly matchModeEl: HTMLSpanElement;
  private readonly matchClockEl: HTMLSpanElement;
  private readonly matchObjEl: HTMLDivElement;
  private readonly centerBannerEl: HTMLDivElement;
  private readonly pickupToastEl: HTMLDivElement;
  private readonly pingWarnEl: HTMLDivElement;
  private readonly killFeedEl: HTMLDivElement;

  // Death screen
  private readonly deathOverlayEl: HTMLDivElement;
  private readonly deathKillerEl: HTMLSpanElement;
  private readonly deathMetaEl: HTMLDivElement;
  private readonly deathTimerEl: HTMLDivElement;

  // Scoreboard (hold Tab)
  private readonly scoreboardEl: HTMLDivElement;
  private readonly scoreboardBodyEl: HTMLDivElement;
  private readonly scoreboardCodeEl: HTMLSpanElement;

  // Menu
  private readonly menuEl: HTMLDivElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly nameInput: HTMLInputElement;
  private readonly mapRowEl: HTMLDivElement;
  private readonly mapButtons = new Map<MapId, HTMLButtonElement>();
  private readonly loadoutButtons = new Map<string, HTMLButtonElement>();
  private readonly lobbyEl: HTMLDivElement;
  private readonly roomEl: HTMLDivElement;
  private readonly roomCodeEl: HTMLSpanElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly rosterEl: HTMLDivElement;
  private readonly hostBtn: HTMLButtonElement;
  private readonly joinBtn: HTMLButtonElement;
  private readonly codeInput: HTMLInputElement;
  private readonly statusEl: HTMLDivElement;
  private readonly controlsEl: HTMLDivElement;

  private settings: ClientSettings;
  private started = false;
  private paused = true;
  private scoreboardHeld = false;
  private inRoom = false;
  private localPlayerId = 1;
  private roomCode: string | null = null;
  private roster: RosterEntry[] = [];

  private hitmarkerHideTimer: number | null = null;
  private damageFlashAlpha = 0;
  private flashBlindTimer = 0;
  private flashBlindMax = 1;
  private readonly hitDirs: HitDirEntry[] = [];
  private deathTimerRemaining = 0;

  constructor(root: HTMLElement, settings: ClientSettings, initialMap: MapId, callbacks: HudCallbacks) {
    this.settings = settings;

    // ---------------------------------------------------------------------
    // Crosshair & hit feedback
    // ---------------------------------------------------------------------
    this.crosshairEl = el('div', 'crosshair');
    this.chTop = el('div', 'ch-line');
    this.chBottom = el('div', 'ch-line');
    this.chLeft = el('div', 'ch-line');
    this.chRight = el('div', 'ch-line');
    this.chDot = el('div', 'ch-dot');
    this.crosshairEl.append(this.chTop, this.chBottom, this.chLeft, this.chRight, this.chDot);

    this.scopeOverlayEl = el('div', 'scope-overlay hidden');
    this.scopeOverlayEl.innerHTML = `
      <svg class="scope-svg" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid slice">
        <defs>
          <mask id="bsgo-scope-mask">
            <rect width="1000" height="1000" fill="white"/>
            <circle cx="500" cy="500" r="340" fill="black"/>
          </mask>
        </defs>
        <rect width="1000" height="1000" fill="#05070a" mask="url(#bsgo-scope-mask)"/>
        <circle cx="500" cy="500" r="340" fill="none" stroke="rgba(18,22,28,0.95)" stroke-width="10"/>
        <line x1="160" y1="500" x2="840" y2="500" stroke="rgba(12,15,20,0.92)" stroke-width="1.6"/>
        <line x1="500" y1="160" x2="500" y2="840" stroke="rgba(12,15,20,0.92)" stroke-width="1.6"/>
        <line x1="160" y1="500" x2="365" y2="500" stroke="#0b0d10" stroke-width="5"/>
        <line x1="635" y1="500" x2="840" y2="500" stroke="#0b0d10" stroke-width="5"/>
        <line x1="500" y1="635" x2="500" y2="840" stroke="#0b0d10" stroke-width="5"/>
        <g stroke="rgba(12,15,20,0.9)" stroke-width="2">
          <line x1="420" y1="493" x2="420" y2="507"/><line x1="460" y1="495" x2="460" y2="505"/>
          <line x1="540" y1="495" x2="540" y2="505"/><line x1="580" y1="493" x2="580" y2="507"/>
          <line x1="493" y1="420" x2="507" y2="420"/><line x1="495" y1="460" x2="505" y2="460"/>
          <line x1="495" y1="540" x2="505" y2="540"/><line x1="493" y1="580" x2="507" y2="580"/>
        </g>
        <circle cx="500" cy="500" r="2.2" fill="#ff3b47"/>
      </svg>
    `;
    this.scopeZoomEl = el('div', 'scope-zoom', '2.6×');
    this.scopeOverlayEl.appendChild(this.scopeZoomEl);

    this.flashOverlayEl = el('div', 'flash-overlay');

    this.hitmarkerEl = el('div', 'hitmarker');
    for (const pos of ['tl', 'tr', 'bl', 'br']) {
      this.hitmarkerEl.appendChild(el('span', `hm-tick hm-${pos}`));
    }

    this.meleeChargeTrackEl = el('div', 'melee-charge');
    this.meleeChargeFillEl = el('div', 'melee-charge-fill');
    this.meleeChargeTrackEl.appendChild(this.meleeChargeFillEl);

    this.grenadeCookEl = el('div', 'grenade-cook');
    this.grenadeCookTrackEl = el('div', 'grenade-cook-track');
    this.grenadeCookFillEl = el('div', 'grenade-cook-fill');
    this.grenadeCookTrackEl.appendChild(this.grenadeCookFillEl);
    this.grenadeCookHintEl = el('div', 'grenade-cook-hint');
    this.grenadeCookEl.append(this.grenadeCookTrackEl, this.grenadeCookHintEl);

    this.armoryPromptEl = el('div', 'armory-prompt hidden');

    this.flashlightBadgeEl = el('div', 'hud-flashlight hidden', '[T] FLASHLIGHT OFF');

    this.damageVignetteEl = el('div', 'damage-vignette');
    this.hitDirLayerEl = el('div', 'hit-dir-layer');

    // ---------------------------------------------------------------------
    // In-game HUD
    // ---------------------------------------------------------------------
    this.hudEl = el('div', 'hud');

    // Health — bottom left
    this.healthEl = el('div', 'hud-health');
    this.healthLabelEl = el('div', 'hud-kicker', 'HP');
    this.healthValEl = el('div', 'hud-health-val', '100');
    const healthTrack = el('div', 'hud-bar');
    this.healthFillEl = el('div', 'hud-bar-fill');
    healthTrack.appendChild(this.healthFillEl);
    this.healthEl.append(this.flashlightBadgeEl, this.healthLabelEl, this.healthValEl, healthTrack);

    // Weapon & ammo — bottom right
    const weaponEl = el('div', 'hud-weapon');
    const weaponHead = el('div', 'hud-weapon-head');
    this.weaponNameEl = el('div', 'hud-kicker');
    const slotsEl = el('div', 'hud-slots');
    this.slotEls = {
      1: el('span', 'hud-slot', '1'),
      2: el('span', 'hud-slot', '2'),
      3: el('span', 'hud-slot', '3'),
      4: el('span', 'hud-slot', '4'),
    };
    slotsEl.append(this.slotEls[1], this.slotEls[2], this.slotEls[3], this.slotEls[4]);
    weaponHead.append(this.weaponNameEl, slotsEl);
    this.ammoRowEl = el('div', 'hud-ammo');
    this.ammoMagEl = el('span', 'hud-ammo-mag', '30');
    this.ammoResEl = el('span', 'hud-ammo-res', '90');
    this.ammoRowEl.append(this.ammoMagEl, this.ammoResEl);
    this.reloadHintEl = el('div', 'hud-reload-hint');
    this.reloadTrackEl = el('div', 'hud-bar hud-reload');
    this.reloadFillEl = el('div', 'hud-bar-fill');
    this.reloadTrackEl.appendChild(this.reloadFillEl);
    weaponEl.append(weaponHead, this.ammoRowEl, this.reloadTrackEl, this.reloadHintEl);

    // Top-center match header (mode badge + clock + score + mode objective pill)
    const matchWrap = el('div', 'hud-match-top');
    this.scoreEl = el('div', 'hud-score hidden');
    this.matchModeEl = el('span', 'hud-mode-badge', 'TDM');
    this.scoreRedEl = el('span', 'score-red', '0');
    this.matchClockEl = el('span', 'hud-clock', '10:00');
    this.scoreBlueEl = el('span', 'score-blue', '0');
    this.scoreEl.append(
      this.matchModeEl,
      this.scoreRedEl,
      this.matchClockEl,
      this.scoreBlueEl,
    );
    this.matchObjEl = el('div', 'hud-obj-pill hidden');
    matchWrap.append(this.scoreEl, this.matchObjEl);

    // Center countdown / round banner & pickup toast
    this.centerBannerEl = el('div', 'hud-center-banner hidden');
    this.pickupToastEl = el('div', 'hud-pickup-toast hidden');

    // Connection warning — top left, only when ping is bad
    this.pingWarnEl = el('div', 'hud-ping hidden');

    // Kill feed — top right
    this.killFeedEl = el('div', 'hud-killfeed');

    this.hudEl.append(
      this.healthEl,
      weaponEl,
      matchWrap,
      this.centerBannerEl,
      this.pickupToastEl,
      this.pingWarnEl,
      this.killFeedEl,
    );

    // ---------------------------------------------------------------------
    // Death screen
    // ---------------------------------------------------------------------
    this.deathOverlayEl = el('div', 'death hidden');
    const deathInner = el('div', 'death-inner');
    const deathTitle = el('div', 'death-title');
    deathTitle.append(document.createTextNode('Killed by '));
    this.deathKillerEl = el('span', 'death-killer');
    deathTitle.appendChild(this.deathKillerEl);
    this.deathMetaEl = el('div', 'death-meta');
    this.deathTimerEl = el('div', 'death-timer');
    deathInner.append(deathTitle, this.deathMetaEl, this.deathTimerEl);
    this.deathOverlayEl.appendChild(deathInner);

    // ---------------------------------------------------------------------
    // Scoreboard
    // ---------------------------------------------------------------------
    this.scoreboardEl = el('div', 'scoreboard hidden');
    const sbHead = el('div', 'sb-head');
    sbHead.append(el('span', 'sb-title', 'Scoreboard'));
    this.scoreboardCodeEl = el('span', 'sb-code');
    sbHead.appendChild(this.scoreboardCodeEl);
    this.scoreboardBodyEl = el('div', 'sb-body');
    this.scoreboardEl.append(sbHead, this.scoreboardBodyEl);

    // ---------------------------------------------------------------------
    // Menu
    // ---------------------------------------------------------------------
    this.menuEl = el('div', 'menu');
    const panel = el('div', 'menu-panel');

    const brand = el('h1', 'menu-brand', 'BSGO');

    // Name
    this.nameInput = el('input', 'field');
    this.nameInput.type = 'text';
    this.nameInput.maxLength = 16;
    this.nameInput.placeholder = 'Name';
    this.nameInput.spellcheck = false;
    this.nameInput.value = settings.playerName;
    const commitName = (): void => {
      const clean = sanitizePlayerName(this.nameInput.value);
      this.nameInput.value = clean;
      callbacks.onChangePlayerName(clean);
    };
    this.nameInput.addEventListener('change', commitName);

    // Play / Resume
    this.playBtn = el('button', 'btn btn-primary btn-lg', 'Play');
    this.playBtn.addEventListener('click', () => {
      commitName();
      callbacks.onPlay();
    });

    // Map selector (solo + host only)
    this.mapRowEl = el('div', 'segmented');
    for (const id of Object.keys(MAP_LABELS) as MapId[]) {
      const b = el('button', 'seg', MAP_LABELS[id]);
      b.addEventListener('click', () => callbacks.onSelectMap(id));
      this.mapButtons.set(id, b);
      this.mapRowEl.appendChild(b);
    }
    this.setMapSelection(initialMap);

    // Quick Loadout selector (Primary / Secondary / Grenade)
    const loadoutSection = el('div', 'menu-section loadout-mini');
    loadoutSection.appendChild(el('div', 'menu-label', 'Loadout'));

    const buildLoadoutRow = <T extends string>(
      groupKey: 'primary' | 'secondary' | 'grenade',
      items: readonly T[],
      labelFn: (id: T) => string,
    ): HTMLDivElement => {
      const row = el('div', 'segmented segmented-compact');
      for (const item of items) {
        const b = el('button', 'seg seg-sm', labelFn(item));
        b.addEventListener('click', () => {
          const next: PlayerLoadout = { ...this.settings.loadout, [groupKey]: item };
          this.settings.loadout = next;
          this.syncLoadoutButtons(next);
          callbacks.onChangeLoadout(next);
        });
        this.loadoutButtons.set(`${groupKey}:${item}`, b);
        row.appendChild(b);
      }
      return row;
    };

    loadoutSection.append(
      buildLoadoutRow('primary', PRIMARY_WEAPONS, (id) =>
        id === 'remington870' ? '870' : WEAPONS[id].name,
      ),
      buildLoadoutRow('secondary', SECONDARY_WEAPONS, (id) =>
        id === 'deagle' ? 'Deagle' : 'Glock 17',
      ),
      buildLoadoutRow('grenade', GRENADE_WEAPONS, (id) =>
        id === 'frag' ? 'Frag' : id === 'smoke' ? 'Smoke' : 'Flash',
      ),
    );
    this.syncLoadoutButtons(settings.loadout);

    // Lobby: host / join (shown when not in a room)
    this.lobbyEl = el('div', 'menu-section');
    this.hostBtn = el('button', 'btn', 'Host game');
    this.hostBtn.addEventListener('click', () => {
      commitName();
      callbacks.onHostRoom();
    });
    const joinRow = el('div', 'join-row');
    this.codeInput = el('input', 'field field-code');
    this.codeInput.type = 'text';
    this.codeInput.maxLength = 6;
    this.codeInput.placeholder = 'Code';
    this.codeInput.spellcheck = false;
    const urlRoomCode = new URLSearchParams(window.location.search).get('room') ?? '';
    this.codeInput.value = urlRoomCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    this.codeInput.addEventListener('input', () => {
      this.codeInput.value = this.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    });
    this.codeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.joinBtn.click();
    });
    this.joinBtn = el('button', 'btn', 'Join');
    this.joinBtn.addEventListener('click', () => {
      commitName();
      callbacks.onJoinRoom(this.codeInput.value);
    });
    joinRow.append(this.codeInput, this.joinBtn);
    this.lobbyEl.append(el('div', 'menu-label', 'Multiplayer'), this.hostBtn, joinRow);

    // Room (shown when hosting or joined)
    this.roomEl = el('div', 'menu-section hidden');
    const roomHead = el('div', 'room-head');
    const roomCodeWrap = el('div', 'room-code-wrap');
    roomCodeWrap.append(el('span', 'menu-label', 'Room'));
    this.roomCodeEl = el('span', 'room-code', '------');
    roomCodeWrap.appendChild(this.roomCodeEl);
    this.copyBtn = el('button', 'btn btn-sm', 'Copy invite');
    this.copyBtn.addEventListener('click', () => {
      if (!this.roomCode) return;
      const url = `${window.location.origin}${window.location.pathname}?room=${this.roomCode}`;
      void navigator.clipboard?.writeText(url).then(() => {
        this.copyBtn.textContent = 'Copied';
        window.setTimeout(() => {
          this.copyBtn.textContent = 'Copy invite';
        }, 1400);
      });
    });
    roomHead.append(roomCodeWrap, this.copyBtn);
    this.rosterEl = el('div', 'roster');
    const roomActions = el('div', 'btn-pair');
    const swapBtn = el('button', 'btn btn-sm', 'Switch team');
    swapBtn.addEventListener('click', callbacks.onSwapTeam);
    const leaveBtn = el('button', 'btn btn-sm btn-danger', 'Leave');
    leaveBtn.addEventListener('click', callbacks.onLeaveRoom);
    roomActions.append(swapBtn, leaveBtn);
    this.roomEl.append(roomHead, this.rosterEl, roomActions);

    this.statusEl = el('div', 'menu-status');

    // Footer
    const footer = el('div', 'menu-footer');
    const settingsBtn = el('button', 'btn btn-ghost', 'Settings');
    settingsBtn.addEventListener('click', callbacks.onOpenSettings);
    footer.append(settingsBtn);

    panel.append(
      brand,
      this.nameInput,
      this.playBtn,
      this.mapRowEl,
      loadoutSection,
      this.lobbyEl,
      this.roomEl,
      this.statusEl,
      footer,
    );

    this.controlsEl = el('div', 'menu-controls');
    const version = el('div', 'menu-version', APP_VERSION);

    this.menuEl.append(panel, this.controlsEl, version);

    root.append(
      this.scopeOverlayEl,
      this.damageVignetteEl,
      this.flashOverlayEl,
      this.crosshairEl,
      this.hitmarkerEl,
      this.meleeChargeTrackEl,
      this.grenadeCookEl,
      this.armoryPromptEl,
      this.hitDirLayerEl,
      this.hudEl,
      this.deathOverlayEl,
      this.scoreboardEl,
      this.menuEl,
    );

    this.applySettings(settings);
    this.setPaused(true);
  }

  private syncLoadoutButtons(loadout: PlayerLoadout): void {
    for (const [key, btn] of this.loadoutButtons) {
      const [group, id] = key.split(':') as ['primary' | 'secondary' | 'grenade', string];
      btn.classList.toggle('active', loadout[group] === id);
    }
  }

  // -----------------------------------------------------------------------
  // Menu state
  // -----------------------------------------------------------------------

  setMapSelection(mapId: MapId): void {
    for (const [id, b] of this.mapButtons) b.classList.toggle('active', id === mapId);
  }

  setFlashlightState(enabled: boolean, isNight: boolean): void {
    const keyLabel = formatKeyCode(this.settings.keybinds.flashlight);
    const show = isNight || enabled;
    this.flashlightBadgeEl.classList.toggle('hidden', !show);
    this.flashlightBadgeEl.classList.toggle('on', enabled);
    this.flashlightBadgeEl.textContent = `[${keyLabel}] FLASHLIGHT ${enabled ? 'ON' : 'OFF'}`;
  }

  setArmoryPrompt(weaponName: string | null, alreadyEquipped = false): void {
    if (!weaponName || this.paused) {
      this.armoryPromptEl.classList.add('hidden');
      return;
    }
    this.armoryPromptEl.classList.remove('hidden');
    this.armoryPromptEl.classList.toggle('equipped', alreadyEquipped);
    this.armoryPromptEl.textContent = alreadyEquipped
      ? `${weaponName} · EQUIPPED  ([G] / SHOOT TO DRAW)`
      : `SHOOT OR PRESS [G] TO EQUIP  ${weaponName}`;
  }

  triggerArmoryToast(weaponName: string): void {
    this.pickupToastEl.textContent = `EQUIPPED ${weaponName}`;
    this.pickupToastEl.className = 'hud-pickup-toast ammo';
    if (this.pickupToastTimer !== null) window.clearTimeout(this.pickupToastTimer);
    this.pickupToastTimer = window.setTimeout(() => {
      this.pickupToastEl.classList.add('hidden');
    }, 1500);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) this.started = true;
    this.playBtn.textContent = this.started ? 'Resume' : 'Play';
    // MenuHub owns the full tactical main menu, room lobby, pause strip & match-end summary
    this.menuEl.classList.add('hidden');
    this.hudEl.classList.toggle('hidden', !this.started || paused);
    this.crosshairEl.classList.toggle('hidden', paused);
    this.meleeChargeTrackEl.classList.toggle('hidden', paused);
    this.grenadeCookEl.classList.toggle('hidden', paused);
    if (paused) {
      this.armoryPromptEl.classList.add('hidden');
      this.scopeOverlayEl.classList.add('hidden');
    }
    this.nameInput.classList.toggle('hidden', this.inRoom);
    this.refreshScoreboard();
  }

  private pickupToastTimer: number | null = null;

  triggerPickupToast(kind: PickupKind): void {
    this.pickupToastEl.textContent = kind === 'health' ? '+35 HP MEDKIT' : '+2 MAGS & GRENADE';
    this.pickupToastEl.className = `hud-pickup-toast ${kind}`;
    if (this.pickupToastTimer !== null) window.clearTimeout(this.pickupToastTimer);
    this.pickupToastTimer = window.setTimeout(() => {
      this.pickupToastEl.classList.add('hidden');
    }, 1600);
  }

  updateMatchState(ms: MatchStateSnapshot, world: World): void {
    const showMatchBar = this.inRoom;
    this.scoreEl.classList.toggle('hidden', !showMatchBar);
    if (!showMatchBar) {
      this.matchObjEl.classList.add('hidden');
      this.centerBannerEl.classList.add('hidden');
      return;
    }

    this.matchModeEl.textContent = GAME_MODES[ms.mode].shortName;
    const totalSec = Math.ceil(ms.timeRemainingSec);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    this.matchClockEl.textContent = `${mins}:${String(secs).padStart(2, '0')}`;

    if (isTeamMode(ms.mode)) {
      this.scoreRedEl.classList.remove('hidden');
      this.scoreBlueEl.classList.remove('hidden');
      this.scoreRedEl.textContent = String(ms.scoreRed);
      this.scoreBlueEl.textContent = String(ms.scoreBlue);
    } else {
      this.scoreRedEl.classList.add('hidden');
      this.scoreBlueEl.classList.add('hidden');
    }

    // Mode-specific objective pill
    if (ms.mode === 'koth') {
      const hill = world.hillZones[ms.activeHillIndex % Math.max(1, world.hillZones.length)];
      const status = ms.hillContested
        ? 'CONTESTED'
        : ms.hillOwner === 'red'
          ? 'RED CONTROL'
          : ms.hillOwner === 'blue'
            ? 'BLUE CONTROL'
            : 'OPEN';
      this.matchObjEl.textContent = `HILL · ${hill?.name ?? 'ZONE'} · ${Math.ceil(ms.hillTimeRemainingSec)}s · ${status}`;
      this.matchObjEl.className = `hud-obj-pill hill-${ms.hillContested ? 'contested' : ms.hillOwner}`;
    } else if (ms.mode === 'gungame') {
      const myTier = ms.gunGameTiers[this.localPlayerId] ?? 0;
      const curW = GUN_GAME_LADDER[Math.min(myTier, GUN_GAME_LADDER.length - 1)] ?? 'knife';
      const nextW = GUN_GAME_LADDER[myTier + 1];
      this.matchObjEl.textContent = nextW
        ? `TIER ${myTier + 1}/${GUN_GAME_LADDER.length} · ${WEAPONS[curW].name} → ${WEAPONS[nextW].name}`
        : `FINAL TIER · ${WEAPONS.knife.name} FOR THE WIN!`;
      this.matchObjEl.className = 'hud-obj-pill';
    } else if (ms.mode === 'ffa') {
      this.matchObjEl.textContent = ms.leaderName
        ? `LEADER: ${ms.leaderName} (${ms.leaderScore}/${ms.rules.scoreLimit})`
        : `FIRST TO ${ms.rules.scoreLimit} KILLS`;
      this.matchObjEl.className = 'hud-obj-pill';
    } else if (ms.mode === 'duel') {
      const wLabel = ms.forcedWeapon ? ` · ${WEAPONS[ms.forcedWeapon].name}` : '';
      this.matchObjEl.textContent = `ROUND ${ms.roundNumber} · FIRST TO ${ms.rules.scoreLimit}${wLabel}`;
      this.matchObjEl.className = 'hud-obj-pill';
    } else {
      this.matchObjEl.classList.add('hidden');
    }

    // Center countdown / round transition banner
    if (ms.phase === 'countdown') {
      const num = Math.max(1, Math.ceil(ms.countdownSec));
      const wLabel = ms.mode === 'duel' && ms.forcedWeapon ? ` · ${WEAPONS[ms.forcedWeapon].name}` : '';
      this.centerBannerEl.textContent =
        ms.mode === 'duel' ? `ROUND ${ms.roundNumber}${wLabel} · ${num}` : `MATCH STARTING · ${num}`;
      this.centerBannerEl.classList.remove('hidden');
    } else if (ms.phase === 'round_end') {
      this.centerBannerEl.textContent = `ROUND ${ms.roundNumber} COMPLETE · RED ${ms.scoreRed} — ${ms.scoreBlue} BLUE`;
      this.centerBannerEl.classList.remove('hidden');
    } else {
      this.centerBannerEl.classList.add('hidden');
    }
  }

  setScoreboardHeld(held: boolean): void {
    this.scoreboardHeld = held;
    this.refreshScoreboard();
  }

  updateNetStatus(status: NetStatusSnapshot): void {
    this.inRoom = status.mode !== 'solo' && status.roomCode !== null;
    this.localPlayerId = status.playerId;
    this.roomCode = status.roomCode;
    this.roster = status.roster;

    this.hostBtn.disabled = status.connecting;
    this.joinBtn.disabled = status.connecting;
    this.nameInput.classList.toggle('hidden', this.inRoom);

    this.lobbyEl.classList.toggle('hidden', this.inRoom);
    this.roomEl.classList.toggle('hidden', !this.inRoom);
    this.mapRowEl.classList.toggle('hidden', status.mode === 'client');

    this.statusEl.textContent = status.statusText;
    this.statusEl.classList.toggle('error', /fail|couldn|timed out|closed|disconnect|enter a/i.test(status.statusText));

    this.roomCodeEl.textContent = status.roomCode ?? '------';
    this.scoreboardCodeEl.textContent = status.roomCode ?? '';
    this.scoreEl.classList.toggle('hidden', !this.inRoom);

    this.renderRoster(this.rosterEl, false);
    this.updateTeamScore();
    this.refreshScoreboard();
  }

  private updateTeamScore(): void {
    let red = 0;
    let blue = 0;
    for (const r of this.roster) {
      if (r.team === 'red') red += r.kills;
      else blue += r.kills;
    }
    this.scoreRedEl.textContent = String(red);
    this.scoreBlueEl.textContent = String(blue);
  }

  private renderRoster(target: HTMLElement, withPing: boolean): void {
    target.innerHTML = '';
    for (const team of ['red', 'blue'] as TeamId[]) {
      const players = this.roster.filter((r) => r.team === team).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
      const col = el('div', `roster-team ${team}`);
      const head = el('div', 'roster-row roster-head');
      head.append(el('span', 'r-name', team === 'red' ? 'Red' : 'Blue'), el('span', 'r-num', 'K'), el('span', 'r-num', 'D'));
      if (withPing) head.appendChild(el('span', 'r-num', 'Ping'));
      col.appendChild(head);
      if (players.length === 0) {
        col.appendChild(el('div', 'roster-empty', '—'));
      }
      for (const p of players) {
        const row = el('div', 'roster-row');
        if (p.id === this.localPlayerId) row.classList.add('me');
        const name = el('span', 'r-name', p.name);
        if (p.isHost) name.appendChild(el('span', 'r-tag', 'host'));
        row.append(name, el('span', 'r-num', String(p.kills)), el('span', 'r-num', String(p.deaths)));
        if (withPing) row.appendChild(el('span', 'r-num r-ping', p.isHost ? '—' : String(p.pingMs)));
        col.appendChild(row);
      }
      target.appendChild(col);
    }
  }

  private refreshScoreboard(): void {
    const show = this.scoreboardHeld && this.inRoom && !this.paused;
    this.scoreboardEl.classList.toggle('hidden', !show);
    if (show) this.renderRoster(this.scoreboardBodyEl, true);
  }

  applySettings(settings: ClientSettings): void {
    this.settings = settings;
    this.nameInput.value = settings.playerName;
    this.updateCrosshair(0.25, true, 0);

    const kb = settings.keybinds;
    const k = formatKeyCode;
    const rows: Array<[string, string]> = [
      ['Move', `${k(kb.forward)} ${k(kb.left)} ${k(kb.backward)} ${k(kb.right)}`],
      ['Fire / Aim', 'LMB / RMB'],
      ['Jump', k(kb.jump)],
      ['Reload', k(kb.reload)],
      ['Crouch', k(kb.crouch)],
      ['Slots', `${k(kb.slot1)} ${k(kb.slot2)} ${k(kb.slot3)} ${k(kb.slot4)}`],
      ['Grenade', k(kb.grenade)],
      ['Quick Melee', k(kb.melee)],
      ['Inspect', k(kb.inspect)],
      ['Lean', `${k(kb.leanLeft)} / ${k(kb.leanRight)}`],
      ['Scores', 'TAB'],
    ];
    this.controlsEl.innerHTML = '';
    for (const [label, keys] of rows) {
      const row = el('div', 'ctl');
      row.append(el('span', 'ctl-label', label), el('span', 'ctl-keys', keys));
      this.controlsEl.appendChild(row);
    }
    this.syncLoadoutButtons(settings.loadout);
  }

  // -----------------------------------------------------------------------
  // Combat feedback
  // -----------------------------------------------------------------------

  triggerFlashBlind(durationSec: number): void {
    const dur = Math.max(0.2, Math.min(3.5, durationSec));
    if (dur > this.flashBlindTimer) {
      this.flashBlindTimer = dur;
      this.flashBlindMax = dur;
    }
  }

  pushKillFeed(event: KillFeedEvent): void {
    const row = el('div', 'kf-row');
    if (event.attackerId === this.localPlayerId || event.victimId === this.localPlayerId) {
      row.classList.add('me');
    }
    row.append(
      el('span', `kf-name ${event.attackerTeam}`, event.attackerName),
      el('span', 'kf-weapon', weaponLabel(event.weapon, event.meleeKind)),
    );
    if (event.backstab) row.appendChild(el('span', 'kf-hs', 'BACKSTAB'));
    else if (event.headshot) row.appendChild(el('span', 'kf-hs', 'HS'));
    row.appendChild(el('span', `kf-name ${event.victimTeam}`, event.victimName));

    this.killFeedEl.prepend(row);
    while (this.killFeedEl.children.length > 5) this.killFeedEl.lastElementChild?.remove();
    window.setTimeout(() => row.remove(), 6000);
  }

  triggerDamageTaken(attackerX: number, attackerZ: number, damage: number, isHeadshot: boolean): void {
    const boost = Math.min(1, 0.42 + (damage / 100) * 0.55 + (isHeadshot ? 0.2 : 0));
    this.damageFlashAlpha = Math.max(this.damageFlashAlpha, boost);

    const arc = el('div', 'hit-dir-arc');
    this.hitDirLayerEl.appendChild(arc);
    this.hitDirs.push({ el: arc, ax: attackerX, az: attackerZ, age: 0, maxAge: 0.95 });
    if (this.hitDirs.length > 6) this.hitDirs.shift()?.el.remove();
  }

  triggerHitmarker(zone: HitZone, killed: boolean, critical = false): void {
    this.hitmarkerEl.classList.remove('visible', 'headshot', 'kill');
    void this.hitmarkerEl.offsetWidth;
    this.hitmarkerEl.classList.add('visible');
    if (zone === 'head' || critical) this.hitmarkerEl.classList.add('headshot');
    if (killed) this.hitmarkerEl.classList.add('kill');

    if (this.hitmarkerHideTimer !== null) window.clearTimeout(this.hitmarkerHideTimer);
    this.hitmarkerHideTimer = window.setTimeout(() => {
      this.hitmarkerEl.classList.remove('visible', 'headshot', 'kill');
    }, killed ? 190 : 120);
  }

  showDeathScreen(info: DeathInfo): void {
    this.deathKillerEl.textContent = info.killerName;
    this.deathKillerEl.className = `death-killer ${info.killerTeam}`;
    const tag = info.backstab ? 'Backstab' : info.headshot ? 'Headshot' : '';
    this.deathMetaEl.textContent = tag
      ? `${weaponLabel(info.weapon, info.meleeKind)} · ${tag}`
      : weaponLabel(info.weapon, info.meleeKind);
    this.deathTimerRemaining = Math.max(0.5, info.respawnSec);
    this.deathTimerEl.textContent = this.deathTimerRemaining.toFixed(1);
    this.deathOverlayEl.classList.remove('hidden');
  }

  hideDeathScreen(): void {
    this.deathTimerRemaining = 0;
    this.flashBlindTimer = 0;
    this.flashOverlayEl.style.opacity = '0';
    this.deathOverlayEl.classList.add('hidden');
  }

  updateCombatFx(frameSec: number, playerX: number, playerZ: number, camYaw: number, hp: number, alive: boolean): void {
    // Damage flash + low-HP edge glow
    this.damageFlashAlpha = Math.max(0, this.damageFlashAlpha - frameSec * 2.1);
    const lowHpBase = alive && hp > 0 && hp < 35 ? ((35 - hp) / 35) * 0.34 : 0;
    const vignetteOpacity = alive ? Math.min(0.95, Math.max(this.damageFlashAlpha, lowHpBase)) : 0;
    this.damageVignetteEl.style.opacity = vignetteOpacity.toFixed(3);

    // M84 Flashbang whiteout fade
    if (this.flashBlindTimer > 0) {
      this.flashBlindTimer = Math.max(0, this.flashBlindTimer - frameSec);
      const frac = this.flashBlindTimer / Math.max(0.2, this.flashBlindMax);
      // Stay solidly blinded for initial ~45% of duration then smoothly clear
      const alpha = frac > 0.55 ? 0.98 : Math.min(0.98, (frac / 0.55) ** 1.15);
      this.flashOverlayEl.style.opacity = alive ? alpha.toFixed(3) : '0';
    } else {
      this.flashOverlayEl.style.opacity = '0';
    }

    // Directional hit indicators, rotated relative to the live camera yaw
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
        const deg = (Math.atan2(dx * rightX + dz * rightZ, dx * fwdX + dz * fwdZ) * 180) / Math.PI;
        entry.el.style.transform = `rotate(${deg.toFixed(1)}deg)`;
        entry.el.style.opacity = (1 - (entry.age / entry.maxAge) ** 1.4).toFixed(3);
      }
    }

    // Death screen countdown
    if (!alive) {
      this.crosshairEl.style.visibility = 'hidden';
      this.scopeOverlayEl.classList.add('hidden');
      this.deathOverlayEl.classList.remove('hidden');
      this.deathTimerRemaining = Math.max(0, this.deathTimerRemaining - frameSec);
      this.deathTimerEl.textContent = this.deathTimerRemaining > 0.05 ? this.deathTimerRemaining.toFixed(1) : '';
    } else {
      this.crosshairEl.style.visibility = 'visible';
      this.deathOverlayEl.classList.add('hidden');
    }
  }

  updateHealthAndNet(hp: number, alive: boolean, team: TeamId, inRoom: boolean, pingMs: number, isClient: boolean): void {
    const clamped = Math.max(0, Math.min(100, Math.round(hp)));
    this.healthValEl.textContent = String(clamped);
    this.healthFillEl.style.width = `${clamped}%`;
    this.healthEl.classList.toggle('low', clamped <= 25);
    this.healthEl.dataset.team = inRoom ? team : '';
    this.healthLabelEl.textContent = inRoom ? team.toUpperCase() : 'HP';
    if (alive && !this.deathOverlayEl.classList.contains('hidden')) this.hideDeathScreen();

    const badPing = inRoom && isClient && pingMs >= 150;
    this.pingWarnEl.classList.toggle('hidden', !badPing);
    if (badPing) this.pingWarnEl.textContent = `${pingMs} ms`;
  }

  // -----------------------------------------------------------------------
  // Per-frame weapon / crosshair / sniper scope
  // -----------------------------------------------------------------------

  update(state: PlayerState, weapon: WeaponState, tunables: MovementTunables): void {
    const hSpeed = len2(state.vx, state.vz);
    const isAccurate = state.grounded && hSpeed <= tunables.accurateSpeedThreshold;

    const displayWeaponId = weapon.meleeReturnWeapon ?? weapon.active;
    const spec = WEAPONS[displayWeaponId];
    const slot = weapon.slots[displayWeaponId];
    this.weaponNameEl.textContent = spec.name;
    this.slotEls[1].classList.toggle('active', spec.slot === 1);
    this.slotEls[2].classList.toggle('active', spec.slot === 2);
    this.slotEls[3].classList.toggle('active', spec.slot === 3);
    this.slotEls[4].classList.toggle('active', spec.slot === 4);

    const reloading = weapon.reloadTimerSec > 0 && weapon.reloadDurationSec > 0;
    if (spec.isMeleeOnly) {
      this.ammoRowEl.classList.add('hidden');
      this.reloadHintEl.textContent = '';
    } else if (spec.isGrenade) {
      this.ammoRowEl.classList.remove('hidden');
      this.ammoMagEl.textContent = String(slot.ammoInMag);
      this.ammoResEl.textContent = '';
      this.ammoMagEl.classList.toggle('low', slot.ammoInMag === 0);
      const cancelKey = formatKeyCode(this.settings.keybinds.reload);
      this.reloadHintEl.textContent =
        slot.ammoInMag > 0 ? `Hold LMB/RMB Cook · ${cancelKey} Cancel` : 'Empty';
    } else {
      this.ammoRowEl.classList.remove('hidden');
      this.ammoMagEl.textContent = String(slot.ammoInMag);
      this.ammoResEl.textContent = String(slot.reserveAmmo);
      const low = slot.ammoInMag <= Math.ceil(spec.magSize * 0.22);
      this.ammoMagEl.classList.toggle('low', low);
      this.reloadHintEl.textContent =
        !reloading && low && slot.reserveAmmo > 0 ? `${formatKeyCode(this.settings.keybinds.reload)}  Reload` : '';
    }

    if (reloading) {
      const pct = Math.min(100, Math.max(0, (1 - weapon.reloadTimerSec / weapon.reloadDurationSec) * 100));
      this.reloadTrackEl.classList.add('active');
      this.reloadFillEl.style.width = `${pct.toFixed(1)}%`;
    } else {
      this.reloadTrackEl.classList.remove('active');
    }

    // Heavy knife stab charge bar under crosshair
    const charging = weapon.active === 'knife' && weapon.meleeChargeFrac > 0.02;
    this.meleeChargeTrackEl.classList.toggle('active', charging);
    this.meleeChargeTrackEl.classList.toggle('full', weapon.meleeChargeFrac >= 0.98);
    if (charging) {
      this.meleeChargeFillEl.style.width = `${(weapon.meleeChargeFrac * 100).toFixed(1)}%`;
    }

    // Held grenade fuse countdown bar + cancel hint under crosshair
    const holdingGrenade =
      spec.isGrenade && slot.ammoInMag > 0 && weapon.grenadeThrowTimerSec <= 0 && !this.paused;
    this.grenadeCookEl.classList.toggle('active', holdingGrenade);
    this.grenadeCookEl.classList.toggle('cooking', holdingGrenade && weapon.grenadeCooking);
    if (holdingGrenade) {
      const cancelKey = formatKeyCode(this.settings.keybinds.reload);
      if (weapon.grenadeCooking && weapon.grenadeFuseMaxSec > 0) {
        const frac = Math.max(0, Math.min(1, weapon.grenadeFuseRemainingSec / weapon.grenadeFuseMaxSec));
        this.grenadeCookTrackEl.classList.remove('hidden');
        this.grenadeCookFillEl.style.width = `${(frac * 100).toFixed(1)}%`;
        this.grenadeCookEl.classList.toggle('danger', frac < 0.35);
        this.grenadeCookHintEl.textContent = `FUSE ${weapon.grenadeFuseRemainingSec.toFixed(1)}s · RELEASE TO THROW · [${cancelKey}] CANCEL`;
      } else {
        this.grenadeCookTrackEl.classList.add('hidden');
        this.grenadeCookEl.classList.remove('danger');
        this.grenadeCookHintEl.textContent = `HOLD LMB THROW · HOLD RMB UNDERHAND · [${cancelKey}] CANCEL`;
      }
    }

    // Full-screen AWM telescopic scope overlay
    const scoped = !this.paused && isSniperScopeActive(weapon);
    this.scopeOverlayEl.classList.toggle('hidden', !scoped);
    if (scoped) {
      const zoomVal = weapon.scopeZoomStage === 1 ? spec.adsZoomAlt : spec.adsZoom;
      this.scopeZoomEl.textContent = `${zoomVal.toFixed(1)}×  ·  Scroll Zoom`;
      this.crosshairEl.style.opacity = '0';
    } else {
      this.updateCrosshair(weapon.currentSpreadDeg, isAccurate, weapon.adsFraction);
    }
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

    const styleLine = (node: HTMLDivElement, x: number, y: number, w: number, h: number): void => {
      node.style.width = `${w}px`;
      node.style.height = `${h}px`;
      node.style.background = color;
      node.style.boxShadow = shadow;
      node.style.transform = `translate(${x}px, ${y}px)`;
      node.style.opacity = isAccurate ? '1' : '0.88';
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
