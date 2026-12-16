// 3Dconnexion SpaceMouse over WebHID. Device table, axis signs, scale, deadzone and input timeout are
// those of the single-arm page (sim-web, simulation/web/three_app/main.js), which follow
// simulation/fr3_sim/robot/spacemouse_teleop.py.
const SCALE = 350, DEADZONE = 0.05, TIMEOUT_MS = 250;
// [name, report layout, button 0 as report id, byte, bit]; bytes count the report id as byte 0.
const DEVICES = {
  '256f:c633': ['SpaceMouse Enterprise', 'combined', [3, 2, 4]],
  '046d:c627': ['SpaceExplorer', 'split', [3, 2, 0]],
  '046d:c626': ['SpaceNavigator', 'split', [3, 1, 0]],
  '256f:c641': ['SpaceMouse', 'split', null],
  '256f:c635': ['SpaceMouse Compact', 'split', [3, 1, 0]],
  '256f:c632': ['SpaceMouse Pro Wireless', 'combined', [3, 1, 0]],
  '256f:c638': ['SpaceMouse Pro Wireless', 'combined', [3, 1, 0]],
  '046d:c62b': ['SpaceMouse Pro', 'split', [3, 1, 0]],
  '256f:c62e': ['SpaceMouse Wireless', 'combined', [3, 1, 0]],
  '256f:c63a': ['SpaceMouse Wireless', 'combined', [3, 1, 0]],
  '256f:c652': ['3Dconnexion Universal Receiver', 'combined', [3, 1, 0]],
  '046d:c625': ['SpacePilot', 'split', [3, 1, 0]],
  '046d:c629': ['SpacePilot Pro', 'split', [3, 4, 0]],
};
const FILTERS = [0x256f, 0x046d].map((vendorId) => ({ vendorId, usagePage: 1, usage: 8 }));
const hex = (v) => v.toString(16).padStart(4, '0');
const isSpaceMouse = (d) => FILTERS.some((f) => f.vendorId === d.vendorId) && d.collections.some((c) => c.usagePage === 1 && c.usage === 8);

export class SpaceMouse {
  supported = !!navigator.hid;
  device = null;
  error = '';
  // onChange: the connection changed; onButton: button 1 was pressed.
  constructor(onChange, onButton) {
    Object.assign(this, { onChange, onButton });
    this.report = this.report.bind(this);
    this.#clear();
    if (!this.supported) return;
    navigator.hid.addEventListener('disconnect', (e) => { if (e.device === this.device) this.disconnect(); });
    navigator.hid.addEventListener('connect', (e) => { if (!this.device && isSpaceMouse(e.device)) this.open(e.device); });
    // Reopen a device this site was already granted.
    navigator.hid.getDevices().then((all) => { const known = all.find(isSpaceMouse); if (known && !this.device) this.open(known); }).catch(() => {});
  }
  #clear() { this.raw = [0, 0, 0, 0, 0, 0]; this.pressed = false; this.last = -Infinity; }
  get name() { return this.device?.productName || this.spec?.[0] || 'SpaceMouse'; }
  // Input older than the timeout counts as released.
  get live() { return !!this.device && performance.now() - this.last <= TIMEOUT_MS; }

  // Needs a click: the browser shows its device picker.
  async connect() {
    this.error = '';
    try {
      const [device] = await navigator.hid.requestDevice({ filters: FILTERS });
      if (device) await this.open(device);
    } catch (error) { this.error = error.message; }
    this.onChange();
  }
  async open(device) {
    try {
      if (!device.opened) await device.open();
    } catch {
      // On Linux the browser needs read access to /dev/hidraw*.
      this.error = 'The browser may not open the device (on Linux: a udev rule for /dev/hidraw*)';
      this.onChange();
      return;
    }
    this.device?.removeEventListener('inputreport', this.report);
    this.device = device;
    this.spec = DEVICES[`${hex(device.vendorId)}:${hex(device.productId)}`];
    this.error = '';
    this.#clear();
    device.addEventListener('inputreport', this.report);
    this.onChange();
  }
  async disconnect() {
    const device = this.device;
    this.device = null;
    this.#clear();
    device?.removeEventListener('inputreport', this.report);
    try { await device?.close(); } catch { /* already gone */ }
    this.onChange();
  }

  report({ data, reportId }) {
    const axis = (byte, sign) => Math.max(-1, Math.min(1, (sign * data.getInt16(byte - 1, true)) / SCALE));
    const layout = this.spec?.[1] ?? (data.byteLength >= 12 ? 'combined' : 'split');
    const button = this.spec ? this.spec[2] : [3, 1, 0];
    const rotation = (first) => { this.raw[4] = axis(first, -1); this.raw[3] = axis(first + 2, -1); this.raw[5] = axis(first + 4, 1); };
    let used = false;
    if (reportId === 1 && data.byteLength >= 6) {
      this.raw[0] = axis(1, 1);
      this.raw[1] = axis(3, -1);
      this.raw[2] = axis(5, -1);
      if (layout === 'combined' && data.byteLength >= 12) rotation(7);
      used = true;
    } else if (reportId === 2 && layout === 'split' && data.byteLength >= 6) {
      rotation(1);
      used = true;
    }
    if (button && reportId === button[0] && data.byteLength >= button[1]) {
      const pressed = ((data.getUint8(button[1] - 1) >> button[2]) & 1) === 1;
      if (pressed && !this.pressed) this.onButton();
      this.pressed = pressed;
      used = true;
    }
    if (used) this.last = performance.now();
  }

  // Knob deflection in the operator's frame: translation and rotation about right, forward, up; |.| <= 1.
  axes() {
    if (!this.live) return [0, 0, 0, 0, 0, 0];
    const s = this.raw.map((v) => Math.sign(v) * Math.max(Math.abs(v) - DEADZONE, 0) / (1 - DEADZONE));
    return [s[0], s[1], s[2], -s[4], s[3], -s[5]];
  }
}
