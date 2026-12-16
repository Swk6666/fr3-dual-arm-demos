// A one-series line chart on a canvas with a crosshair readout. Rows are [time, ...values] in one
// Float32Array of `stride` columns.
export class Chart {
  // options: {title, unit, column, digits, zero: include 0, floor: smallest span of the axis}
  constructor(parent, options) {
    Object.assign(this, options);
    const el = this.element = document.createElement('figure');
    el.className = 'chart';
    const head = document.createElement('figcaption'), title = document.createElement('span');
    title.textContent = this.title;
    this.readout = document.createElement('b');
    head.append(title, this.readout);
    this.canvas = document.createElement('canvas');
    el.append(head, this.canvas);
    parent.append(el);
    this.canvas.addEventListener('pointermove', (e) => { this.hover = e.offsetX; this.redraw(); });
    this.canvas.addEventListener('pointerleave', () => { this.hover = null; this.redraw(); });
    this.canvas.addEventListener('pointerdown', (e) => { if (this.onSeek && this.scale) this.onSeek(this.scale.t(e.offsetX)); });
  }
  // span: [t0, t1] of the time axis; cursor: a time to mark (replay), or null for the last sample.
  draw(rows, stride, count, span, cursor = null) {
    this.state = [rows, stride, count, span, cursor];
    this.redraw();
  }
  redraw() {
    if (!this.state) return;
    const [rows, stride, count, [t0, t1], cursor] = this.state, { canvas, column } = this;
    const ratio = Math.min(devicePixelRatio || 1, 2), w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
    }
    const css = getComputedStyle(canvas), ink = css.getPropertyValue('--faint'), grid = css.getPropertyValue('--grid'), series = css.getPropertyValue('--series');
    const g = canvas.getContext('2d');
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    let low = this.zero ? 0 : Infinity, high = this.zero ? this.floor ?? 0 : -Infinity;
    for (let i = 0; i < count; i++) {
      const t = rows[i * stride], v = rows[i * stride + column];
      if (t < t0 || t > t1) continue;
      if (v < low) low = v;
      if (v > high) high = v;
    }
    if (!(high > low)) { high = (Number.isFinite(high) ? high : 0) + 1; low = this.zero ? 0 : high - 2; }
    const step = nice((high - low) / 2.6);
    low = Math.floor(low / step + 1e-6) * step;
    high = Math.ceil(high / step - 1e-6) * step;
    const left = 34, right = w - 6, top = 7, bottom = h - 17;
    const x = (t) => left + (right - left) * (t - t0) / (t1 - t0), y = (v) => bottom - (bottom - top) * (v - low) / (high - low);
    this.scale = { t: (px) => Math.max(t0, Math.min(t1, t0 + (t1 - t0) * (px - left) / (right - left))) };
    g.font = `10px ${css.fontFamily}`;
    g.fillStyle = ink;
    g.strokeStyle = grid;
    g.lineWidth = 1;
    g.textAlign = 'right';
    const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    for (let v = low; v <= high + step / 2; v += step) {
      const py = Math.round(y(v)) + 0.5;
      g.beginPath(); g.moveTo(left, py); g.lineTo(right, py); g.stroke();
      g.fillText(v.toFixed(digits).replace(/^-(0(\.0*)?)$/, '$1'), left - 6, py + 3);
    }
    g.textAlign = 'center';
    const dt = nice((t1 - t0) / 4);
    for (let t = Math.ceil(t0 / dt) * dt; t <= t1; t += dt) {
      const px = x(t);
      if (px > left + 8 && px < right - 12) g.fillText(`${+t.toFixed(2)} s`, px, h - 3);
    }
    g.save();
    g.beginPath(); g.rect(left, 0, right - left + 4, h); g.clip();
    g.strokeStyle = series;
    g.lineWidth = 1.75;
    g.lineJoin = 'round';
    g.beginPath();
    // One extreme pair per pixel column keeps short spikes in long runs.
    const every = Math.max(1, Math.floor(count / (2 * (right - left))));
    for (let i = 0; i < count; i += every) {
      let a = rows[i * stride + column], b = a;
      for (let k = i + 1; k < Math.min(i + every, count); k++) { const v = rows[k * stride + column]; if (v < a) a = v; if (v > b) b = v; }
      const px = x(rows[i * stride]);
      g.lineTo(px, y(a));
      if (b !== a) g.lineTo(px, y(b));
    }
    g.stroke();
    g.restore();
    let at = count - 1;
    const mark = this.hover != null ? this.scale.t(this.hover) : cursor;
    if (mark != null && count) {
      let a = 0, b = count - 1;
      while (a < b) { const m = (a + b) >> 1; if (rows[m * stride] < mark) a = m + 1; else b = m; }
      at = a;
      const px = x(rows[at * stride]), py = y(rows[at * stride + column]);
      g.strokeStyle = ink;
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(px, top); g.lineTo(px, bottom); g.stroke();
      g.fillStyle = series;
      g.beginPath(); g.arc(px, py, 4, 0, 7); g.fill();
    }
    const value = count ? rows[at * stride + column] : NaN, when = this.hover != null && count ? ` at ${rows[at * stride].toFixed(2)} s` : '';
    this.readout.textContent = Number.isFinite(value) ? `${value.toFixed(this.digits).replace(/^-(0(\.0*)?)$/, '$1')} ${this.unit}${when}` : '';
  }
}
function nice(v) {
  const p = 10 ** Math.floor(Math.log10(Math.max(v, 1e-9))), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
