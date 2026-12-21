// Is a point in a built-up area? Decided from what the map tiles carry, with no extra data and no extra calls.
//
// OpenMapTiles has no "built-up area" layer, so this uses two things it does have:
//  - landuse polygons of built-up classes (residential, commercial, retail, industrial, schools, hospitals ...),
//    which cover towns and suburbs well. The polygons are filled into a grid of about 50 m cells.
//  - building footprints, counted in about 100 m cells, for the dense centres where nobody mapped a landuse
//    (central London has hundreds of buildings a tile and almost no landuse polygons).
// A point is built-up when its cell or a neighbour is covered by a landuse polygon, or there are enough buildings
// in the 3 x 3 cells round it. Roads usually run along the edge of a landuse polygon, not inside it, hence the
// neighbours. Pure code, so it can be tested; the map layer feeds it the tiles it decodes.

export type Pt = [number, number]; // Mercator x and y, 0..1 over the world

// OpenMapTiles landuse classes that mean people live, work or study there.
export const BUILT_LANDUSE = [
  "residential",
  "commercial",
  "retail",
  "industrial",
  "school",
  "kindergarten",
  "college",
  "university",
  "hospital",
  "library",
  "neighbourhood",
  "suburb",
  "garages",
  "bus_station",
];

const LAND_Z = 19; // about 47 m at 51.5° N
const BUILDING_Z = 18; // about 95 m
const BUILDINGS_NEEDED = 8; // in the 3 x 3 building cells (about 285 m square)
const MAX_FILL_CELLS = 60_000; // a single polygon this big is ignored: it would be a whole region
const MAX_CELLS = 600_000; // then everything is forgotten (tiles read again fill it back in)

const key = (ix: number, iy: number) => ix * 1048576 + iy;

export class BuiltUpMap {
  private land = new Set<number>();
  private buildings = new Map<number, number>();
  private tiles = new Set<string>();

  // Adds one map tile's polygons (each a list of rings, filled even-odd so holes work) and building positions.
  // A tile already added is left alone: it returns false.
  addTile(tile: string, landuse: Pt[][][], buildingPts: Pt[]): boolean {
    if (this.tiles.has(tile)) return false;
    if (this.land.size + this.buildings.size > MAX_CELLS) this.clear();
    this.tiles.add(tile);
    for (const rings of landuse) this.fill(rings);
    const n = 2 ** BUILDING_Z;
    for (const [x, y] of buildingPts) {
      const k = key(Math.floor(x * n), Math.floor(y * n));
      this.buildings.set(k, (this.buildings.get(k) ?? 0) + 1);
    }
    return true;
  }

  hasTile(tile: string) {
    return this.tiles.has(tile);
  }

  clear() {
    this.land.clear();
    this.buildings.clear();
    this.tiles.clear();
  }

  // Scanline fill of the cells whose centres lie inside the polygon.
  private fill(rings: Pt[][]) {
    const n = 2 ** LAND_Z;
    let y0 = Infinity;
    let y1 = -Infinity;
    let x0 = Infinity;
    let x1 = -Infinity;
    for (const ring of rings)
      for (const [x, y] of ring) {
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
      }
    if (!(y1 >= y0)) return;
    const j0 = Math.floor(y0 * n);
    const j1 = Math.floor(y1 * n);
    if ((j1 - j0 + 1) * (Math.floor(x1 * n) - Math.floor(x0 * n) + 1) > MAX_FILL_CELLS) return;
    const xs: number[] = [];
    for (let j = j0; j <= j1; j++) {
      const yc = (j + 0.5) / n;
      xs.length = 0;
      for (const ring of rings)
        for (let i = 0, m = ring.length, p = m - 1; i < m; p = i++) {
          const [ax, ay] = ring[p];
          const [bx, by] = ring[i];
          if (ay > yc !== by > yc) xs.push(ax + ((yc - ay) / (by - ay)) * (bx - ax));
        }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.ceil(xs[k] * n - 0.5);
        const b = Math.floor(xs[k + 1] * n - 0.5);
        for (let i = a; i <= b; i++) this.land.add(key(i, j));
      }
    }
  }

  isBuiltUp(x: number, y: number): boolean {
    const n = 2 ** LAND_Z;
    const ix = Math.floor(x * n);
    const iy = Math.floor(y * n);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (this.land.has(key(ix + dx, iy + dy))) return true;
    if (!this.buildings.size) return false;
    const m = 2 ** BUILDING_Z;
    const bx = Math.floor(x * m);
    const by = Math.floor(y * m);
    let count = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) count += this.buildings.get(key(bx + dx, by + dy)) ?? 0;
    return count >= BUILDINGS_NEEDED;
  }
}
