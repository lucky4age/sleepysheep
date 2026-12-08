import * as THREE from 'three';

export type BiomeType = 'meadow' | 'stream' | 'path' | 'wheat' | 'hedge' | 'outside';

/** Coordinates and margins are in diorama-local units, with north at negative Z. */
export interface DioramaField {
  readonly boundsRadius: number;
  readonly streamHalfWidth: number;
  readonly waterLevel: number;
  getIslandMask(x: number, z: number): number;
  isInsidePasture(x: number, z: number, margin?: number): boolean;
  getGroundHeight(x: number, z: number): number;
  getStreamCenterX(z: number): number;
  getStreamDistance(x: number, z: number): number;
  getPathDistance(x: number, z: number): number;
  getWheatMask(x: number, z: number): number;
  getHedgeMask(x: number, z: number): number;
  getBiomeAt(x: number, z: number): BiomeType;
}

const GRID_WIDTH = 22;
const GRID_DEPTH = 18;
const X_SEGMENTS = 180;
const Z_SEGMENTS = 150;
const ROW_SIZE = X_SEGMENTS + 1;
const FEATHER = 0.66;
const STREAM_HALF_WIDTH = 0.65;
const WATER_LEVEL = -0.02;
const PATH_CORE = 0.25;
const PATH_EDGE = 0.46;
const PATH_BOUNDARY = (PATH_CORE + PATH_EDGE) / 2;
const DEFAULT_PAPER = 0xf7f4ec;

const ISLAND = 0;
const STREAM = 1;
const WIDTH = 2;
const PATH = 3;
const WHEAT = 0;
const HEDGE = 1;

const { clamp, lerp, smoothstep } = THREE.MathUtils;

// x, z, the two radii, and rotation for each overlapping hill.
const ISLAND_LEAVES = [
  [-4.45, -2.75, 4.9, 3.85, -0.36],
  [-2.85, 2.05, 5.7, 4.65, 0.18],
  [4.9, 2.55, 4.34, 3.9, -0.32],
  [3.08, -3.5, 4.75, 3.5, 0.3],
].map(([x, z, rx, rz, angle]) => ({ x, z, rx, rz, cos: Math.cos(angle), sin: Math.sin(angle) }));

function islandDistance(x: number, z: number): number {
  let distance = -Infinity;
  const blend = 1.24;
  for (const leaf of ISLAND_LEAVES) {
    const dx = x - leaf.x;
    const dz = z - leaf.z;
    const u = (dx * leaf.cos + dz * leaf.sin) / leaf.rx;
    const v = (-dx * leaf.sin + dz * leaf.cos) / leaf.rz;
    const lobe = (1 - Math.hypot(u, v)) * Math.min(leaf.rx, leaf.rz);
    const overlap = Math.max(blend - Math.abs(distance - lobe), 0) / blend;
    distance = Math.max(distance, lobe) + overlap * overlap * blend * 0.25;
  }
  return distance + 0.32 * Math.sin(0.67 * x + 0.84 * z)
    + 0.19 * Math.cos(1.13 * x - 0.56 * z) + 0.1 * Math.sin(1.8 * x + 1.31 * z);
}

function streamCenter(z: number): number {
  return -1.7 + 1.12 * Math.sin(0.57 * z + 0.36) + 0.24 * Math.sin(1.08 * z - 0.6) + 0.11 * z;
}

function streamWidth(z: number): number {
  return STREAM_HALF_WIDTH + 0.045 * Math.sin(0.73 * z - 0.4) + 0.025 * Math.sin(1.43 * z + 0.9);
}

function pathOffset(x: number, z: number): number {
  const bend = Math.tanh((x + 3.7) * 0.37);
  const center = 1.35 - 1.9 * bend + 0.9 * Math.sin(0.46 * x + 0.65)
    + 0.16 * Math.sin(1.16 * x + 0.8) + 0.75 * smoothstep(x, 3, 7);
  const eastTurn = clamp((x - 3) / 4, 0, 1);
  const slope = -1.9 * 0.37 * (1 - bend * bend) + 0.9 * 0.46 * Math.cos(0.46 * x + 0.65)
    + 0.16 * 1.16 * Math.cos(1.16 * x + 0.8) + 0.75 * 1.5 * eastTurn * (1 - eastTurn);
  return (z - center) / Math.hypot(1, slope);
}

function wheatWeight(x: number, z: number): number {
  const dx = x - 4.25;
  const dz = z - 2.8;
  const u = (0.96 * dx + 0.28 * dz) / 2.18;
  const v = (-0.28 * dx + 0.96 * dz) / 1.85;
  const rim = Math.hypot(u, v) + 0.09 * Math.sin(2.1 * x + 0.9 * z)
    + 0.06 * Math.sin(2.4 * z - 1.4 * x);
  return 1 - smoothstep(rim, 0.67, 1.05);
}

function hedgeWeight(x: number, z: number, edge: number): number {
  const north = (1 - smoothstep(z, -4.65, -3.25)) * smoothstep(x, -0.55, 1.4);
  const east = smoothstep(x, 5.25, 7.05) * (1 - smoothstep(z, 0.85, 3.15));
  const pockets = 0.82 + 0.18 * Math.sin(0.92 * x + 1.38 * z);
  return Math.max(north, east) * pockets * smoothstep(edge, 0.14, 0.89)
    * (1 - smoothstep(edge, 1.32, 2.58));
}

function groundHeight(x: number, z: number, edge: number, channel: number, path: number): number {
  const cherryHill = Math.exp(-(((x + 4.8) / 3.4) ** 2 + ((z + 3.15) / 2.8) ** 2));
  const eastHill = Math.exp(-(((x - 4.2) / 3.45) ** 2 + ((z + 3.4) / 2.15) ** 2));
  const meadowHill = Math.exp(-(((x + 4.8) / 3.85) ** 2 + ((z - 3.35) / 2.8) ** 2));
  const grass = 0.19 + 0.36 * cherryHill + 0.33 * eastHill + 0.19 * meadowHill
    + 0.045 * Math.sin(x * 0.78 + z * 0.54) + 0.034 * Math.cos(z * 1.16 - x * 0.32);
  const ford = 1 - smoothstep(path, 0.17, 0.58);
  const bed = WATER_LEVEL - (0.16 - 0.085 * ford) * (1 - smoothstep(channel, 0.15, 1));
  const bank = smoothstep(channel, 1, 1.63);
  return lerp(bed, grass - 0.028 * ford, bank) * smoothstep(edge, -0.46, 0.92);
}

// The same small-integer lattice hash and brush curve are used in GLSL below.
function noiseHash(x: number, z: number): number {
  const n = ((x * 37 + z * 109) % 251 + 251) % 251;
  return ((n * n * 13 + n * 47) % 251) / 250;
}

function valueNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = smoothstep(x - ix, 0, 1);
  const fz = smoothstep(z - iz, 0, 1);
  return lerp(
    lerp(noiseHash(ix, iz), noiseHash(ix + 1, iz), fx),
    lerp(noiseHash(ix, iz + 1), noiseHash(ix + 1, iz + 1), fx),
    fz,
  );
}

function brushMask(edge: number, x: number, z: number): number {
  const base = smoothstep(edge, -FEATHER, FEATHER);
  if (base === 0 || base === 1) return base;
  const grain = 0.62 * valueNoise(x * 17 + 8, z * 29)
    + 0.38 * valueNoise(x * 4.3, z * 6.2 - 3) - 0.5;
  return clamp(base + grain * 1.65 * base * (1 - base), 0, 1);
}

class SampledDioramaField implements DioramaField {
  readonly streamHalfWidth = STREAM_HALF_WIDTH;
  readonly waterLevel = WATER_LEVEL;

  constructor(
    readonly boundsRadius: number,
    private readonly positions: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    private readonly shapes: THREE.BufferAttribute,
    private readonly biomes: THREE.BufferAttribute,
  ) {}

  getIslandMask(x: number, z: number): number {
    return brushMask(this.sample(this.shapes, ISLAND, x, z) ?? -Infinity, x, z);
  }

  isInsidePasture(x: number, z: number, margin = 0): boolean {
    return (this.sample(this.shapes, ISLAND, x, z) ?? -Infinity) >= margin;
  }

  getGroundHeight(x: number, z: number): number {
    return this.sample(this.positions, 1, x, z) ?? 0;
  }

  getStreamCenterX(z: number): number {
    return -(this.sample(this.shapes, STREAM, 0, z) ?? -streamCenter(z));
  }

  getStreamDistance(x: number, z: number): number {
    return Math.abs(this.sample(this.shapes, STREAM, x, z) ?? x - this.getStreamCenterX(z));
  }

  getPathDistance(x: number, z: number): number {
    return Math.abs(this.sample(this.shapes, PATH, x, z) ?? pathOffset(x, z));
  }

  getWheatMask(x: number, z: number): number {
    return this.sample(this.biomes, WHEAT, x, z) ?? 0;
  }

  getHedgeMask(x: number, z: number): number {
    return this.sample(this.biomes, HEDGE, x, z) ?? 0;
  }

  getBiomeAt(x: number, z: number): BiomeType {
    if (!this.isInsidePasture(x, z)) return 'outside';
    const localWidth = this.sample(this.shapes, WIDTH, x, z) ?? STREAM_HALF_WIDTH;
    if (this.getStreamDistance(x, z) < localWidth) return 'stream';
    if (this.getPathDistance(x, z) < PATH_BOUNDARY) return 'path';
    if (this.getWheatMask(x, z) >= 0.5) return 'wheat';
    if (this.getHedgeMask(x, z) >= 0.5) return 'hedge';
    return 'meadow';
  }

  private sample(
    attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    channel: number,
    x: number,
    z: number,
  ): number | undefined {
    const gridX = (x / GRID_WIDTH + 0.5) * X_SEGMENTS;
    const gridZ = (z / GRID_DEPTH + 0.5) * Z_SEGMENTS;
    if (!(gridX >= 0 && gridX <= X_SEGMENTS && gridZ >= 0 && gridZ <= Z_SEGMENTS)) return undefined;

    const col = Math.min(Math.floor(gridX), X_SEGMENTS - 1);
    const row = Math.min(Math.floor(gridZ), Z_SEGMENTS - 1);
    const u = gridX - col;
    const v = gridZ - row;
    const a = row * ROW_SIZE + col;
    const b = a + ROW_SIZE;
    const d = a + 1;
    const left = attribute.getComponent(b, channel);
    const right = attribute.getComponent(d, channel);
    // PlaneGeometry uses the b–d diagonal. Match its barycentric weights on each side.
    if (u + v <= 1) {
      return (1 - u - v) * attribute.getComponent(a, channel) + v * left + u * right;
    }
    return (1 - u) * left + (u + v - 1) * attribute.getComponent(b + 1, channel) + (1 - v) * right;
  }
}

function buildTerrain(): { geometry: THREE.PlaneGeometry; field: DioramaField } {
  const geometry = new THREE.PlaneGeometry(GRID_WIDTH, GRID_DEPTH, X_SEGMENTS, Z_SEGMENTS);
  geometry.rotateX(-Math.PI / 2);
  const positions = geometry.getAttribute('position');
  const shapes = new THREE.Float32BufferAttribute(positions.count * 4, 4);
  const biomes = new THREE.Float32BufferAttribute(positions.count * 2, 2);
  let radius = 0;

  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    const z = positions.getZ(i);
    const edge = islandDistance(x, z);
    const offset = x - streamCenter(z);
    const width = streamWidth(z);
    const channel = Math.abs(offset) / width;
    const path = pathOffset(x, z);
    const pathClearance = smoothstep(Math.abs(path), PATH_CORE, PATH_EDGE + 0.15);
    const dryGround = smoothstep(channel, 1.02, 1.62);
    const wheat = wheatWeight(x, z) * smoothstep(edge, 0.08, 0.85) * pathClearance * dryGround;
    const hedge = hedgeWeight(x, z, edge) * pathClearance * dryGround * (1 - wheat);

    positions.setY(i, groundHeight(x, z, edge, channel, Math.abs(path)));
    shapes.setXYZW(i, edge, offset, width, path);
    biomes.setXY(i, wheat, hedge);
    if (edge > -FEATHER) radius = Math.max(radius, Math.hypot(x, z));
  }

  geometry.setAttribute('dioramaShape', shapes);
  geometry.setAttribute('dioramaBiome', biomes);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  // Include the remainder of any border triangle with at least one painted vertex.
  radius += Math.hypot(GRID_WIDTH / X_SEGMENTS, GRID_DEPTH / Z_SEGMENTS);
  return { geometry, field: new SampledDioramaField(radius, positions, shapes, biomes) };
}

function buildWater(terrain: THREE.PlaneGeometry): THREE.BufferGeometry {
  const sourcePositions = terrain.getAttribute('position');
  const sourceShapes = terrain.getAttribute('dioramaShape');
  const sourceIndices = terrain.index!;
  const positions: number[] = [];
  const shapes: number[] = [];
  const indices: number[] = [];
  const vertices = new Map<number, number>();

  // Reuse the terrain's triangles in XZ so interpolated banks and island ends agree at every pixel.
  for (let i = 0; i < sourceIndices.count; i += 3) {
    const a = sourceIndices.getX(i);
    const b = sourceIndices.getX(i + 1);
    const c = sourceIndices.getX(i + 2);
    const triangle = [a, b, c];
    if (triangle.every((v) => sourceShapes.getX(v) <= -FEATHER)
      || triangle.every((v) => sourceShapes.getY(v) >= sourceShapes.getZ(v))
      || triangle.every((v) => sourceShapes.getY(v) <= -sourceShapes.getZ(v))) continue;

    for (const source of triangle) {
      let index = vertices.get(source);
      if (index === undefined) {
        index = vertices.size;
        vertices.set(source, index);
        positions.push(sourcePositions.getX(source), WATER_LEVEL, sourcePositions.getZ(source));
        shapes.push(sourceShapes.getX(source), sourceShapes.getY(source), sourceShapes.getZ(source), sourceShapes.getW(source));
      }
      indices.push(index);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('dioramaShape', new THREE.Float32BufferAttribute(shapes, 4));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

const FIELD_VARYINGS = /* glsl */ `
  varying vec2 vDioramaXZ;
  varying vec4 vDioramaShape;
`;

const FIELD_VERTEX_INPUT = /* glsl */ `
  ${FIELD_VARYINGS}
  attribute vec4 dioramaShape;
`;

const FIELD_VERTEX_ASSIGN = /* glsl */ `
  vDioramaXZ = position.xz;
  vDioramaShape = dioramaShape;
`;

const FIELD_FRAGMENT = /* glsl */ `
  ${FIELD_VARYINGS}

  float dioramaHash(vec2 cell) {
    float n = mod(dot(cell, vec2(37.0, 109.0)), 251.0);
    return mod(n * n * 13.0 + n * 47.0, 251.0) / 250.0;
  }

  float dioramaNoise(vec2 p) {
    vec2 cell = floor(p);
    vec2 t = fract(p);
    t = t * t * (3.0 - 2.0 * t);
    return mix(
      mix(dioramaHash(cell), dioramaHash(cell + vec2(1.0, 0.0)), t.x),
      mix(dioramaHash(cell + vec2(0.0, 1.0)), dioramaHash(cell + 1.0), t.x), t.y);
  }

  float dioramaBrushMask(vec2 p, float edge) {
    float base = smoothstep(-${FEATHER}, ${FEATHER}, edge);
    if (base <= 0.0 || base >= 1.0) return base;
    float grain = 0.62 * dioramaNoise(p * vec2(17.0, 29.0) + vec2(8.0, 0.0))
      + 0.38 * dioramaNoise(p * vec2(4.3, 6.2) - vec2(0.0, 3.0)) - 0.5;
    return clamp(base + grain * 1.65 * base * (1.0 - base), 0.0, 1.0);
  }

  float dioramaDetail(vec2 p) {
    float pixel = max(length(dFdx(p)), length(dFdy(p)));
    return mix(dioramaNoise(p), 0.5, smoothstep(0.45, 1.5, pixel));
  }
`;

function createTerrainMaterial(paperColor: THREE.IUniform<THREE.Color>): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0 });
  const palette = {
    uGrassShade: { value: new THREE.Color(0x4b7736) },
    uGrassLight: { value: new THREE.Color(0x7aa34a) },
    uSand: { value: new THREE.Color(0xd4bc90) },
    uWheat: { value: new THREE.Color(0xc29743) },
    uHedge: { value: new THREE.Color(0x355c2b) },
    uBed: { value: new THREE.Color(0x8b7a5c) },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, palette, { uPaperColor: paperColor });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `
        #include <common>
        ${FIELD_VERTEX_INPUT}
        attribute vec2 dioramaBiome;
        varying vec2 vDioramaBiome;
      `)
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        ${FIELD_VERTEX_ASSIGN}
        vDioramaBiome = dioramaBiome;
      `);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `
        #include <common>
        ${FIELD_FRAGMENT}
        varying vec2 vDioramaBiome;
        uniform vec3 uPaperColor;
        uniform vec3 uGrassShade, uGrassLight, uSand, uWheat, uHedge, uBed;
      `)
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        vec2 p = vDioramaXZ;
        float edgeAlpha = dioramaBrushMask(p, vDioramaShape.x);
        float washes = 0.55 * dioramaNoise(p * 0.55) + 0.29 * dioramaNoise(p * 1.42 + 12.0)
          + 0.16 * dioramaNoise(p * vec2(3.8, 5.6));
        float fibers = dioramaDetail(p * vec2(13.0, 21.0) + vec2(p.y * 4.0, 0.0));
        float grains = dioramaDetail(p * 38.0);
        float rowPhase = (p.x + 0.29 * p.y + 0.08 * sin(1.66 * p.y)) * 18.0;
        float rows = cos(rowPhase) * (1.0 - smoothstep(0.75, 2.8, fwidth(rowPhase)));
        float stubble = smoothstep(0.56, 0.85, dioramaDetail(p * vec2(18.0, 10.0) + 5.0));
        if (edgeAlpha < 0.005) discard;

        vec3 grass = mix(uGrassShade, uGrassLight, smoothstep(0.12, 0.88, washes));
        grass *= 0.92 + 0.14 * fibers + 0.075 * grains;
        vec3 hedge = uHedge * (0.79 + 0.31 * washes + 0.12 * fibers);
        vec3 terrain = mix(grass, hedge, vDioramaBiome.y);

        vec3 wheat = uWheat * (0.88 + 0.16 * washes + 0.062 * rows + 0.16 * stubble);
        terrain = mix(terrain, wheat, vDioramaBiome.x);

        float path = 1.0 - smoothstep(${PATH_CORE}, ${PATH_EDGE}, abs(vDioramaShape.w));
        vec3 sand = uSand * (0.86 + 0.14 * washes + 0.14 * grains);
        float channel = abs(vDioramaShape.y) / vDioramaShape.z;
        float wetBank = 1.0 - smoothstep(1.02, 1.43, channel);
        vec3 bed = uBed * (0.83 + 0.13 * washes + 0.2 * grains);
        terrain = mix(terrain, bed, wetBank);
        terrain = mix(terrain, sand * mix(1.0, 0.77, wetBank), path);
        diffuseColor.rgb *= terrain;
      `)
      .replace('#include <dithering_fragment>', `
        #include <dithering_fragment>
        // The solid scene background bypasses tone mapping in r172.
        vec3 paper = linearToOutputTexel(vec4(uPaperColor, 1.0)).rgb;
        float paperBlend = edgeAlpha * smoothstep(0.005, 0.028, edgeAlpha);
        gl_FragColor.rgb = mix(paper, gl_FragColor.rgb, paperBlend);
      `);
  };
  return material;
}

function createWaterMaterial(time: THREE.IUniform<number>, sunDirection = new THREE.Vector3(0, 1, 0)): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uTime: time,
      uSunDir: { value: sunDirection },
      uSunGlint: { value: new THREE.Color(0xffedd1).multiplyScalar(5) },
      uDeepBlue: { value: new THREE.Color(0x2a6ea6) },
      uShallowBlue: { value: new THREE.Color(0x52a0ce) },
      uFoam: { value: new THREE.Color(0xf5f5e2) },
      uSkyColor: { value: new THREE.Color(0xd8e8f6) },
    },
    vertexShader: /* glsl */ `
      ${FIELD_VERTEX_INPUT}
      varying vec3 vWaterWorldPos;
      void main() {
        ${FIELD_VERTEX_ASSIGN}
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWaterWorldPos = worldPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${FIELD_FRAGMENT}
      uniform float uTime;
      uniform vec3 uDeepBlue, uShallowBlue, uFoam, uSkyColor, uSunDir, uSunGlint;
      varying vec3 vWaterWorldPos;

      // Small travelling ripples in world XZ; their slope drives both the normal and the glints.
      float waterWave(vec2 xz) {
        float flow = xz.y - uTime * 0.43;
        float w = sin(9.6 * flow + 2.7 * sin(xz.x * 1.7 + uTime * 0.31));
        w += 0.5 * sin(15.2 * flow - 3.1 * xz.x + uTime * 0.62);
        return w * 0.5;
      }

      void main() {
        vec2 p = vDioramaXZ;
        float side = vDioramaShape.y / vDioramaShape.z;
        float channel = abs(side);
        float island = dioramaBrushMask(p, vDioramaShape.x);
        float flow = p.y - uTime * 0.43;
        vec2 along = vec2(side, flow);
        float curls = dioramaNoise(along * vec2(2.5, 1.7));
        float ripple = sin(10.8 * flow + 2.8 * side + 4.0 * curls);
        float shallows = smoothstep(0.26, 0.98, channel);

        // Fresnel: perturb a flat surface normal with the ripple slope. Grazing views
        // reflect the sky strongly; top-down views stay transparent and reveal the bed.
        float eps = 0.045;
        float h0 = waterWave(p);
        float hx = waterWave(p + vec2(eps, 0.0));
        float hz = waterWave(p + vec2(0.0, eps));
        vec2 slope = vec2(hx - h0, hz - h0) / eps;
        vec3 N = normalize(vec3(-slope.x * 0.012, 1.0, -slope.y * 0.012));
        vec3 V = normalize(cameraPosition - vWaterWorldPos);
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        // Artistic remap of Schlick (exponent 2.2 + floor) keeps a readable sheen at 40°.
        float fresnel = 0.08 + 0.92 * pow(1.0 - ndv, 2.2);

        vec3 water = mix(uDeepBlue, uShallowBlue, shallows);
        water *= 0.93 + 0.09 * curls + 0.04 * ripple;

        float skyBand = 0.72 + 0.28 * smoothstep(-0.1, 0.85, reflect(-V, N).y);
        water = mix(water, uSkyColor * skyBand, fresnel * 0.85);

        // Broken sunlight flecks riding the steep wave crests.
        float crest = smoothstep(2.6, 6.4, length(slope));
        float flecks = smoothstep(0.62, 0.94,
          dioramaNoise(along * vec2(8.0, 15.0) + vec2(uTime * 0.35, 0.0)));
        float sparkle = crest * flecks * (0.35 + 0.65 * fresnel);
        float sunReflection = pow(max(dot(reflect(-V, N), uSunDir), 0.0), 36.0);
        water += uSunGlint * crest * flecks * sunReflection + vec3(1.0, 0.95, 0.80) * sparkle * 0.85;

        float foamCenter = 0.9 + 0.035 * sin(4.2 * flow + 2.0 * side);
        float foam = (1.0 - smoothstep(0.008, 0.07, abs(channel - foamCenter)))
          * smoothstep(0.22, 0.76, curls);
        float glints = smoothstep(0.65, 0.89, dioramaDetail(along * vec2(5.3, 11.0) + 7.0))
          * smoothstep(0.4, 0.98, ripple);
        water = mix(water, uFoam, 0.42 * foam + 0.28 * glints * (1.0 - 0.5 * fresnel));

        // Shallow banks fade toward transparency while grazing reflections lift opacity.
        float ford = 1.0 - smoothstep(0.12, 0.44, abs(vDioramaShape.w));
        float opacity = (0.82 - 0.20 * shallows - 0.23 * ford + 0.08 * foam)
          * (1.0 - smoothstep(0.94, 1.0, channel)) * smoothstep(0.38, 0.95, island);
        opacity = mix(opacity, min(0.98, opacity + 0.3), fresnel * 0.62);
        if (opacity < 0.005) discard;
        gl_FragColor = vec4(water, opacity);
        #include <colorspace_fragment>
      }
    `,
  });
}

export class PastureDiorama {
  readonly group = new THREE.Group();
  readonly field: DioramaField;
  readonly terrainMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  readonly waterMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly paperColor = { value: new THREE.Color(DEFAULT_PAPER) };
  private readonly time = { value: 0 };

  constructor(options?: { paperColor?: THREE.ColorRepresentation; sunDirection?: THREE.Vector3 }) {
    if (options?.paperColor !== undefined) this.setPaperColor(options.paperColor);
    const { geometry, field } = buildTerrain();
    this.field = field;
    this.terrainMesh = new THREE.Mesh(geometry, createTerrainMaterial(this.paperColor));
    this.terrainMesh.receiveShadow = true;
    this.waterMesh = new THREE.Mesh(buildWater(geometry), createWaterMaterial(this.time, options?.sunDirection));
    this.group.name = 'Spring Blossom Creek Pasture';
    this.terrainMesh.name = 'Painted terrain';
    this.waterMesh.name = 'Flowing creek';
    this.group.add(this.terrainMesh, this.waterMesh);
  }

  update(_dt: number, elapsed: number): void {
    this.time.value = elapsed;
  }

  /** Pass the same color to the scene background when changing the paper. */
  setPaperColor(color: THREE.ColorRepresentation): void {
    this.paperColor.value.set(color);
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.remove(this.terrainMesh, this.waterMesh);
    this.terrainMesh.geometry.dispose();
    this.terrainMesh.material.dispose();
    this.waterMesh.geometry.dispose();
    this.waterMesh.material.dispose();
  }
}
