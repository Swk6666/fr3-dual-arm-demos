// The page: the single-arm simulator's interface (sim-web, simulation/web/three_app/main.js) for two
// arms. Live runs come from sim_worker.js, recorded ones from replay.js; viewer.js draws both.
import { Viewer, CAMERAS } from './viewer.js';
import { SpaceMouse } from './spacemouse.js';
import { LineChart, drawTorqueBars, BLUE, STAT } from './chart.js';
import { Replay } from './replay.js';

const $ = (id) => document.getElementById(id);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const query = new URLSearchParams(location.search);
const narrow = matchMedia('(max-width: 960px)'), touch = matchMedia('(max-width: 960px), (pointer: coarse)').matches;
const create = (tag, properties = {}) => Object.assign(document.createElement(tag), properties);

const NOMINAL_KG = 2;   // what the controller assumes
const DEMOS = {
  still: {
    title: 'Still Block', task: 'hold', motion: 'wave', mass: 2,
    text: 'Two arms hold one block still in the world while the KUKA that carries them moves. The controller senses only the block, with motion capture and an IMU, and the arms’ own joints.',
  },
  tracking: {
    title: 'Tracking', task: 'figure8', motion: 'wave', mass: 2, camera: 'path', tasks: ['figure8', 'circle', 'circle_roll', 'circle_xy'],
    text: 'Both arms carry the block along a path that is fixed in world space, while the base keeps moving.',
  },
  payload: {
    title: 'Heavy Payload', task: 'hold', motion: 'wave', mass: 5, tasks: ['hold', 'figure8', 'circle', 'circle_roll', 'circle_xy'],
    text: 'The controller believes the block weighs 2 kg. It weighs up to 5 kg, and a momentum observer finds the difference while the arms hold on.',
  },
  friction: {
    title: 'Friction Grasp', task: 'hold', motion: 'still', mass: 2, scene: 'friction_pinch', tasks: ['hold', 'figure8', 'circle', 'circle_roll', 'circle_xy'],
    text: 'Nothing connects the hands to the block: it is held by the squeeze between two flat pads alone. Each hand has its own markers and IMU here, because the pads can slip.',
  },
  results: { title: 'Results', text: 'Recorded simulations, videos and figures. Pick one below, or drop a replay file on the 3D view.' },
};
const MOUNTS = { kuka: { name: 'KUKA', wave: 'kuka_wave', still: 'kuka_static' }, torso: { name: 'Base', wave: 'shared_wave', still: 'static' }, split: { name: 'Bases', wave: 'independent_waves' } };
const TAGS = {
  coupled_sensorless: 'Ours · no force sensors', coupled_wrist_ft: 'Ours · wrist force sensors', coupled_static: 'Fixed-base model',
  decentralized_full: 'Two controllers', decentralized_static: 'Two, fixed base',
};
const DEPENDABLE = ['coupled_sensorless', 'coupled_wrist_ft'];   // the others often end early (tools/check_endurance.mjs)

// ---------- Messages ----------
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 2600);
}
function notice(title, text) {
  $('notice').classList.toggle('hidden', !title);
  if (title) $('notice').replaceChildren(create('b', { textContent: title }), text);
}
function fatal(message) {
  $('loadingBanner').classList.remove('hidden');
  $('loadingText').textContent = message;
  document.querySelector('.spinner').style.display = 'none';
}
const REASONS = [
  [/diverged|dropped/i, 'The block left its commanded pose by more than 25 cm.'],
  [/infeasible/i, 'The controller found no joint torques within the torque, torque-rate and acceleration limits.'],
  [/iteration limit|max_iter/i, 'The controller’s optimisation did not converge.'],
  [/unstable|invalid|nonfinite|mujoco/i, 'The physics became unstable.'],
];
const explain = (reason) => REASONS.find(([pattern]) => pattern.test(reason))?.[1] ?? reason;
const metric = (boxes) => boxes.map(([label, value]) => {
  const box = create('div', { className: 'metric-box' });
  box.append(create('div', { className: 'mlabel', textContent: label }), create('div', { className: 'mval', textContent: value }));
  return box;
});

// ---------- 3D view ----------
// Without WebGL: the home page's recordings of the demos in place of the simulator.
function showRecordings(asked) {
  document.body.classList.add('nogl');
  $('appShell').classList.add('sidebar-collapsed');
  document.querySelector('[data-demo="results"]').remove();
  $('loadingBanner').innerHTML = `
    <video class="nogl-video" autoplay muted loop playsinline></video>
    <div class="nogl-card">
      <div class="nogl-kicker">Recording</div>
      <div class="nogl-title">WebGL is off in this browser.</div>
      <p>This is a recording of <b class="nogl-name"></b> from the simulator. To run it live, open this page in a recent
        Chrome, Edge, Safari or Firefox with hardware acceleration on.</p>
      <a class="nogl-back" href="../">‹ Back to the project page</a>
    </div>`;
  const video = document.querySelector('.nogl-video'), show = (id) => {
    Object.assign(video, { poster: `../media/demo-${id}.jpg`, src: `../media/demo-${id}.mp4` });
    video.play().catch(() => {});
    document.querySelector('.nogl-name').textContent = DEMOS[id].title;
    all('.demo-tab').forEach((b) => b.classList.toggle('active', b.dataset.demo === id));
  };
  all('.demo-tab').forEach((b) => { b.onclick = () => show(b.dataset.demo); });
  show(DEMOS[asked] && asked !== 'results' ? asked : 'still');
}
const capture = query.get('capture') === '1';
let viewer;
try { viewer = new Viewer($('viewport'), { light: capture }); } catch (error) {
  showRecordings(query.get('demo'));
  throw error;
}
viewer.onCamera = (name) => all('[data-cam]').forEach((b) => b.classList.toggle('active', b.dataset.cam === name));
all('[data-cam]').forEach((b) => { b.onclick = () => viewer.setCamera(b.dataset.cam); });
const overlays = all('[data-show]');
for (const box of overlays) {
  if (capture ? /frames|force/.test(box.dataset.show) : query.get('overlays') === '0') box.checked = false;
  box.onchange = () => { viewer.show[box.dataset.show] = box.checked; viewer.clearTrail(); };
  box.onchange();
}
const defaultCamera = () => (DEMOS[demo].camera === 'path' && viewer.pathCamera ? 'path' : 'hero');

// ---------- Settings ----------
const state = { mount: 'kuka', motion: 'wave', amplitude: 1, block: 'auto', task: 'hold', scene: 'weld', mass: 2, squeeze: 30, controller: 'coupled_sensorless' };
let demo = 'still', lastMotion = 'wave', endurance = null, cameraDue = null;
const manual = () => state.motion === 'manual' || state.block === 'manual';
const target = () => (state.block === 'manual' ? 0 : 1);   // what the operator drives: the block or the base
const runSettings = () => ({
  scene: state.scene, task: state.task, base: MOUNTS[state.mount].wave, controller: state.controller,
  payloadMass: state.mass, squeeze: state.squeeze, waveAmplitude: state.motion === 'wave' ? state.amplitude : 0,
});
const segment = (id, mode) => all('button', $(id)).forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
function describe() {
  const { tasks } = DEMOS[demo], pinch = state.scene === 'friction_pinch', base = MOUNTS[state.mount].name, device = spacemouse.device;
  segment('segBase', state.motion);
  segment('segBlock', state.block);
  $('rowPath').classList.toggle('hidden', !tasks);
  if (tasks) {
    const hold = $('selTask').querySelector('[value="hold"]');
    if (tasks.includes('hold') && !hold) $('selTask').prepend(create('option', { value: 'hold', textContent: 'Hold still' }));
    else if (!tasks.includes('hold')) hold?.remove();
    $('rowPath').querySelector('label').textContent = tasks.includes('hold') ? 'Task' : 'Path';
    $('selTask').value = state.task;
  }
  $('rowMass').classList.toggle('hidden', demo !== 'payload' && demo !== 'friction');
  $('rowSqueeze').classList.toggle('hidden', !pinch);
  $('rngMass').value = state.mass;
  $('valMass').textContent = `${state.mass} kg`;
  $('rngSqueeze').value = state.squeeze;
  $('valSqueeze').textContent = `${state.squeeze} N`;
  $('rngScale').value = state.amplitude;
  $('valScale').textContent = `${Math.round(100 * state.amplitude)}%`;
  $('rowAmplitude').classList.toggle('dimmed', state.motion !== 'wave');
  $('selController').value = state.controller;
  $('selMount').value = state.mount;
  $('camOperatorBtn').classList.toggle('hidden', !manual());
  all('[data-push]').forEach((b) => { b.disabled = state.motion === 'manual'; });

  const how = `${device ? 'the SpaceMouse (button 1 returns home) or ' : ''}<code>WASD</code>/<code>QE</code> and <code>IJKL</code>/<code>UO</code>. <code>Tab</code> to exit.`;
  const bases = state.mount === 'kuka' ? 'The KUKA' : state.mount === 'torso' ? 'The base' : 'Each arm’s base';
  $('teleopHint').innerHTML = state.motion === 'manual' ? `Drive the ${state.mount === 'kuka' ? 'KUKA' : 'base'} with ${how}`
    : state.motion === 'wave' ? `${bases} replays a recorded sea wave. Press <code>Tab</code> to drive it yourself.` : `${bases} stands still. Press <code>Tab</code> to drive it yourself.`;
  $('blockHint').innerHTML = state.block === 'manual' ? `Move the commanded pose of the block with ${how} Both arms follow.` : '';
  $('sensingHint').textContent = `Sensors: motion capture and an IMU on the block${pinch ? ' and on each hand' : ''}, the arms’ joint sensors${state.controller === 'coupled_wrist_ft' ? ', and a force sensor in each wrist' : ''}.`;

  const name = MOUNTS[state.mount][state.motion === 'wave' ? 'wave' : 'still'];
  const run = state.mass === NOMINAL_KG && state.squeeze === 30 && (state.motion !== 'wave' || state.amplitude === 1)
    && endurance?.runs.find((r) => r.base === name && ['scene', 'task', 'controller'].every((k) => r[k] === state[k]));
  const weak = state.scene !== 'weld' || !DEPENDABLE.includes(state.controller);
  $('enduranceHint').textContent = run?.ended ? `In our test these settings lost the block after ${run.completed_s.toFixed(run.completed_s < 10 ? 1 : 0)} s. The run then restarts by itself.`
    : manual() && weak ? 'Driving is dependable with the rigid grasp and our controllers. With these settings a hard push can end the run.' : '';

  const ours = DEPENDABLE.includes(state.controller);
  if (demo !== 'results') {
    $('readoutTag').textContent = TAGS[state.controller];
    $('readoutTag').classList.toggle('other', !ours);
  }
  syncTeleop();
}

// ---------- Live simulation ----------
const worker = new Worker('./sim_worker.js', { type: 'module' });
const send = (type, data = {}) => worker.postMessage({ type, ...data });
// Samples every 10 ms: time, position error (mm), rotation error (deg), squeeze (N), internal force (N),
// highest joint torque (share of its limit), position RMSE (mm).
const INCOMING = 6, STRIDE = 7, WINDOW_S = 8, CAPACITY = 4 * WINDOW_S * 100;
const live = { paused: false, scene: null, frame: null, rows: new Float32Array(STRIDE * CAPACITY), count: 0, restart: 0 };
function restart() {
  live.count = 0;
  live.restart = 0;
  endPush();
  notice();
  describe();
  send('reset', { settings: runSettings() });
  setPaused(false);
}
function setPaused(paused) {
  live.paused = paused;
  $('btnPlayPause').textContent = paused ? 'Resume' : 'Pause';
  send('run', { running: !paused && demo !== 'results' && !document.hidden && !capture });
}
document.addEventListener('visibilitychange', () => setPaused(live.paused));

const download = { wasm: [0, 6.2e6], wave: [0, 1.5e6], gru: [0, 0.8e6], fr3: [0, 0.8e6], hdr: [0, 0.4e6] };
let shown = 0;
function progress(key, loaded, total) {
  progressAt = performance.now();
  if (total) download[key][1] = Math.max(total, loaded);
  download[key][0] = Math.min(loaded, download[key][1]);
  const [done, size] = Object.values(download).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
  shown = Math.max(shown, Math.round(100 * done / size));
  $('loadBarFill').style.width = `${Math.max(3, shown)}%`;
  $('loadProgressMeta').textContent = `${shown}%`;
}
// Nothing arrived for a while and there is still no picture: offer a reload.
let progressAt = performance.now();
setInterval(() => {
  if (rendered || performance.now() - progressAt < 25000 || $('loadingText').querySelector('a')) return;
  $('loadingText').replaceChildren('This is taking longer than usual. ', create('a', { href: location.href, textContent: 'Reload', onclick: () => { location.reload(); return false; } }));
}, 1000);
const assets = viewer.load(progress);
const needKuka = (bodies) => (bodies.includes('kuka_link1') ? viewer.kuka() : null);
assets.catch((error) => fatal(`The robot model could not be loaded (${error.message ?? error}).`));
fetch('./assets/endurance.json').then((r) => r.json()).then((data) => { endurance = data; describe(); }).catch(() => {});

function showLiveScene() {
  const { bodies, geoms, path, settings } = live.scene;
  // With separate bases there is no shared torso.
  const moved = viewer.build(bodies, geoms.filter((g) => !(settings.base === 'independent_waves' && g.name === 'torso_beam')));
  viewer.setPath(path);
  placeCamera(moved);
  $('chartForceTitle').textContent = settings.scene === 'weld' ? 'Internal force (N)' : 'Squeeze force (N)';
}
let rendered = false;
// The camera asked for, or the demo's own when the demo or what the arms stand on is another one.
function placeCamera(moved) {
  $('camPathBtn').classList.toggle('hidden', !viewer.pathCamera);
  if (cameraDue) viewer.setCamera(cameraDue === 'default' ? defaultCamera() : cameraDue, rendered && !moved);
  else if (moved) viewer.setCamera(viewer.preset ?? 'hero', false);
  else if (viewer.preset === 'path') viewer.setCamera(viewer.pathCamera ? 'path' : 'hero');
  cameraDue = null;
  $('loadingBanner').classList.add('hidden');
  if (!rendered) setTimeout(startTour, 1400);
  rendered = true;
}
worker.onerror = (event) => fatal(`The simulation could not start (${event.message || 'the browser blocked its worker'}).`);
worker.onmessage = async ({ data }) => {
  if (data.type === 'progress') progress(data.key, data.loaded, data.total);
  else if (data.type === 'fatal') fatal(`The simulation stopped: ${data.message}`);
  else if (data.type === 'captureDone') captured(data.id);
  else if (data.type === 'scene') {
    live.next = data;
    await assets;
    await needKuka(data.bodies);
    if (live.next !== data) return;   // the settings changed again while the KUKA was loading
    live.scene = data;
    if (demo !== 'results') showLiveScene();
    captureReady?.();
  } else if (data.type === 'frame') {
    live.frame = data;
    const { history, telemetry } = data, rows = history.length / INCOMING;
    if (live.count + rows > CAPACITY) {
      const keep = CAPACITY / 2;
      live.rows.copyWithin(0, (live.count - keep) * STRIDE, live.count * STRIDE);
      live.count = keep;
    }
    for (let i = 0; i < rows; i++, live.count++) {
      live.rows.set(history.subarray(i * INCOMING, (i + 1) * INCOMING), live.count * STRIDE);
      live.rows[live.count * STRIDE + 6] = telemetry.positionRmseMm || NaN;   // counted from the task's start on
    }
  } else if (data.type === 'ended') {
    live.restart = performance.now() + 5000;
    live.reason = data;
  }
};

// ---------- Recording (?capture=1, tools/record_media.mjs) ----------
// Only the 3D view; the simulation advances through window.__fr3Capture.step(n): n periods of 1 ms, then
// one drawn frame.
let captureReady = null;
const captures = new Map();
if (capture) {
  document.body.classList.add('capture');
  window.__fr3Capture = {
    ready: new Promise((resolve) => { captureReady = resolve; }),
    step: (steps) => new Promise((resolve) => {
      captures.set(captures.size + 1, resolve);
      send('step', { steps, id: captures.size });
    }),
  };
}
function captured(id) {
  const { time, positionErrorMm, rotationErrorDeg, loadEstimateN } = live.frame.telemetry;
  requestAnimationFrame(() => requestAnimationFrame(() => captures.get(id)({ time, eePosErrMm: Math.hypot(...positionErrorMm), eeRotErrDeg: Math.hypot(...rotationErrorDeg), loadEstimateN })));
}

// ---------- Operator input ----------
const keys = new Set(), caps = all('.keycap');
const KEYS = new Set(caps.map((cap) => cap.dataset.key));
const SLOW = 0.35;
let pointerKey = null, shift = false, sentZero = true;
const spacemouse = new SpaceMouse(() => {
  if (spacemouse.device && !manual()) setMotion('manual');
  describe();
}, () => { if (manual()) send('home', { target: target() }); });
const keyboard = () => keys.size > 0 || pointerKey !== null;
const speed = () => Number($('selTeleopGear').value) * (shift ? SLOW : 1);
$('btnSpaceMouse').onclick = () => (spacemouse.device ? spacemouse.disconnect() : spacemouse.connect());

function setMotion(motion) {
  if (motion === state.motion) return;
  if (state.motion === 'manual') send('home', { target: 1 });
  if (motion === 'manual') {
    if (state.block === 'manual') setBlock('auto');
  } else lastMotion = motion;
  state.motion = motion;
  send('wave', { amplitude: motion === 'wave' ? state.amplitude : 0 });   // ramps over a few seconds
  release();
  describe();
}
function setBlock(mode) {
  if (mode === state.block) return;
  if (state.block === 'manual') send('home', { target: 0 });
  state.block = mode;
  if (mode === 'manual' && state.motion === 'manual') setMotion(lastMotion);
  release();
  describe();
}
function release() {
  keys.clear();
  pointerKey = null;
  shift = false;
}
function toggleManual() {
  if (state.block === 'manual') setBlock('auto');
  else setMotion(state.motion === 'manual' ? lastMotion : 'manual');
}
all('button', $('segBase')).forEach((b) => { b.onclick = () => setMotion(b.dataset.mode); });
all('button', $('segBlock')).forEach((b) => { b.onclick = () => setBlock(b.dataset.mode); });

function syncTeleop() {
  const { device, live: active, supported, error } = spacemouse, row = $('rowSpaceMouse');
  row.classList.toggle('hidden', !supported);
  row.classList.toggle('on', !!device);
  row.classList.toggle('live', active);
  row.classList.toggle('err', !device && !!error);
  $('smText').textContent = device ? `${spacemouse.name}${active ? ' · active' : ''}` : error || 'SpaceMouse';
  $('smText').title = error || '';
  $('btnSpaceMouse').textContent = device ? 'Disconnect' : 'Connect';
  $('teleopHud').classList.toggle('hidden', !manual() || demo === 'results');
  $('teleopBadge').textContent = device && !keyboard() ? 'SpaceMouse' : 'Keyboard';
  $('teleopTargetPill').textContent = target() ? MOUNTS[state.mount].name : 'Block';
  $('teleopGearPill').textContent = `${shift ? 'Slow ' : ''}${+(20 * speed()).toFixed(1)} cm/s`;
}
function syncTeleopState(telemetry) {
  const { travel, homing } = telemetry[target() ? 'base' : 'object'];
  const [text, kind] = !telemetry.teleopReady ? ['STARTING', ''] : homing ? ['HOMING', 'ok'] : travel >= 0.97 ? ['TRAVEL LIMIT', 'warn'] : ['', 'hidden'];
  $('teleopStatusPill').textContent = text;
  $('teleopStatusPill').className = `teleop-pill ${kind}`;
}

const editable = (e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && !/^(checkbox|range)$/.test(e.target.type);
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || editable(e) || $('media').open) return;
  if (e.code === 'KeyH' && !e.repeat) { collapse(!$('appShell').classList.contains('sidebar-collapsed')); return; }
  if (demo === 'results') {
    if (e.code === 'Space' && e.target.tagName !== 'BUTTON') { e.preventDefault(); $('replayPlay').click(); }
    return;
  }
  if (e.code === 'Tab') { e.preventDefault(); toggleManual(); return; }
  if (!manual()) return;
  shift = e.shiftKey;
  if (KEYS.has(e.code)) { e.preventDefault(); keys.add(e.code); drive(); }
  else if (/^Digit[123]$/.test(e.code)) { $('selTeleopGear').selectedIndex = Number(e.code[5]) - 1; }
  else if (e.code === 'KeyR' && !e.repeat) send('home', { target: target() });
  else if (e.code === 'Space') { e.preventDefault(); release(); send('brake', { target: target() }); }
});
addEventListener('keyup', (e) => { shift = e.shiftKey; keys.delete(e.code); });
addEventListener('blur', release);
for (const cap of caps) {
  cap.addEventListener('pointerdown', (e) => { e.preventDefault(); pointerKey = cap.dataset.key; cap.setPointerCapture(e.pointerId); });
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
  if (demo === 'results') return;
  if (manual()) {
    const a = operatorAxes();
    // Without the camera, forward is away from the robot's base (+x), as seen by someone standing behind it.
    const { right, forward } = $('chkCameraFrame').checked ? viewer.screenAxes() : { right: [0, -1], forward: [1, 0] };
    const world = (r, f, u) => [r * right[0] + f * forward[0], r * right[1] + f * forward[1], u];
    const axes = [...world(a[0], a[1], a[2]), ...world(a[3], a[4], a[5])], zero = axes.every((v) => v === 0);
    if (!(zero && sentZero)) send('teleop', { target: target(), axes, speed: speed() });
    sentZero = zero;
  }
  caps.forEach((cap) => cap.classList.toggle('active', keys.has(cap.dataset.key) || pointerKey === cap.dataset.key));
}
// Not tied to drawing: a slow picture must not interrupt the input (the worker drops it after 300 ms).
setInterval(drive, 16);

// Push the block with the mouse.
let push = null;
$('btnPushMode').onclick = () => $('stage').classList.toggle('push-mode', $('btnPushMode').classList.toggle('active'));
setTimeout(() => $('pushHint').classList.add('gone'), 9000);
$('stage').addEventListener('pointerdown', (e) => {
  if (e.target !== $('viewport') || demo === 'results' || push || e.button !== 0 || !($('btnPushMode').classList.contains('active') || e.ctrlKey || e.metaKey)) return;
  const hit = viewer.pick(e);
  if (live.scene?.bodies[hit?.body] !== 'payload_block') return;
  e.stopPropagation();
  e.preventDefault();
  push = { pointer: e.pointerId, start: hit, target: hit.target };
  viewer.controls.enabled = false;
  $('stage').classList.add('dragging');
  $('pushHint').classList.add('gone');
  send('pull', hit);
}, { capture: true });
addEventListener('pointermove', (e) => {
  if (e.pointerId !== push?.pointer) return;
  const to = viewer.drag(e);
  if (to) send('movePull', { target: push.target = to });
});
function endPush() {
  if (!push) return;
  push = null;
  viewer.controls.enabled = true;
  viewer.setPush(null);
  $('stage').classList.remove('dragging');
  $('forceLabel').classList.add('hidden');
  send('clearPull');
}
for (const end of ['pointerup', 'pointercancel']) addEventListener(end, (e) => { if (e.pointerId === push?.pointer) endPush(); });
$('viewport').addEventListener('contextmenu', (e) => { if (push || e.ctrlKey) e.preventDefault(); });

// ---------- Controls ----------
$('selTask').onchange = () => { state.task = $('selTask').value; restart(); };
$('rngMass').oninput = () => { state.mass = Number($('rngMass').value); describe(); };
$('rngSqueeze').oninput = () => { state.squeeze = Number($('rngSqueeze').value); describe(); };
$('rngMass').onchange = $('rngSqueeze').onchange = restart;
$('selController').onchange = () => { state.controller = $('selController').value; restart(); };
$('selMount').onchange = () => { state.mount = $('selMount').value; load(); };
$('rngScale').oninput = () => {
  state.amplitude = Number($('rngScale').value);
  if (state.motion === 'wave') send('wave', { amplitude: state.amplitude });
  describe();
};
$('selSpeed').onchange = () => send('speed', { speed: Number($('selSpeed').value) });
$('btnPlayPause').onclick = () => setPaused(!live.paused);
$('btnReset').onclick = restart;
$('btnStep').onclick = () => { setPaused(true); send('step', { steps: 10 }); };
all('[data-push]').forEach((b) => { b.onclick = () => send('push', { axis: b.dataset.push === 'x' ? 0 : 1, sign: 1 }); });
$('btnTeleopHome').onclick = () => send('home', { target: target() });
$('btnTeleopBrake').onclick = () => { release(); send('brake', { target: target() }); };
// A select would keep the keyboard after a choice.
all('select, input[type=range], input[type=checkbox]').forEach((c) => c.addEventListener('change', () => c.blur()));

function collapse(collapsed) {
  $('appShell').classList.toggle('sidebar-collapsed', collapsed);
  $('btnToggleSidebar').textContent = narrow.matches ? (collapsed ? 'Panel' : 'Close') : collapsed ? 'Show panel' : 'Hide panel';
}
$('btnToggleSidebar').onclick = () => collapse(!$('appShell').classList.contains('sidebar-collapsed'));

// ---------- Results ----------
const run = { replay: null, item: null, time: 0, playing: true, hold: 0, rows: null };
let library = [];
async function loadLibrary() {
  const response = await fetch('../library/index.json', { cache: 'no-cache' });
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
    nodes.push(create('div', { className: 'lib-group', textContent: group }));
    for (const item of items) {
      const button = create('button', { className: `lib-item${item === run.item ? ' active' : ''}`, onclick: () => openItem(item), item }), text = create('div', { textContent: item.title });
      const detail = item.kind === 'run' ? (item.ended ? `Ended at ${item.duration_s.toFixed(1)} s` : `${item.duration_s.toFixed(0)} s`) : item.kind === 'video' ? 'Video' : 'Figure';
      text.append(create('small', { textContent: detail, className: item.ended ? 'ended' : '' }));
      if (item.poster) button.append(create('img', { src: `../library/${item.poster}`, alt: '', loading: 'lazy' }));
      button.append(text);
      if (item.rmse_mm != null && !item.ended) button.append(create('span', { className: 'num', textContent: `${item.rmse_mm.toFixed(2)} mm`, title: 'Position RMSE' }));
      nodes.push(button);
    }
  }
  if (!nodes.length) nodes.push(create('p', { className: 'hint', textContent: library.length ? 'Nothing matches.' : 'The library is empty.' }));
  $('library').replaceChildren(...nodes);
}
$('search').oninput = renderLibrary;

let opening = 0;
async function openItem(item) {
  if (item.kind !== 'run') { openMedia(item); return; }
  const turn = ++opening;
  all('.lib-item').forEach((b) => b.classList.toggle('active', b.item === item));
  try {
    const response = await fetch(`../library/${item.file}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const replay = await Replay.parse(await response.arrayBuffer());
    if (turn === opening) await showReplay(replay, item);   // else another result or demo was chosen meanwhile
  } catch (error) { if (turn === opening) toast(`Could not open “${item.title}”: ${error.message}`); }
}
const optionText = (id, value) => all('option', $(id)).find((o) => o.value === value)?.textContent;
const BASES = { kuka_wave: 'KUKA, sea wave', kuka_static: 'KUKA, still', static: 'Fixed', shared_wave: 'One base, sea wave', independent_waves: 'Two bases, sea wave' };
async function showReplay(replay, item = null) {
  const turn = ++opening;
  await assets;
  await needKuka(replay.header.bodies);
  if (turn !== opening) return;   // another result was opened meanwhile
  const h = replay.header, m = h.metrics ?? {}, stride = h.series.length, rows = new Float32Array(h.samples * (stride + 1));
  // The running RMSE, from the start of the evaluated time on.
  for (let i = 0, sum = 0, n = 0; i < h.samples; i++) {
    const row = replay.rows.subarray(i * stride, (i + 1) * stride);
    if (row[0] >= (m.window_s?.[0] ?? 2) && row[0] <= (m.window_s?.[1] ?? Infinity) + 1e-6) { sum += row[1] ** 2; n++; }
    rows.set(row, i * (stride + 1));
    rows[i * (stride + 1) + stride] = n ? Math.sqrt(sum / n) : NaN;
  }
  Object.assign(run, { replay, item, time: 0, playing: true, hold: 0, rows, stride: stride + 1 });
  if (demo !== 'results') enterResults();
  const path = new Float32Array(3 * h.frames), low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let f = 0; f < h.frames; f++) for (let c = 0; c < 3; c++) {
    const v = path[3 * f + c] = replay.poses[f * replay.width + 7 * h.bodies.length + c] * h.position_unit;
    low[c] = Math.min(low[c], v); high[c] = Math.max(high[c], v);
  }
  const moved = viewer.build(h.bodies, h.geoms);
  viewer.setPath(Math.max(...high.map((v, c) => v - low[c])) > 0.002 ? path : new Float32Array(0));
  placeCamera(moved);
  const pinch = h.settings.scene === 'friction_pinch';
  $('chartForceTitle').textContent = pinch ? 'Squeeze force (N)' : 'Internal force (N)';
  charts.run[2].series[0].column = pinch ? 3 : 4;
  charts.run[0].series[1].column = stride;
  $('demoTitle').textContent = h.title;
  $('demoDesc').textContent = h.note || (m.ended ? `Ended early: ${explain(m.ended)}` : 'Recorded by the Python simulation.');
  const boxes = [];
  if (m.rmse_mm != null) boxes.push(['Position RMSE', `${m.rmse_mm.toFixed(2)} mm`], ['Largest error', `${m.max_mm.toFixed(1)} mm`]);
  if (m.rmse_deg != null) boxes.push(['Rotation RMSE', `${m.rmse_deg.toFixed(2)}°`], ['Largest', `${m.max_deg.toFixed(1)}°`]);
  boxes.push(['Base', BASES[h.settings.base] ?? h.settings.base], ['Grasp', pinch ? 'Friction only' : 'Rigid']);
  if (h.settings.payload_mass) boxes.push(['Block mass', `${h.settings.payload_mass} kg`]);
  if (m.window_s) boxes.push(['Evaluated', `${m.window_s.map((t) => +t.toFixed(1)).join('–')} s`]);
  $('runFigures').replaceChildren(...metric(boxes));
  const controller = optionText('selController', h.settings.controller) ?? h.settings.controller;
  $('runSource').textContent = `Controller: ${controller}.${m.source ? ` Source: ${m.source}` : ''}`;
  $('readoutTag').textContent = TAGS[h.settings.controller] ?? 'Recorded';
  $('readoutTag').classList.toggle('other', !DEPENDABLE.includes(h.settings.controller));
  $('readoutSub').textContent = m.rmse_mm != null && !m.ended ? `RMSE of the run ${m.rmse_mm.toFixed(2)} mm` : 'At this moment';
  $('download').classList.toggle('hidden', !item);
  if (item) $('download').href = `../library/${item.file}`;
  $('scrub').max = replay.duration;
  renderLibrary();
}
function openMedia(item) {
  const source = `../library/${item.file}`;
  const element = item.kind === 'video' ? create('video', { src: source, controls: true, autoplay: true, loop: true, playsInline: true }) : create('img', { src: source, alt: item.title });
  if (item.poster && item.kind === 'video') element.poster = `../library/${item.poster}`;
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

// ---------- Demos ----------
function showTab() {
  const tabs = $('demoTabs');
  all('.demo-tab').forEach((b) => b.classList.toggle('active', b.dataset.demo === demo));
  document.body.classList.toggle('results', demo === 'results');
  $('readoutExtra').classList.toggle('hidden', demo === 'results');
  $('player').classList.toggle('hidden', demo !== 'results');
  for (const id of ['chart1', 'chartRotation', 'chartForce']) $(id).classList.toggle('seek', demo === 'results');
  $('demoTitle').textContent = DEMOS[demo].title;
  $('demoDesc').textContent = DEMOS[demo].text;
  $('sidebar').scrollTop = 0;
  notice();
  // Narrow screens: the strip scrolls; keep the active tab in view.
  const tab = tabs.querySelector('.active'), left = tab.offsetLeft - tabs.offsetLeft, right = left + tab.offsetWidth;
  if (left < tabs.scrollLeft + 24) tabs.scrollTo({ left: Math.max(0, left - 24), behavior: 'smooth' });
  else if (right > tabs.scrollLeft + tabs.clientWidth - 24) tabs.scrollTo({ left: right - tabs.clientWidth + 24, behavior: 'smooth' });
}
// Start the run with the poster over it until it is there.
function load() {
  if (state.mount === 'kuka' && !download.kuka) {
    download.kuka = [0, 3.5e6];
    viewer.kuka(progress).catch((error) => fatal(`The robot model could not be loaded (${error.message ?? error}).`));
  }
  $('loadingText').textContent = `Loading ${DEMOS[demo].title}…`;
  $('loadPoster').style.backgroundImage = `url(./posters/${demo}.jpg)`;
  $('loadingBanner').classList.remove('hidden');
  restart();
}
function selectDemo(id, overrides = {}) {
  demo = id;
  opening++;   // a result still on its way is no longer wanted
  const { task, motion, mass, scene = 'weld' } = DEMOS[id];
  Object.assign(state, { task, motion, mass, scene, squeeze: 30, block: 'auto' }, overrides);
  if (state.motion !== 'manual') lastMotion = state.motion;
  release();
  cameraDue ??= 'default';
  showTab();
  $('readoutSub').textContent = 'RMS over last 1 s';
  load();
}
function enterResults() {
  demo = 'results';
  release();
  endPush();
  cameraDue ??= 'default';
  showTab();
  syncTeleop();
  setPaused(live.paused);
}
function openResults() {
  enterResults();
  if (run.replay) { showReplay(run.replay, run.item); return; }
  const first = library.find((i) => i.kind === 'run' && !i.ended) ?? library.find((i) => i.kind === 'run');
  if (first) openItem(first);
  else $('loadingBanner').classList.add('hidden');
}
all('.demo-tab').forEach((b) => {
  b.onclick = () => { if (b.dataset.demo === 'results') openResults(); else selectDemo(b.dataset.demo); };
});
function fadeTabs() {
  const tabs = $('demoTabs');
  tabs.classList.toggle('fade-l', tabs.scrollLeft > 2);
  tabs.classList.toggle('fade-r', tabs.scrollLeft < tabs.scrollWidth - tabs.clientWidth - 2);
}
$('demoTabs').addEventListener('scroll', fadeTabs, { passive: true });
addEventListener('resize', fadeTabs);

$('btnShare').onclick = async () => {
  const url = new URL(location.pathname, location.href), p = url.searchParams;
  p.set('demo', demo);
  if (demo === 'results') { if (run.item) p.set('run', run.item.id); } else {
    p.set('base', state.motion);
    if (state.mount !== 'kuka') p.set('mount', state.mount);
    if (state.block === 'manual') p.set('block', 'manual');
    if (state.task !== DEMOS[demo].task) p.set('task', state.task);
    if (state.controller !== 'coupled_sensorless') p.set('controller', state.controller);
    if (state.mass !== DEMOS[demo].mass) p.set('mass', state.mass);
    if (state.squeeze !== 30) p.set('squeeze', state.squeeze);
  }
  p.set('view', viewer.view.map((v) => Math.round(v * 1000) / 1000).join(','));
  try { await navigator.clipboard.writeText(url.href); toast('Link to this view copied'); } catch { prompt('Copy this link', url.href); }
};

// ---------- Drawing ----------
const chartSeries = () => [
  [$('chart1'), [{ column: 1, color: BLUE, digits: 2 }, { column: 6, color: () => STAT, digits: 2, dash: [5, 3] }], { floor: 1 }],
  [$('chartRotation'), [{ column: 2, color: BLUE, digits: 2 }], { floor: 0.5 }],
  [$('chartForce'), [{ column: 4, color: BLUE, digits: 1 }], { floor: 5 }],
];
const charts = { live: chartSeries().map((c) => new LineChart(...c)), run: chartSeries().map((c) => new LineChart(...c)) };
// Both sets share the canvases; only the visible one reacts to the pointer.
charts.run.forEach((chart) => { chart.onSeek = (time) => { if (demo === 'results') seek(time); }; });
for (const set of ['live', 'run']) for (const chart of charts[set]) {
  const redraw = chart.redraw.bind(chart);
  chart.redraw = () => { if ((demo === 'results') === (set === 'run')) redraw(); };
}

const format = (v) => (v < 100 ? v.toFixed(2) : v.toFixed(0));
const level = (share) => (share > 0.85 ? '#ff3b30' : share > 0.6 ? '#ff9f0a' : '#34c759');
// RMS of a column over the last second of the live samples.
function recentRms(column) {
  const end = live.rows[(live.count - 1) * STRIDE];
  let sum = 0, n = 0;
  for (let i = live.count - 1; i >= 0 && live.rows[i * STRIDE] > end - 1; i--, n++) sum += live.rows[i * STRIDE + column] ** 2;
  return n ? Math.sqrt(sum / n) : 0;
}
function drawLive(now) {
  const { frame } = live, t = frame?.telemetry;
  if (frame && frame.positions.length === 3 * live.scene?.bodies.length) {   // else the scene is still loading
    viewer.setPoses(frame.positions, frame.quaternions, { position: t.referencePosition, quaternion: t.referenceQuaternion }, t.graspWrench);
    if (push && t.pulling) {
      const size = viewer.setPush(push.start, push.target, t.pullForce), [x, y] = viewer.onScreen(push.target);
      $('forceLabel').textContent = `${size.toFixed(1)} N`;
      Object.assign($('forceLabel').style, { left: `${x}px`, top: `${y}px` });
      $('forceLabel').classList.remove('hidden');
    }
  }
  if (!t) return;
  $('hudTime').textContent = `${t.time.toFixed(1)} s`;
  $('hudRtf').textContent = `${frame.rate.toFixed(2)}×`;
  $('hudRtf').className = live.paused || !frame.rate || frame.rate >= 0.85 * Number($('selSpeed').value) ? '' : 'warn';
  const phase = live.paused ? 'Paused' : t.teleopReady ? '' : 'Starting';
  $('hudPhase').textContent = phase;
  for (const id of ['hudPhase', 'hudPhaseSep']) $(id).classList.toggle('hidden', !phase);
  if (live.restart) {
    const left = Math.ceil((live.restart - now) / 1000);
    if (left <= 0) restart();
    else notice(`Run ended at ${live.reason.time.toFixed(1)} s`, `${explain(live.reason.reason)} Restarting in ${left} s.`);
  }
}
let readoutAt = 0;
const cost = {};
function drawLiveNumbers(now) {
  const t = live.frame?.telemetry;
  if (!t || !live.count) return;
  // The browser's clock is coarse (0.1 ms), so only an average means something.
  for (const key of ['controlUs', 'physicsUs']) cost[key] = cost[key] ? cost[key] + 0.02 * (t[key] - cost[key]) : t[key];
  const end = live.rows[(live.count - 1) * STRIDE], span = [Math.max(0, end - WINDOW_S), Math.max(WINDOW_S, end)], pinch = state.scene === 'friction_pinch', { torque } = live.frame;
  charts.live[2].series[0].column = pinch ? 3 : 4;
  charts.live[0].draw(live.rows, STRIDE, live.count, span);
  if (manual()) syncTeleopState(t);
  if (spacemouse.device) syncTeleop();
  if (now - readoutAt > 150) {
    readoutAt = now;
    $('readoutValue').textContent = format(recentRms(1));
    let share, note;
    if (pinch) {
      // Friction under each pad: pull along the pad against squeeze times the friction coefficient (1.0).
      share = Math.min(1, Math.max(...t.graspWrench.map(([x, y, z]) => (z > 0.1 ? Math.hypot(x, y) / z : 1))));
      note = `Squeeze ${t.squeezeN.toFixed(0)} N · slip ${t.slipMm.toFixed(2)} mm`;
    } else {
      const shares = Array.from(torque, (v, j) => Math.abs(v) / (j % 7 < 4 ? 87 : 12)), top = shares.indexOf(share = Math.max(...shares));
      note = `Highest: ${top < 7 ? 'left' : 'right'} arm, joint ${top % 7 + 1}`;
    }
    $('rxLabel').textContent = pinch ? 'Pad friction used' : 'Joint torque used';
    $('rxMain').textContent = `${(100 * share).toFixed(0)} %`;
    Object.assign($('rxFill').style, { width: `${Math.max(1.5, 100 * share)}%`, background: level(share) });
    $('rxNote').textContent = note;
    $('rxRotation').textContent = `${recentRms(2).toFixed(2)}°`;
    $('rxLoadRow').classList.toggle('hidden', demo !== 'payload');
    $('rxLoad').textContent = `${Math.max(0, NOMINAL_KG - t.loadEstimateN / 9.81).toFixed(1)} kg`;
  }
  if (!$('advancedCard').open) return;
  charts.live[1].draw(live.rows, STRIDE, live.count, span);
  charts.live[2].draw(live.rows, STRIDE, live.count, span);
  drawTorqueBars($('chartTorque'), torque);
  $('metricGrid').replaceChildren(...metric([
    ['Position error', `${Math.hypot(...t.positionErrorMm).toFixed(2)} mm`], ['Position RMSE', t.positionRmseMm ? `${t.positionRmseMm.toFixed(2)} mm` : '–'],
    ['Rotation error', `${Math.hypot(...t.rotationErrorDeg).toFixed(2)}°`], ['Rotation RMSE', t.rotationRmseDeg ? `${t.rotationRmseDeg.toFixed(2)}°` : '–'],
    [pinch ? 'Squeeze force' : 'Internal force', `${(pinch ? t.squeezeN : t.internalForceN).toFixed(1)} N`], ['Wrist moment', `${t.wristMomentNm.toFixed(2)} N·m`],
    ['Controller per step', `${cost.controlUs.toFixed(0)} µs`], ['Physics per step', `${cost.physicsUs.toFixed(0)} µs`],
  ]));
}
function drawReplay(elapsed, now) {
  const { replay } = run;
  if (!replay) return;
  const { duration } = replay;
  if (run.playing) {
    if (run.time >= duration) {   // rest on the last frame, then start again
      run.hold ||= now + 1200;
      if (now > run.hold) seek(0);
    } else run.time = Math.min(duration, run.time + elapsed * Number($('selSpeed').value) / 1000);
  }
  replay.sample(run.time);
  viewer.setPoses(replay.positions, replay.quaternions, replay.reference);
  if (document.activeElement !== $('scrub') || run.playing) $('scrub').value = run.time;
  $('scrubTime').textContent = `${run.time.toFixed(1)} / ${duration.toFixed(1)} s`;
  $('player').classList.toggle('playing', run.playing);
  $('hudTime').textContent = `${run.time.toFixed(1)} s`;
  $('hudRtf').textContent = `${$('selSpeed').value}×`;
  $('hudRtf').className = '';
  $('hudPhase').textContent = 'Recorded';
  for (const id of ['hudPhase', 'hudPhaseSep']) $(id).classList.remove('hidden');
}
function drawReplayNumbers() {
  const { replay, rows, stride, time } = run;
  if (!replay) return;
  const { header: h } = replay, span = [0, replay.duration];
  charts.run.slice(0, $('advancedCard').open ? 3 : 1).forEach((c) => c.draw(rows, stride, h.samples, span, time));
  const i = Math.max(0, Math.min(h.samples - 1, Math.round(time / h.series_dt) - 1));
  $('readoutValue').textContent = format(rows[i * stride + 1]);
}
let last = performance.now(), numbersAt = 0;
function animate(now) {
  requestAnimationFrame(animate);
  const elapsed = Math.min(100, now - last), results = demo === 'results';
  last = now;
  if (results) drawReplay(elapsed, now);
  else drawLive(now);
  if (now - numbersAt > 50) { numbersAt = now; (results ? drawReplayNumbers : drawLiveNumbers)(now); }
  viewer.render();
}

// ---------- First visit ----------
const TOUR_KEY = 'deer-wbc-dual-tour-v1';
const TOUR = [
  ['#segBase', 'Let the KUKA ride a sea wave, hold it still, or choose <b>Manual</b> and drive it yourself with the keyboard or a SpaceMouse.'],
  ['#btnPushMode', touch ? 'Push the block yourself: turn on <b>Push</b> (hand icon) and drag it.' : 'Push the block yourself: turn on <b>Push</b> and drag it, or hold Ctrl / &#8984; and drag.'],
  ['#readout', 'Live numbers: how far the block is from where it should be, how close the hardest-working joint is to its limit, and the rotation error.'],
];
let tour = [], tourAt = -1;
function anchor(selector) {
  const r = document.querySelector(selector).getBoundingClientRect();
  return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight ? r : null;
}
function placeTour() {
  const r = tour[tourAt] && anchor(tour[tourAt][0]), card = $('tourCard');
  if (!r) { endTour(); return; }
  Object.assign($('tourRing').style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` });
  const w = card.offsetWidth, h = card.offsetHeight;
  let left = r.left + r.width / 2 - w / 2, top = r.bottom + 14;
  if (top + h > innerHeight - 12) top = r.top - h - 14;
  if (top < 12) {
    top = Math.min(innerHeight - h - 12, Math.max(12, r.top));
    left = r.left - w - 16 >= 12 ? r.left - w - 16 : r.right + 16;
  }
  Object.assign(card.style, { left: `${Math.min(innerWidth - w - 12, Math.max(12, left))}px`, top: `${top}px` });
}
function showTour(i) {
  tourAt = i;
  if (i >= tour.length) { endTour(); return; }
  $('tourText').innerHTML = tour[i][1];
  $('tourStep').textContent = `${i + 1} / ${tour.length}`;
  $('tourNext').textContent = i === tour.length - 1 ? 'Done' : 'Next';
  $('tour').classList.remove('hidden');
  placeTour();
}
function endTour() {
  $('tour').classList.add('hidden');
  tourAt = -1;
  try { localStorage.setItem(TOUR_KEY, '1'); } catch { /* no storage */ }
}
function startTour() {
  let seen = true;
  try { seen = localStorage.getItem(TOUR_KEY) === '1'; } catch { /* no storage */ }
  if (seen || capture || demo === 'results' || query.get('tour') === '0' || navigator.webdriver) return;
  tour = TOUR.filter(([selector]) => anchor(selector));
  if (tour.length) showTour(0);
}
$('tourNext').onclick = () => showTour(tourAt + 1);
$('tourSkip').onclick = endTour;
addEventListener('resize', () => { if (tourAt >= 0) placeTour(); });

// ---------- Start ----------
// ?demo=still|tracking|payload|friction|results &base=still|wave|manual &mount=kuka|torso|split &block=manual
// &task= &controller= &mass= &squeeze= &cam= &view=px,py,pz,tx,ty,tz,fov &run=ID &sidebar=0|1 &overlays=0 &tour=0
// Links of the page's first version (no demo; base=kuka_wave, scene=friction_pinch, drive=base, camera=object, panel=0) still work.
collapse(query.get('sidebar') === '0' || query.get('panel') === '0' || (query.get('sidebar') !== '1' && narrow.matches));
const FORMER = { overview: 'hero', object: 'ee', front: 'path' };
const camera = query.get('cam') ?? FORMER[query.get('camera')] ?? query.get('camera'), view = (query.get('view') ?? '').split(',').map(Number);
if (view.length >= 6 && view.every(Number.isFinite)) cameraDue = { pos: view.slice(0, 3), target: view.slice(3, 6), fov: view[6] || 30 };
else if (CAMERAS.includes(camera)) cameraDue = camera;
const overrides = {}, take = (name, value, allowed) => { if (allowed.includes(value)) overrides[name] = value; };
const values = (id) => all('option', $(id)).map((o) => o.value);
take('task', query.get('task'), ['hold', ...values('selTask')]);
take('controller', query.get('controller'), values('selController'));
take('mount', query.get('mount'), Object.keys(MOUNTS));
take('motion', query.get('base'), ['still', 'wave', 'manual']);
for (const [mount, names] of Object.entries(MOUNTS)) for (const motion of ['wave', 'still'])
  if (query.get('base') === names[motion]) Object.assign(overrides, { mount, motion });
if (query.get('block') === 'manual' || query.get('drive') === 'object') overrides.block = 'manual';
if (query.get('drive') === 'base') overrides.motion = 'manual';
for (const [name, id] of [['mass', 'rngMass'], ['squeeze', 'rngSqueeze']]) {
  const v = Number(query.get(name));
  if (v >= Number($(id).min) && v <= Number($(id).max)) overrides[name] = v;
}
const asked = DEMOS[query.get('demo')] ? query.get('demo')
  : query.get('run') ? 'results' : query.get('scene') === 'friction_pinch' ? 'friction' : (overrides.task ?? 'hold') !== 'hold' ? 'tracking' : 'still';
fadeTabs();
if (asked === 'results') {
  enterResults();
  $('loadingText').textContent = 'Loading results…';
  $('loadPoster').style.backgroundImage = 'url(./posters/still.jpg)';
} else selectDemo(asked, overrides);
requestAnimationFrame(animate);
loadLibrary().then(() => {
  const item = library.find((i) => i.id === query.get('run'));
  if (query.get('run') && !item) toast('That result is not in the library');
  if (item) openItem(item);
  else if (demo === 'results') openResults();
}).catch((error) => {
  $('library').textContent = `The library could not be loaded (${error.message}).`;
  if (demo === 'results') $('loadingBanner').classList.add('hidden');
});
