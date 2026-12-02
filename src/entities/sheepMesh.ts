import * as THREE from 'three';

export type SheepExpression = 'normal' | 'happy' | 'sleepy' | 'surprised';

export interface SheepAppearance {
  seed?: number;
  scale?: number;
  woolColor?: THREE.ColorRepresentation;
  faceColor?: THREE.ColorRepresentation;
  initialWoolGrowth?: number;
}

export interface SheepPoseInput {
  dt: number;
  elapsed: number;
  walkCycle: number;
  walkSpeed: number;
  headPitch: number;
  headYaw: number;
  headRoll: number;
  earBounce: number;
  tailWag: number;
  squashY: number;
  liftHeight: number;
  inAirKick: number;
  expression: SheepExpression;
  woolTremble?: number;
}

const clamp = THREE.MathUtils.clamp;
const tau = Math.PI * 2;

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// Sixteen overlapping rounded tufts sampled on one watertight silhouette.
// A smooth maximum leaves shallow warm folds where adjacent tufts meet.
function fleeceGeometry(random: () => number) {
  const tufts = Array.from({ length: 16 }, (_, i) => {
    const z = 1 - (2 * i + 1) / 16;
    const r = Math.sqrt(1 - z * z);
    const angle = i * 2.399963 + (random() - 0.5) * 0.19;
    return { x: r * Math.cos(angle), y: r * Math.sin(angle), z,
      width: 6.2 + random() * 1.3, height: 0.29 + random() * 0.085 };
  });
  function puff(x: number, y: number, z: number) {
    let h = 0;
    for (const t of tufts) {
      const cap = t.height * Math.exp(-t.width * (1 - x * t.x - y * t.y - z * t.z));
      const blend = Math.max(0.028 - Math.abs(h - cap), 0);
      h = Math.max(h, cap) + blend * blend / 0.112;
    }
    return h;
  }
  function field(x: number, y: number, z: number) {
    const r = Math.hypot(x, y, z);
    return r - 1 - puff(x / r, y / r, z / r);
  }
  const geometry = new THREE.IcosahedronGeometry(1, 8);
  const positions = geometry.attributes.position;
  const normals = geometry.attributes.normal;
  const colors = new Float32Array(positions.count * 3);
  const normal = new THREE.Vector3();
  const e = 0.002;
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
    const h = puff(x, y, z);
    // Shear the ellipsoid slightly upwards towards the chest.
    const a = x * (1 + h), b = y * (1 + h), c = z * (1 + h);
    positions.setXYZ(i, a * 0.196, b * 0.180 + c * 0.014, c * 0.249);
    const ny = (field(a, b + e, c) - field(a, b - e, c)) / 0.180;
    normal.set((field(a + e, b, c) - field(a - e, b, c)) / 0.196, ny,
      (field(a, b, c + e) - field(a, b, c - e) - ny * 0.014) / 0.249).normalize();
    normals.setXYZ(i, normal.x, normal.y, normal.z);
    const fold = 1 - THREE.MathUtils.smoothstep(h, 0.095, 0.25);
    colors.set([1 - 0.026 * fold, 1 - 0.085 * fold, 1 - 0.135 * fold], i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function felt(color: THREE.ColorRepresentation, wool: boolean, sheen: { value: number }) {
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.94, metalness: 0 });
  material.onBeforeCompile = shader => {
    shader.uniforms.feltSheen = sheen;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `
      #include <common>
      varying vec3 feltPosition;`).replace('#include <begin_vertex>', `
      #include <begin_vertex>
      feltPosition = position * vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `
      #include <common>
      varying vec3 feltPosition;
      uniform float feltSheen;
      float feltHash(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }
      float feltNoise(vec3 p) {
        vec3 i = floor(p), f = fract(p);
        f = f*f*(3.0-2.0*f);
        vec3 d = vec3(1.,0.,0.);
        return mix(mix(mix(feltHash(i),feltHash(i+d.xyy),f.x),
                       mix(feltHash(i+d.yxy),feltHash(i+d.xxy),f.x),f.y),
                   mix(mix(feltHash(i+d.yyx),feltHash(i+d.xyx),f.x),
                       mix(feltHash(i+d.yxx),feltHash(i+1.),f.x),f.y),f.z);
      }
      float feltGrain(vec3 p) {
        float footprint = length(fwidth(p));
        return (feltNoise(p)-0.5)*(1.0-smoothstep(0.4,1.7,footprint));
      }`).replace('#include <color_fragment>', `
      #include <color_fragment>
      vec3 pFelt = feltPosition;
      float nap = feltGrain(pFelt * 45.0);
      float fibre = feltGrain(vec3(pFelt.x+pFelt.y*0.6,pFelt.z,pFelt.y-pFelt.x*0.6)*vec3(270.,180.,64.));
      diffuseColor.rgb *= 1.0 + (nap*0.078 + fibre*0.18)*${wool ? '1.0' : '0.36'};
      diffuseColor.rgb *= 1.0 - max(-nap,0.0)*vec3(0.01,0.044,0.085);`)
      .replace('#include <opaque_fragment>', `
      float velvet = pow(1.0-max(dot(normal,normalize(vViewPosition)),0.0),2.4);
      outgoingLight += feltSheen * velvet * vec3(1.0,0.88,0.73);
      #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => wool ? 'sheep-fleece' : 'sheep-suede';
  return material;
}

// Reshape a smooth sphere along its long axis, preserving smooth pole and seam normals.
function taperedSphere(width: number, height: number, taper: number) {
  const geometry = new THREE.SphereGeometry(1, width, height);
  const { position, normal } = geometry.attributes;
  const n = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
    const k = 1 + taper * y;
    position.setXYZ(i, x * k, y, z * k);
    n.set(x, y * k - taper * (x * x + z * z), z).normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
  }
  return geometry;
}

function group(parent: THREE.Object3D, name: string, x = 0, y = 0, z = 0) {
  const pivot = new THREE.Group();
  pivot.name = name;
  pivot.position.set(x, y, z);
  parent.add(pivot);
  return pivot;
}

export class SheepMesh {
  readonly root = new THREE.Group();
  readonly bodyGroup = group(this.root, 'bodyGroup');
  readonly woolGroup = group(this.bodyGroup, 'woolGroup', 0, 0.335, -0.04);
  readonly headGroup = group(this.bodyGroup, 'headGroup', 0, 0.385, 0.134);
  readonly leftEarPivot = group(this.headGroup, 'leftEarPivot', 0.116, 0.169, 0.104);
  readonly rightEarPivot = group(this.headGroup, 'rightEarPivot', -0.116, 0.169, 0.104);
  readonly legPivots: THREE.Group[] = []; // FL, FR, BL, BR (sheep faces +Z)
  readonly tailPivot = group(this.bodyGroup, 'tailPivot', 0, 0.374, -0.293);
  readonly hitMeshes: THREE.Object3D[] = [];
  readonly groundShadow: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly eyes: { bead: THREE.Group; smile: THREE.Mesh; cheek: THREE.Mesh }[] = [];
  private readonly sheen = { value: 0.06 };
  private readonly random: () => number;
  private readonly phase: number;
  private blinkIn: number;
  private happy = 0;
  private sleepy = 0;
  private surprise = 0;
  private growth = 0;

  constructor(appearance: SheepAppearance = {}) {
    this.random = seededRandom(appearance.seed ?? Math.random() * 4294967296);
    this.phase = this.random() * tau;
    this.blinkIn = 2.4 + 2.8 * this.random();
    this.root.name = 'Sheep';
    this.root.scale.setScalar(appearance.scale ?? 0.94 + this.random() * 0.12);
    const wool = felt(appearance.woolColor ?? 0xfaf5ea, true, this.sheen);
    const fleece = felt(wool.color, true, this.sheen);
    fleece.vertexColors = true;
    const suede = felt(appearance.faceColor ?? 0x3b3330, false, { value: 0.021 });
    const hoof = felt(0x28211f, false, { value: 0.014 });
    const pink = felt(0xeaa7af, false, { value: 0.024 });
    const blush = new THREE.MeshStandardMaterial({ color: 0xde9d9d, roughness: 1, transparent: true, opacity: 0, depthWrite: false });
    const obsidian = new THREE.MeshStandardMaterial({ color: 0x211a1b, roughness: 0.31 });
    const glint = new THREE.MeshBasicMaterial({ color: 0xfffaf1 });
    const oval = new THREE.SphereGeometry(1, 10, 6);
    const small = new THREE.SphereGeometry(1, 8, 4);
    const bead = new THREE.SphereGeometry(1, 6, 3);
    const leaf = taperedSphere(10, 6, -0.36);
    const limb = taperedSphere(9, 5, 0.26);
    const part = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material,
      x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, hit = true) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.scale.set(sx, sy, sz);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      this.geometries.add(geometry);
      this.materials.add(material);
      if (hit) this.hitMeshes.push(mesh);
      return mesh;
    };
    part(this.woolGroup, fleeceGeometry(this.random), fleece, 0, 0, 0);
    part(this.tailPivot, oval, wool, 0, 0.018, -0.049, 0.064, 0.066, 0.066);
    part(this.headGroup, oval, suede, 0, 0.046, 0.032, 0.098, 0.13, 0.096);
    part(this.headGroup, taperedSphere(16, 10, 0.13), suede, 0, 0.121, 0.122, 0.149, 0.147, 0.133);
    for (const side of [-1, 1]) {
      part(this.headGroup, small, suede, side * 0.030, 0.080, 0.237, 0.049, 0.039, 0.038);
    }
    part(this.headGroup, small, pink, 0, 0.102, 0.267, 0.026, 0.016, 0.016);
    for (let i = 0; i < 4; i++) {
      const x = (i - 1.5) * 0.052;
      const curl = part(this.headGroup, oval, wool, x, 0.247 - Math.abs(x) * 0.30,
        0.148 + 0.018 * Math.cos(i * 1.6), 0.058, 0.047 + this.random() * 0.012, 0.065);
      curl.rotation.z = x * 4 - 0.22;
    }
    const arc = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(-0.027, -0.008, 0), new THREE.Vector3(0, 0.032, 0.009),
      new THREE.Vector3(0.027, -0.008, 0)), 8, 0.0048, 5, false);
    for (const side of [1, -1]) {
      const ear = side === 1 ? this.leftEarPivot : this.rightEarPivot;
      ear.rotation.z = side * 0.98;
      part(ear, leaf, suede, 0, -0.066, 0, 0.044, 0.089, 0.028);
      part(ear, leaf, pink, 0, -0.085, 0.019, 0.029, 0.052, 0.013);
      const socket = group(this.headGroup, 'eye', side * 0.080, 0.155, 0.232);
      socket.rotation.y = side * 0.53;
      socket.rotation.x = -0.20;
      const eye = group(socket, 'bead');
      part(eye, small, obsidian, 0, 0, 0, 0.025, 0.030, 0.017, false);
      part(eye, bead, glint, -0.008, 0.010, 0.014, 0.0072, 0.0072, 0.004, false);
      part(eye, bead, glint, 0.007, -0.005, 0.016, 0.0034, 0.0034, 0.002, false);
      const smile = part(socket, arc, obsidian, 0, 0, 0.009, 1, 1, 1, false);
      const cheek = part(socket, small, blush, side * 0.008, -0.037, -0.003, 0.026, 0.012, 0.007, false);
      smile.visible = cheek.visible = false;
      this.eyes.push({ bead: eye, smile, cheek });
    }
    for (const front of [true, false]) {
      for (const side of [1, -1]) {
        const leg = group(this.bodyGroup, (front ? 'F' : 'B') + (side > 0 ? 'L' : 'R'),
          side * 0.116, 0.216, front ? 0.110 : -0.178);
        this.legPivots.push(leg);
        part(leg, limb, suede, 0, -0.086, 0, 0.042, 0.106, 0.046);
        part(leg, small, hoof, 0, -0.181, 0.008, 0.044, 0.035, 0.049);
      }
    }
    const shadowMaterial = new THREE.ShaderMaterial({
      uniforms: { opacity: { value: 0.24 }, tint: { value: new THREE.Color(0x495044) } },
      vertexShader: `varying vec2 disc;
        void main(){disc=uv*2.0-1.0; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
      fragmentShader: `varying vec2 disc; uniform vec3 tint; uniform float opacity;
        void main(){
          float falloff=1.0-smoothstep(0.0,1.0,dot(disc,disc));
          gl_FragColor=vec4(tint,opacity*falloff*falloff);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false,
    });
    this.groundShadow = new THREE.Mesh(new THREE.PlaneGeometry(0.66, 0.92), shadowMaterial);
    this.groundShadow.name = 'groundShadow';
    this.groundShadow.rotation.x = -Math.PI / 2;
    this.groundShadow.position.y = 0.018;
    this.root.add(this.groundShadow);
    this.materials.add(shadowMaterial);
    this.geometries.add(this.groundShadow.geometry);
    this.setWoolGrowth(appearance.initialWoolGrowth ?? 0.55);
  }

  setWoolGrowth(growth: number) {
    this.growth = clamp(growth, 0, 1);
    this.woolGroup.scale.setScalar(0.78 + 0.44 * this.growth);
    this.sheen.value = 0.052 + 0.025 * this.growth;
  }

  getWoolGrowth() { return this.growth; }

  applyPose(pose: SheepPoseInput) {
    const t = pose.elapsed, cycle = pose.walkCycle, speed = clamp(pose.walkSpeed, 0, 1.4);
    const lift = Math.max(0, pose.liftHeight), kick = clamp(pose.inAirKick, 0, 1);
    const stretch = clamp(pose.squashY, 0.35, 2.5), width = 1 / Math.sqrt(stretch);
    this.bodyGroup.scale.set(width, stretch, width);
    this.bodyGroup.position.y = lift + Math.abs(Math.sin(cycle)) * 0.009 * speed;
    // The neck reaches out of the chest as the muzzle approaches the grass.
    const reach = THREE.MathUtils.smoothstep(pose.headPitch, 0.15, 1.55);
    this.headGroup.position.set(0, 0.385 - 0.091 * reach, 0.134 + 0.048 * reach);
    this.headGroup.rotation.set(pose.headPitch + Math.sin(2 * cycle) * speed * 0.035,
      pose.headYaw, pose.headRoll, 'YXZ');
    for (let i = 0; i < 4; i++) {
      const diagonal = i === 0 || i === 3 ? 1 : -1;
      this.legPivots[i].rotation.x = diagonal * Math.sin(cycle) * speed * 0.54
        + kick * (0.18 + 0.40 * Math.sin(t * 11 + i * 1.9 + this.phase))
        + (i < 2 ? 0.35 : -0.30) * Math.min(lift * 3, 1);
    }
    const flutter = 0.085 * speed * Math.sin(2 * cycle - 0.65)
      + (0.22 * pose.earBounce + 0.10 * kick) * Math.sin(t * 13 + this.phase);
    this.leftEarPivot.rotation.z = 0.98 + flutter - 0.13 * pose.headRoll;
    this.rightEarPivot.rotation.z = -0.98 - flutter - 0.13 * pose.headRoll;
    this.tailPivot.rotation.y = Math.sin(t * 9 + this.phase) * (0.16 * speed + 0.42 * pose.tailWag);
    const tremble = clamp(pose.woolTremble ?? 0, 0, 1);
    this.woolGroup.rotation.z = 0.023 * tremble * Math.sin(t * 39 + this.phase);
    this.woolGroup.position.y = 0.335 + 0.003 * tremble * Math.sin(t * 33 + this.phase);

    const fade = 1 / (1 + 1.7 * lift);
    this.groundShadow.material.uniforms.opacity.value = 0.24 * fade;
    this.groundShadow.scale.setScalar(0.73 + 0.27 * fade);
    this.groundShadow.position.set(0.055 * (1 - fade), 0.018, -0.027 * (1 - fade));

    const dt = Math.max(0, pose.dt), ease = 1 - Math.exp(-15 * dt);
    this.happy += (Number(pose.expression === 'happy') - this.happy) * ease;
    this.sleepy += (Number(pose.expression === 'sleepy') - this.sleepy) * ease;
    this.surprise += (Number(pose.expression === 'surprised') - this.surprise) * ease;
    this.blinkIn -= dt;
    if (this.blinkIn <= -0.16) this.blinkIn = 2.4 + this.random() * 2.8 - 0.16;
    const blink = this.blinkIn < 0 ? Math.sin(-this.blinkIn * Math.PI / 0.16) : 0;
    const closure = this.happy + 0.90 * this.sleepy;
    for (const eye of this.eyes) {
      eye.bead.visible = closure < 0.98;
      eye.bead.scale.set(1 + 0.13 * this.surprise,
        (1 - closure) * (1 - 0.97 * blink) * (1 + 0.23 * this.surprise), 1 - closure * 0.55);
      eye.smile.visible = closure > 0.015;
      eye.smile.scale.set(closure, this.happy + 0.30 * this.sleepy, closure);
      eye.cheek.visible = this.happy > 0.015;
      (eye.cheek.material as THREE.MeshStandardMaterial).opacity = 0.46 * this.happy;
    }
  }

  dispose() {
    this.root.removeFromParent();
    this.root.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.clear();
    this.materials.clear();
    this.hitMeshes.length = 0;
  }
}
