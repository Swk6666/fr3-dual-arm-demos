// The page: live simulation (sim_worker.js), operator input, and the results library (replay.js).
import { Viewer, CAMERAS } from './viewer.js';
import { SpaceMouse } from './spacemouse.js';
import { Chart } from './chart.js';
import { Replay } from './replay.js';

const $ = (id) => document.getElementById(id);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const query = new URLSearchParams(location.search);
const STRIDE = 6, LIVE_SECONDS = 12, CAPACITY = 4 * LIVE_SECONDS * 100;
const FULL_SPEED = { linear: 0.2, angular: 0.3 };   // m/s and rad/s at speed 1 (core/reference.hpp)
const SHIFT = 0.35;

let mode = 'live', toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 2600);
}
function notice(title, text) {
  $('notice').classList.toggle('hidden', !title);
  if (!title) return;
  const b = document.createElement('b');
  b.textContent = title;
  $('notice').replaceChildren(b, text);
}
function fatal(message) {
  $('loading').classList.remove('hidden');
  $('loading').classList.add('error');
  $('loadingText').textContent = message;
}
function table(element, rows) {
  element.replaceChildren(...rows.map(([name, value]) => {
    const row = document.createElement('tr');
    for (const text of [name, value]) row.append(Object.assign(document.createElement('td'), { textContent: text }));
    return row;
  }));
}

// ---------- 3D view ----------
let viewer;
try { viewer = new Viewer($('viewport')); } catch (error) {
  fatal('This page needs WebGL. Turn on hardware acceleration, or open it in a recent Chrome, Edge, Firefox or Safari.');
  throw error;
}
viewer.onCamera = (name) => all('[data-camera]').forEach((b) => b.classList.toggle('active', b.dataset.camera === name));
all('[data-camera]').forEach((b) => { b.onclick = () => viewer.setCamera(b.dataset.camera); });
all('[data-show]').forEach((box) => { box.onchange = () => { viewer.show[box.dataset.show] = box.checked; viewer.clearTrail(); }; });

const CHARTS = [
  { title: 'Position error', unit: 'mm', column: 1, digits: 2, zero: true, floor: 1 },
  { title: 'Rotation error', unit: '°', column: 2, digits: 2, zero: true, floor: 1 },
  { title: 'Internal force', unit: 'N', column: 4, digits: 1, zero: true, floor: 2 },
  { title: 'Largest joint torque, share of limit', unit: '%', column: 5, digits: 0, zero: true, floor: 50 },
];
const liveCharts = CHARTS.map((c) => new Chart($('liveCharts'), c)), runCharts = CHARTS.map((c) => new Chart($('runCharts'), c));
// A friction grasp is held by its squeeze force; a rigid one should carry no internal force.
function forceChart(charts, scene) {
  Object.assign(charts[2], scene === 'friction_pinch' ? { title: 'Squeeze force', column: 3 } : { title: 'Internal force', column: 4 });
  charts[2].element.querySelector('span').textContent = charts[2].title;
}

// ---------- Live simulation ----------
const worker = new Worker('./sim_worker.js', { type: 'module' });
const send = (type, data = {}) => worker.postMessage({ type, ...data });
const SELECTS = ['task', 'base', 'controller', 'scene'];
const DEFAULTS = { scene: 'weld', task: 'hold', base: 'kuka_wave', controller: 'coupled_sensorless' };
for (const name of SELECTS) {
  const asked = query.get(name);
  $(name).value = all('option', $(name)).some((o) => o.value === asked) ? asked : DEFAULTS[name];
}
const live = { paused: false, scene: null, frame: null, telemetry: null, rows: new Float32Array(STRIDE * CAPACITY), count: 0, restart: 0 };
const settings = () => ({
  ...Object.fromEntries(SELECTS.map((name) => [name, $(name).value])),
  payloadMass: Number($('mass').value), squeeze: Number($('squeeze').value), waveAmplitude: Number($('wave').value),
});
let endurance = null, target = 0;   // target: 0 the block, 1 the base
function describeSettings() {
  const s = settings(), pinch = s.scene === 'friction_pinch';
  // A rigid grasp fixes the hands to the block; a grasp that can slip needs its own sensors on each hand.
  $('sensingHint').textContent = `Sensors: motion capture and an IMU on the block${pinch ? ' and on each hand' : ''}, fused by a Kalman filter, and the arms’ joint sensors${s.controller === 'coupled_wrist_ft' ? ', plus a force sensor in each wrist' : ''}.`;
  // tools/check_teleop.mjs: with the other settings most full-stroke runs end within a minute.
  $('driveHint').textContent = s.scene === 'weld' && ['coupled_sensorless', 'coupled_wrist_ft'].includes(s.controller) ? '' : 'Driving is dependable with the rigid grasp and one of the first two controllers. With these settings a hard push can end the run.';
  const kuka = s.base.startsWith('kuka');
  $('targetBase').textContent = kuka ? 'KUKA' : 'Base';
  $('targetHint').textContent = !target ? 'Moves the commanded pose of the block, up to 7–10 cm and 12° away. Both arms follow.'
    : `Moves ${kuka ? 'the KUKA, and with it the arms' : 'the base under the arms'}, up to 7–8 cm and 8° away. The controller should keep the block where it is.`;
  $('waveValue').textContent = `${Math.round(100 * s.waveAmplitude)}%`;
  $('massValue').textContent = `${s.payloadMass} kg`;
  $('squeezeValue').textContent = `${s.squeeze} N`;
  $('squeezeRow').classList.toggle('hidden', !pinch);
  const run = s.payloadMass === 2 && (s.waveAmplitude === 1 || s.base.endsWith('static')) && (!pinch || s.squeeze === 30)
    && endurance?.runs.find((r) => SELECTS.every((name) => r[name] === s[name]));
  if (!run) $('endurance').textContent = '';
  else if (run.ended) $('endurance').textContent = `In our test this setting lost the block after ${run.completed_s.toFixed(run.completed_s < 10 ? 1 : 0)} s. The page restarts by itself when that happens.`;
  else $('endurance').textContent = `In our ${endurance.seconds} s test this setting ran to the end, with ${run.rmse_mm.toFixed(2)} mm RMS position error.`;
}
function restart() {
  live.count = 0;
  live.restart = 0;
  notice();
  describeSettings();
  send('reset', { settings: settings() });
  setPaused(false);
}
function setPaused(paused) {
  live.paused = paused;
  $('pause').textContent = paused ? 'Resume' : 'Pause';
  send('run', { running: !paused && mode === 'live' && !document.hidden });
}
SELECTS.forEach((name) => { $(name).onchange = () => { $(name).blur(); restart(); }; });
$('mass').oninput = $('squeeze').oninput = describeSettings;
$('mass').onchange = $('squeeze').onchange = restart;
$('wave').oninput = () => { describeSettings(); send('wave', { amplitude: Number($('wave').value) }); };
$('speed').onchange = () => { send('speed', { speed: Number($('speed').value) }); $('speed').blur(); };
$('pause').onclick = () => setPaused(!live.paused);
$('reset').onclick = restart;
document.addEventListener('visibilitychange', () => setPaused(live.paused));

const download = { wasm: [0, 6.2e6], wave: [0, 1.5e6], gru: [0, 0.8e6], fr3: [0, 0.8e6], hdr: [0, 0.4e6] };
function progress(key, loaded, total) {
  if (total) download[key][1] = Math.max(total, loaded);
  download[key][0] = Math.min(loaded, download[key][1]);
  const [done, size] = Object.values(download).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
  $('loadingBar').style.width = `${100 * done / size}%`;
}
const assets = viewer.load(progress);
const needKuka = (bodies) => (bodies.includes('kuka_link1') ? viewer.kuka() : null);
if ($('base').value.startsWith('kuka')) {   // at the same time as the rest
  download.kuka = [0, 3.5e6];
  viewer.kuka(progress).catch(() => {});
}
assets.catch((error) => fatal(`The robot model could not be loaded (${error.message ?? error}).`));
fetch('./assets/endurance.json').then((r) => r.json()).then((data) => { endurance = data; describeSettings(); }).catch(() => {});

function showLiveScene() {
  if (!live.scene || mode !== 'live') return;
  // With separate bases there is no shared torso.
  const separate = live.scene.settings.base === 'independent_waves';
  viewer.build(live.scene.bodies, live.scene.geoms.filter((g) => !(separate && g.name === 'torso_beam')));
  viewer.setPath(live.scene.path);
  forceChart(liveCharts, live.scene.settings.scene);
}
worker.onerror = (event) => fatal(`The simulation could not start (${event.message || 'the browser blocked its worker'}).`);
worker.onmessage = async ({ data }) => {
  if (data.type === 'progress') progress(data.key, data.loaded, data.total);
  else if (data.type === 'fatal') fatal(`The simulation stopped: ${data.message}`);
  else if (data.type === 'scene') {
    live.next = data;
    await assets;
    await needKuka(data.bodies);
    if (live.next !== data) return;   // the settings changed again while the KUKA was loading
    live.scene = data;
    showLiveScene();
    $('loading').classList.add('hidden');
  } else if (data.type === 'frame') {
    live.frame = data;
    live.telemetry = data.telemetry;
    const incoming = data.history;
    for (let i = 5; i < incoming.length; i += STRIDE) incoming[i] *= 100;
    const rows = incoming.length / STRIDE;
    if (live.count + rows > CAPACITY) {
      const keep = CAPACITY / 2;
      live.rows.copyWithin(0, (live.count - keep) * STRIDE, live.count * STRIDE);
      live.count = keep;
    }
    live.rows.set(incoming, live.count * STRIDE);
    live.count += rows;
  } else if (data.type === 'ended') {
    live.restart = performance.now() + 5000;
    live.reason = data;
  }
};
const REASONS = [
  [/diverged|dropped/i, 'The block left its commanded pose by more than 25 cm.'],
  [/infeasible/i, 'The controller found no joint torques within the torque, torque-rate and acceleration limits.'],
  [/iteration limit|max_iter/i, 'The controller’s optimisation did not converge.'],
  [/unstable|invalid|nonfinite|mujoco/i, 'The physics became unstable.'],
];
const explain = (reason) => REASONS.find(([pattern]) => pattern.test(reason))?.[1] ?? reason;

// ---------- Operator input ----------
const keys = new Set();
let pointerKey = null, shift = false, sentZero = true;
const KEYS = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'KeyI', 'KeyK', 'KeyJ', 'KeyL', 'KeyU', 'KeyO'];
const caps = all('kbd[data-key]');
const spacemouse = new SpaceMouse(syncDevice, () => { if (mode === 'live') send('home', { target }); });
function syncDevice() {
  const { device, live: active, supported, error } = spacemouse;
  $('device').className = `device${device ? ' on' : ''}${active ? ' live' : ''}`;
  $('deviceName').textContent = device ? `${spacemouse.name}${active ? ' · moving' : ' · connected'}` : 'SpaceMouse';
  $('deviceButton').textContent = device ? 'Disconnect' : 'Connect';
  $('deviceButton').disabled = !supported;
  $('deviceHint').textContent = !supported ? 'A SpaceMouse needs Chrome or Edge on a computer. The keyboard works everywhere.'
    : error || (device ? 'Button 1 brings it back home.' : '');
  $('driver').textContent = device && !keys.size && !pointerKey ? 'SpaceMouse' : 'Keyboard';
}
$('deviceButton').onclick = () => (spacemouse.device ? spacemouse.disconnect() : spacemouse.connect());
function setTarget(next) {
  target = next;
  all('[data-target]').forEach((b) => b.classList.toggle('active', Number(b.dataset.target) === target));
  describeSettings();
}
all('[data-target]').forEach((b) => { b.onclick = () => setTarget(Number(b.dataset.target)); });
setTarget(query.get('drive') === 'base' ? 1 : 0);
$('home').onclick = () => send('home', { target });
$('brake').onclick = () => send('brake', { target });
for (const id of ['gear', 'cameraFrame']) $(id).addEventListener('change', () => $(id).blur());

const editable = (e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'checkbox' && e.target.type !== 'range';
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || editable(e) || $('media').open) return;
  shift = e.shiftKey;
  if (e.code === 'KeyH') { togglePanel(); return; }
  if (mode === 'results') {
    if (e.code === 'Space') { e.preventDefault(); $('replayPlay').click(); }
    return;
  }
  if (KEYS.includes(e.code)) { keys.add(e.code); drive(); e.preventDefault(); }
  else if (e.code === 'KeyR') send('home', { target });
  else if (e.code === 'Space') { e.preventDefault(); send('brake', { target }); }
});
addEventListener('keyup', (e) => { shift = e.shiftKey; keys.delete(e.code); });
addEventListener('blur', () => { keys.clear(); pointerKey = null; shift = false; });
for (const cap of caps) {
  cap.addEventListener('pointerdown', (e) => { pointerKey = cap.dataset.key; cap.setPointerCapture(e.pointerId); });
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture']) cap.addEventListener(end, () => { pointerKey = null; });
}
// Translation and rotation about (right, forward, up), -1..1.
function operatorAxes() {
  const on = (code) => (keys.has(code) || pointerKey === code ? 1 : 0);
  const k = [on('KeyD') - on('KeyA'), on('KeyW') - on('KeyS'), on('KeyE') - on('KeyQ'),
    on('KeyK') - on('KeyI'), on('KeyO') - on('KeyU'), on('KeyJ') - on('KeyL')];
  return k.some((v) => v) ? k : spacemouse.axes();
}
// On a timer, and at once on a key press so that a short tap counts.
function drive() {
  const a = operatorAxes();
  // Without the camera, forward is away from the robot's base (+x), as seen by someone standing behind it.
  const { right, forward } = $('cameraFrame').checked ? viewer.screenAxes() : { right: [0, -1], forward: [1, 0] };
  const world = (r, f, u) => [r * right[0] + f * forward[0], r * right[1] + f * forward[1], u];
  const axes = [...world(a[0], a[1], a[2]), ...world(a[3], a[4], a[5])], zero = axes.every((v) => v === 0);
  if (!(zero && sentZero)) send('teleop', { target, axes, speed: Number($('gear').value) * (shift ? SHIFT : 1) });
  sentZero = zero;
  caps.forEach((cap) => cap.classList.toggle('active', keys.has(cap.dataset.key) || pointerKey === cap.dataset.key));
}

// Pull the block with the mouse.
let pullId = null;
$('pullMode').onclick = () => $('stage').classList.toggle('pull', $('pullMode').classList.toggle('active'));
$('viewport').addEventListener('pointerdown', (e) => {
  if (mode !== 'live' || e.button !== 0 || !($('pullMode').classList.contains('active') || e.ctrlKey || e.metaKey)) return;
  const hit = viewer.pick(e);
  if (live.scene?.bodies[hit?.body] !== 'payload_block') return;
  e.stopImmediatePropagation();
  pullId = e.pointerId;
  viewer.controls.enabled = false;
  send('pull', hit);
}, { capture: true });
addEventListener('pointermove', (e) => {
  if (e.pointerId !== pullId) return;
  const to = viewer.drag(e);
  if (to) send('movePull', { target: to });
});
for (const end of ['pointerup', 'pointercancel']) addEventListener(end, (e) => {
  if (e.pointerId !== pullId) return;
  pullId = null;
  viewer.controls.enabled = true;
  send('clearPull');
});

// ---------- Results ----------
const run = { replay: null, item: null, time: 0, playing: true, hold: 0 };
let library = [];
const optionText = (name, value) => all('option', $(name)).find((o) => o.value === value)?.textContent ?? value;
async function loadLibrary() {
  const response = await fetch('./library/index.json', { cache: 'no-cache' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  library = (await response.json()).items;
  renderLibrary();
}
function renderLibrary() {
  const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean), groups = new Map();
  for (const item of library) {
    const text = `${item.title} ${item.group} ${item.note ?? ''} ${item.kind}`.toLowerCase();
    if (words.every((w) => text.includes(w))) groups.set(item.group, [...(groups.get(item.group) ?? []), item]);
  }
  const nodes = [];
  for (const [group, items] of groups) {
    nodes.push(Object.assign(document.createElement('div'), { className: 'group', textContent: group }));
    for (const item of items) {
      const button = Object.assign(document.createElement('button'), { className: `item${item === run.item ? ' active' : ''}` });
      if (item.poster) button.append(Object.assign(document.createElement('img'), { src: `./library/${item.poster}`, alt: '', loading: 'lazy' }));
      const text = document.createElement('div');
      text.append(Object.assign(document.createElement('span'), { textContent: item.title }));
      const detail = item.kind === 'run' ? (item.ended ? `Ended at ${item.duration_s.toFixed(1)} s` : `${item.duration_s.toFixed(0)} s`) : item.kind === 'video' ? 'Video' : 'Figure';
      text.append(Object.assign(document.createElement('small'), { textContent: detail, className: item.ended ? 'ended' : '' }));
      button.append(text);
      if (item.rmse_mm != null && !item.ended) button.append(Object.assign(document.createElement('span'), { className: 'value', textContent: `${item.rmse_mm.toFixed(2)} mm RMSE` }));
      button.onclick = () => openItem(item);
      nodes.push(button);
    }
  }
  if (!nodes.length) nodes.push(Object.assign(document.createElement('p'), { className: 'hint', textContent: library.length ? 'Nothing matches.' : 'The library is empty.' }));
  $('library').replaceChildren(...nodes);
}
$('search').oninput = renderLibrary;

let opening = 0;
async function openItem(item) {
  if (item.kind !== 'run') { openMedia(item); return; }
  try {
    const response = await fetch(`./library/${item.file}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const replay = await Replay.parse(await response.arrayBuffer());
    await showReplay(replay, item);
  } catch (error) { toast(`Could not open “${item.title}”: ${error.message}`); }
}
async function showReplay(replay, item = null) {
  const turn = ++opening;
  await assets;
  await needKuka(replay.header.bodies);
  if (turn !== opening) return;   // another result was opened meanwhile
  Object.assign(run, { replay, item, time: 0, playing: true, hold: 0 });
  setMode('results');
  const h = replay.header, m = h.metrics ?? {};
  viewer.build(h.bodies, h.geoms);
  const path = new Float32Array(3 * h.frames), low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let f = 0; f < h.frames; f++) for (let c = 0; c < 3; c++) {
    const v = path[3 * f + c] = replay.poses[f * replay.width + 7 * h.bodies.length + c] * h.position_unit;
    low[c] = Math.min(low[c], v); high[c] = Math.max(high[c], v);
  }
  viewer.setPath(Math.max(...high.map((v, c) => v - low[c])) > 0.002 ? path : new Float32Array(0));
  forceChart(runCharts, h.settings.scene);
  $('runCharts').classList.remove('hidden');
  $('runTitle').textContent = h.title;
  $('runNote').textContent = h.note || (m.ended ? `Ended early: ${explain(m.ended)}` : 'Recorded by the Python simulation.');
  const rows = SELECTS.filter((k) => h.settings[k]).map((k) => [k === 'scene' ? 'Grasp' : k[0].toUpperCase() + k.slice(1), optionText(k, h.settings[k])]);
  if (h.settings.payload_mass) rows.push(['Block mass', `${h.settings.payload_mass} kg`]);
  if (m.window_s) rows.push(['Evaluated', `${m.window_s.map((t) => +t.toFixed(1)).join('–')} s`]);
  if (m.rmse_mm != null) rows.push(['Position RMSE', `${m.rmse_mm.toFixed(2)} mm (max ${m.max_mm.toFixed(1)})`]);
  if (m.rmse_deg != null) rows.push(['Rotation RMSE', `${m.rmse_deg.toFixed(2)}° (max ${m.max_deg.toFixed(1)})`]);
  if (m.source) rows.push(['Source', m.source.replaceAll('/', '/\u200b')]);
  table($('runFigures'), rows);
  $('download').classList.toggle('hidden', !item);
  if (item) $('download').href = `./library/${item.file}`;
  $('scrub').max = replay.duration;
  renderLibrary();
}
function openMedia(item) {
  const source = `./library/${item.file}`;
  const element = item.kind === 'video' ? Object.assign(document.createElement('video'), { src: source, controls: true, autoplay: true, loop: true, playsInline: true })
    : Object.assign(document.createElement('img'), { src: source, alt: item.title });
  if (item.poster && item.kind === 'video') element.poster = `./library/${item.poster}`;
  $('mediaBody').replaceChildren(element);
  $('mediaTitle').textContent = item.note ? `${item.title}. ${item.note}` : item.title;
  $('media').showModal();
}
$('mediaClose').onclick = () => $('media').close();
$('media').onclick = (e) => { if (e.target === $('media')) $('media').close(); };
$('media').onclose = () => $('mediaBody').replaceChildren();
$('replayPlay').onclick = () => { run.playing = !run.playing; $('replayPlay').blur(); };
function seek(time) { run.time = Math.max(0, Math.min(run.replay.duration, time)); run.hold = 0; viewer.clearTrail(); }
$('scrub').oninput = () => { run.playing = false; seek(Number($('scrub').value)); };
runCharts.forEach((chart) => { chart.onSeek = seek; });
async function openLocal(file) {
  try { await showReplay(await Replay.parse(await file.arrayBuffer())); } catch (error) { toast(error.message); }
}
$('openFile').onclick = () => $('file').click();
$('file').onchange = () => { if ($('file').files[0]) openLocal($('file').files[0]); $('file').value = ''; };
$('stage').addEventListener('dragover', (e) => { e.preventDefault(); $('stage').classList.add('drop'); });
$('stage').addEventListener('dragleave', () => $('stage').classList.remove('drop'));
$('stage').addEventListener('drop', (e) => {
  e.preventDefault();
  $('stage').classList.remove('drop');
  if (e.dataTransfer.files[0]) openLocal(e.dataTransfer.files[0]);
});

// ---------- Shell ----------
function setMode(next) {
  if (mode === next) return;
  mode = next;
  keys.clear();
  all('[data-view]').forEach((v) => v.classList.toggle('hidden', v.dataset.view !== mode));
  all('[data-tab]').forEach((b) => { b.classList.toggle('active', b.dataset.tab === mode); b.setAttribute('aria-selected', b.dataset.tab === mode); });
  all('.live-only').forEach((e) => e.classList.toggle('hidden', mode !== 'live'));
  $('player').classList.toggle('hidden', mode !== 'results');
  $('panel').scrollTop = 0;
  notice();
  viewer.setPull(null);
  setPaused(live.paused);
  if (mode === 'live') showLiveScene();
}
all('[data-tab]').forEach((b) => {
  b.onclick = () => {
    if (b.dataset.tab === 'results' && mode !== 'results') {
      const first = run.item ?? library.find((i) => i.kind === 'run' && !i.ended) ?? library.find((i) => i.kind === 'run');
      if (run.replay) showReplay(run.replay, run.item);
      else { setMode('results'); if (first) openItem(first); }
    } else setMode(b.dataset.tab);
  };
});
function togglePanel() {
  const wide = $('shell').classList.toggle('wide');
  $('togglePanel').textContent = wide ? 'Show panel' : 'Hide panel';
}
$('togglePanel').onclick = togglePanel;
$('share').onclick = async () => {
  const url = new URL(location.pathname, location.href), p = url.searchParams;
  if (mode === 'results') {
    if (run.item) p.set('run', run.item.id);
  } else {
    for (const name of SELECTS) if ($(name).value !== DEFAULTS[name]) p.set(name, $(name).value);
    if (target) p.set('drive', 'base');
  }
  if (viewer.preset !== 'overview' && all('[data-camera].active').length) p.set('camera', viewer.preset);
  try { await navigator.clipboard.writeText(url.href); toast('Link copied'); } catch { prompt('Copy this link', url.href); }
};

function drawLive(now) {
  const t = live.telemetry;
  if (live.frame && live.frame.positions.length === 3 * live.scene?.bodies.length) {   // else the scene is still loading
    viewer.setPoses(live.frame.positions, live.frame.quaternions, { position: t.referencePosition, quaternion: t.referenceQuaternion });
    viewer.setPull(t.pulling ? t.pullPoint : null, t.pullForce);
  }
  syncDevice();
  if (!t) return;
  $('clock').textContent = `${t.time.toFixed(1)} s`;
  $('rate').textContent = live.frame.rate ? `${live.frame.rate.toFixed(2)}×` : '';
  $('state').textContent = live.paused ? 'Paused' : '';
  const state = t[target ? 'base' : 'object'];
  $('travel').style.width = `${Math.min(100, 100 * state.travel)}%`;
  $('travel').classList.toggle('full', state.travel > 0.97);
  const text = !t.teleopReady ? 'Starting' : state.homing ? 'Returning home' : state.travel > 0.97 ? 'Travel limit' : '';
  $('driveState').textContent = text;
  $('driveState').classList.toggle('hidden', !text);
  if (live.restart) {
    const left = Math.ceil((live.restart - now) / 1000);
    if (left <= 0) { restart(); return; }
    notice(`Run ended at ${live.reason.time.toFixed(1)} s`, `${explain(live.reason.reason)} Restarting in ${left} s.`);
  }
}
let slow = 0;
function drawLiveNumbers() {
  const t = live.telemetry, end = live.count ? live.rows[(live.count - 1) * STRIDE] : 0;
  if (!t) return;
  let sum = 0, n = 0;
  for (let i = live.count - 1; i >= 0 && live.rows[i * STRIDE] > end - 1; i--, n++) sum += live.rows[i * STRIDE + 1] ** 2;
  $('readoutValue').textContent = n ? format(Math.sqrt(sum / n)) : '–';
  $('readoutSub').textContent = 'RMS over the last second';
  const span = [Math.max(0, end - LIVE_SECONDS), Math.max(LIVE_SECONDS, end)];
  liveCharts.forEach((c) => c.draw(live.rows, STRIDE, live.count, span));
  table($('figures'), [
    ['Position RMSE since start', `${t.positionRmseMm.toFixed(2)} mm`], ['Rotation RMSE since start', `${t.rotationRmseDeg.toFixed(2)}°`],
    ['Pad slip', `${t.slipMm.toFixed(1)} mm`], ['Wrist moment', `${t.wristMomentNm.toFixed(2)} N·m`],
    ['Controller time per 1 ms step', `${(t.controlUs / 1000).toFixed(2)} ms`], ['Physics time per 1 ms step', `${(t.physicsUs / 1000).toFixed(2)} ms`],
  ]);
}
const format = (v) => (v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : v.toFixed(0));
function drawReplay(elapsed, now) {
  const { replay } = run;
  if (!replay) return;
  const { duration } = replay;
  if (run.playing) {
    if (run.time >= duration) {   // rest on the last frame, then start again
      run.hold ||= now + 1200;
      if (now > run.hold) seek(0);
    } else run.time = Math.min(duration, run.time + elapsed * Number($('replaySpeed').value) / 1000);
  }
  replay.sample(run.time);
  viewer.setPoses(replay.positions, replay.quaternions, replay.reference);
  viewer.setPull(null);
  if (document.activeElement !== $('scrub') || run.playing) $('scrub').value = run.time;
  $('scrubTime').textContent = `${run.time.toFixed(1)} / ${duration.toFixed(1)} s`;
  $('replayPlay').textContent = run.playing ? 'Pause' : 'Play';
  $('clock').textContent = `${run.time.toFixed(1)} s`;
  $('rate').textContent = 'Recorded';
  $('state').textContent = '';
}
function drawReplayNumbers() {
  const { replay } = run;
  if (!replay) return;
  const { header: h, rows } = replay, stride = h.series.length;
  runCharts.forEach((c) => c.draw(rows, stride, h.samples, [0, replay.duration], run.time));
  const i = Math.max(0, Math.min(h.samples - 1, Math.round(run.time / h.series_dt) - 1));
  $('readoutValue').textContent = format(rows[i * stride + 1]);
  $('readoutSub').textContent = 'At this moment';
}
let last = performance.now();
function loop(now) {
  requestAnimationFrame(loop);
  const elapsed = Math.min(100, now - last);
  last = now;
  if (mode === 'live') drawLive(now);
  else drawReplay(elapsed, now);
  if (now - slow > 80) { slow = now; (mode === 'live' ? drawLiveNumbers : drawReplayNumbers)(); }
  viewer.render();
}

if (CAMERAS.includes(query.get('camera'))) viewer.setCamera(query.get('camera'), false);
if (query.get('panel') === '0') togglePanel();
syncDevice();
restart();
requestAnimationFrame(loop);
// Not tied to drawing: a slow picture must not interrupt the input (the worker drops it after 300 ms).
setInterval(() => { if (mode === 'live') drive(); }, 16);
loadLibrary().then(() => {
  const asked = library.find((i) => i.id === query.get('run'));
  if (asked) openItem(asked);
  else if (query.get('run')) toast('That result is not in the library');
}).catch((error) => { $('library').textContent = `The library could not be loaded (${error.message}).`; });
