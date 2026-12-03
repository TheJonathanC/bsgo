import { PlayerState, TICK_RATE, WeaponState, len2, radToDeg } from '../../sim';
import { APP_VERSION } from '../../version';
import { RenderStats } from '../render/SceneRenderer';

export interface DebugFrameInfo {
  frameMs: number;
  ticksThisFrame: number;
  rawMouse: boolean;
  renderStats: RenderStats;
  state: PlayerState;
  weapon: WeaponState;
  aimDistance: number | null;
  netMode: 'solo' | 'host' | 'client';
  peerCount: number;
  pingMs: number;
}

const HISTORY_LEN = 120;

export class DebugOverlay {
  private readonly el: HTMLDivElement;
  private readonly fpsLabelEl: HTMLSpanElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly gridEl: HTMLDivElement;

  private readonly frameHistory = new Float32Array(HISTORY_LEN);
  private historyIdx = 0;
  private visible = false;
  private lastTextUpdateMs = 0;

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'debug-overlay hidden';

    const header = document.createElement('div');
    header.className = 'debug-header';
    const title = document.createElement('span');
    title.textContent = `PERF / SIM (F3) · ${APP_VERSION}`;
    this.fpsLabelEl = document.createElement('span');
    this.fpsLabelEl.textContent = '-- FPS';
    header.append(title, this.fpsLabelEl);

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'debug-graph';
    this.canvas.width = 268;
    this.canvas.height = 62;
    this.ctx = this.canvas.getContext('2d')!;

    this.gridEl = document.createElement('div');
    this.gridEl.className = 'debug-grid';

    this.el.append(header, this.canvas, this.gridEl);
    root.appendChild(this.el);
  }

  toggle(): boolean {
    this.visible = !this.visible;
    this.el.classList.toggle('hidden', !this.visible);
    return this.visible;
  }

  isVisible(): boolean {
    return this.visible;
  }

  update(info: DebugFrameInfo, nowMs: number): void {
    this.frameHistory[this.historyIdx] = info.frameMs;
    this.historyIdx = (this.historyIdx + 1) % HISTORY_LEN;

    if (!this.visible) return;

    this.drawGraph();

    if (nowMs - this.lastTextUpdateMs < 70) return;
    this.lastTextUpdateMs = nowMs;

    let sum = 0;
    let count = 0;
    let maxMs = 0;
    for (let i = 0; i < HISTORY_LEN; i++) {
      const v = this.frameHistory[i]!;
      if (v > 0) {
        sum += v;
        count++;
        if (v > maxMs) maxMs = v;
      }
    }
    const avgMs = count > 0 ? sum / count : info.frameMs;
    const fps = avgMs > 0.01 ? Math.round(1000 / avgMs) : 0;
    this.fpsLabelEl.textContent = `${fps} FPS · ${avgMs.toFixed(2)} ms`;

    const s = info.state;
    const hSpeed = len2(s.vx, s.vz);
    const slopeDeg = radToDeg(Math.acos(Math.min(1, Math.max(-1, s.groundNormalY))));

    const rows: Array<[string, string]> = [
      ['Frame max / avg', `${maxMs.toFixed(1)} / ${avgMs.toFixed(2)} ms`],
      ['Sim rate / ticks', `${TICK_RATE} Hz (${info.ticksThisFrame}/f)`],
      ['Mouse input', info.rawMouse ? 'RAW (unadjusted)' : 'Standard Lock'],
      ['Draw calls / tris', `${info.renderStats.drawCalls} / ${info.renderStats.triangles.toLocaleString()}`],
      ['Pos (x, y, z)', `${s.x.toFixed(2)}, ${s.y.toFixed(2)}, ${s.z.toFixed(2)}`],
      ['Speed (horiz / vy)', `${hSpeed.toFixed(2)} / ${s.vy.toFixed(2)} m/s`],
      ['Ground / slope', `${s.grounded ? s.groundSurface : 'air'} (${slopeDeg.toFixed(1)}°)`],
      ['Crouch / lean', `${(s.crouchFraction * 100).toFixed(0)}% / ${(s.leanEffective * 100).toFixed(0)}%`],
      ['Spread / recoil', `${info.weapon.currentSpreadDeg.toFixed(2)}° / #${info.weapon.recoilProgress.toFixed(1)}`],
      ['Aim ray dist', info.aimDistance !== null ? `${info.aimDistance.toFixed(2)} m` : '—'],
      [
        'Net / ping',
        info.netMode === 'solo'
          ? 'Solo'
          : `${info.netMode.toUpperCase()} (${info.peerCount} peers · ${info.pingMs} ms)`,
      ],
    ];

    this.gridEl.innerHTML = rows
      .map(([k, v]) => `<span class="debug-k">${k}</span><span class="debug-v">${v}</span>`)
      .join('');
  }

  private drawGraph(): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    ctx.clearRect(0, 0, w, h);

    // Reference lines: 16.67 ms (60 fps) & 6.94 ms (144 fps) on 0..25 ms scale
    const maxScaleMs = 25;
    const y60 = h - (16.67 / maxScaleMs) * h;
    const y144 = h - (6.94 / maxScaleMs) * h;

    ctx.strokeStyle = 'rgba(248, 113, 113, 0.35)';
    ctx.beginPath();
    ctx.moveTo(0, y60);
    ctx.lineTo(w, y60);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(52, 211, 153, 0.35)';
    ctx.beginPath();
    ctx.moveTo(0, y144);
    ctx.lineTo(w, y144);
    ctx.stroke();

    const barW = w / HISTORY_LEN;
    for (let i = 0; i < HISTORY_LEN; i++) {
      const idx = (this.historyIdx + i) % HISTORY_LEN;
      const ms = this.frameHistory[idx]!;
      if (ms <= 0) continue;
      const clamped = Math.min(ms, maxScaleMs);
      const barH = (clamped / maxScaleMs) * h;
      ctx.fillStyle = ms <= 7.5 ? '#34d399' : ms <= 16.7 ? '#60a5fa' : '#f87171';
      ctx.fillRect(i * barW, h - barH, Math.max(1, barW - 0.5), barH);
    }
  }
}
