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
    this.backdrop.addEventListener('mousedown', (e) => {
      if (e.target === this.backdrop) this.hide();
    });
    window.addEventListener('keydown', (e) => {
      if (this.visible && e.code === 'Escape') this.hide();
    });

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
      ['controls', 'Mouse'],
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
    resetBtn.className = 'btn btn-ghost';
    resetBtn.textContent = 'Reset to defaults';
    resetBtn.addEventListener('click', () => {
      const fresh = createDefaultSettings();
      const keepName = this.settings.playerName;
      Object.assign(this.settings, fresh);
      this.settings.playerName = keepName;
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
    if (!this.visible) return;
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
    this.bodyEl.classList.toggle('panel-body-compact', this.activeTab === 'keybinds');

    if (this.activeTab === 'controls') this.renderControlsTab();
    else if (this.activeTab === 'video') this.renderVideoTab();
    else if (this.activeTab === 'crosshair') this.renderCrosshairTab();
    else this.renderKeybindsTab();
  }

  private addRow(label: string, hint: string | null, control: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'setting-row';
    const left = document.createElement('div');
    const labelEl = document.createElement('div');
    labelEl.textContent = label;
    left.appendChild(labelEl);
    if (hint) {
      const hintEl = document.createElement('div');
      hintEl.className = 'setting-hint';
      hintEl.textContent = hint;
      left.appendChild(hintEl);
    }
    const right = document.createElement('div');
    right.className = 'setting-control';
    right.appendChild(control);
    row.append(left, right);
    this.bodyEl.appendChild(row);
  }

  private makeSelect<T extends string>(options: Array<[T, string]>, value: T, onChange: (v: T) => void): HTMLSelectElement {
    const sel = document.createElement('select');
    sel.className = 'setting-select';
    for (const [v, label] of options) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = label;
      sel.appendChild(opt);
    }
    sel.value = value;
    sel.addEventListener('change', () => onChange(sel.value as T));
    return sel;
  }

  private renderControlsTab(): void {
    // Sensitivity scale (lets players carry over their sens from other games)
    this.addRow(
      'Sensitivity scale',
      null,
      this.makeSelect<SensGame>(
        [
          ['valorant', 'Valorant'],
          ['cs2', 'CS2'],
        ],
        this.settings.sensGame,
        (next) => {
          if (next === this.settings.sensGame) return;
          this.settings.sensitivity =
            next === 'cs2'
              ? Number((this.settings.sensitivity * 3.18).toFixed(3))
              : Number((this.settings.sensitivity / 3.18).toFixed(3));
          this.settings.sensGame = next;
          this.emit();
          this.renderTab();
        },
      ),
    );

    // Sensitivity slider + exact numeric input
    const sensWrap = document.createElement('div');
    sensWrap.className = 'setting-range';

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
    sensInput.value = String(this.settings.sensitivity);

    sensSlider.addEventListener('input', () => {
      const v = Number(sensSlider.value);
      if (Number.isFinite(v) && v > 0) {
        this.settings.sensitivity = v;
        sensInput.value = v.toFixed(2);
        this.emit();
      }
    });
    sensInput.addEventListener('input', () => {
      const v = Number(sensInput.value);
      if (Number.isFinite(v) && v > 0) {
        this.settings.sensitivity = v;
        sensSlider.value = String(Math.min(Number(sensSlider.max), Math.max(Number(sensSlider.min), v)));
        this.emit();
      }
    });

    sensWrap.append(sensSlider, sensInput);
    this.addRow('Sensitivity', null, sensWrap);

    this.addRow(
      'Aim sensitivity',
      null,
      this.makeRangeControl(Math.round(this.settings.scopedMultiplier * 100), 40, 150, 5, '%', (v) => {
        this.settings.scopedMultiplier = v / 100;
        this.emit();
      }),
    );

    const holdToggle: Array<[HoldOrToggle, string]> = [
      ['hold', 'Hold'],
      ['toggle', 'Toggle'],
    ];
    this.addRow(
      'Crouch',
      null,
      this.makeSelect(holdToggle, this.settings.crouchMode, (v) => {
        this.settings.crouchMode = v;
        this.emit();
      }),
    );
    this.addRow(
      'Lean',
      null,
      this.makeSelect(holdToggle, this.settings.leanMode, (v) => {
        this.settings.leanMode = v;
        this.emit();
      }),
    );
  }

  private renderVideoTab(): void {
    this.addRow(
      'Field of view',
      null,
      this.makeRangeControl(this.settings.fov, 75, 125, 1, '°', (v) => {
        this.settings.fov = v;
        this.emit();
      }),
    );

    this.addRow(
      'Render scale',
      null,
      this.makeRangeControl(Math.round(this.settings.renderScale * 100), 50, 100, 5, '%', (v) => {
        this.settings.renderScale = v / 100;
        this.emit();
      }),
    );

    this.addRow(
      'Shadows',
      null,
      this.makeSelect<ShadowQuality>(
        [
          ['off', 'Off'],
          ['low', 'Low'],
          ['high', 'High'],
        ],
        this.settings.shadows,
        (v) => {
          this.settings.shadows = v;
          this.emit();
        },
      ),
    );

    this.addRow(
      'Master volume',
      null,
      this.makeRangeControl(Math.round(this.settings.masterVolume * 100), 0, 100, 5, '%', (v) => {
        this.settings.masterVolume = v / 100;
        this.emit();
      }),
    );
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
      'Length',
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
      'Gap',
      null,
      this.makeRangeControl(ch.gap, 0, 14, 1, 'px', (v) => {
        ch.gap = v;
        this.emit();
      }),
    );
    this.addRow(
      'Outline',
      null,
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
      null,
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
        btn.textContent = 'Press a key';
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
    wrap.className = 'setting-range';

    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(min);
    range.max = String(max);
    range.step = String(step);
    range.value = String(initial);

    const lbl = document.createElement('span');
    lbl.className = 'setting-val';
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
    cb.style.width = '16px';
    cb.style.height = '16px';
    cb.style.accentColor = '#f2f3f5';
    cb.style.cursor = 'pointer';
    cb.addEventListener('change', () => onChange(cb.checked));
    return cb;
  }
}
