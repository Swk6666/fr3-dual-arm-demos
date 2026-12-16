// A recorded run ("fr3-dual-arm-replay 1", written by tools/library.py): gzip of
//   "DARP", uint32 header length, JSON header,
//   int16 frames x poses x 7 (position in units of header.position_unit, quaternion wxyz / 32767; each
//   column stored as differences in time), float32 samples x series (column order header.series).
// The last pose is the commanded object pose; the others follow header.bodies.
async function gunzip(buffer) {
  const head = new Uint8Array(buffer, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buffer;
  return new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

export class Replay {
  static async parse(buffer) {
    const data = await gunzip(buffer), view = new DataView(data);
    if (data.byteLength < 8 || new TextDecoder().decode(data.slice(0, 4)) !== 'DARP') throw new Error('This is not a dual-arm replay file');
    const replay = new Replay(), length = view.getUint32(4, true);
    const h = replay.header = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 8, length)));
    if (h.schema !== 'fr3-dual-arm-replay 1') throw new Error(`Unknown replay format ${h.schema}`);
    const width = 7 * (h.bodies.length + 1);
    let at = 8 + length;
    const poses = replay.poses = new Int16Array(data.slice(at, at + 2 * h.frames * width));
    at += 2 * h.frames * width;
    if (poses.length !== h.frames * width) throw new Error('The replay file is cut short');
    for (let i = width; i < poses.length; i++) poses[i] += poses[i - width];
    replay.rows = new Float32Array(data.slice(at, at + 4 * h.samples * h.series.length));
    if (replay.rows.length !== h.samples * h.series.length) throw new Error('The replay file is cut short');
    replay.width = width;
    replay.positions = new Float32Array(3 * h.bodies.length);
    replay.quaternions = new Float32Array(4 * h.bodies.length);
    replay.reference = { position: [0, 0, 0], quaternion: [1, 0, 0, 0] };
    return replay;
  }
  get duration() { return (this.header.frames - 1) * this.header.frame_dt; }

  // Interpolate the poses at `time` into positions, quaternions and reference.
  sample(time) {
    const { header: h, poses, width } = this, f = Math.max(0, Math.min(h.frames - 1, time / h.frame_dt));
    const i = Math.min(Math.floor(f), Math.max(0, h.frames - 2)), a = i * width, b = Math.min(i + 1, h.frames - 1) * width, s = f - i;
    for (let k = 0; k <= h.bodies.length; k++) {
      const last = k === h.bodies.length, p = last ? this.reference.position : this.positions, q = last ? this.reference.quaternion : this.quaternions;
      const at = last ? 0 : k;
      for (let c = 0; c < 3; c++) p[3 * at + c] = ((1 - s) * poses[a + 7 * k + c] + s * poses[b + 7 * k + c]) * h.position_unit;
      let dot = 0;
      for (let c = 3; c < 7; c++) dot += poses[a + 7 * k + c] * poses[b + 7 * k + c];
      const t = dot < 0 ? -s : s;
      let norm = 0;
      for (let c = 0; c < 4; c++) { const v = (1 - s) * poses[a + 7 * k + 3 + c] + t * poses[b + 7 * k + 3 + c]; q[4 * at + c] = v; norm += v * v; }
      norm = Math.sqrt(norm) || 1;
      for (let c = 0; c < 4; c++) q[4 * at + c] /= norm;
    }
  }
}
