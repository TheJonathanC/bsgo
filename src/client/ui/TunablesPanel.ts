import {
  MovementTunables,
  TUNABLE_SPECS,
  TunableKey,
  createDefaultTunables,
} from '../../sim';

export interface TunablesPanelCallbacks {
  onChange: () => void;
  onClose: () => void;
}

export class TunablesPanel {
  private readonly el: HTMLDivElement;
  private readonly tunables: MovementTunables;
  private readonly callbacks: TunablesPanelCallbacks;
  private readonly inputs = new Map<TunableKey, { range: HTMLInputElement; valEl: HTMLSpanElement; unit: string }>();
  private visible = false;

  constructor(root: HTMLElement, tunables: MovementTunables, callbacks: TunablesPanelCallbacks) {
    this.tunables = tunables;
    this.callbacks = callbacks;

    this.el = document.createElement('div');
    this.el.className = 'tunables-panel hidden';

    const header = document.createElement('div');
    header.className = 'panel-header';
    const title = document.createElement('h2');
    title.className = 'panel-title';
    title.textContent = 'Live Movement Tunables (F4)';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'icon-close';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => this.hide());
    header.append(title, closeBtn);

    const body = document.createElement('div');
    body.className = 'panel-body';

    const groups = ['Speed', 'Ground', 'Air & Jump', 'Traversal', 'Bean & Peek'] as const;
    for (const group of groups) {
      const specs = TUNABLE_SPECS.filter((s) => s.group === group);
      if (specs.length === 0) continue;

      const gTitle = document.createElement('div');
      gTitle.className = 'tunable-group-title';
      gTitle.textContent = group;
      body.appendChild(gTitle);

      for (const spec of specs) {
        const row = document.createElement('div');
        row.className = 'tunable-row';

        const top = document.createElement('div');
        top.className = 'tunable-row-top';
        const lbl = document.createElement('span');
        lbl.textContent = spec.label;
        const valEl = document.createElement('span');
        valEl.className = 'tunable-val';
        valEl.textContent = this.formatVal(this.tunables[spec.key], spec.unit);
        top.append(lbl, valEl);

        const range = document.createElement('input');
        range.type = 'range';
        range.min = String(spec.min);
        range.max = String(spec.max);
        range.step = String(spec.step);
        range.value = String(this.tunables[spec.key]);
        range.addEventListener('input', () => {
          const v = Number(range.value);
          this.tunables[spec.key] = v;
          valEl.textContent = this.formatVal(v, spec.unit);
          this.callbacks.onChange();
        });

        this.inputs.set(spec.key, { range, valEl, unit: spec.unit });
        row.append(top, range);
        body.appendChild(row);
      }
    }

    const footer = document.createElement('div');
    footer.className = 'panel-footer';

    const resetBtn = document.createElement('button');
    resetBtn.className = 'btn';
    resetBtn.textContent = 'Reset Defaults';
    resetBtn.addEventListener('click', () => {
      const defaults = createDefaultTunables();
      for (const spec of TUNABLE_SPECS) {
        this.tunables[spec.key] = defaults[spec.key];
      }
      this.syncInputs();
      this.callbacks.onChange();
    });

    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn';
    copyBtn.textContent = 'Copy JSON';
    copyBtn.addEventListener('click', () => {
      void navigator.clipboard?.writeText(JSON.stringify(this.tunables, null, 2));
      copyBtn.textContent = 'Copied!';
      window.setTimeout(() => {
        copyBtn.textContent = 'Copy JSON';
      }, 1000);
    });

    footer.append(resetBtn, copyBtn);
    this.el.append(header, body, footer);
    root.appendChild(this.el);
  }

  private formatVal(v: number, unit: string): string {
    const num = Number.isInteger(v) ? String(v) : v.toFixed(v < 0.1 ? 3 : 2);
    return unit ? `${num} ${unit}` : num;
  }

  private syncInputs(): void {
    for (const [key, entry] of this.inputs) {
      const v = this.tunables[key];
      entry.range.value = String(v);
      entry.valEl.textContent = this.formatVal(v, entry.unit);
    }
  }

  show(): void {
    this.visible = true;
    this.syncInputs();
    this.el.classList.remove('hidden');
  }

  hide(): void {
    this.visible = false;
    this.el.classList.add('hidden');
    this.callbacks.onClose();
  }

  toggle(): boolean {
    if (this.visible) this.hide();
    else this.show();
    return this.visible;
  }

  isVisible(): boolean {
    return this.visible;
  }
}
