import {
  BIND_LABELS,
  BindAction,
  ClientSettings,
  DEFAULT_KEYBINDS,
  HoldOrToggle,
  SensGame,
  ShadowQuality,
  createDefaultSettings,
  formatKeyCode,
} from '../settings';

export interface SettingsModalCallbacks {
  onUpdate: (settings: ClientSettings) => void;
  onBeginKeyCapture: (onCapture: (code: string) => void) => void;
  onCancelKeyCapture: () => void;
  onClose: () => void;
}

type TabId = 'controls' | 'video' | 'crosshair' | 'keybinds';

export class SettingsModal {
  private readonly backdrop: HTMLDivElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly tabButtons = new Map<TabId, HTMLButtonElement>();
  private settings: ClientSettings;
  private readonly callbacks: SettingsModalCallbacks;
  private activeTab: TabId = 'controls';
  private visible = false;

  constructor(root: HTMLElement, settings: ClientSettings, callbacks: SettingsModalCallbacks) {
    this.settings = settings;
    this.callbacks = callbacks;

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'modal-backdrop hidden';

    const card = document.createElement('div');
    card.className = 'modal-card';

    const header = document.createElement('div');
    header.className = 'panel-header';
    const title = document.createElement('h2');
    title.className = 'panel-title';
    title.textContent = 'Settings';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'icon-close';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => this.hide());
    header.append(title, closeBtn);

    const tabs = document.createElement('div');
    tabs.className = 'modal-tabs';
    const tabDefs: Array<[TabId, string]> = [
      ['controls', 'Mouse & Controls'],
      ['video', 'Video & Audio'],
      ['crosshair', 'Crosshair'],
      ['keybinds', 'Keybinds'],
    ];
    for (const [id, label] of tabDefs) {
      const btn = document.createElement('button');
      btn.className = 'modal-tab';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        this.callbacks.onCancelKeyCapture();
        this.activeTab = id;
        this.renderTab();
      });
      this.tabButtons.set(id, btn);
      tabs.appendChild(btn);
    }

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'panel-body';

    const footer = document.createElement('div');
    footer.className = 'panel-footer';

    const resetBtn = document.createElement('button');
    resetBtn.className = 'btn';
    resetBtn.textContent = 'Reset Defaults';
    resetBtn.addEventListener('click', () => {
      const fresh = createDefaultSettings();
      Object.assign(this.settings, fresh);
      this.settings.crosshair = { ...fresh.crosshair };
      this.settings.keybinds = { ...DEFAULT_KEYBINDS };
      this.emit();
      this.renderTab();
    });

    const doneBtn = document.createElement('button');
    doneBtn.className = 'btn btn-primary';
    doneBtn.textContent = 'Done';
    doneBtn.addEventListener('click', () => this.hide());

    footer.append(resetBtn, doneBtn);
    card.append(header, tabs, this.bodyEl, footer);
    this.backdrop.appendChild(card);
    root.appendChild(this.backdrop);
  }

  show(): void {
    this.visible = true;
    this.backdrop.classList.remove('hidden');
    this.renderTab();
  }

  hide(): void {
    this.callbacks.onCancelKeyCapture();
    this.visible = false;
    this.backdrop.classList.add('hidden');
    this.callbacks.onClose();
  }

  isVisible(): boolean {
    return this.visible;
  }

  private emit(): void {
    this.callbacks.onUpdate(this.settings);
  }

  private renderTab(): void {
    for (const [id, btn] of this.tabButtons) {
      btn.classList.toggle('active', id === this.activeTab);
    }
    this.bodyEl.innerHTML = '';

    if (this.activeTab === 'controls') this.renderControlsTab();
    else if (this.activeTab === 'video') this.renderVideoTab();
    else if (this.activeTab === 'crosshair') this.renderCrosshairTab();
    else this.renderKeybindsTab();
  }

  private addRow(label: string, hint: string | null, control: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'setting-row';
    const left = document.createElement('div');
    left.innerHTML = `<div>${label}</div>${hint ? `<div class="setting-hint">${hint}</div>` : ''}`;
    const right = document.createElement('div');
    right.className = 'setting-control';
    right.appendChild(control);
    row.append(left, right);
    this.bodyEl.appendChild(row);
  }

  private renderControlsTab(): void {
    // Sensitivity scale selector (Valorant vs CS2)
    const gameSelect = document.createElement('select');
    gameSelect.className = 'setting-select';
    gameSelect.innerHTML = `
      <option value="valorant">Valorant (×1.00)</option>
      <option value="cs2">CS2 (÷3.18)</option>
    `;
    gameSelect.value = this.settings.sensGame;
    gameSelect.addEventListener('change', () => {
      const next = gameSelect.value as SensGame;
      if (next !== this.settings.sensGame) {
        // Convert existing sensitivity smoothly when switching scales
        this.settings.sensitivity =
          next === 'cs2'
            ? Number((this.settings.sensitivity * 3.18).toFixed(3))
            : Number((this.settings.sensitivity / 3.18).toFixed(3));
        this.settings.sensGame = next;
        this.emit();
        this.renderTab();
      }
    });
    this.addRow('Sensitivity scale', 'CS2 sens ÷ 3.18 = Valorant sens', gameSelect);

    // Sensitivity slider + exact numeric box + live Valorant/CS2 conversion
    const sensWrap = document.createElement('div');
    sensWrap.style.display = 'flex';
    sensWrap.style.flexDirection = 'column';
    sensWrap.style.alignItems = 'flex-end';
    sensWrap.style.gap = '4px';
    sensWrap.style.width = '240px';

    const sensTop = document.createElement('div');
    sensTop.style.display = 'flex';
    sensTop.style.alignItems = 'center';
    sensTop.style.gap = '8px';
    sensTop.style.width = '100%';

    const isCs2 = this.settings.sensGame === 'cs2';
    const sensSlider = document.createElement('input');
    sensSlider.type = 'range';
    sensSlider.min = isCs2 ? '0.15' : '0.05';
    sensSlider.max = isCs2 ? '6.0' : '2.0';
    sensSlider.step = '0.01';
    sensSlider.value = String(this.settings.sensitivity);

    const sensInput = document.createElement('input');
    sensInput.type = 'number';
    sensInput.className = 'setting-number';
    sensInput.step = '0.01';
    sensInput.min = '0.02';
    sensInput.max = '12';
    sensInput.style.width = '72px';
    sensInput.value = String(this.settings.sensitivity);

    const convHint = document.createElement('span');
    convHint.className = 'setting-hint';
    const updateConv = (): void => {
      const other =
        this.settings.sensGame === 'valorant'
          ? `Equivalent CS2: ${(this.settings.sensitivity * 3.18).toFixed(2)}`
          : `Equivalent Valorant: ${(this.settings.sensitivity / 3.18).toFixed(3)}`;
      convHint.textContent = other;
    };
    updateConv();

    sensSlider.addEventListener('input', () => {
      const v = Number(sensSlider.value);
      if (Number.isFinite(v) && v > 0) {
        this.settings.sensitivity = v;
        sensInput.value = v.toFixed(2);
        updateConv();
        this.emit();
      }
    });

    sensInput.addEventListener('input', () => {
      const v = Number(sensInput.value);
      if (Number.isFinite(v) && v > 0) {
        this.settings.sensitivity = v;
        sensSlider.value = String(Math.min(Number(sensSlider.max), Math.max(Number(sensSlider.min), v)));
        updateConv();
        this.emit();
      }
    });

    sensTop.append(sensSlider, sensInput);
    sensWrap.append(sensTop, convHint);
    this.addRow('Mouse sensitivity', 'Applied on every raw mouse event', sensWrap);

    // Scoped / ADS sensitivity multiplier slider
    const scopedWrap = this.makeRangeControl(
      Math.round(this.settings.scopedMultiplier * 100),
      40,
      150,
      5,
      '%',
      (v) => {
        this.settings.scopedMultiplier = v / 100;
        this.emit();
      },
    );
    this.addRow('ADS / scoped sens multiplier', 'Relative sensitivity while aiming down sights', scopedWrap);

    // Crouch mode
    const crouchSel = document.createElement('select');
    crouchSel.className = 'setting-select';
    crouchSel.innerHTML = `<option value="hold">Hold</option><option value="toggle">Toggle</option>`;
    crouchSel.value = this.settings.crouchMode;
    crouchSel.addEventListener('change', () => {
      this.settings.crouchMode = crouchSel.value as HoldOrToggle;
      this.emit();
    });
    this.addRow('Crouch behavior', '110 ms transition; air crouch lifts feet', crouchSel);

    // Lean mode
    const leanSel = document.createElement('select');
    leanSel.className = 'setting-select';
    leanSel.innerHTML = `<option value="hold">Hold</option><option value="toggle">Toggle</option>`;
    leanSel.value = this.settings.leanMode;
    leanSel.addEventListener('change', () => {
      this.settings.leanMode = leanSel.value as HoldOrToggle;
      this.emit();
    });
    this.addRow('Lean / peek behavior (Q/E)', '0.35 m sideways shift + 8° roll', leanSel);
  }

  private renderVideoTab(): void {
    // Horizontal FOV (75..125, default 112)
    const fovWrap = this.makeRangeControl(this.settings.fov, 75, 125, 1, '°', (v) => {
      this.settings.fov = v;
      this.emit();
    });
    this.addRow('Horizontal FOV', 'Default 112° (+ dynamic run-speed FOV kick)', fovWrap);

    // Render scale
    const scaleWrap = this.makeRangeControl(
      Math.round(this.settings.renderScale * 100),
      50,
      100,
      5,
      '%',
      (v) => {
        this.settings.renderScale = v / 100;
        this.emit();
      },
    );
    this.addRow('Render scale', 'Lower for higher FPS on integrated GPUs', scaleWrap);

    // Shadows
    const shadowSel = document.createElement('select');
    shadowSel.className = 'setting-select';
    shadowSel.innerHTML = `
      <option value="off">Off</option>
      <option value="low">Low (1024)</option>
      <option value="high">High (2048)</option>
    `;
    shadowSel.value = this.settings.shadows;
    shadowSel.addEventListener('change', () => {
      this.settings.shadows = shadowSel.value as ShadowQuality;
      this.emit();
    });
    this.addRow('Shadow quality', 'Single directional sun shadow map', shadowSel);

    // Master volume
    const volWrap = this.makeRangeControl(
      Math.round(this.settings.masterVolume * 100),
      0,
      100,
      5,
      '%',
      (v) => {
        this.settings.masterVolume = v / 100;
        this.emit();
      },
    );
    this.addRow('Master volume', 'Synthesized Web Audio footsteps & landings', volWrap);
  }

  private renderCrosshairTab(): void {
    const ch = this.settings.crosshair;

    const colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.value = ch.color;
    colorInput.addEventListener('input', () => {
      ch.color = colorInput.value;
      this.emit();
    });
    this.addRow('Color', null, colorInput);

    this.addRow(
      'Line length',
      null,
      this.makeRangeControl(ch.length, 2, 18, 1, 'px', (v) => {
        ch.length = v;
        this.emit();
      }),
    );

    this.addRow(
      'Thickness',
      null,
      this.makeRangeControl(ch.thickness, 1, 6, 1, 'px', (v) => {
        ch.thickness = v;
        this.emit();
      }),
    );

    this.addRow(
      'Center gap',
      null,
      this.makeRangeControl(ch.gap, 0, 14, 1, 'px', (v) => {
        ch.gap = v;
        this.emit();
      }),
    );

    this.addRow(
      'Outline',
      'Dark 1px outline for readability',
      this.makeCheckbox(ch.outline, (checked) => {
        ch.outline = checked;
        this.emit();
      }),
    );

    this.addRow(
      'Center dot',
      null,
      this.makeCheckbox(ch.dot, (checked) => {
        ch.dot = checked;
        this.emit();
      }),
    );

    this.addRow(
      'Movement error',
      'Expands when moving; closes tight on counter-strafe stop',
      this.makeCheckbox(ch.dynamicMovement, (checked) => {
        ch.dynamicMovement = checked;
        this.emit();
      }),
    );
  }

  private renderKeybindsTab(): void {
    const actions = Object.keys(BIND_LABELS) as BindAction[];
    for (const action of actions) {
      const btn = document.createElement('button');
      btn.className = 'btn bind-btn';
      btn.textContent = formatKeyCode(this.settings.keybinds[action]);
      btn.addEventListener('click', () => {
        this.callbacks.onCancelKeyCapture();
        btn.classList.add('listening');
        btn.textContent = 'Press key...';
        this.callbacks.onBeginKeyCapture((code) => {
          this.settings.keybinds[action] = code;
          this.emit();
          this.renderTab();
        });
      });
      this.addRow(BIND_LABELS[action], null, btn);
    }
  }

  private makeRangeControl(
    initial: number,
    min: number,
    max: number,
    step: number,
    unit: string,
    onChange: (v: number) => void,
  ): HTMLElement {
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.alignItems = 'center';
    wrap.style.gap = '10px';
    wrap.style.width = '210px';

    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(min);
    range.max = String(max);
    range.step = String(step);
    range.value = String(initial);

    const lbl = document.createElement('span');
    lbl.className = 'tunable-val';
    lbl.style.minWidth = '48px';
    lbl.style.textAlign = 'right';
    lbl.textContent = `${initial}${unit}`;

    range.addEventListener('input', () => {
      const v = Number(range.value);
      lbl.textContent = `${v}${unit}`;
      onChange(v);
    });

    wrap.append(range, lbl);
    return wrap;
  }

  private makeCheckbox(initial: boolean, onChange: (checked: boolean) => void): HTMLElement {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = initial;
    cb.style.width = '18px';
    cb.style.height = '18px';
    cb.style.accentColor = '#3b82f6';
    cb.addEventListener('change', () => onChange(cb.checked));
    return cb;
  }
}
