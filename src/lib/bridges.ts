// Bridge decks for the simulated cars. Pure code: no map, no browser.
//
// The terrain is bare earth (the LIDAR it is made from has bridges taken out), so under a bridge it is the
// river or valley below. Cars that followed it dived into every bridge and climbed out the other side. A deck
// instead runs level, or on an even slope, between the points where the bridge meets roads on the ground,
// and its height anywhere comes from the ground height at those points.

import { refsAt, type Network, type Road } from "./trafficNetwork.ts";

type Pt = [number, number];

// One bridge: the connected bridge road pieces (tiles and junctions cut a bridge into several) and the
// points where it comes down to the ground.
export type Span = {
  key: string; // the same bridge gets the same key when the network is joined again
  roads: Road[];
  ends: Pt[]; // Mercator; where it meets a road on the ground, else its loose ends
};

// Every bridge in the network, and which bridge each bridge road belongs to.
export function bridgeSpans(net: Network): { spans: Span[]; spanOf: Map<Road, Span> } {
  const bridges = net.roads.filter((r) => r.bridge);
  const index = new Map<Road, number>(bridges.map((r, i) => [r, i]));
  const parent = bridges.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  // Per bridge road, its vertices that meet the ground (a road that is not a bridge) and its loose ends.
  const grounded: Pt[][] = bridges.map(() => []);
  const loose: Pt[][] = bridges.map(() => []);
  bridges.forEach((road, i) => {
    const last = road.xs.length - 1;
    for (let v = 0; v <= last; v++) {
      const refs = refsAt(net, road.xs[v], road.ys[v]);
      let others = 0;
      let ground = false;
      for (const ref of refs) {
        if (ref.road === road) continue;
        others++;
        const j = index.get(ref.road);
        if (j === undefined) ground = true;
        else parent[find(j)] = find(i);
      }
      if (ground) grounded[i].push([road.xs[v], road.ys[v]]);
      else if (!others && (v === 0 || v === last)) loose[i].push([road.xs[v], road.ys[v]]);
    }
  });

  const groups = new Map<number, number[]>();
  bridges.forEach((_, i) => {
    const g = find(i);
    const list = groups.get(g);
    if (list) list.push(i);
    else groups.set(g, [i]);
  });
  const spans: Span[] = [];
  const spanOf = new Map<Road, Span>();
  for (const members of groups.values()) {
    const roads = members.map((i) => bridges[i]);
    // Loose ends only when nothing meets the ground: a bridge cut at the edge of the loaded roads has a loose
    // end in mid-air, and its height there would be the valley's.
    let ends = members.flatMap((i) => grounded[i]);
    if (!ends.length) ends = members.flatMap((i) => loose[i]);
    const key = roads
      .map((r) => r.id)
      .sort()
      .join("|");
    const span = { key, roads, ends };
    spans.push(span);
    for (const r of roads) spanOf.set(r, span);
  }
  return { spans, spanOf };
}

// The deck's height at (x, y): the ends' heights weighted by how close each is. Between two ends on a straight
// bridge this is a straight slope from one to the other. Null if the bridge has no ends with a known height.
export function deckHeight(ends: Pt[], heights: (number | null)[], x: number, y: number): number | null {
  let sum = 0;
  let weight = 0;
  for (let i = 0; i < ends.length; i++) {
    const h = heights[i];
    if (h == null) continue;
    const d = Math.hypot(ends[i][0] - x, ends[i][1] - y);
    if (d < 1e-12) return h;
    sum += h / d;
    weight += 1 / d;
  }
  return weight ? sum / weight : null;
}
