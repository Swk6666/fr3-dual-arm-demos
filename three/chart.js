// The single-arm page's charts (sim-web, simulation/web/three_app/main.js) for rows of samples: one
// Float32Array [time, ...values] of `stride` columns. Adds a crosshair, and a click to seek in a replay.
const FONT = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const dark = matchMedia('(prefers-color-scheme: dark)');
export const ink = (opacity) => (dark.matches ? `rgba(255, 255, 255, ${opacity})` : `rgba(0, 0, 0, ${opacity})`);
export const BLUE = () => (dark.matches ? '#2997ff' : '#0071e3');
export const STAT = '#a1a1a6';

// A context in CSS pixels, cleared; null while the canvas is not laid out.
function open(canvas) {
  const ratio = Math.min(devicePixelRatio || 1, 2), w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
  }
  const g = canvas.getContext('2d');
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, w, h);
  return { g, w, h };
}

export class LineChart {
  // series: [{column, color(), digits, width, dash}]; floor: the smallest top of the axis, which starts at 0.
  constructor(canvas, series, { floor = 0 } = {}) {
    Object.assign(this, { canvas, series, floor });
    canvas.addEventListener('pointermove', (e) => { this.hover = e.offsetX; this.redraw(); });
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.redraw(); });
    canvas.addEventListener('pointerdown', (e) => { if (this.onSeek && this.time) this.onSeek(this.time(e.offsetX)); });
  }
  // span: [t0, t1] of the axis; cursor: the time to mark in a replay, null in a live run.
  draw(rows, stride, count, span, cursor = null) {
    this.state = [rows, stride, count, span, cursor];
    this.redraw();
  }
  redraw() {
    const view = this.state && open(this.canvas);
    if (!view) return;
    const { g, w, h } = view, [rows, stride, count, [t0, t1], cursor] = this.state;
    const left = 38, right = w - 8, top = 10, bottom = h - 18, live = cursor === null;
    g.strokeStyle = ink(0.06);
    g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = top + ((bottom - top) * i) / 4;
      g.beginPath(); g.moveTo(left, y); g.lineTo(right, y); g.stroke();
    }
    if (count < 2) return;
    let high = 0;
    for (let i = 0; i < count; i++) {
      if (rows[i * stride] < t0) continue;
      for (const s of this.series) if (rows[i * stride + s.column] > high) high = rows[i * stride + s.column];
    }
    high = Math.max(high * 1.14, this.floor, 1e-3);
    const x = (t) => left + (right - left) * (t - t0) / (t1 - t0), y = (v) => bottom - (bottom - top) * v / high;
    this.time = (px) => Math.max(t0, Math.min(t1, t0 + (t1 - t0) * (px - left) / (right - left)));

    g.fillStyle = '#86868b';
    g.font = `10px ${FONT}`;
    g.textAlign = 'right';
    const digits = high < 1 ? 2 : high < 100 ? 1 : 0;
    g.fillText(high.toFixed(digits), left - 4, top + 7);
    g.fillText((high / 2).toFixed(digits), left - 4, (top + bottom) / 2 + 3);
    g.fillText((0).toFixed(digits), left - 4, bottom + 1);
    const last = rows[(count - 1) * stride];
    g.fillStyle = STAT;
    g.font = `9.5px ${FONT}`;
    g.textAlign = 'left';
    g.fillText(live ? `-${Math.max(0.1, last - Math.max(t0, rows[0])).toFixed(1)}s` : `${t0.toFixed(0)}s`, left, h - 4);
    g.textAlign = 'right';
    g.fillText(live ? `t=${last.toFixed(1)}s` : `${t1.toFixed(0)}s`, right, h - 4);

    g.save();
    g.beginPath(); g.rect(left, 0, right - left + 4, h); g.clip();
    g.lineJoin = 'round';
    // One pair of extremes per half pixel keeps short spikes in long runs.
    const every = Math.max(1, Math.floor(count / (2 * (right - left))));
    for (const s of this.series) {
      g.strokeStyle = s.color();
      g.lineWidth = s.width ?? 1.7;
      g.setLineDash(s.dash ?? []);
      g.beginPath();
      for (let i = 0; i < count; i += every) {
        if (rows[i * stride] < t0 - 0.1) continue;
        let a = rows[i * stride + s.column], b = a;
        for (let k = i + 1; k < Math.min(i + every, count); k++) { const v = rows[k * stride + s.column]; if (v < a) a = v; if (v > b) b = v; }
        const px = x(rows[i * stride]);
        g.lineTo(px, y(a));
        if (b !== a) g.lineTo(px, y(b));
      }
      g.stroke();
    }
    g.setLineDash([]);
    let at = count - 1;
    const mark = this.hover != null ? this.time(this.hover) : cursor;
    if (mark !== null) {
      let a = 0, b = count - 1;
      while (a < b) { const m = (a + b) >> 1; if (rows[m * stride] < mark) a = m + 1; else b = m; }
      at = a;
      const px = x(rows[at * stride]), s = this.series[0];
      g.strokeStyle = ink(0.28);
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(px, top); g.lineTo(px, bottom); g.stroke();
      g.fillStyle = s.color();
      g.beginPath(); g.arc(px, y(rows[at * stride + s.column]), 3.5, 0, 7); g.fill();
    }
    g.restore();

    // Values at the top right, as many as there are series; with the crosshair also the time.
    let px = right - 2;
    g.font = `10px ${FONT}`;
    g.textAlign = 'right';
    const texts = this.series.map((s) => [rows[at * stride + s.column], s]).filter(([v]) => Number.isFinite(v)).map(([v, s]) => [v.toFixed(s.digits ?? 2), s.color()]);
    if (this.hover != null) texts.unshift([`${rows[at * stride].toFixed(2)}s`, '#86868b']);
    for (const [text, color] of texts.reverse()) {
      g.fillStyle = color;
      g.fillText(text, px, top + 8);
      px -= g.measureText(text).width + 9;
    }
  }
}

// Joint torques of the two arms, one row each, as bars against the joint limits.
const LIMITS = [87, 87, 87, 87, 12, 12, 12];
export function drawTorqueBars(canvas, torque) {
  const view = open(canvas);
  if (!view || !torque) return;
  const { g, w, h } = view, column = (w - 24) / 7, row = (h - 14) / 2;
  g.textAlign = 'center';
  for (let arm = 0; arm < 2; arm++) {
    const middle = arm * row + 14 + (row - 14) / 2, size = (row - 20) / 2;
    g.strokeStyle = ink(0.12);
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(18, middle); g.lineTo(w - 8, middle); g.stroke();
    g.fillStyle = '#86868b';
    g.font = `10px ${FONT}`;
    g.fillText('LR'[arm], 6, middle + 3);
    for (let j = 0; j < 7; j++) {
      const value = torque[7 * arm + j], share = Math.max(-1, Math.min(1, value / LIMITS[j]));
      const x = 20 + j * column, width = column - 8;
      g.fillStyle = Math.abs(share) > 0.75 ? '#ff3b30' : share >= 0 ? BLUE() : '#ff9500';
      g.fillRect(x, share >= 0 ? middle - share * size : middle, width, Math.abs(share) * size);
      g.fillStyle = dark.matches ? '#f5f5f7' : '#1d1d1f';
      g.font = `10px ${FONT}`;
      g.fillText(value.toFixed(1), x + width / 2, arm * row + 10);
      g.fillStyle = '#86868b';
      if (arm === 1) g.fillText(`J${j + 1}`, x + width / 2, h - 2);
    }
  }
  g.textAlign = 'left';
}
