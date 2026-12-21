// Junction boxes: where they are, and whether two vehicles' ways through one cross. Pure code.
//
// A junction is a point where three or more road arms meet. Real junctions are often several such points a few
// metres apart (the two carriageways of a dual carriageway, a side road that joins just short of a crossroads), too
// close for a vehicle to wait between them. Points like that are joined into one box, which a vehicle gets the whole
// of or none of: taken one point at a time, two vehicles each held one and waited for the other for ever, and paths
// that crossed between the points were never checked against each other.

import { nodeKey, refsAt, type Network, type Road } from "./trafficNetwork.ts";

export const BOX_MIN_R = 3;
const BOX_CLEAR_M = 0.5;
const LINK_ROOM_M = 7; // two boxes with less road than this between their edges are one: a car cannot wait there
const BOX_SPAN_M = 45; // but no box grows wider than this

export type Box = { id: number; x: number; y: number; fast: boolean }; // x, y: its middle, Mercator
export type JunctionPoint = { r: number; box: Box };
export type RoadJunction = { i: number; s: number; p: JunctionPoint }; // vertex i of a road, s metres along it

type Point = { key: number; x: number; y: number; r: number; fast: boolean; perM: number; parent: number; x0: number; y0: number; x1: number; y1: number };

export class JunctionMap {
  private points = new Map<number, JunctionPoint>();
  private roads = new Map<number, RoadJunction[]>();

  constructor(net: Network) {
    const found: Point[] = [];
    const at = new Map<number, number>(); // node key -> index in found, -1 when it is not a junction
    const look = (x: number, y: number): number => {
      const key = nodeKey(x, y);
      let i = at.get(key);
      if (i !== undefined) return i;
      let arms = 0;
      let width = 0;
      let motorway = false;
      let perM = 0;
      for (const ref of refsAt(net, x, y)) {
        arms += ref.i > 0 && ref.i < ref.road.cum.length - 1 ? 2 : 1;
        width = Math.max(width, ref.road.width);
        motorway ||= ref.road.cls === "motorway";
        perM = ref.road.perM;
      }
      i = -1;
      if (arms >= 3) {
        i = found.length;
        found.push({ key, x, y, r: Math.max(BOX_MIN_R, width / 2), fast: motorway, perM, parent: i, x0: x, y0: y, x1: x, y1: y });
      }
      at.set(key, i);
      return i;
    };
    for (const road of net.roads) for (let i = 0; i < road.xs.length; i++) look(road.xs[i], road.ys[i]);

    // How far along the roads each junction is from the next ones.
    const links: [number, number, number][] = [];
    found.forEach((p, a) => {
      if (p.fast) return; // motorway merges and diverges stay single points
      for (const ref of refsAt(net, p.x, p.y))
        for (const side of [-1, 1] as const) {
          let road: Road = ref.road;
          let i = ref.i;
          let dir: number = side;
          let dist = 0;
          for (let hops = 0; hops < 12; hops++) {
            const j = i + dir;
            if (j < 0 || j >= road.cum.length) {
              // On past a plain joint of two road pieces.
              const on = refsAt(net, road.xs[i], road.ys[i]).filter((o) => o.road !== road);
              if (on.length !== 1) break;
              road = on[0].road;
              i = on[0].i;
              dir = i === 0 ? 1 : -1;
              continue;
            }
            dist += Math.abs(road.cum[j] - road.cum[i]);
            i = j;
            const b = look(road.xs[i], road.ys[i]);
            if (b < 0) continue;
            if (b !== a && !found[b].fast && dist <= p.r + found[b].r + LINK_ROOM_M) links.push([dist, a, b]);
            break;
          }
        }
    });
    links.sort((p, q) => p[0] - q[0] || found[p[1]].key - found[q[1]].key || found[p[2]].key - found[q[2]].key);
    const root = (i: number): number => {
      while (found[i].parent !== i) i = found[i].parent = found[found[i].parent].parent;
      return i;
    };
    for (const [, a, b] of links) {
      const p = found[root(a)];
      const q = found[root(b)];
      if (p === q) continue;
      const x0 = Math.min(p.x0, q.x0);
      const y0 = Math.min(p.y0, q.y0);
      const x1 = Math.max(p.x1, q.x1);
      const y1 = Math.max(p.y1, q.y1);
      if (Math.hypot(x1 - x0, y1 - y0) > BOX_SPAN_M * p.perM) continue;
      q.parent = root(a);
      Object.assign(p, { x0, y0, x1, y1 });
    }
    const boxes = new Map<number, Box>();
    found.forEach((p, i) => {
      const top = found[root(i)];
      let box = boxes.get(top.key);
      if (!box) boxes.set(top.key, (box = { id: top.key, x: (top.x0 + top.x1) / 2, y: (top.y0 + top.y1) / 2, fast: top.fast }));
      this.points.set(p.key, { r: p.r, box });
    });
  }

  // The vertices of a road that are junctions, its ends included, in order along it.
  on(road: Road): RoadJunction[] {
    let list = this.roads.get(road.n);
    if (!list) {
      list = [];
      for (let i = 0; i < road.cum.length; i++) {
        const p = this.points.get(nodeKey(road.xs[i], road.ys[i]));
        if (p) list.push({ i, s: road.cum[i], p });
      }
      this.roads.set(road.n, list);
    }
    return list;
  }
}

// A vehicle's way through one box: a line through it (x, y pairs in metres from the box's middle, x east and y
// south), how wide the vehicle is, the lane it comes from and the one it leaves in, and where it is in and out.
export type BoxPath = {
  key: number; // the box
  inKey: number; // the lane it arrives in: vehicles from one lane never conflict, they queue
  outKey: number; // the lane it leaves in
  zip: boolean; // it is in that lane, or joins it at the end of the road it is on, where claimEntries sees it
  pts: number[];
  x0: number; // the line's bounds
  y0: number;
  x1: number;
  y1: number;
  w: number;
  roads: Road[]; // the roads it drives, from the one it is on to the one it leaves by
  inRoad: Road;
  inProg: number; // its front is in the box past this point along inRoad, as s * dir there
  outRoad: Road;
  outProg: number; // and its back is clear past this one along outRoad
};

// The shortest distance squared between segments p1-p2 and q1-q2 (0 if they cross).
function segmentGap2(p1x: number, p1y: number, p2x: number, p2y: number, q1x: number, q1y: number, q2x: number, q2y: number) {
  const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d1 = cross(q1x, q1y, q2x, q2y, p1x, p1y);
  const d2 = cross(q1x, q1y, q2x, q2y, p2x, p2y);
  const d3 = cross(p1x, p1y, p2x, p2y, q1x, q1y);
  const d4 = cross(p1x, p1y, p2x, p2y, q2x, q2y);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  const toSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    const x = ax + dx * t - px;
    const y = ay + dy * t - py;
    return x * x + y * y;
  };
  return Math.min(
    toSeg(p1x, p1y, q1x, q1y, q2x, q2y),
    toSeg(p2x, p2y, q1x, q1y, q2x, q2y),
    toSeg(q1x, q1y, p1x, p1y, p2x, p2y),
    toSeg(q2x, q2y, p1x, p1y, p2x, p2y),
  );
}

// Do two ways through the same box cross (come within their half-widths and BOX_CLEAR_M)? Vehicles from the same
// lane never conflict: they queue. Nor do two that share a lane from where their own roads end: they zip-merge
// there (Traffic.claimEntries). Two that come to share one some other way, deeper in a box, take turns.
export function conflict(a: BoxPath, b: BoxPath): boolean {
  if (a.inKey === b.inKey) return false;
  if (a.outKey === b.outKey && a.zip && b.zip) return false;
  const need = (a.w + b.w) / 2 + BOX_CLEAR_M;
  if (a.x0 - need > b.x1 || b.x0 - need > a.x1 || a.y0 - need > b.y1 || b.y0 - need > a.y1) return false;
  const p = a.pts;
  const q = b.pts;
  const need2 = need * need;
  for (let i = 0; i + 3 < p.length; i += 2)
    for (let k = 0; k + 3 < q.length; k += 2)
      if (segmentGap2(p[i], p[i + 1], p[i + 2], p[i + 3], q[k], q[k + 1], q[k + 2], q[k + 3]) < need2) return true;
  return false;
}
