// The 3D view: the studio, materials and overlays of the single-arm page (sim-web,
// simulation/web/three_app/main.js) with two FR3 arms and the block they carry. Z-up, as MuJoCo.
// It draws body poses (world position xyz, quaternion wxyz); where they come from is not its concern.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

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
    hero: { pos: [2.75, -1.95, 2.05], target: [0.22, 0, 1.12], fov: 31 },
    ee: { pos: [1.42, -0.86, 1.62], target: [0.5, 0, 1.12], fov: 30 },
    top: { pos: [0.32, 0, 4.1], target: [0.33, 0, 1.0], fov: 32 },
    operator: { pos: [-1.95, 0, 2.35], target: [0.42, 0, 1.1], fov: 34 },
  },
  kuka: {
    key: { pos: [2.4, -2.6, 7.2], target: [-0.6, 0.6, 1.3], far: 14 },
    hero: { pos: [2.78, -1.42, 2.98], target: [-0.6, 0.94, 1.93], fov: 30 },
    ee: { pos: [0.95, 0.3, 2.95], target: [-0.1, 1.23, 2.3], fov: 34 },
    top: { pos: [-0.5, 0.6, 7.0], target: [-0.49, 0.6, 2.0], fov: 33 },
    operator: { pos: [-2.5, 1.23, 3.6], target: [-0.1, 1.23, 2.2], fov: 38 },
  },
};
export const CAMERAS = ['hero', 'ee', 'top', 'operator', 'path'];
// Colours of the primitives by geom name: [colour, roughness, metalness].
const TEAL = [0.075, 0.38, 0.42];   // the printed parts of the single-arm page
const PRIMITIVES = [
  [/payload_block/, TEAL, 0.46, 0.06],
  [/torso/, [0.31, 0.36, 0.39], 0.43, 0.45],
  [/pedestal/, [0.61, 0.64, 0.65], 0.3, 0.68],
  [/pad/, [0.11, 0.12, 0.13], 0.62, 0.05],
  [/.*/, [0.57, 0.66, 0.68], 0.26, 0.78],
];
const TRAIL = 240, BASE_TRAIL = 300, BASE_TRAIL_RGB = [0.69, 0.32, 0.87];
const DESIGN_ASPECT = 1.3;

export class Viewer {
  // light: keep the light studio whatever the system theme (recordings).
  constructor(canvas, { light = false } = {}) {
    this.canvas = canvas;
    this.dark = matchMedia('(prefers-color-scheme: dark)');
    this.alwaysLight = light;
    const renderer = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    const small = matchMedia('(max-width: 960px), (pointer: coarse)').matches;
    renderer.setPixelRatio(Math.min(devicePixelRatio, small ? 1.5 : 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.VSMShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.85;
    const scene = this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.05, 100);
    this.camera.up.set(0, 0, 1);
    const controls = this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, maxPolarAngle: Math.PI * 0.495, minDistance: 0.25, maxDistance: 16 });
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
    this.show = { path: true, base: true, frames: true, force: true };
    this.tracking = false;
    this.#overlays();
    this.raycaster = new THREE.Raycaster();
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.setCamera('hero', false);
  }

  get studio() { return STUDIO[this.dark.matches && !this.alwaysLight ? 'dark' : 'light']; }
  #studio() {
    const { scene } = this;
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
      const s = this.studio;
      fog.copy(srgb(...s.horizon));
      scene.fog.color.copy(fog);
      uniforms.top.value.copy(srgb(...s.top));
      floor.color.copy(srgb(...s.floor));
    };
    theme();
    this.dark.addEventListener('change', theme);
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
  // A list with the KUKA needs kuka() first. Returns whether the arms now stand on something else, so
  // that the cameras are different ones.
  build(bodies, geoms) {
    const setup = bodies.includes('kuka_link1') ? 'kuka' : 'base';
    const moved = setup !== this.setup;
    this.setup = setup;
    if (moved) this.#light();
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
      if (g.name === 'payload_block_stripe') continue;   // the sensors are there instead
      let geometry;
      if (g.type === GEOM.box) geometry = new RoundedBoxGeometry(...g.size.map((v) => 2 * v), 4, Math.min(0.009, 0.45 * Math.min(...g.size)));
      else if (g.type === GEOM.sphere) geometry = new THREE.SphereGeometry(g.size[0], 28, 20);
      else if (g.type === GEOM.cylinder) geometry = new THREE.CylinderGeometry(g.size[0], g.size[0], 2 * g.size[1], 48).rotateX(Math.PI / 2);
      else if (g.type === GEOM.capsule) geometry = new THREE.CapsuleGeometry(g.size[0], 2 * g.size[1], 12, 24).rotateX(Math.PI / 2);
      else continue;
      const [, color, roughness, metalness] = PRIMITIVES.find(([pattern]) => pattern.test(g.name));
      this.#mesh(this.bodies[g.body], g.body, geometry,
        new THREE.MeshStandardMaterial({ color: srgb(...color), roughness, metalness }), g.pos, g.quat);
      if (g.name === 'payload_block_geom') {
        this.ghost.geometry.dispose();
        this.ghost.geometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(...g.size.map((v) => 2 * v)));
        this.#sensors(this.bodies[g.body], g.body, g.size);
      }
    }
    this.payload = bodies.indexOf('payload_block');
    this.base = bodies.indexOf('torso_visual_mocap');
    this.pads = ['L_wrist_pad', 'R_wrist_pad'].map((name) => bodies.indexOf(name));
    this.clearTrail();
    return moved;
  }
  #items(group, id, items = []) {
    for (const item of items) {
      const geometry = item.type === 'box' ? new THREE.BoxGeometry(...item.size.map((v) => 2 * v)) : this.geometries.get(item.mesh);
      if (geometry) this.#mesh(group, id, geometry, this.#paint(item), item.pos, item.quat);
    }
  }
  // The controller's sensors on the block, for the eye only: motion-capture markers and an IMU.
  #sensors(group, id, [x, y, z]) {
    const paint = (color, roughness, metalness) => new THREE.MeshStandardMaterial({ color: srgb(...color), roughness, metalness });
    const add = (geometry, material, pos) => this.#mesh(group, id, geometry, material, pos, [1, 0, 0, 0]);
    for (const [u, v] of [[-0.78, -0.8], [0.78, -0.52], [0.78, 0.8], [-0.5, 0.8]]) {
      add(new THREE.CylinderGeometry(0.0022, 0.003, 0.014, 12).rotateX(Math.PI / 2), paint([0.12, 0.12, 0.13], 0.5, 0.3), [u * x, v * y, z + 0.007]);
      add(new THREE.SphereGeometry(0.0078, 24, 16), paint([0.94, 0.94, 0.91], 0.34, 0.04), [u * x, v * y, z + 0.0205]);
    }
    add(new RoundedBoxGeometry(0.046, 0.042, 0.005, 3, 0.002), paint([0.1, 0.1, 0.1], 0.4, 0.2), [0, 0, z + 0.0025]);
    add(new RoundedBoxGeometry(0.036, 0.032, 0.013, 4, 0.003), paint([0.91, 0.443, 0.031], 0.38, 0.18), [0, 0, z + 0.0115]);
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
    const name = item.material ?? '', [r, g, b] = item.rgba, orange = name === 'foundry_orange', white = name === 'white';
    const alloy = /^(foundry_silver|foundry_iron|workcell_alloy)$/.test(name) || (name.startsWith('mobile_') && item.metallic >= 0.4);
    const options = {
      color: srgb(r, g, b), roughness: item.roughness ?? (white ? 0.3 : r < 0.3 ? 0.42 : 0.4), metalness: item.metallic ?? (white ? 0.09 : r < 0.3 ? 0.38 : 0.32),
      envMapIntensity: alloy ? 1.18 : name.startsWith('mobile_cabinet') ? 0.9 : 1,
    };
    return orange || white ? new THREE.MeshPhysicalMaterial({ ...options, clearcoat: white ? 0.3 : 0.2, clearcoatRoughness: white ? 0.24 : 0.3 })
      : new THREE.MeshStandardMaterial(options);
  }

  #overlays() {
    const free = { depthTest: false, transparent: true };
    const track = (points, material) => {
      const line = new THREE.Line(new THREE.BufferGeometry(), material);
      line.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * points), 3));
      line.frustumCulled = false;
      return line;
    };
    const arrow = (color) => new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 0.12, color, 0.028, 0.014);
    // Commanded pose of the block (green: fixed in the world or moving along the path), path and trails.
    this.ghost = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x34c759, transparent: true, opacity: 0.95 }));
    this.path = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: 0x0a84ff, transparent: true, opacity: 0.8 }));
    this.trail = track(TRAIL, new THREE.LineBasicMaterial({ color: 0xff6b1a }));
    this.baseTrail = track(BASE_TRAIL, new THREE.LineBasicMaterial({ vertexColors: true, opacity: 0.9, ...free }));
    this.baseTrail.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(3 * BASE_TRAIL), 3));
    this.baseTrail.renderOrder = 10;
    this.ghost.frustumCulled = this.path.frustumCulled = false;
    // The block's pose (crisp) and the commanded one (translucent); the axes stick out of the block.
    this.frames = [triad(0.17, 0.0016, 0.98), triad(0.195, 0.0012, 0.48)];
    this.forces = [arrow(0x38bdf8), arrow(0x38bdf8)];
    // Pushing with the mouse: a dashed line from the point taken hold of to the pointer, and the force.
    this.push = {
      group: new THREE.Group(), arrow: arrow(0x0071e3),
      line: track(2, new THREE.LineDashedMaterial({ color: 0x0071e3, dashSize: 0.012, gapSize: 0.008, ...free })),
      handle: new THREE.Mesh(new THREE.SphereGeometry(0.009, 16, 12), new THREE.MeshBasicMaterial({ color: 0x0071e3, ...free })),
      grab: new THREE.Mesh(new THREE.SphereGeometry(0.0065, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff, ...free })),
    };
    const { group, arrow: push, line, handle, grab } = this.push;
    for (const part of [push.line, push.cone]) Object.assign(part.material, free);
    for (const part of [line, push.line, push.cone, handle, grab]) part.renderOrder = 20;
    group.add(line, push, handle, grab);
    group.visible = false;
    this.overlay.add(this.ghost, this.path, this.trail, this.baseTrail, ...this.frames, ...this.forces, group);
    this.clearTrail();
  }
  clearTrail() {
    this.points = this.basePoints = 0;
    this.trail.geometry.setDrawRange(0, 0);
    this.baseTrail.geometry.setDrawRange(0, 0);
  }
  // Float32Array of points; empty for a block that is held still.
  setPath(points) {
    this.path.geometry.dispose();
    this.path.geometry = new THREE.BufferGeometry();
    const p = [];
    for (let i = 0; i < points.length; i += 3) {
      const v = new THREE.Vector3(points[i], points[i + 1], points[i + 2]);
      if (!p.length || v.distanceToSquared(p.at(-1)) > 1e-8) p.push(v);
    }
    this.tracking = p.length > 8;
    this.pathCamera = null;
    if (!this.tracking) return;
    const closed = p[0].distanceTo(p.at(-1)) < 0.02;
    this.path.geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(p, closed, 'centripetal'), Math.min(1500, 4 * p.length), 0.0015, 6, closed);
    this.pathCamera = this.#facePath(p);
  }
  // Straight at the plane of a planar path, far enough to see the block and both hands too.
  #facePath(points) {
    const box = new THREE.Box3().setFromPoints(points), size = box.getSize(new THREE.Vector3()).toArray(), target = box.getCenter(new THREE.Vector3());
    const normal = size.indexOf(Math.min(...size)), fov = 24, aspect = Math.min(1, Math.max(0.3, this.camera.aspect / DESIGN_ASPECT));
    const distance = (Math.max(...size) + 0.72) / 2 / Math.tan(THREE.MathUtils.degToRad(fov / 2)) / aspect;
    const pos = target.clone();
    if (normal === 2) pos.add(new THREE.Vector3(0.12 * distance, 0, distance));
    else pos.setComponent(normal, pos.getComponent(normal) + distance).add(new THREE.Vector3(0, 0, 0.12 * distance));
    return { pos: pos.toArray(), target: target.toArray(), fov };
  }

  // reference: {position, quaternion (wxyz)} of the commanded pose; wrenches: what each hand does to the
  // block, in its pad's axes (live runs only).
  setPoses(positions, quaternions, reference, wrenches = null) {
    this.bodies.forEach((group, b) => {
      group.position.fromArray(positions, 3 * b);
      group.quaternion.set(quaternions[4 * b + 1], quaternions[4 * b + 2], quaternions[4 * b + 3], quaternions[4 * b]);
    });
    const object = this.bodies[this.payload], { show } = this;
    for (const target of [this.ghost, this.frames[1]]) {
      target.position.fromArray(reference.position);
      const q = reference.quaternion;
      target.quaternion.set(q[1], q[2], q[3], q[0]);
    }
    this.frames[0].position.copy(object.position);
    this.frames[0].quaternion.copy(object.quaternion);
    this.ghost.visible = show.path;
    this.path.visible = this.trail.visible = show.path && this.tracking;
    this.frames.forEach((f) => { f.visible = show.frames; });
    this.points = append(this.trail, this.points, TRAIL, object.position);
    this.baseTrail.visible = show.base && this.base >= 0;
    if (this.base >= 0) {
      this.basePoints = append(this.baseTrail, this.basePoints, BASE_TRAIL, this.bodies[this.base].position);
      const color = this.baseTrail.geometry.attributes.color, ground = this.studio.horizon;
      for (let i = 0; i < this.basePoints; i++) {   // from the backdrop's colour (oldest) to purple
        const a = (i / Math.max(1, this.basePoints - 1)) ** 2;
        color.setXYZ(i, ...BASE_TRAIL_RGB.map((c, k) => ground[k] + a * (c - ground[k])));
      }
      color.needsUpdate = true;
    }
    this.forces.forEach((arrow, side) => {
      const pad = this.bodies[this.pads[side]];
      arrow.visible = !!(show.force && wrenches && pad);
      if (!arrow.visible) return;
      const force = new THREE.Vector3(...wrenches[side].slice(0, 3)).applyQuaternion(pad.quaternion), size = force.length();
      arrow.visible = size > 0.5;
      if (!arrow.visible) return;
      arrow.position.copy(pad.position);
      arrow.setDirection(force.divideScalar(size));
      const length = Math.min(0.32, 0.07 + 0.007 * size);
      arrow.setLength(length, 0.028, 0.014);
      arrow.setColor(size > 60 ? 0xef4444 : size > 35 ? 0xf59e0b : 0x38bdf8);
    });
  }
  // The push in progress: start (from pick), where the pointer pulls to, and the force on the block (N).
  setPush(start, target = null, force = null) {
    const { group, arrow, line, handle, grab } = this.push;
    group.visible = !!start;
    if (!start) return 0;
    grab.position.fromArray(start.local).applyQuaternion(this.bodies[start.body].quaternion).add(this.bodies[start.body].position);
    handle.position.fromArray(target);
    const ends = line.geometry.attributes.position;
    ends.setXYZ(0, ...grab.position);
    ends.setXYZ(1, ...target);
    ends.needsUpdate = true;
    line.computeLineDistances();
    const direction = new THREE.Vector3(...force), size = direction.length();
    arrow.visible = size > 0.05;
    if (arrow.visible) {
      arrow.position.copy(grab.position);
      arrow.setDirection(direction.divideScalar(size));
      const length = Math.min(0.3, 0.04 + 0.012 * size);
      arrow.setLength(length, Math.min(0.03, 0.3 * length), Math.min(0.016, 0.16 * length));
    }
    return size;
  }
  // Where a world point is on the canvas, in CSS pixels.
  onScreen(point) {
    const p = new THREE.Vector3(...point).project(this.camera);
    return [(0.5 * p.x + 0.5) * this.canvas.clientWidth, (0.5 - 0.5 * p.y) * this.canvas.clientHeight];
  }

  #ray(event) {
    const r = this.canvas.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, 1 - ((event.clientY - r.top) / r.height) * 2), this.camera);
    return this.raycaster.ray;
  }
  // Take hold of the body under the pointer: {body, local (the point, in its axes), target} or null.
  pick(event) {
    this.#ray(event);
    const hit = this.raycaster.intersectObject(this.robot, true)[0];
    if (!hit) return null;
    this.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()), hit.point);
    const { body } = hit.object.userData;
    return { body, local: body >= 0 ? this.bodies[body].worldToLocal(hit.point.clone()).toArray() : null, target: hit.point.toArray() };
  }
  drag(event) { return this.#ray(event).intersectPlane(this.plane, new THREE.Vector3())?.toArray() ?? null; }

  // Horizontal directions of "right" and "forward" on the screen, in the world.
  screenAxes() {
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).setZ(0);
    if (forward.lengthSq() < 1e-4) forward.set(0, 1, 0).applyQuaternion(this.camera.quaternion).setZ(0);
    forward.normalize();
    return { right: [forward.y, -forward.x], forward: [forward.x, forward.y] };
  }

  // A preset's name, or {pos, target, fov}.
  setCamera(camera, smooth = true) {
    const name = typeof camera === 'string' ? camera : null;
    const c = name === 'path' ? this.pathCamera : name ? this.#fit(SETUPS[this.setup][name]) : camera;
    if (!c) return;
    this.preset = name;
    this.onCamera?.(name);
    const pos = new THREE.Vector3(...c.pos), target = new THREE.Vector3(...c.target);
    if (smooth) {
      this.move = { start: performance.now(), pos: [this.camera.position.clone(), pos], target: [this.controls.target.clone(), target], fov: [this.camera.fov, c.fov] };
      return;
    }
    this.move = null;
    this.camera.position.copy(pos);
    this.controls.target.copy(target);
    this.camera.fov = c.fov;
    this.camera.updateProjectionMatrix();
    this.controls.enableDamping = false;   // drop what is left of a drag
    this.controls.update();
    this.controls.enableDamping = true;
  }
  // The presets are framed for a wide view. On a narrower one step back and aim at the block.
  #fit(c) {
    const { aspect } = this.camera;
    if (aspect >= 0.92 * DESIGN_ASPECT) return c;
    const focus = SETUPS[this.setup].ee.target, k = Math.min(1, (DESIGN_ASPECT - aspect) / 0.8);
    const target = c.target.map((v, i) => v + 0.6 * k * (focus[i] - v));
    return { ...c, target, pos: c.pos.map((v, i) => target[i] + (v - c.target[i]) * (1 + 0.45 * k)) };
  }
  get view() { return [...this.camera.position.toArray(), ...this.controls.target.toArray(), this.camera.fov]; }
  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  render() {
    if (this.move) {
      const { start, pos, target, fov } = this.move, t = Math.min(1, (performance.now() - start) / 450), s = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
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

// Add a point to a trail of at most `size`; returns the new count.
function append(line, count, size, point) {
  const { array } = line.geometry.attributes.position;
  if (count === size) array.copyWithin(0, 3);
  else count++;
  point.toArray(array, 3 * (count - 1));
  line.geometry.attributes.position.needsUpdate = true;
  line.geometry.setDrawRange(0, count);
  return count;
}
function triad(length, radius, opacity) {
  const group = new THREE.Group();
  for (const [color, rotation] of [[0xef4444, [0, 0, -Math.PI / 2]], [0x22c55e, [0, 0, 0]], [0x3b82f6, [Math.PI / 2, 0, 0]]]) {
    const material = new THREE.MeshBasicMaterial({ color, transparent: opacity < 0.99, opacity });
    const axis = new THREE.Group(), shaft = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 0.86 * length, 10), material);
    const tip = new THREE.Mesh(new THREE.ConeGeometry(2.6 * radius, 0.14 * length, 12), material);
    shaft.position.y = 0.43 * length;
    tip.position.y = 0.93 * length;
    axis.add(shaft, tip);
    axis.rotation.set(...rotation);
    group.add(axis);
  }
  return group;
}
