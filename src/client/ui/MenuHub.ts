import {
  GRENADE_WEAPONS,
  MapConfig,
  MapGridSize,
  MapPresetId,
  PRIMARY_WEAPONS,
  PlayerLoadout,
  SECONDARY_WEAPONS,
  SpawnLayoutId,
  TimeOfDayId,
  WEAPONS,
  WeaponId,
  generateRandomSeed,
} from '../../sim';
import {
  ALL_GAME_MODES,
  GAME_MODES,
  GameModeId,
  MatchRules,
  getDefaultMatchRules,
  isTeamMode,
} from '../../host/modes';
import { APP_VERSION } from '../../version';
import {
  AccountProvider,
  computeHeadshotPct,
  computeKdRatio,
} from '../account/AccountProvider';
import { NetStatusSnapshot } from '../net/NetClient';
import { ClientSettings } from '../settings';

export type MenuTabId = 'play' | 'loadout' | 'profile';

export interface MenuHubCallbacks {
  onPlaySolo: (mapConfig: MapConfig, rules: MatchRules) => void;
  onHostRoom: (mapConfig: MapConfig, rules: MatchRules) => void;
  onJoinRoom: (code: string) => void;
  onLeaveRoom: () => void;
  onSwapTeam: () => void;
  onStartMatch: () => void;
  onReturnToLobby: () => void;
  onHostConfigChange: (mapConfig: MapConfig, rules: MatchRules) => void;
  onPreviewMapChange: (mapConfig: MapConfig) => void;
  onChangeLoadout: (loadout: PlayerLoadout) => void;
  onProfileUpdated: (displayName: string) => void;
  onOpenSettings: () => void;
  onResumeMatch: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function getWeaponBars(id: WeaponId): { dmg: number; rof: number; mob: number } {
  const s = WEAPONS[id];
  const dmg = Math.min(100, Math.round((s.damageBody * Math.max(1, s.pelletsPerShot)) / 1.35));
  const rof = Math.min(100, Math.round((s.fireRate / 14) * 100));
  const mob = Math.min(100, Math.round(((s.moveSpeedScale - 0.8) / 0.4) * 100));
  return { dmg, rof, mob };
}

function getModeRuleTag(mode: GameModeId): string {
  const r = getDefaultMatchRules(mode);
  const mins = Math.round(r.timeLimitSec / 60);
  if (mode === 'duel') return `BO${r.scoreLimit * 2 - 1} · 1V1`;
  if (mode === 'koth') return `${r.scoreLimit} PTS · ${mins}M`;
  if (mode === 'gungame') return `${r.scoreLimit} TIERS · ${mins}M`;
  return `${r.scoreLimit} KILLS · ${mins}M`;
}

function formatTimeOfDay(tod: TimeOfDayId): string {
  switch (tod) {
    case 'noon':
      return 'Noon';
    case 'golden':
      return 'Sunset';
    case 'overcast':
      return 'Overcast';
    case 'night':
      return 'Night';
  }
}

/**
 * Full-featured Tactical Main Menu, Loadout Armory, Local-First Operator Profile,
 * Pre-Match Room Lobby, In-Match Pause Strip, and Match End Summary overlay.
 */
export class MenuHub {
  private readonly rootEl: HTMLDivElement;
  private readonly shellEl: HTMLDivElement;
  private readonly pauseEl: HTMLDivElement;
  private readonly matchEndEl: HTMLDivElement;

  private readonly callbacks: MenuHubCallbacks;
  private readonly account: AccountProvider;
  private settings: ClientSettings;

  private activeTab: MenuTabId = 'play';
  private draftMap: MapConfig;
  private draftRules: MatchRules;
  private netStatus: NetStatusSnapshot;
  private visibleMode: 'hidden' | 'main' | 'lobby' | 'pause' | 'match_end' = 'main';
  private joinCodeDraft = '';
  private statusToast = '';

  constructor(
    container: HTMLElement,
    settings: ClientSettings,
    account: AccountProvider,
    initialMap: MapConfig,
    initialRules: MatchRules,
    initialNet: NetStatusSnapshot,
    callbacks: MenuHubCallbacks,
  ) {
    this.settings = settings;
    this.account = account;
    this.draftMap = { ...initialMap };
    this.draftRules = { ...initialRules };
    this.netStatus = initialNet;
    this.callbacks = callbacks;

    // Read ?room= and ?seed= URL params automatically for frictionless invites
    try {
      const params = new URLSearchParams(window.location.search);
      const urlRoom = params.get('room');
      if (urlRoom) {
        this.joinCodeDraft = urlRoom.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      }
      const urlSeed = params.get('seed');
      if (urlSeed) {
        this.draftMap.preset = 'seeded';
        this.draftMap.seed = urlSeed.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24) || this.draftMap.seed;
      }
    } catch {
      // ignore URL parsing errors
    }

    this.rootEl = el('div', 'menuhub-root');
    this.shellEl = el('div', 'menuhub-shell');
    this.pauseEl = el('div', 'menuhub-pause hidden');
    this.matchEndEl = el('div', 'menuhub-matchend hidden');

    this.rootEl.append(this.shellEl, this.pauseEl, this.matchEndEl);
    container.appendChild(this.rootEl);

    this.render();
  }

  getDraftMapConfig(): MapConfig {
    return { ...this.draftMap };
  }

  getDraftRules(): MatchRules {
    return { ...this.draftRules };
  }

  isMenuOrbitActive(): boolean {
    return this.visibleMode === 'main' || this.visibleMode === 'lobby' || this.visibleMode === 'match_end';
  }

  isBlockingInput(): boolean {
    return this.visibleMode !== 'hidden';
  }

  setMode(mode: 'hidden' | 'main' | 'lobby' | 'pause' | 'match_end'): void {
    if (this.visibleMode === mode) return;
    this.visibleMode = mode;
    this.render();
  }

  getVisibleMode(): 'hidden' | 'main' | 'lobby' | 'pause' | 'match_end' {
    return this.visibleMode;
  }

  updateNetStatus(status: NetStatusSnapshot): void {
    this.netStatus = status;
    if (status.mode !== 'solo') {
      this.draftMap = { ...status.matchState.mapConfig };
      this.draftRules = { ...status.matchState.rules };
    }
    this.render();
  }

  updateSettings(settings: ClientSettings): void {
    this.settings = settings;
    if (this.visibleMode !== 'hidden') {
      this.render();
    }
  }

  refreshProfile(): void {
    if (this.visibleMode !== 'hidden') {
      this.render();
    }
  }

  private render(): void {
    this.rootEl.classList.toggle('hidden', this.visibleMode === 'hidden');
    this.shellEl.classList.toggle('hidden', this.visibleMode !== 'main' && this.visibleMode !== 'lobby');
    this.pauseEl.classList.toggle('hidden', this.visibleMode !== 'pause');
    this.matchEndEl.classList.toggle('hidden', this.visibleMode !== 'match_end');

    if (this.visibleMode === 'main') {
      this.renderMainShell(false);
    } else if (this.visibleMode === 'lobby') {
      this.renderMainShell(true);
    } else if (this.visibleMode === 'pause') {
      this.renderPauseOverlay();
    } else if (this.visibleMode === 'match_end') {
      this.renderMatchEndOverlay();
    }
  }

  private renderMainShell(isLobby: boolean): void {
    this.shellEl.replaceChildren();

    // Top Navigation Bar
    const topBar = el('header', 'mh-topbar');
    const brand = el('div', 'mh-brand');
    brand.innerHTML = `<svg width="24" height="24" viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#0d1118" stroke="#f59e0b" stroke-opacity="0.55" stroke-width="3"/>
      <circle cx="32" cy="32" r="16" stroke="#f2f4f8" stroke-width="3.5"/>
      <line x1="32" y1="8" x2="32" y2="21" stroke="#f2f4f8" stroke-width="3.5" stroke-linecap="round"/>
      <line x1="32" y1="43" x2="32" y2="56" stroke="#f2f4f8" stroke-width="3.5" stroke-linecap="round"/>
      <line x1="8" y1="32" x2="21" y2="32" stroke="#f2f4f8" stroke-width="3.5" stroke-linecap="round"/>
      <line x1="43" y1="32" x2="56" y2="32" stroke="#f2f4f8" stroke-width="3.5" stroke-linecap="round"/>
      <circle cx="32" cy="32" r="3.5" fill="#f59e0b"/>
    </svg>`;
    brand.append(el('span', 'mh-brand-title', 'BSGO'), el('span', 'mh-brand-ver', APP_VERSION));

    const nav = el('nav', 'mh-nav');
    const tabs: Array<{ id: MenuTabId; label: string }> = [
      { id: 'play', label: isLobby ? 'ROOM LOBBY' : 'PLAY' },
      { id: 'loadout', label: 'LOADOUT' },
      { id: 'profile', label: 'PROFILE' },
    ];
    for (const t of tabs) {
      const btn = el('button', `mh-nav-btn${this.activeTab === t.id ? ' active' : ''}`, t.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.activeTab = t.id;
        this.render();
      });
      nav.appendChild(btn);
    }

    const topRight = el('div', 'mh-top-right');
    const settingsBtn = el('button', 'mh-icon-btn', 'SETTINGS');
    settingsBtn.type = 'button';
    settingsBtn.addEventListener('click', () => this.callbacks.onOpenSettings());

    const profile = this.account.getProfile();
    const idPill = el('button', 'mh-id-pill');
    idPill.type = 'button';
    idPill.title = 'View Operator Profile';
    idPill.append(
      el('span', 'mh-id-tag', `[${profile.callsignTag}]`),
      el('span', 'mh-id-name', profile.displayName),
      el('span', 'mh-id-sep', '·'),
      el('span', 'mh-id-kd', `${computeKdRatio(profile.stats)} K/D`),
    );
    idPill.addEventListener('click', () => {
      this.activeTab = 'profile';
      this.render();
    });

    topRight.append(settingsBtn, idPill);
    topBar.append(brand, nav, topRight);
    this.shellEl.appendChild(topBar);

    // Main Content Area
    const body = el('main', 'mh-body');
    if (this.activeTab === 'loadout') {
      body.appendChild(this.buildLoadoutTab());
    } else if (this.activeTab === 'profile') {
      body.appendChild(this.buildProfileTab());
    } else if (isLobby) {
      body.appendChild(this.buildLobbyTab());
    } else {
      body.appendChild(this.buildPlayTab());
    }
    this.shellEl.appendChild(body);

    // Clean Footer Controls Legend
    const footer = el('footer', 'mh-footer');
    const binds: Array<[string, string]> = [
      ['WASD', 'Move'],
      ['Q / E', 'Lean'],
      ['1–4', 'Weapons'],
      ['F', 'Quick Knife'],
      ['C', 'Grenade'],
      ['T', 'Flashlight'],
      ['V', 'Inspect'],
      ['TAB', 'Scoreboard'],
    ];
    for (const [k, label] of binds) {
      const item = el('span', 'mh-bind-item');
      item.append(el('kbd', 'mh-kbd', k), el('span', 'mh-bind-lbl', label));
      footer.appendChild(item);
    }
    this.shellEl.appendChild(footer);
  }

  private buildPlayTab(): HTMLDivElement {
    const grid = el('div', 'mh-play-grid');

    // Left Column: Structured Match Setup (Game Mode + Arena Configuration)
    const left = el('div', 'mh-panel');

    const modeSection = el('section', 'mh-section');
    const modeHeader = el('div', 'mh-section-head');
    modeHeader.append(
      el('span', 'mh-kicker', 'GAME MODE'),
      el('span', 'mh-kicker-meta', `${ALL_GAME_MODES.length} MODES`),
    );
    modeSection.appendChild(modeHeader);

    const modeList = el('div', 'mh-mode-list');
    for (const mId of ALL_GAME_MODES) {
      const meta = GAME_MODES[mId];
      const active = this.draftRules.mode === mId;
      const btn = el('button', `mh-mode-row${active ? ' active' : ''}`);
      btn.type = 'button';

      const textCol = el('div', 'mh-mode-text');
      textCol.append(
        el('div', 'mh-mode-title', meta.name),
        el('div', 'mh-mode-desc', meta.description),
      );
      const badge = el('span', 'mh-mode-badge', getModeRuleTag(mId));
      btn.append(textCol, badge);

      btn.addEventListener('click', () => {
        this.draftRules = getDefaultMatchRules(mId);
        this.draftMap.pickupsEnabled = this.draftRules.pickupsEnabled;
        this.render();
      });
      modeList.appendChild(btn);
    }
    modeSection.appendChild(modeList);

    const mapSection = el('section', 'mh-section mh-section-divider');
    const mapHeader = el('div', 'mh-section-head');
    mapHeader.append(
      el('span', 'mh-kicker', 'ARENA & ENVIRONMENT'),
      el(
        'span',
        'mh-kicker-meta',
        this.draftMap.preset === 'seeded' ? `SEED ${this.draftMap.seed}` : this.draftMap.preset.toUpperCase(),
      ),
    );
    mapSection.appendChild(mapHeader);
    mapSection.appendChild(this.buildMapConfigControls(true));

    left.append(modeSection, mapSection);

    // Right Column: Match Briefing, Launch Actions, Join Room, Loadout Strip
    const right = el('div', 'mh-panel mh-deploy-panel');

    const briefSection = el('section', 'mh-section');
    briefSection.appendChild(el('div', 'mh-kicker', 'MATCH BRIEFING'));
    const modeMeta = GAME_MODES[this.draftRules.mode];
    const briefCard = el('div', 'mh-brief-card');
    briefCard.append(
      el('div', 'mh-brief-title', modeMeta.name),
      el('div', 'mh-brief-sub', modeMeta.description),
    );

    const metaGrid = el('div', 'mh-brief-tags');
    const arenaLabel =
      this.draftMap.preset === 'seeded'
        ? `Seeded ${this.draftMap.gridSize}×${this.draftMap.gridSize}`
        : this.draftMap.preset === 'tactical'
          ? 'Tactical Arena'
          : 'Firing Range';
    metaGrid.append(
      this.makeBriefTag('ARENA', arenaLabel),
      this.makeBriefTag('LIGHTING', formatTimeOfDay(this.draftMap.timeOfDay)),
      this.makeBriefTag('PICKUPS', this.draftMap.pickupsEnabled ? 'Enabled' : 'Off'),
    );
    briefCard.appendChild(metaGrid);
    briefSection.appendChild(briefCard);

    const launchSection = el('section', 'mh-section mh-launch-stack');
    const soloBtn = el('button', 'mh-cta-primary', 'PLAY SOLO / PRACTICE');
    soloBtn.type = 'button';
    soloBtn.addEventListener('click', () => {
      this.callbacks.onPlaySolo({ ...this.draftMap }, { ...this.draftRules });
    });

    const hostBtn = el('button', 'mh-cta-accent', 'HOST MULTIPLAYER LOBBY');
    hostBtn.type = 'button';
    hostBtn.disabled = this.netStatus.connecting;
    hostBtn.addEventListener('click', () => {
      this.callbacks.onHostRoom({ ...this.draftMap }, { ...this.draftRules });
    });
    launchSection.append(soloBtn, hostBtn);

    const joinSection = el('section', 'mh-section mh-section-divider');
    joinSection.appendChild(el('div', 'mh-kicker', 'JOIN PRIVATE ROOM'));
    const joinRow = el('div', 'mh-inline-row');
    const codeInput = el('input', 'mh-input mh-code-input') as HTMLInputElement;
    codeInput.type = 'text';
    codeInput.maxLength = 6;
    codeInput.placeholder = '6-CHAR CODE';
    codeInput.value = this.joinCodeDraft;
    codeInput.addEventListener('input', () => {
      codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      this.joinCodeDraft = codeInput.value;
    });
    const joinBtn = el('button', 'mh-btn', 'JOIN');
    joinBtn.type = 'button';
    joinBtn.disabled = this.netStatus.connecting;
    joinBtn.addEventListener('click', () => {
      if (this.joinCodeDraft.length === 6) {
        this.callbacks.onJoinRoom(this.joinCodeDraft);
      } else {
        this.statusToast = 'Enter a valid 6-character room code.';
        this.render();
      }
    });
    joinRow.append(codeInput, joinBtn);
    joinSection.appendChild(joinRow);

    const statusMsg = this.netStatus.statusText || this.statusToast;
    if (statusMsg) {
      joinSection.appendChild(el('div', 'mh-status-line', statusMsg));
    }

    const loadoutSection = el('section', 'mh-section mh-section-divider mh-mt-auto');
    const loadoutHead = el('div', 'mh-section-head');
    loadoutHead.appendChild(el('span', 'mh-kicker', 'ACTIVE LOADOUT'));
    const editLoadoutBtn = el('button', 'mh-link-btn', 'CUSTOMIZE →');
    editLoadoutBtn.type = 'button';
    editLoadoutBtn.addEventListener('click', () => {
      this.activeTab = 'loadout';
      this.render();
    });
    loadoutHead.appendChild(editLoadoutBtn);

    const loadoutGrid = el('div', 'mh-loadout-strip');
    loadoutGrid.append(
      this.makeLoadoutPill('PRIMARY', WEAPONS[this.settings.loadout.primary].name),
      this.makeLoadoutPill('SECONDARY', WEAPONS[this.settings.loadout.secondary].name),
      this.makeLoadoutPill('ORDNANCE', WEAPONS[this.settings.loadout.grenade].name),
    );
    loadoutSection.append(loadoutHead, loadoutGrid);

    right.append(briefSection, launchSection, joinSection, loadoutSection);
    grid.append(left, right);
    return grid;
  }

  private makeBriefTag(label: string, value: string): HTMLDivElement {
    const cell = el('div', 'mh-brief-tag');
    cell.append(el('span', 'mh-brief-tag-k', label), el('span', 'mh-brief-tag-v', value));
    return cell;
  }

  private makeLoadoutPill(slot: string, name: string): HTMLDivElement {
    const cell = el('div', 'mh-loadout-pill');
    cell.append(el('span', 'mh-loadout-slot', slot), el('span', 'mh-loadout-name', name));
    return cell;
  }

  private makeFormRow(label: string, control: HTMLElement): HTMLDivElement {
    const row = el('div', 'mh-form-row');
    row.append(el('span', 'mh-form-label', label), control);
    return row;
  }

  private buildMapConfigControls(editable: boolean): HTMLDivElement {
    const wrap = el('div', 'mh-form');

    const emitPreviewOrHost = (): void => {
      if (this.visibleMode === 'lobby' && this.netStatus.mode === 'host') {
        this.callbacks.onHostConfigChange({ ...this.draftMap }, { ...this.draftRules });
      } else {
        this.callbacks.onPreviewMapChange({ ...this.draftMap });
      }
    };

    // Arena Preset
    const presetSeg = el('div', 'mh-seg-group');
    const presets: Array<{ id: MapPresetId; label: string }> = [
      { id: 'tactical', label: 'Tactical' },
      { id: 'seeded', label: 'Seeded' },
      { id: 'gym', label: 'Range' },
    ];
    for (const p of presets) {
      const btn = el('button', `mh-seg-btn${this.draftMap.preset === p.id ? ' active' : ''}`, p.label);
      btn.type = 'button';
      btn.disabled = !editable;
      btn.addEventListener('click', () => {
        this.draftMap.preset = p.id;
        emitPreviewOrHost();
        this.render();
      });
      presetSeg.appendChild(btn);
    }
    wrap.appendChild(this.makeFormRow('Arena', presetSeg));

    // Seeded options
    if (this.draftMap.preset === 'seeded') {
      const seedControl = el('div', 'mh-inline-row');
      const seedInput = el('input', 'mh-input mh-input-sm') as HTMLInputElement;
      seedInput.type = 'text';
      seedInput.maxLength = 24;
      seedInput.value = this.draftMap.seed;
      seedInput.placeholder = 'VORTEX-742';
      seedInput.disabled = !editable;
      seedInput.addEventListener('change', () => {
        const clean = seedInput.value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
        this.draftMap.seed = clean || generateRandomSeed();
        emitPreviewOrHost();
        this.render();
      });
      const randBtn = el('button', 'mh-btn mh-btn-sm', 'RANDOM');
      randBtn.type = 'button';
      randBtn.disabled = !editable;
      randBtn.addEventListener('click', () => {
        this.draftMap.seed = generateRandomSeed();
        emitPreviewOrHost();
        this.render();
      });
      seedControl.append(seedInput, randBtn);
      wrap.appendChild(this.makeFormRow('Map Seed', seedControl));

      const sizeSeg = el('div', 'mh-seg-group');
      for (const gs of [3, 4, 5] as MapGridSize[]) {
        const b = el('button', `mh-seg-btn${this.draftMap.gridSize === gs ? ' active' : ''}`, `${gs}×${gs}`);
        b.type = 'button';
        b.disabled = !editable;
        b.addEventListener('click', () => {
          this.draftMap.gridSize = gs;
          emitPreviewOrHost();
          this.render();
        });
        sizeSeg.appendChild(b);
      }
      wrap.appendChild(this.makeFormRow('Grid Size', sizeSeg));

      const spawnSeg = el('div', 'mh-seg-group');
      const layouts: Array<{ id: SpawnLayoutId; label: string }> = [
        { id: 'diagonal', label: 'Diagonal' },
        { id: 'same_side', label: 'Flank' },
        { id: 'center', label: 'Center' },
      ];
      for (const l of layouts) {
        const b = el('button', `mh-seg-btn${this.draftMap.spawnLayout === l.id ? ' active' : ''}`, l.label);
        b.type = 'button';
        b.disabled = !editable;
        b.addEventListener('click', () => {
          this.draftMap.spawnLayout = l.id;
          emitPreviewOrHost();
          this.render();
        });
        spawnSeg.appendChild(b);
      }
      wrap.appendChild(this.makeFormRow('Spawns', spawnSeg));
    }

    // Time of Day
    const todSeg = el('div', 'mh-seg-group');
    const tods: Array<{ id: TimeOfDayId; label: string }> = [
      { id: 'noon', label: 'Noon' },
      { id: 'golden', label: 'Sunset' },
      { id: 'overcast', label: 'Overcast' },
      { id: 'night', label: 'Night' },
    ];
    for (const t of tods) {
      const b = el('button', `mh-seg-btn${this.draftMap.timeOfDay === t.id ? ' active' : ''}`, t.label);
      b.type = 'button';
      b.disabled = !editable;
      b.addEventListener('click', () => {
        this.draftMap.timeOfDay = t.id;
        emitPreviewOrHost();
        this.render();
      });
      todSeg.appendChild(b);
    }
    wrap.appendChild(this.makeFormRow('Lighting', todSeg));

    // Pickups
    const pkSeg = el('div', 'mh-seg-group');
    for (const enabled of [true, false]) {
      const b = el(
        'button',
        `mh-seg-btn${this.draftMap.pickupsEnabled === enabled ? ' active' : ''}`,
        enabled ? 'Enabled' : 'Disabled',
      );
      b.type = 'button';
      b.disabled = !editable;
      b.addEventListener('click', () => {
        this.draftMap.pickupsEnabled = enabled;
        this.draftRules.pickupsEnabled = enabled;
        emitPreviewOrHost();
        this.render();
      });
      pkSeg.appendChild(b);
    }
    wrap.appendChild(this.makeFormRow('Pickups', pkSeg));

    return wrap;
  }

  private buildLobbyTab(): HTMLDivElement {
    const isHost = this.netStatus.mode === 'host';
    const ms = this.netStatus.matchState;
    const grid = el('div', 'mh-play-grid');

    // Left Column: Room Code Banner + Structured Team Roster
    const left = el('div', 'mh-panel');

    const codeBanner = el('div', 'mh-room-banner');
    const codeText = el('div', 'mh-room-code-wrap');
    codeText.append(
      el('div', 'mh-kicker', 'PRIVATE ROOM CODE'),
      el('div', 'mh-room-code', this.netStatus.roomCode ?? '------'),
    );
    const copyBtn = el('button', 'mh-btn mh-btn-sm', 'COPY INVITE');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => {
      const code = this.netStatus.roomCode ?? '';
      const url = `${window.location.origin}${window.location.pathname}?room=${code}`;
      void navigator.clipboard?.writeText(url).catch(() => {});
      copyBtn.textContent = 'COPIED!';
      window.setTimeout(() => {
        copyBtn.textContent = 'COPY INVITE';
      }, 1400);
    });
    codeBanner.append(codeText, copyBtn);
    left.appendChild(codeBanner);

    const teamBased = isTeamMode(ms.mode);
    const rosterSection = el('section', 'mh-section mh-section-divider');
    rosterSection.appendChild(el('div', 'mh-kicker', `CONNECTED SQUADS (${this.netStatus.roster.length}/10)`));
    const rosterEl = el('div', 'mh-lobby-roster');
    if (teamBased) {
      const makeCol = (team: 'red' | 'blue', title: string) => {
        const col = el('div', `mh-team-col mh-team-${team}`);
        col.appendChild(el('div', 'mh-team-head', title));
        const list = this.netStatus.roster.filter((r) => r.team === team);
        if (list.length === 0) {
          col.appendChild(el('div', 'mh-roster-empty', 'Open slot'));
        }
        for (const r of list) {
          const row = el('div', 'mh-roster-row');
          row.append(
            el('span', 'mh-roster-name', `${r.name}${r.isHost ? ' ★' : ''}`),
            el('span', 'mh-roster-ping', r.isHost ? 'HOST' : `${r.pingMs}ms`),
          );
          col.appendChild(row);
        }
        return col;
      };
      rosterEl.append(makeCol('red', 'RED SQUAD'), makeCol('blue', 'BLUE SQUAD'));
    } else {
      const col = el('div', 'mh-team-col mh-team-ffa');
      col.appendChild(el('div', 'mh-team-head', `OPERATORS (${this.netStatus.roster.length}/10)`));
      for (const r of this.netStatus.roster) {
        const row = el('div', 'mh-roster-row');
        row.append(
          el('span', 'mh-roster-name', `${r.name}${r.isHost ? ' ★' : ''}`),
          el('span', 'mh-roster-ping', r.isHost ? 'HOST' : `${r.pingMs}ms`),
        );
        col.appendChild(row);
      }
      rosterEl.appendChild(col);
    }
    rosterSection.appendChild(rosterEl);
    left.appendChild(rosterSection);

    const lobbyActions = el('div', 'mh-inline-row mh-mt-auto');
    if (teamBased) {
      const swapBtn = el('button', 'mh-btn', 'SWITCH TEAM');
      swapBtn.type = 'button';
      swapBtn.addEventListener('click', () => this.callbacks.onSwapTeam());
      lobbyActions.appendChild(swapBtn);
    }
    const leaveBtn = el('button', 'mh-btn mh-btn-danger', 'LEAVE ROOM');
    leaveBtn.type = 'button';
    leaveBtn.addEventListener('click', () => this.callbacks.onLeaveRoom());
    lobbyActions.appendChild(leaveBtn);
    left.appendChild(lobbyActions);

    // Right Column: Host Match Rules & Map Controls + Start Match CTA
    const right = el('div', 'mh-panel');
    const settingsSection = el('section', 'mh-section');
    settingsSection.appendChild(
      el('div', 'mh-kicker', isHost ? 'MATCH CONFIGURATION · HOST' : 'MATCH CONFIGURATION · READ-ONLY'),
    );

    const modeSeg = el('div', 'mh-seg-group');
    for (const mId of ALL_GAME_MODES) {
      const b = el('button', `mh-seg-btn${this.draftRules.mode === mId ? ' active' : ''}`, GAME_MODES[mId].shortName);
      b.type = 'button';
      b.disabled = !isHost;
      b.addEventListener('click', () => {
        this.draftRules = getDefaultMatchRules(mId);
        this.draftMap.pickupsEnabled = this.draftRules.pickupsEnabled;
        this.callbacks.onHostConfigChange({ ...this.draftMap }, { ...this.draftRules });
        this.render();
      });
      modeSeg.appendChild(b);
    }
    settingsSection.appendChild(this.makeFormRow('Mode', modeSeg));

    const limitsRow = el('div', 'mh-inline-row');
    const scoreLabel =
      this.draftRules.mode === 'duel'
        ? 'Rounds'
        : this.draftRules.mode === 'koth'
          ? 'Points'
          : this.draftRules.mode === 'gungame'
            ? 'Tiers'
            : 'Kills';
    const scoreWrap = el('div', 'mh-mini-input');
    scoreWrap.appendChild(el('span', 'mh-mini-tag', scoreLabel));
    const scoreIn = el('input', 'mh-input mh-input-sm') as HTMLInputElement;
    scoreIn.type = 'number';
    scoreIn.min = '1';
    scoreIn.max = '300';
    scoreIn.value = String(this.draftRules.scoreLimit);
    scoreIn.disabled = !isHost || this.draftRules.mode === 'gungame';
    scoreIn.addEventListener('change', () => {
      this.draftRules.scoreLimit = Math.max(1, Math.min(300, Number(scoreIn.value) || this.draftRules.scoreLimit));
      this.callbacks.onHostConfigChange({ ...this.draftMap }, { ...this.draftRules });
    });
    scoreWrap.appendChild(scoreIn);

    const timeWrap = el('div', 'mh-mini-input');
    timeWrap.appendChild(el('span', 'mh-mini-tag', 'Minutes'));
    const timeIn = el('input', 'mh-input mh-input-sm') as HTMLInputElement;
    timeIn.type = 'number';
    timeIn.min = '1';
    timeIn.max = '30';
    timeIn.value = String(Math.max(1, Math.round(this.draftRules.timeLimitSec / 60)));
    timeIn.disabled = !isHost;
    timeIn.addEventListener('change', () => {
      const mins = Math.max(1, Math.min(30, Number(timeIn.value) || 10));
      this.draftRules.timeLimitSec = mins * 60;
      this.callbacks.onHostConfigChange({ ...this.draftMap }, { ...this.draftRules });
    });
    timeWrap.appendChild(timeIn);
    limitsRow.append(scoreWrap, timeWrap);
    settingsSection.appendChild(this.makeFormRow('Rules', limitsRow));

    const mapSection = el('section', 'mh-section mh-section-divider');
    mapSection.appendChild(this.buildMapConfigControls(isHost));

    const ctaWrap = el('div', 'mh-mt-auto');
    if (isHost) {
      const startBtn = el('button', 'mh-cta-primary', 'START MATCH');
      startBtn.type = 'button';
      startBtn.addEventListener('click', () => this.callbacks.onStartMatch());
      ctaWrap.appendChild(startBtn);
    } else {
      ctaWrap.appendChild(el('div', 'mh-wait-banner', 'Waiting for Host to start the match…'));
    }

    right.append(settingsSection, mapSection, ctaWrap);
    grid.append(left, right);
    return grid;
  }

  private buildLoadoutTab(): HTMLDivElement {
    const wrap = el('div', 'mh-loadout-grid');

    const makeSection = (slotBadge: string, title: string, ids: readonly WeaponId[], slotKey: keyof PlayerLoadout) => {
      const panel = el('div', 'mh-panel');
      const head = el('div', 'mh-section-head');
      head.append(el('span', 'mh-kicker', title), el('span', 'mh-kicker-meta', slotBadge));
      panel.appendChild(head);

      const list = el('div', 'mh-weapon-list');
      for (const id of ids) {
        const spec = WEAPONS[id];
        const active = this.settings.loadout[slotKey] === id;
        const item = el('button', `mh-weapon-card${active ? ' active' : ''}`);
        item.type = 'button';

        const topRow = el('div', 'mh-weapon-top');
        topRow.appendChild(el('span', 'mh-weapon-head', spec.name));
        if (active) {
          topRow.appendChild(el('span', 'mh-equipped-tag', 'EQUIPPED'));
        }
        item.append(topRow, el('div', 'mh-weapon-desc', spec.shortDesc));

        if (!spec.isGrenade) {
          const bars = getWeaponBars(id);
          const statEl = el('div', 'mh-weapon-stats');
          const addBar = (label: string, pct: number) => {
            const row = el('div', 'mh-stat-row');
            const track = el('div', 'mh-stat-track');
            const fill = el('div', 'mh-stat-fill');
            fill.style.width = `${pct}%`;
            track.appendChild(fill);
            row.append(
              el('span', 'mh-stat-lbl', label),
              track,
              el('span', 'mh-stat-num', String(pct)),
            );
            statEl.appendChild(row);
          };
          addBar('DMG', bars.dmg);
          addBar('ROF', bars.rof);
          addBar('MOB', bars.mob);
          item.appendChild(statEl);
        }

        item.addEventListener('click', () => {
          const next: PlayerLoadout = { ...this.settings.loadout, [slotKey]: id } as PlayerLoadout;
          this.settings.loadout = next;
          this.callbacks.onChangeLoadout(next);
          this.render();
        });
        list.appendChild(item);
      }
      panel.appendChild(list);
      return panel;
    };

    wrap.append(
      makeSection('SLOT 1', 'PRIMARY WEAPON', PRIMARY_WEAPONS, 'primary'),
      makeSection('SLOT 2', 'SIDEARM', SECONDARY_WEAPONS, 'secondary'),
      makeSection('SLOT 4 · C', 'TACTICAL ORDNANCE', GRENADE_WEAPONS, 'grenade'),
    );

    const meleeNote = el('div', 'mh-melee-banner');
    meleeNote.append(
      el('span', 'mh-melee-badge', 'SLOT 3 · COMBAT KNIFE'),
      el(
        'span',
        'mh-melee-text',
        '+18% Sprint Speed · F Quick Slash (50 dmg) · Charged RMB Stab (65–90 dmg) · Backstab 1-Shot (150 dmg)',
      ),
    );
    const container = el('div', 'mh-loadout-outer');
    container.append(wrap, meleeNote);
    return container;
  }

  private buildProfileTab(): HTMLDivElement {
    const profile = this.account.getProfile();
    const cloud = this.account.getCloudStatus();
    const grid = el('div', 'mh-play-grid');

    // Left: Identity & Career Combat Record
    const left = el('div', 'mh-panel');

    const idSection = el('section', 'mh-section');
    idSection.appendChild(el('div', 'mh-kicker', 'OPERATOR IDENTITY'));
    const form = el('div', 'mh-form');

    const nameIn = el('input', 'mh-input mh-input-sm') as HTMLInputElement;
    nameIn.type = 'text';
    nameIn.maxLength = 14;
    nameIn.value = profile.displayName;
    nameIn.addEventListener('change', () => {
      const updated = this.account.updateIdentity(nameIn.value);
      this.callbacks.onProfileUpdated(updated.displayName);
      this.render();
    });
    form.appendChild(this.makeFormRow('Display Name', nameIn));

    const tagIn = el('input', 'mh-input mh-input-sm') as HTMLInputElement;
    tagIn.type = 'text';
    tagIn.maxLength = 4;
    tagIn.value = profile.callsignTag;
    tagIn.addEventListener('change', () => {
      this.account.updateIdentity(profile.displayName, tagIn.value);
      this.render();
    });
    form.appendChild(this.makeFormRow('Callsign Tag', tagIn));
    idSection.appendChild(form);

    const statsSection = el('section', 'mh-section mh-section-divider');
    statsSection.appendChild(el('div', 'mh-kicker', 'CAREER COMBAT RECORD'));
    const statsGrid = el('div', 'mh-stats-grid');
    const items: Array<[string, string]> = [
      ['KILLS', String(profile.stats.kills)],
      ['DEATHS', String(profile.stats.deaths)],
      ['K/D RATIO', computeKdRatio(profile.stats)],
      ['HEADSHOT %', computeHeadshotPct(profile.stats)],
      ['MELEE KILLS', String(profile.stats.meleeKills)],
      ['BACKSTABS', String(profile.stats.backstabs)],
      ['GRENADE KILLS', String(profile.stats.grenadeKills)],
      ['MATCHES WON', `${profile.stats.matchesWon} / ${profile.stats.matchesPlayed}`],
      ['PICKUPS', String(profile.stats.pickupsCollected)],
    ];
    for (const [k, v] of items) {
      const box = el('div', 'mh-stat-tile');
      box.append(el('div', 'mh-stat-val', v), el('div', 'mh-stat-key', k));
      statsGrid.appendChild(box);
    }
    statsSection.appendChild(statsGrid);
    left.append(idSection, statsSection);

    // Right: Local Backup & Cloud Readiness
    const right = el('div', 'mh-panel');
    const portSection = el('section', 'mh-section');
    portSection.append(
      el('div', 'mh-kicker', 'PROFILE STORAGE'),
      el('div', 'mh-cloud-badge', cloud.label),
      el(
        'p',
        'mh-body-copy',
        'Stats, callsign, and favorite loadout are stored locally in this browser with zero backend lock-in. Export a JSON backup anytime or import it on another device.',
      ),
    );

    const btnCol = el('div', 'mh-btn-stack mh-section mh-section-divider');
    const exportBtn = el('button', 'mh-btn', 'EXPORT PROFILE JSON');
    exportBtn.type = 'button';
    exportBtn.addEventListener('click', () => {
      const blob = new Blob([this.account.exportJson()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bsgo-profile-${profile.displayName.toLowerCase()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    const importInput = document.createElement('input');
    importInput.type = 'file';
    importInput.accept = 'application/json';
    importInput.style.display = 'none';
    importInput.addEventListener('change', () => {
      const file = importInput.files?.[0];
      if (!file) return;
      void file.text().then((txt) => {
        try {
          const imported = this.account.importJson(txt);
          this.callbacks.onProfileUpdated(imported.displayName);
          this.callbacks.onChangeLoadout(imported.favoriteLoadout);
          this.statusToast = 'Profile imported successfully.';
          this.render();
        } catch {
          this.statusToast = 'Could not parse profile JSON file.';
          this.render();
        }
      });
    });

    const importBtn = el('button', 'mh-btn', 'IMPORT PROFILE JSON');
    importBtn.type = 'button';
    importBtn.addEventListener('click', () => importInput.click());

    const resetBtn = el('button', 'mh-btn mh-btn-danger', 'RESET CAREER STATS');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      this.account.resetStats();
      this.render();
    });

    btnCol.append(exportBtn, importBtn, importInput, resetBtn);
    right.append(portSection, btnCol);
    if (this.statusToast) {
      right.appendChild(el('div', 'mh-status-line', this.statusToast));
    }

    grid.append(left, right);
    return grid;
  }

  private renderPauseOverlay(): void {
    this.pauseEl.replaceChildren();
    const card = el('div', 'mh-pause-card');
    const ms = this.netStatus.matchState;
    card.append(
      el(
        'div',
        'mh-kicker',
        this.netStatus.mode === 'solo'
          ? 'SOLO PRACTICE · PAUSED'
          : `ROOM ${this.netStatus.roomCode ?? ''} · ${GAME_MODES[ms.mode].shortName}`,
      ),
      el('div', 'mh-pause-title', 'PAUSED'),
    );

    const resumeBtn = el('button', 'mh-cta-primary', 'RESUME MATCH');
    resumeBtn.type = 'button';
    resumeBtn.addEventListener('click', () => this.callbacks.onResumeMatch());

    const loadoutBtn = el('button', 'mh-btn', 'EDIT LOADOUT');
    loadoutBtn.type = 'button';
    loadoutBtn.addEventListener('click', () => {
      this.activeTab = 'loadout';
      this.setMode(this.netStatus.mode === 'solo' ? 'main' : 'lobby');
    });

    const settingsBtn = el('button', 'mh-btn', 'SETTINGS');
    settingsBtn.type = 'button';
    settingsBtn.addEventListener('click', () => this.callbacks.onOpenSettings());

    const actions = el('div', 'mh-btn-stack');
    actions.append(resumeBtn, loadoutBtn, settingsBtn);

    if (this.netStatus.mode === 'host') {
      const lobbyBtn = el('button', 'mh-btn', 'RETURN TO ROOM LOBBY');
      lobbyBtn.type = 'button';
      lobbyBtn.addEventListener('click', () => this.callbacks.onReturnToLobby());
      actions.appendChild(lobbyBtn);
    }

    if (this.netStatus.mode !== 'solo') {
      const leaveBtn = el('button', 'mh-btn mh-btn-danger', 'LEAVE ROOM');
      leaveBtn.type = 'button';
      leaveBtn.addEventListener('click', () => this.callbacks.onLeaveRoom());
      actions.appendChild(leaveBtn);
    } else {
      const mainBtn = el('button', 'mh-btn', 'MAIN MENU');
      mainBtn.type = 'button';
      mainBtn.addEventListener('click', () => {
        this.activeTab = 'play';
        this.setMode('main');
      });
      actions.appendChild(mainBtn);
    }

    card.appendChild(actions);
    this.pauseEl.appendChild(card);
  }

  private renderMatchEndOverlay(): void {
    this.matchEndEl.replaceChildren();
    const ms = this.netStatus.matchState;
    const isHost = this.netStatus.mode === 'host';

    const card = el('div', 'mh-matchend-card');
    card.append(
      el('div', 'mh-kicker', `${GAME_MODES[ms.mode].name.toUpperCase()} · MATCH COMPLETE`),
      el('div', `mh-winner-title mh-win-${ms.winnerTeam}`, ms.winnerLabel || 'MATCH OVER'),
    );

    if (isTeamMode(ms.mode)) {
      const score = el('div', 'mh-final-score');
      score.append(
        el('span', 'mh-score-red', `RED ${ms.scoreRed}`),
        el('span', 'mh-score-sep', '—'),
        el('span', 'mh-score-blue', `${ms.scoreBlue} BLUE`),
      );
      card.appendChild(score);
    }

    // Ranked leaderboard table
    const table = el('div', 'mh-lb-table');
    const sorted = [...this.netStatus.roster].sort((a, b) => b.score - a.score || b.kills - a.kills);
    const hdr = el('div', 'mh-lb-row mh-lb-head');
    hdr.append(
      el('span', '', 'OPERATOR'),
      el('span', '', 'SCORE'),
      el('span', '', 'K / D'),
      el('span', '', 'PING'),
    );
    table.appendChild(hdr);
    for (const r of sorted) {
      const row = el('div', `mh-lb-row mh-lb-${r.team}`);
      row.append(
        el('span', '', r.name),
        el('span', '', String(r.score)),
        el('span', '', `${r.kills} / ${r.deaths}`),
        el('span', '', r.isHost ? 'HOST' : `${r.pingMs}ms`),
      );
      table.appendChild(row);
    }
    card.appendChild(table);

    const footer = el('div', 'mh-inline-row mh-section mh-section-divider');
    if (isHost) {
      const rematchBtn = el('button', 'mh-cta-primary', 'REMATCH');
      rematchBtn.type = 'button';
      rematchBtn.addEventListener('click', () => this.callbacks.onStartMatch());
      const lobbyBtn = el('button', 'mh-btn', 'RETURN TO LOBBY');
      lobbyBtn.type = 'button';
      lobbyBtn.addEventListener('click', () => this.callbacks.onReturnToLobby());
      footer.append(rematchBtn, lobbyBtn);
    } else {
      footer.appendChild(el('div', 'mh-wait-banner', 'Waiting for Host to start Rematch or return to Lobby…'));
      const leaveBtn = el('button', 'mh-btn mh-btn-danger', 'LEAVE ROOM');
      leaveBtn.type = 'button';
      leaveBtn.addEventListener('click', () => this.callbacks.onLeaveRoom());
      footer.appendChild(leaveBtn);
    }
    card.appendChild(footer);
    this.matchEndEl.appendChild(card);
  }
}
