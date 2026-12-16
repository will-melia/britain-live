"use client";

import type * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MovingTrain } from "@/app/api/trains/positions/route";
import type { LonLat } from "@/lib/rail/position";
import { alongTrack, fractionRun } from "@/lib/trainMotion";
import { CARD_RANK, claimCard } from "./oneCard";
import { LINE_COLOURS, OTHER_COLOUR, trainCard } from "./trainCard";

type Response = { ageSec: number; trains?: MovingTrain[]; paths?: Record<string, LonLat[]>; error?: string | null };

const REFETCH_MS = 30_000; // re-reads the shared server cache; the server decides when to call TfL
const TICK_MS = 250; // how often the trains are moved on when zoomed in
const FAR_TICKS = 4; // zoomed out the movement is too small to see, so only every fourth tick
const SMOOTH_ZOOM = 13;
const SOURCE = "london-trains";
const CARD_GAP_PX = 22;
const EDGE_PX = 8;
const ICON_SIZE: maplibregl.ExpressionSpecification = ["interpolate", ["linear"], ["zoom"], 6, 0.35, 10, 0.6, 13, 1];

// Trains sit a little to the left of the way they run, as British trains do, so that two passing
// in opposite directions do not hide each other. More in the same place line up further out.
const SLOTS = 8;
const offsetX = (slot: number) => -(5 + slot * 13);
const OFFSET = [
  "match",
  ["get", "slot"],
  ...Array.from({ length: SLOTS - 1 }, (_, i) => [i + 1, ["literal", [offsetX(i + 1), 0]]]).flat(),
  ["literal", [offsetX(0), 0]],
] as unknown as maplibregl.ExpressionSpecification;

// Three carriages seen from above, rounded nose first. Points north as drawn; the map turns it
// to the way the train is running.
function carriages(colour: string): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = 28;
  canvas.height = 72;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(2, 2);
  ctx.fillStyle = colour;
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = "#ffffff";
  const car = (draw: () => void) => {
    ctx.beginPath();
    draw();
    ctx.fill();
    ctx.stroke();
  };
  car(() => {
    // The front carriage: flat back, rounded nose.
    ctx.moveTo(2, 13);
    ctx.lineTo(2, 9);
    ctx.quadraticCurveTo(2, 2, 7, 2);
    ctx.quadraticCurveTo(12, 2, 12, 9);
    ctx.lineTo(12, 13);
    ctx.closePath();
  });
  car(() => ctx.roundRect(2, 15, 10, 9, 2.5));
  car(() => ctx.roundRect(2, 26, 10, 9, 2.5));
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

// For the few trains whose direction is not known.
function dot(colour: string): ImageData {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.beginPath();
  ctx.arc(16, 16, 12, 0, Math.PI * 2);
  ctx.fillStyle = colour;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

type Placed = MovingTrain & { at: LonLat; heading: number | null; slot: number };

type Fetched = { trains: MovingTrain[]; paths: Record<string, LonLat[]>; ageSec: number; receivedAt: number };

// Where every train has got to now. `furthest` stops a revised prediction backing one up.
function moveTrains(data: Fetched, furthest: Map<string, { path: string; fraction: number }>): Placed[] {
  const elapsed = (performance.now() - data.receivedAt) / 1000;
  const taken = new Map<string, number>();
  return [...data.trains]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((t) => {
      let at: LonLat = [t.lon, t.lat];
      let heading: number | null = null;
      const coords = t.leg && data.paths[t.leg.path];
      if (t.leg && coords) {
        let fraction = t.leg.state === "end" ? 1 : 0;
        if (t.leg.state === "moving") {
          const before = furthest.get(t.key);
          fraction = fractionRun(t.dueSec - elapsed, t.leg.runSec);
          if (before?.path === t.leg.path) fraction = Math.max(fraction, before.fraction);
          furthest.set(t.key, { path: t.leg.path, fraction });
        }
        const point = alongTrack(coords, fraction);
        [at, heading] = [point.at, point.bearing];
      }
      const place = `${at[0].toFixed(4)},${at[1].toFixed(4)},${heading === null ? "" : Math.round(heading / 45) % 8}`;
      const n = taken.get(place) ?? 0;
      taken.set(place, n + 1);
      return { ...t, at, heading, slot: n % SLOTS };
    });
}

const toGeoJson = (trains: Placed[]): GeoJSON.FeatureCollection => ({
  type: "FeatureCollection",
  features: trains.map((t) => {
    const line = t.lineId in LINE_COLOURS ? t.lineId : "other";
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: t.at },
      properties: {
        key: t.key,
        slot: t.slot,
        rotate: t.heading ?? 0,
        icon: `${t.heading === null ? "train-dot" : "train"}-${line}`,
      },
    };
  }),
});

// A little train for each London train, where it is estimated to be on the track, pointing the way it
// is running. Click one for its details.
export default function TrainsLayer({ map, visible }: { map: maplibregl.Map; visible: boolean }) {
  const [status, setStatus] = useState("London trains: loading");
  const visibleRef = useRef(visible);
  const [data, setData] = useState<{ trains: Placed[]; ageSec: number }>({ trains: [], ageSec: 0 });
  const trainsRef = useRef<Placed[]>([]);
  const fetchedRef = useRef<Fetched | null>(null);
  const furthestRef = useRef(new Map<string, { path: string; fraction: number }>());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  useEffect(() => {
    visibleRef.current = visible;
    if (map.getLayer(SOURCE)) map.setLayoutProperty(SOURCE, "visibility", visible ? "visible" : "none");
  }, [map, visible]);

  useEffect(() => {
    let cancelled = false;

    const draw = () => {
      if (cancelled) return;
      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE);
      if (source) return void source.setData(toGeoJson(trainsRef.current));
      for (const [line, colour] of [...Object.entries(LINE_COLOURS), ["other", OTHER_COLOUR]]) {
        if (!map.hasImage(`train-${line}`)) map.addImage(`train-${line}`, carriages(colour), { pixelRatio: 2 });
        if (!map.hasImage(`train-dot-${line}`)) map.addImage(`train-dot-${line}`, dot(colour), { pixelRatio: 2 });
      }
      map.addSource(SOURCE, { type: "geojson", data: toGeoJson(trainsRef.current) });
      map.addLayer({
        id: SOURCE,
        type: "symbol",
        source: SOURCE,
        layout: {
          visibility: visibleRef.current ? "visible" : "none",
          "icon-image": ["get", "icon"],
          "icon-offset": OFFSET,
          "icon-size": ICON_SIZE,
          "icon-rotate": ["get", "rotate"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
    };
    // The terrain source is added in the map's load handler, so it marks a map that is ready.
    const whenReady = () => (map.getSource("terrain") ? draw() : void map.once("load", draw));

    const load = () =>
      fetch("/api/trains/positions")
        .then((r) => r.json() as Promise<Response>)
        .then((d) => {
          if (cancelled) return;
          if (!d.trains) {
            setStatus(`London trains: no data (${d.error ?? "unknown"})`);
            return;
          }
          fetchedRef.current = { trains: d.trains, paths: d.paths ?? {}, ageSec: d.ageSec, receivedAt: performance.now() };
          trainsRef.current = moveTrains(fetchedRef.current, furthestRef.current);
          whenReady();
          setData({ trains: trainsRef.current, ageSec: d.ageSec });
          setStatus(`${d.trains.length} London trains, fetched ${d.ageSec} s ago${d.error ? " (stale)" : ""}`);
        })
        .catch((e) => {
          console.warn("[trains] could not load positions", e);
          if (!cancelled) setStatus("London trains: failed to load");
        });

    load();
    const refetch = setInterval(load, REFETCH_MS);
    let ticks = 0;
    const tick = setInterval(() => {
      ticks += 1;
      if (map.getZoom() < SMOOTH_ZOOM && ticks % FAR_TICKS) return;
      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE);
      if (!source || !fetchedRef.current || !visibleRef.current) return;
      trainsRef.current = moveTrains(fetchedRef.current, furthestRef.current);
      source.setData(toGeoJson(trainsRef.current));
    }, TICK_MS);
    return () => {
      cancelled = true;
      clearInterval(refetch);
      clearInterval(tick);
      map.off("load", draw);
    };
  }, [map]);

  // Click a dot to see its details; click empty map to close.
  useEffect(() => {
    const close = () => setSelectedKey(null);
    const at = (point: maplibregl.Point) =>
      visibleRef.current && map.getLayer(SOURCE) ? map.queryRenderedFeatures(point, { layers: [SOURCE] })[0] : undefined;
    const onClick = (e: maplibregl.MapMouseEvent) => {
      const key = at(e.point)?.properties.key as string | undefined;
      if (!key) close();
      else if (claimCard(close, CARD_RANK.train, e.originalEvent)) setSelectedKey(key);
    };
    const onEnter = () => (map.getCanvas().style.cursor = "pointer");
    const onLeave = () => (map.getCanvas().style.cursor = "");
    map.on("click", onClick);
    map.on("mouseenter", SOURCE, onEnter);
    map.on("mouseleave", SOURCE, onLeave);
    return () => {
      map.off("click", onClick);
      map.off("mouseenter", SOURCE, onEnter);
      map.off("mouseleave", SOURCE, onLeave);
    };
  }, [map]);

  const selected = data.trains.find((t) => t.key === selectedKey) ?? null;

  // Keep the ring on the train and the card beside it while the map moves, as for planes.
  const anchorRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const card = cardRef.current;
    // The latest place, which has moved on since the card was drawn.
    const train = trainsRef.current.find((t) => t.key === selectedKey);
    if (!anchor || !card || !train) return;
    const zoom = map.getZoom();
    const scale = zoom < 10 ? 0.35 + (Math.max(zoom - 6, 0) / 4) * 0.25 : Math.min(0.6 + ((zoom - 10) / 3) * 0.4, 1);
    // The sideways offset turns with the train.
    const turn = (((train.heading ?? 0) - map.getBearing()) * Math.PI) / 180;
    const out = offsetX(train.slot) * scale;
    const point = map.project(train.at);
    const pos = { x: point.x + out * Math.cos(turn), y: point.y + out * Math.sin(turn) };
    const view = map.getContainer();
    const { clientWidth: width, clientHeight: height } = view;
    if (pos.x < 0 || pos.y < 0 || pos.x > width || pos.y > height) {
      anchor.style.display = "none";
      return;
    }
    anchor.style.display = "block";
    anchor.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    const { offsetWidth: w, offsetHeight: h } = card;
    const side = pos.x + CARD_GAP_PX + w <= width - EDGE_PX ? pos.x + CARD_GAP_PX : pos.x - CARD_GAP_PX - w;
    const clamp = (v: number, max: number) => Math.max(EDGE_PX, Math.min(v, max - EDGE_PX));
    card.style.transform = `translate(${clamp(side, width - w) - pos.x}px, ${clamp(pos.y - h / 2, height - h) - pos.y}px)`;
  }, [map, selectedKey]);

  // Draw the card, and again whenever fresh data arrives.
  const shownKey = useRef<string | null>(null);
  useEffect(() => {
    const holder = cardRef.current;
    if (!holder || !selected) {
      shownKey.current = null;
      return;
    }
    const card = trainCard(selected, data.ageSec);
    if (shownKey.current === selected.key) card.style.animation = "none";
    shownKey.current = selected.key;
    holder.querySelector(".info-card")?.remove();
    holder.prepend(card);
    place();
  }, [selected, data.ageSec, visible, place]);

  useEffect(() => {
    map.on("render", place);
    return () => {
      map.off("render", place);
    };
  }, [map, place]);

  if (!visible) return null;

  return (
    <>
      <div className="mt-1 max-w-52 border-t border-white/10 pt-1 text-xs">
        <div>{status}</div>
        <div className="text-neutral-400">
          Powered by TfL Open Data. Contains OS data © Crown copyright and database rights 2016 and Geomni UK Map data
          © and database rights [2019].
        </div>
      </div>
      {selected && (
        // The toggle panel this sits in would clip the card, so it is placed over the map itself.
        createPortal(
          <div ref={anchorRef} className="pointer-events-none absolute left-0 top-0 z-40" style={{ display: "none" }}>
            <div className="absolute -left-3.5 -top-3.5 h-7 w-7 rounded-full border-2 border-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.7)]" />
            <div ref={cardRef} className="pointer-events-auto absolute left-0 top-0 w-72">
              <button type="button" aria-label="Close train details" className="card-close z-10" onClick={() => setSelectedKey(null)}>
                ×
              </button>
            </div>
          </div>,
          map.getContainer().parentElement!,
        )
      )}
    </>
  );
}
