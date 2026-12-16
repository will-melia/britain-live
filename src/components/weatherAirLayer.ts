import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { VERTICAL_SCALE } from "@/lib/config";

// Rain radar, fog and cloud drawn in the air, as a three.js layer inside the map.
//
// - Rain radar: one flat sheet floating at RADAR_ALT_M.
// - Fog: slices stacked in the first few hundred metres, following the terrain.
// - Cloud: the model's real 3D cloud volume, one slice per model height level, plus a high-cloud sheet.
//
// Heights are metres above the model's ground, stretched like the buildings and planes (VERTICAL_SCALE).
// The ground itself keeps the terrain exaggeration, so a slice over a mountain stays above it.

export const WEATHER_AIR_LAYER = "weather-air";

type Corners = [[number, number], [number, number], [number, number], [number, number]];

export type AirPictures = {
  radar?: { url: string; coordinates: Corners };
  fog?: { url: string; coordinates: Corners };
  // Packed pictures: three levels each (red, green, blue). heightsM lists the level heights in order.
  cloud?: { urls: string[]; heightsM: number[]; coordinates: Corners };
};

export type AirEnabled = { radar: boolean; fog: boolean; cloud: boolean };

export type WeatherAirLayer = maplibregl.CustomLayerInterface & {
  setPictures: (pictures: AirPictures) => void;
  setEnabled: (enabled: AirEnabled) => void;
};

const RADAR_ALT_M = 2000;
// Fog is drawn this deep so it reads from above; real fog banks are often shallower.
const FOG_SLICES_M = [10, 60, 130, 220, 330];
const FOG_OPACITY = 0.5; // per slice; the slices add up
const RADAR_OPACITY = 0.9;
const CLOUD_STRENGTH = 0.14; // per level; the levels add up
const HIGH_CLOUD_FLAT_FROM_M = 7000; // the high-cloud sheet is a flat sheet, not terrain-following

// Metres per pixel at zoom 0 on the equator for 512px tiles.
const M_PER_PX_Z0 = 78271.517;

const GRID = 110; // terrain mesh cells per side
const RADAR_GRID_ROWS = 48; // flat sheet rows, enough to keep it level across the Mercator stretch

type Box = { west: number; east: number; south: number; north: number };
const boxOf = (c: Corners): Box => ({ west: c[0][0], north: c[0][1], east: c[1][0], south: c[2][1] });

// Mercator y (0 at the north pole edge, growing southward) and its inverse, as MapLibre uses.
const mercY = (lat: number) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
const mercLat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

const VERTEX = /* glsl */ `
  attribute float elev;    // ground height at this vertex, metres (exaggerated)
  attribute float mscale;  // Mercator units per metre here
  uniform float offsetM;   // slice height above the ground, metres (stretched)
  uniform float follow;    // 1 follows the terrain, 0 is level
  varying vec2 vUv;
  void main() {
    vUv = uv;
    float z = (follow * elev + offsetM) * mscale;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position.xy, z, 1.0);
  }
`;

// Coloured picture (radar, fog): draw it as it is, scaled by the slice opacity.
const FRAGMENT_PICTURE = /* glsl */ `
  uniform sampler2D tex;
  uniform float opacity;
  varying vec2 vUv;
  void main() {
    vec4 c = texture2D(tex, vUv);
    gl_FragColor = vec4(c.rgb, c.a * opacity);
  }
`;

// Packed cloud picture: pick this slice's channel and turn the fraction into soft white.
const FRAGMENT_CLOUD = /* glsl */ `
  uniform sampler2D tex;
  uniform vec3 chan;
  uniform float strength;
  uniform vec3 tint;
  varying vec2 vUv;
  void main() {
    float f = dot(texture2D(tex, vUv).rgb, chan);
    float a = smoothstep(0.05, 0.9, f) * strength;
    if (a < 0.004) discard;
    gl_FragColor = vec4(tint, a);
  }
`;

type Slice = {
  mesh: THREE.Mesh;
  group: keyof AirEnabled;
  altM: number; // nominal height, for draw order
  follow: boolean;
};

export function createWeatherAirLayer(): WeatherAirLayer {
  let map: maplibregl.Map;
  let renderer: THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const mainMatrix = new THREE.Matrix4();
  const loader = new THREE.TextureLoader();

  let enabled: AirEnabled = { radar: false, fog: false, cloud: false };
  let slices: Slice[] = [];
  const textures = new Map<string, THREE.Texture>();
  let pictures: AirPictures = {};
  let picBox: Box | null = null; // the fog and cloud picture box, which the terrain mesh covers
  let terrainGeometry: THREE.BufferGeometry | null = null;
  let terrainKey = "";
  let removed = false;

  // One texture per picture URL, shared by every slice that uses it. Callbacks wait for the download.
  const loaded = new Set<string>();
  const waiting = new Map<string, ((t: THREE.Texture) => void)[]>();
  function texture(url: string, onLoad: (t: THREE.Texture) => void) {
    const have = textures.get(url);
    if (have && loaded.has(url)) {
      onLoad(have);
      return;
    }
    const queue = waiting.get(url);
    if (queue) {
      queue.push(onLoad);
      return;
    }
    waiting.set(url, [onLoad]);
    const t = loader.load(
      url,
      (done) => {
        loaded.add(url);
        const callbacks = waiting.get(url) ?? [];
        waiting.delete(url);
        if (!removed) for (const cb of callbacks) cb(done);
      },
      undefined,
      () => waiting.delete(url),
    );
    // Raw colours: the pictures are already sRGB values and the shaders write them straight out.
    t.colorSpace = THREE.NoColorSpace;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    textures.set(url, t);
  }

  // Drop pictures from earlier hours once the new ones are in use.
  function pruneTextures(keep: Set<string>) {
    for (const [url, t] of textures) {
      if (keep.has(url)) continue;
      t.dispose();
      textures.delete(url);
      loaded.delete(url);
      waiting.delete(url);
    }
  }

  function clearSlices() {
    for (const s of slices) {
      scene.remove(s.mesh);
      (s.mesh.material as THREE.Material).dispose();
      if (s.mesh.geometry !== terrainGeometry) s.mesh.geometry.dispose();
    }
    slices = [];
  }

  // A grid of vertices over `view` carrying everything the shaders need. UV maps into the picture box.
  function buildGrid(view: Box, pic: Box, cols: number, rows: number, elevation: (lon: number, lat: number) => number) {
    const n = (cols + 1) * (rows + 1);
    const position = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    const elev = new Float32Array(n);
    const mscale = new Float32Array(n);
    const yN = mercY(view.north);
    const yS = mercY(view.south);
    const pN = mercY(pic.north);
    const pS = mercY(pic.south);
    let k = 0;
    for (let j = 0; j <= rows; j++) {
      const y = yN + ((yS - yN) * j) / rows;
      const lat = mercLat(y);
      for (let i = 0; i <= cols; i++, k++) {
        const lon = view.west + ((view.east - view.west) * i) / cols;
        const m = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
        position[k * 3] = m.x;
        position[k * 3 + 1] = m.y;
        uv[k * 2] = (lon - pic.west) / (pic.east - pic.west);
        uv[k * 2 + 1] = (pS - y) / (pS - pN);
        elev[k] = elevation(lon, lat);
        mscale[k] = m.meterInMercatorCoordinateUnits();
      }
    }
    const index = new Uint32Array(cols * rows * 6);
    let t = 0;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const a = j * (cols + 1) + i;
        const b = a + 1;
        const c = a + cols + 1;
        const d = c + 1;
        index.set([a, c, b, b, c, d], t);
        t += 6;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(position, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    g.setAttribute("elev", new THREE.BufferAttribute(elev, 1));
    g.setAttribute("mscale", new THREE.BufferAttribute(mscale, 1));
    g.setIndex(new THREE.BufferAttribute(index, 1));
    return g;
  }

  function material(fragmentShader: string, uniforms: Record<string, THREE.IUniform>) {
    return new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader,
      uniforms,
      transparent: true,
      depthWrite: false, // slices blend; only the terrain and planes take part in depth
      side: THREE.DoubleSide,
    });
  }

  function addSlice(geometry: THREE.BufferGeometry, mat: THREE.ShaderMaterial, group: keyof AirEnabled, altM: number, follow: boolean) {
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.frustumCulled = false;
    mesh.visible = false; // shown once its picture has loaded
    scene.add(mesh);
    const slice = { mesh, group, altM, follow };
    slices.push(slice);
    return slice;
  }

  // Terrain mesh over what the map is showing now, so ground-following slices hug the hills at any zoom.
  // Returns true when the mesh changed.
  function refreshTerrain(force = false): boolean {
    if (!picBox) return false;
    const b = map.getBounds();
    const pad = 0.08;
    const w = b.getEast() - b.getWest();
    const h = b.getNorth() - b.getSouth();
    const view: Box = {
      west: Math.max(picBox.west, b.getWest() - w * pad),
      east: Math.min(picBox.east, b.getEast() + w * pad),
      south: Math.max(picBox.south, b.getSouth() - h * pad),
      north: Math.min(picBox.north, b.getNorth() + h * pad),
    };
    if (view.east - view.west < 1e-4 || view.north - view.south < 1e-4) return false;
    // Sample the ground once; the same heights serve every slice.
    const heights = new Float32Array((GRID + 1) * (GRID + 1));
    const yN = mercY(view.north);
    const yS = mercY(view.south);
    let sum = 0;
    for (let j = 0, k = 0; j <= GRID; j++) {
      const lat = mercLat(yN + ((yS - yN) * j) / GRID);
      for (let i = 0; i <= GRID; i++, k++) {
        const lon = view.west + ((view.east - view.west) * i) / GRID;
        heights[k] = map.queryTerrainElevation([lon, lat]) ?? 0; // already includes the terrain exaggeration
        sum += heights[k];
      }
    }
    const key = `${view.west.toFixed(4)},${view.east.toFixed(4)},${view.south.toFixed(4)},${view.north.toFixed(4)},${sum.toFixed(0)}`;
    if (!force && key === terrainKey && terrainGeometry) return false;
    terrainKey = key;
    let k = 0;
    const next = buildGrid(view, picBox, GRID, GRID, () => heights[k++]);
    const old = terrainGeometry;
    terrainGeometry = next;
    for (const s of slices) if (s.follow) s.mesh.geometry = next;
    old?.dispose();
    return true;
  }

  function build() {
    clearSlices();
    terrainGeometry?.dispose();
    terrainGeometry = null;
    terrainKey = "";
    picBox = null;

    const exag = VERTICAL_SCALE; // same stretch as buildings and planes, so they line up
    const { radar, fog, cloud } = pictures;
    const modelPic = fog ?? cloud;
    if (modelPic) picBox = boxOf(modelPic.coordinates);
    if (picBox) terrainGeometry = buildGrid(picBox, picBox, 2, 2, () => 0); // replaced by refreshTerrain below

    if (radar) {
      const box = boxOf(radar.coordinates);
      const geometry = buildGrid(box, box, 2, RADAR_GRID_ROWS, () => 0);
      const mat = material(FRAGMENT_PICTURE, {
        tex: { value: null },
        opacity: { value: RADAR_OPACITY },
        offsetM: { value: RADAR_ALT_M * exag },
        follow: { value: 0 },
      });
      const s = addSlice(geometry, mat, "radar", RADAR_ALT_M * exag, false);
      texture(radar.url, (t) => {
        mat.uniforms.tex.value = t;
        s.mesh.visible = true;
        map.triggerRepaint();
      });
    }

    if (fog && terrainGeometry) {
      for (const h of FOG_SLICES_M) {
        const mat = material(FRAGMENT_PICTURE, {
          tex: { value: null },
          opacity: { value: FOG_OPACITY },
          offsetM: { value: h * exag },
          follow: { value: 1 },
        });
        const s = addSlice(terrainGeometry, mat, "fog", h * exag, true);
        texture(fog.url, (t) => {
          mat.uniforms.tex.value = t;
          s.mesh.visible = true;
          map.triggerRepaint();
        });
      }
    }

    if (cloud && terrainGeometry) {
      cloud.heightsM.forEach((h, idx) => {
        const url = cloud.urls[Math.floor(idx / 3)];
        if (!url) return;
        const chan = new THREE.Vector3(...([0, 1, 2].map((c) => (c === idx % 3 ? 1 : 0)) as [number, number, number]));
        // Low cloud a touch greyer, high cloud bright white.
        const warm = Math.min(1, h / 4000);
        const tint = new THREE.Vector3(0.78 + 0.22 * warm, 0.81 + 0.19 * warm, 0.86 + 0.14 * warm);
        const flat = h >= HIGH_CLOUD_FLAT_FROM_M;
        const mat = material(FRAGMENT_CLOUD, {
          tex: { value: null },
          chan: { value: chan },
          strength: { value: flat ? CLOUD_STRENGTH * 3 : CLOUD_STRENGTH },
          tint: { value: tint },
          offsetM: { value: h * exag },
          follow: { value: flat ? 0 : 1 },
        });
        const s = addSlice(terrainGeometry!, mat, "cloud", h * exag, !flat);
        texture(url, (t) => {
          mat.uniforms.tex.value = t;
          s.mesh.visible = true;
          map.triggerRepaint();
        });
      });
    }
    refreshTerrain(true);
    pruneTextures(new Set([radar?.url, fog?.url, ...(cloud?.urls ?? [])].filter((u): u is string => !!u)));
    map.triggerRepaint();
  }

  const urlsOf = (p: AirPictures) => JSON.stringify([p.radar?.url, p.fog?.url, p.cloud?.urls, p.cloud?.heightsM]);

  // Camera height above sea level in metres, from the view: its distance to the point it looks at,
  // tilted by the pitch, plus the height of that point. Only used to order the blended sheets.
  function cameraAltitudeM(): number {
    const heightPx = map.getCanvas().clientHeight;
    const fov = map.getVerticalFieldOfView() * (Math.PI / 180); // degrees
    const distPx = (0.5 * heightPx) / Math.tan(fov / 2);
    const lat = map.getCenter().lat;
    const mPerPx = (M_PER_PX_Z0 / 2 ** map.getZoom()) * Math.cos((lat * Math.PI) / 180);
    return map.getCameraTargetElevation() + distPx * Math.cos((map.getPitch() * Math.PI) / 180) * mPerPx;
  }

  function onIdle() {
    // Only repaint on a change, otherwise the repaint would fire another idle event forever.
    if ((enabled.fog || enabled.cloud) && refreshTerrain()) map.triggerRepaint();
  }

  const layer: WeatherAirLayer = {
    id: WEATHER_AIR_LAYER,
    type: "custom",
    renderingMode: "3d",

    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
      m.on("idle", onIdle);
    },

    onRemove(m) {
      removed = true;
      m.off("idle", onIdle);
      clearSlices();
      terrainGeometry?.dispose();
      for (const t of textures.values()) t.dispose();
      textures.clear();
      renderer.dispose();
    },

    render(_gl, args) {
      let any = false;
      for (const s of slices) {
        const on = enabled[s.group];
        s.mesh.visible = on && !!(s.mesh.material as THREE.ShaderMaterial).uniforms.tex.value;
        any ||= s.mesh.visible;
      }
      if (!any) return;

      mainMatrix.fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
      camera.projectionMatrix.copy(mainMatrix);
      camera.projectionMatrixInverse.copy(mainMatrix).invert();

      // Blended sheets must be drawn far to near: farthest from the camera's height first.
      const camAlt = cameraAltitudeM();
      [...slices]
        .sort((a, b) => Math.abs(b.altM - camAlt) - Math.abs(a.altM - camAlt))
        .forEach((s, rank) => (s.mesh.renderOrder = rank));

      renderer.resetState();
      renderer.render(scene, camera);
    },

    setPictures(next) {
      if (urlsOf(next) === urlsOf(pictures) && slices.length) return;
      pictures = next;
      build();
    },

    setEnabled(next) {
      const needsTerrain = (next.fog || next.cloud) && !(enabled.fog || enabled.cloud);
      enabled = next;
      if (needsTerrain && map) refreshTerrain(true);
      map?.triggerRepaint();
    },
  };

  return layer;
}
