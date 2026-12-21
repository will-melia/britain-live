// The route number on the front and back of each bus that has one. All of them are one instanced mesh: each number
// is painted once into a shared texture, and each bus picks its square of it. Drawn with the bus's own matrix.

import * as THREE from "three";
import { VEHICLES } from "@/lib/trafficSim";

const MAX = 300; // buses with a number drawn at once
const COLS = 8;
const ROWS = 24; // room for 192 route numbers, far more than one view holds
const CELL_W = 128;
const CELL_H = 48;
const W = 1.3; // metres, between the two decks' windows
const H = 0.5;
const Y = 2.45;

export function createBusBlinds(scene: THREE.Scene) {
  const canvas = document.createElement("canvas");
  canvas.width = COLS * CELL_W;
  canvas.height = ROWS * CELL_H;
  const ctx = canvas.getContext("2d")!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;

  // Two quads in the bus's own space (nose +Z), one facing forwards and one back.
  const end = VEHICLES.bus.length / 2 + 0.03;
  const front = new THREE.PlaneGeometry(W, H).translate(0, Y, end);
  const back = new THREE.PlaneGeometry(W, H).rotateY(Math.PI).translate(0, Y, -end);
  const geometry = new THREE.BufferGeometry();
  for (const [name, size] of [["position", 3], ["uv", 2]] as const)
    geometry.setAttribute(name, new THREE.Float32BufferAttribute([...front.getAttribute(name).array, ...back.getAttribute(name).array], size));
  const index = [...front.index!.array];
  geometry.setIndex([...index, ...index.map((i) => i + 4)]);
  front.dispose();
  back.dispose();
  const cells = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 2), 2);
  cells.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("cell", cells);

  const material = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 cell;")
      .replace("#include <uv_vertex>", `#include <uv_vertex>\nvMapUv = (vMapUv + cell) / vec2(${COLS}.0, ${ROWS}.0);`);
  };
  const mesh = new THREE.InstancedMesh(geometry, material, MAX);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.visible = false;
  scene.add(mesh);

  const painted = new Map<string, number>();
  function cellOf(route: string) {
    let n = painted.get(route);
    if (n !== undefined) return n;
    n = painted.size % (COLS * ROWS);
    painted.set(route, n);
    const x = (n % COLS) * CELL_W;
    const y = Math.floor(n / COLS) * CELL_H;
    ctx.fillStyle = "#111111";
    ctx.fillRect(x, y, CELL_W, CELL_H);
    ctx.fillStyle = "#ffd23f";
    ctx.font = "bold 40px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(route.toUpperCase(), x + CELL_W / 2, y + CELL_H / 2 + 2, CELL_W - 8);
    texture.needsUpdate = true;
    return n;
  }

  let count = 0;
  return {
    begin() {
      count = 0;
    },
    add(route: string, bus: THREE.Matrix4) {
      if (count >= MAX) return;
      const n = cellOf(route);
      // The canvas's first row is the texture's top.
      cells.setXY(count, n % COLS, ROWS - 1 - Math.floor(n / COLS));
      mesh.setMatrixAt(count++, bus);
    },
    end() {
      mesh.count = count;
      mesh.visible = count > 0;
      if (!count) return;
      mesh.instanceMatrix.needsUpdate = true;
      cells.needsUpdate = true;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      texture.dispose();
    },
  };
}
