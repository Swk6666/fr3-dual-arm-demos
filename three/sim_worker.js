// Runs the C++ core (core/, MuJoCo 4.0.1 in WebAssembly) in real time off the main thread.
import createDualArmModule from './wasm/fr3_dual_arm.js';

const FRAME_MS = 15, MAX_BATCH = 40;
// The page resends the axes while they are not zero; without news for this long they count as released.
const INPUT_TIMEOUT_MS = 300;
let Module, session, settings, running = false, ended = true, speed = 1;
let lastInput = 0, driven = -1, push = null;
// A push of the base: full speed (0.2 m/s) for PUSH_S, then back home.
const PUSH_S = 0.3, PUSH_HOME_S = 0.45;

function guard(work) {
  try { return work(); } catch (error) {
    throw typeof error === 'number' ? new Error(Module.getExceptionMessage(error)) : error;
  }
}
async function bytes(url, key) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const total = Number(response.headers.get('content-length')) || 0, parts = [], reader = response.body.getReader();
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    postMessage({ type: 'progress', key, loaded, total });
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}
// The server may already have undone the gzip (content-encoding), so look at the bytes.
async function gunzip(data) {
  if (data[0] !== 0x1f || data[1] !== 0x8b) return data;
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

async function load() {
  const base = './assets/scene/', text = (name) => fetch(base + name).then((r) => { if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`); return r.text(); });
  const [wasm, document, wave] = await Promise.all([
    bytes('./wasm/fr3_dual_arm.wasm', 'wasm'), text('dual_arm.json'), bytes(`${base}wave.f64.gz`, 'wave').then(gunzip)]);
  Module = await createDualArmModule({ wasmBinary: wasm });
  session = new Module.WebSession();
  const { gru, scenes } = JSON.parse(document);
  for (const [name, xml] of await Promise.all(Object.keys(scenes).map(async (name) => [name, await text(`physics_${name}.xml`)])))
    guard(() => session.addPhysics(name, xml));
  for (const [name, data] of await Promise.all(gru.files.map(async (name) => [name, await bytes(`${base}${gru.directory}/${name}`, 'gru')])))
    guard(() => session.writeFile(`${gru.mount}/${name}`, data));
  guard(() => session.load(document, wave));
  postMessage({ type: 'ready' });
}

function reset(next) {
  settings = next;
  const { scene, task, base, controller, payloadMass, squeeze, waveAmplitude } = settings;
  session.setWaveAmplitude(waveAmplitude);
  guard(() => session.reset({ scene, task, base, controller, payloadMass, squeeze }));
  ended = false;
  driven = -1;
  push = null;
  const path = session.referencePath(task === 'hold' ? 0 : 240);
  postMessage({ type: 'scene', bodies: session.bodyNames(), geoms: session.geoms(), path, settings });
  frame(0);
}
function frame(rate) {
  const positions = session.positions().slice(), quaternions = session.quaternions().slice(), history = session.takeHistory();
  postMessage({ type: 'frame', positions, quaternions, history, telemetry: session.telemetry(), torque: session.checkRow().slice(13, 27), rate },
    [positions.buffer, quaternions.buffer, history.buffer]);
}

function pushBase() {
  const now = session.telemetry().time, age = push.start == null ? 0 : now - push.start, axes = [0, 0, 0, 0, 0, 0];
  if (push.start == null) {
    if (!session.telemetry().teleopReady) return;
    push.start = now;
    axes[push.axis] = push.sign;
    session.setTeleopSpeed(1);
    session.setTeleop(1, ...axes);
  } else if (age >= PUSH_HOME_S) {
    session.homeTeleop(1);
    push = null;
  } else if (age >= PUSH_S) session.setTeleop(1, ...axes);
}
function advance(steps) {
  if (push) pushBase();
  const alive = session.stepBatch(steps);
  if (!alive) {
    ended = true;
    postMessage({ type: 'ended', reason: session.error(), time: session.telemetry().time });
  }
  return alive;
}

let clock = performance.now(), debt = 0, rate = 0, simulated = 0, since = clock;
function tick() {
  const now = performance.now(), elapsed = now - clock;
  clock = now;
  setTimeout(tick, Math.max(1, FRAME_MS - 2));
  if (!running || ended || !session) { debt = 0; since = now; simulated = 0; return; }
  debt = Math.min(debt + elapsed * speed, MAX_BATCH);   // a slow machine runs slower, it does not catch up
  const steps = Math.floor(debt);
  if (steps < 1) return;
  debt -= steps;
  if (driven >= 0 && now - lastInput > INPUT_TIMEOUT_MS) {
    session.setTeleop(driven, 0, 0, 0, 0, 0, 0);
    driven = -1;
  }
  advance(steps);
  simulated += steps;
  if (now - since > 500) { rate = simulated / (now - since); simulated = 0; since = now; }
  frame(rate);
}

const actions = {
  reset: (m) => reset(m.settings),
  run: (m) => { running = m.running; },
  speed: (m) => { speed = m.speed; },
  wave: (m) => session.setWaveAmplitude(m.amplitude),
  // target: 0 the object reference, 1 the base; axes in the world.
  teleop: (m) => {
    if (push && m.target === 1) push = null;
    if (driven >= 0 && driven !== m.target) session.setTeleop(driven, 0, 0, 0, 0, 0, 0);
    session.setTeleopSpeed(m.speed);
    session.setTeleop(m.target, ...m.axes);
    driven = m.axes.some((v) => v !== 0) ? m.target : -1;
    lastInput = performance.now();
  },
  push: (m) => { if (!push) push = { axis: m.axis, sign: m.sign, start: null }; },
  // Forward by hand: one step of 10 ms, or a recorder's step (answered with captureDone).
  step: (m) => {
    if (!ended) { advance(m.steps); frame(0); }
    if (m.id) postMessage({ type: 'captureDone', id: m.id });
  },
  home: (m) => session.homeTeleop(m.target),
  brake: (m) => session.brakeTeleop(m.target),
  pull: (m) => session.setPull(m.body, ...m.target),
  movePull: (m) => session.movePull(...m.target),
  clearPull: () => session.clearPull(),
};
const loaded = load().then(tick);
loaded.catch((error) => postMessage({ type: 'fatal', message: error.message }));
onmessage = async ({ data }) => {
  try {
    await loaded;
    actions[data.type](data);
  } catch (error) { postMessage({ type: 'fatal', message: error.message }); }
};
