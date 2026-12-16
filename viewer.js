// The 3D view: studio, the two FR3 arms, the payload and the overlays. Z-up, as MuJoCo.
// It draws body poses (world position xyz, quaternion wxyz); where they come from is not its concern.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

const srgb = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
const GEOM = { sphere: 2, capsule: 3, cylinder: 5, box: 6 };
const STUDIO = {
  light: { horizon: [0.945, 0.945, 0.955], top: [0.985, 0.985, 0.99], floor: [0.86, 0.86, 0.88] },
  dark: { horizon: [0.118, 0.118, 0.126], top: [0.05, 0.05, 0.055], floor: [0.15, 0.15, 0.158] },
};
// Cameras and the key light of the two set-ups: the arms on their own base, and carried by the KUKA.
const SETUPS = {
  base: {
    key: { pos: [2.6, -3.0, 5.4], target: [0.2, 0, 0.9], far: 12 },
    overview: { pos: [2.75, -1.95, 2.05], target: [0.22, 0, 1.12], fov: 31 },
    front: { pos: [3.25, 0, 1.75], target: [0.2, 0, 1.12], fov: 31 },
    operator: { pos: [-1.95, 0, 2.35], target: [0.42, 0, 1.1], fov: 34 },
    object: { pos: [1.42, -0.86, 1.62], target: [0.5, 0, 1.12], fov: 30 },
    top: { pos: [0.32, 0, 4.1], target: [0.33, 0, 1.0], fov: 32 },
  },
  kuka: {
    key: { pos: [2.4, -2.6, 7.2], target: [-0.6, 0.6, 1.3], far: 14 },
    overview: { pos: [4.15, -2.6, 2.75], target: [-0.72, 0.6, 1.28], fov: 34 },
    front: { pos: [4.6, 0.9, 2.5], target: [-0.5, 0.75, 1.6], fov: 33 },
    operator: { pos: [-2.5, 1.23, 3.6], target: [-0.1, 1.23, 2.2], fov: 38 },
    object: { pos: [0.95, 0.3, 2.95], target: [-0.1, 1.23, 2.3], fov: 34 },
    top: { pos: [-0.5, 0.6, 7.0], target: [-0.49, 0.6, 2.0], fov: 33 },
  },
};
export const CAMERAS = ['overview', 'front', 'operator', 'object', 'top'];
// Colours of the primitives by geom name: [colour, roughness, metalness].
const PRIMITIVES = [
  [/stripe/, [0.98, 0.97, 0.94], 0.5, 0.02],
  [/payload_block/, [0.93, 0.53, 0.17], 0.46, 0.04],
  [/torso_b/, [0.29, 0.32, 0.36], 0.42, 0.5],
  [/pedestal/, [0.62, 0.65, 0.69], 0.32, 0.72],
  [/pad/, [0.13, 0.14, 0.16], 0.7, 0.05],
  [/.*/, [0.4, 0.43, 0.48], 0.36, 0.6],
];
const TRAIL = 400;

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    const renderer = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    const small = matchMedia('(max-width: 960px), (pointer: coarse)').matches;
    renderer.setPixelRatio(Math.min(devicePixelRatio, small ? 1.5 : 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.VSMShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.85;
    const scene = this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(31, 1, 0.05, 100);
    this.camera.up.set(0, 0, 1);
    const controls = this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, maxPolarAngle: Math.PI * 0.495, minDistance: 0.3, maxDistance: 12 });
    this.move = null;   // running camera transition
    controls.addEventListener('start', () => { this.move = null; this.onCamera?.(null); });
    this.#studio();
    this.robot = new THREE.Group();
    this.overlay = new THREE.Group();
    scene.add(this.robot, this.overlay);
    this.geometries = new Map();
    this.manifest = {};
    this.bodies = [];
    this.setup = 'base';
    this.#light();
    this.show = { path: true, ghost: true, trail: false, frames: false };
    this.#overlays();
    this.raycaster = new THREE.Raycaster();
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.setCamera('overview', false);
  }

  #studio() {
    const { scene } = this, dark = matchMedia('(prefers-color-scheme: dark)');
    const fog = srgb(...STUDIO.light.horizon), uniforms = { top: { value: new THREE.Color() }, horizon: { value: fog } };
    scene.background = fog;
    scene.fog = new THREE.Fog(fog, 9, 34);
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(52, 32, 20), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false, uniforms,
      vertexShader: 'varying vec3 d; void main() { vec4 w = modelMatrix * vec4(position, 1.0); d = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: 'uniform vec3 top; uniform vec3 horizon; varying vec3 d; void main() { gl_FragColor = vec4(mix(horizon, top, smoothstep(0.0, 0.42, normalize(d).z)), 1.0);\n#include <colorspace_fragment>\n}',
    })));
    const hemi = new THREE.HemisphereLight(new THREE.Color(0.88, 0.92, 0.98), new THREE.Color(0.62, 0.63, 0.66), 0.5);
    hemi.position.set(0, 0, 10);
    const key = this.key = new THREE.SpotLight(0xffffff, 1.42, 24, THREE.MathUtils.degToRad(40), 0.65, 0);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 2;
    Object.assign(key.shadow, { bias: -0.0003, normalBias: 0.006, radius: 3.2, blurSamples: 12 });
    const fill = new THREE.DirectionalLight(new THREE.Color(0.84, 0.9, 1), 0.76);
    fill.position.set(-2.4, 5.5, 4.5);
    this.headlight = new THREE.DirectionalLight(0xffffff, 0.28);
    const floor = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0.02, envMapIntensity: 0.55 });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(96, 96), floor);
    ground.receiveShadow = true;
    scene.add(hemi, key, key.target, fill, this.headlight, this.headlight.target, ground);
    const theme = () => {
      const s = STUDIO[dark.matches ? 'dark' : 'light'];
      fog.copy(srgb(...s.horizon));
      scene.fog.color.copy(fog);
      uniforms.top.value.copy(srgb(...s.top));
      floor.color.copy(srgb(...s.floor));
    };
    theme();
    dark.addEventListener('change', theme);
  }

  #light() {
    const { pos, target, far } = SETUPS[this.setup].key, { shadow } = this.key;
    this.key.position.set(...pos);
    this.key.target.position.set(...target);
    shadow.camera.far = far;
    shadow.camera.updateProjectionMatrix();
  }

  async #model(part, progress) {
    const gltf = new Promise((resolve, reject) => new GLTFLoader().setDRACOLoader(this.draco)
      .load(`./assets/${part}_visual.glb`, resolve, (e) => progress?.(part, e.loaded, e.total), reject));
    const [manifest, model] = await Promise.all([fetch(`./assets/${part}_visual.json`).then((r) => r.json()), gltf]);
    model.scene.traverse((o) => { if (o.isMesh) this.geometries.set(o.name, o.geometry); });
    this.manifest[part] = manifest;
  }
  // The KUKA is loaded the first time it is needed.
  kuka(progress) { return this.kukaModel ??= this.#model('kuka', progress).catch((error) => { this.kukaModel = null; throw error; }); }

  async load(progress) {
    this.draco = new DRACOLoader().setDecoderPath('./vendor/draco/');
    this.draco.setDecoderConfig({ type: 'wasm' });
    const hdr = new Promise((resolve) => new RGBELoader().setDataType(THREE.HalfFloatType)
      .load('./studio_ibl.hdr', resolve, (e) => progress('hdr', e.loaded, e.total), () => resolve(null)));
    const [light] = await Promise.all([hdr, this.#model('fr3', progress)]);
    if (light) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = pmrem.fromEquirectangular(light).texture;
      this.scene.environmentIntensity = 0.92;
      this.scene.environmentRotation = new THREE.Euler(-Math.PI / 2, 0, 0.45, 'XYZ');
      light.dispose();
      pmrem.dispose();
    }
  }

  // bodies: names; geoms: [{name, body, type, size, pos, quat}], as the simulation core lists them.
  // A list with the KUKA needs kuka() first.
  build(bodies, geoms) {
    const setup = bodies.includes('kuka_link1') ? 'kuka' : 'base';
    if (setup !== this.setup) {
      this.setup = setup;
      this.#light();
      this.setCamera(this.preset, false);
    }
    this.robot.traverse((o) => o.material?.dispose());
    this.robot.clear();
    this.bodies = bodies.map((name, id) => {
      const group = new THREE.Group();
      group.name = name;
      const part = /^kuka|^movement_base$/.test(name) ? 'kuka' : 'fr3';
      this.#items(group, id, this.manifest[part]?.[name.replace(/^[LR]_/, '')]);
      this.robot.add(group);
      return group;
    });
    if (setup === 'kuka') {   // its plinth stands still
      const plinth = new THREE.Group();
      this.#items(plinth, -1, this.manifest.kuka?.world);
      this.robot.add(plinth);
    }
    for (const g of geoms) {
      if (g.name.startsWith('flange_')) continue;   // the KUKA's CAD shows these
      let geometry;
      if (g.type === GEOM.box) geometry = new THREE.BoxGeometry(...g.size.map((v) => 2 * v));
      else if (g.type === GEOM.sphere) geometry = new THREE.SphereGeometry(g.size[0], 28, 20);
      else if (g.type === GEOM.cylinder) geometry = new THREE.CylinderGeometry(g.size[0], g.size[0], 2 * g.size[1], 48).rotateX(Math.PI / 2);
      else if (g.type === GEOM.capsule) geometry = new THREE.CapsuleGeometry(g.size[0], 2 * g.size[1], 12, 24).rotateX(Math.PI / 2);
      else continue;
      const [, color, roughness, metalness] = PRIMITIVES.find(([pattern]) => pattern.test(g.name));
      this.#mesh(this.bodies[g.body], g.body, geometry,
        new THREE.MeshStandardMaterial({ color: srgb(...color), roughness, metalness }), g.pos, g.quat);
      if (g.name === 'payload_block_geom') {
        this.ghost.geometry.dispose();
        this.ghost.geometry = new THREE.EdgesGeometry(geometry);
      }
    }
    this.payload = bodies.indexOf('payload_block');
    this.clearTrail();
  }
  #items(group, id, items = []) {
    for (const item of items) {
      const geometry = item.type === 'box' ? new THREE.BoxGeometry(...item.size.map((v) => 2 * v)) : this.geometries.get(item.mesh);
      if (geometry) this.#mesh(group, id, geometry, this.#paint(item), item.pos, item.quat);
    }
  }
  #mesh(group, id, geometry, material, pos, quat) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(...pos);
    mesh.quaternion.set(quat[1], quat[2], quat[3], quat[0]);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.body = id;
    group.add(mesh);
  }
  #paint(item) {
    const white = item.material === 'white' || item.material === 'foundry_orange';
    const options = { color: srgb(...item.rgba.slice(0, 3)), roughness: item.roughness ?? 0.4, metalness: item.metallic ?? 0.2 };
    return white ? new THREE.MeshPhysicalMaterial({ ...options, clearcoat: 0.3, clearcoatRoughness: 0.24 }) : new THREE.MeshStandardMaterial(options);
  }

  #overlays() {
    const accent = 0x257de0, line = (color, opacity, extra = {}) => new THREE.LineBasicMaterial({ color, transparent: true, opacity, ...extra });
    this.ghost = new THREE.LineSegments(new THREE.BufferGeometry(), line(accent, 0.9));
    this.path = new THREE.Line(new THREE.BufferGeometry(), line(accent, 0.45));
    this.trail = new THREE.Line(new THREE.BufferGeometry(), line(0xee8a2c, 0.95));
    this.trail.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * TRAIL), 3));
    this.trail.frustumCulled = this.ghost.frustumCulled = this.path.frustumCulled = false;
    this.frames = [triad(0.13, 0.0022), triad(0.17, 0.0014, 0.5)];
    this.pull = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 0.1, accent, 0.035, 0.02);
    for (const part of [this.pull.line, this.pull.cone]) { part.material.depthTest = false; part.renderOrder = 10; }
    this.pull.visible = false;
    this.overlay.add(this.ghost, this.path, this.trail, ...this.frames, this.pull);
    this.clearTrail();
  }
  clearTrail() { this.points = 0; this.trail.geometry.setDrawRange(0, 0); }
  setPath(points) {
    this.path.geometry.dispose();
    this.path.geometry = new THREE.BufferGeometry();
    this.path.geometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
    this.hasPath = points.length > 0;
  }

  // reference: {position, quaternion (wxyz)} of the commanded object pose.
  setPoses(positions, quaternions, reference) {
    this.bodies.forEach((group, b) => {
      group.position.fromArray(positions, 3 * b);
      group.quaternion.set(quaternions[4 * b + 1], quaternions[4 * b + 2], quaternions[4 * b + 3], quaternions[4 * b]);
    });
    const object = this.bodies[this.payload];
    for (const target of [this.ghost, this.frames[1]]) {
      target.position.fromArray(reference.position);
      const q = reference.quaternion;
      target.quaternion.set(q[1], q[2], q[3], q[0]);
    }
    this.frames[0].position.copy(object.position);
    this.frames[0].quaternion.copy(object.quaternion);
    this.ghost.visible = this.show.ghost;
    this.path.visible = this.show.path && !!this.hasPath;
    this.frames.forEach((f) => { f.visible = this.show.frames; });
    this.trail.visible = this.show.trail;
    const array = this.trail.geometry.attributes.position.array;
    if (this.points === TRAIL) array.copyWithin(0, 3);
    else this.points++;
    object.position.toArray(array, 3 * (this.points - 1));
    this.trail.geometry.attributes.position.needsUpdate = true;
    this.trail.geometry.setDrawRange(0, this.points);
  }
  setPull(point, force) {
    const f = point && new THREE.Vector3(...force), size = f ? f.length() : 0;
    this.pull.visible = size > 0.5;
    if (!this.pull.visible) return;
    this.pull.position.set(...point);
    this.pull.setDirection(f.divideScalar(size));
    this.pull.setLength(0.06 + 0.006 * size, 0.035, 0.02);
  }

  #ray(event) {
    const r = this.canvas.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, 1 - ((event.clientY - r.top) / r.height) * 2), this.camera);
    return this.raycaster.ray;
  }
  // Start dragging the body under the pointer: {body, local, target} or null.
  pick(event) {
    this.#ray(event);
    const hit = this.raycaster.intersectObject(this.robot, true)[0];
    if (!hit) return null;
    this.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()), hit.point);
    return { body: hit.object.userData.body, target: hit.point.toArray() };
  }
  drag(event) { return this.#ray(event).intersectPlane(this.plane, new THREE.Vector3())?.toArray() ?? null; }

  // Horizontal directions of "right" and "forward" on the screen, in the world.
  screenAxes() {
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).setZ(0);
    if (forward.lengthSq() < 1e-4) forward.set(0, 1, 0).applyQuaternion(this.camera.quaternion).setZ(0);
    forward.normalize();
    return { right: [forward.y, -forward.x], forward: [forward.x, forward.y] };
  }

  setCamera(name, smooth = true) {
    const c = SETUPS[this.setup][name], aspect = this.camera.aspect;
    // The presets are framed for a wide view; step back on a narrow one.
    const back = aspect < 1.25 ? Math.min(2.2, 1.25 / Math.max(aspect, 0.4)) : 1;
    const target = new THREE.Vector3(...c.target), pos = new THREE.Vector3(...c.pos).sub(target).multiplyScalar(back).add(target);
    this.preset = name;
    this.onCamera?.(name);
    if (smooth) {
      this.move = { start: performance.now(), pos: [this.camera.position.clone(), pos], target: [this.controls.target.clone(), target], fov: [this.camera.fov, c.fov] };
      return;
    }
    this.move = null;
    this.camera.position.copy(pos);
    this.controls.target.copy(target);
    this.camera.fov = c.fov;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }
  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  render() {
    if (this.move) {
      const { start, pos, target, fov } = this.move, t = Math.min(1, (performance.now() - start) / 450), s = t * t * (3 - 2 * t);
      this.camera.position.lerpVectors(...pos, s);
      this.controls.target.lerpVectors(...target, s);
      this.camera.fov = fov[0] + (fov[1] - fov[0]) * s;
      this.camera.updateProjectionMatrix();
      if (t === 1) this.move = null;
    }
    this.controls.update();
    this.headlight.position.copy(this.camera.position);
    this.headlight.target.position.copy(this.controls.target);
    this.renderer.render(this.scene, this.camera);
  }
}

function triad(length, radius, opacity = 1) {
  const group = new THREE.Group();
  for (const [color, rotation] of [[0xef4444, [0, 0, -Math.PI / 2]], [0x22c55e, [0, 0, 0]], [0x3b82f6, [Math.PI / 2, 0, 0]]]) {
    const material = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest: false });
    const axis = new THREE.Group(), shaft = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 0.8 * length, 10), material);
    const tip = new THREE.Mesh(new THREE.ConeGeometry(2.6 * radius, 0.2 * length, 12), material);
    shaft.position.y = 0.4 * length;
    tip.position.y = 0.9 * length;
    axis.add(shaft, tip);
    axis.rotation.set(...rotation);
    group.add(axis);
  }
  group.traverse((o) => { o.renderOrder = 9; });
  return group;
}
