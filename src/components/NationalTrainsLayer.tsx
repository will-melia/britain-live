"use client";

import type * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MovingNationalTrain } from "@/app/api/national-trains/positions/route";
import { NWR_MOVEMENTS } from "@/lib/feeds";
import type { LonLat } from "@/lib/rail/position";
import { moveOnLeg, TRAIN_TICK_MS, type Furthest } from "@/lib/trainMotion";
import { nationalModel, type TrainModel } from "@/lib/trainModels";
import { KINDS, nationalTrainCard } from "./nationalTrainCard";
import { CARD_RANK, claimCard } from "./oneCard";
import { createTrainModelLayer, TRAIN_MODEL_MIN_ZOOM, type TrainDraw, type TrainModelLayer } from "./trainModelLayer";

type Response = {
  ageSec?: number; // since the newest report from the feed
  trains?: MovingNationalTrain[];
  paths?: Record<string, LonLat[]>;
  unplaced?: number;
  error?: string | null;
};

const REFETCH_MS = 30_000; // re-reads what the server has collected; never calls Network Rail
const SOURCE = "national-trains";
const FAR_SOURCE = `${SOURCE}-far`; // icons that give way to 3D models closer in
const MODEL_LAYER = `${SOURCE}-3d`;
const CARD_GAP_PX = 22;
const EDGE_PX = 8;
const ARROW_SIZE: maplibregl.ExpressionSpecification = ["interpolate", ["linear"], ["zoom"], 5, 0.3, 8, 0.5, 13, 1];

// As on the London layer, arrows sit a little to the left of the way they run, so that two
// passing in opposite directions do not hide each other. More at one station line up further out.
const SLOTS = 8;
const offsetX = (slot: number) => -(5 + slot * 13);
const OFFSET = [
  "case",
  ["==", ["get", "bearing"], null],
  ["literal", [0, 0]],
  [
    "match",
    ["get", "slot"],
    ...Array.from({ length: SLOTS - 1 }, (_, i) => [i + 1, ["literal", [offsetX(i + 1), 0]]]).flat(),
    ["literal", [offsetX(0), 0]],
  ],
] as unknown as maplibregl.ExpressionSpecification;

function marker(colour: string, arrow: boolean): ImageData {
  const size = 40;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.beginPath();
  if (arrow) {
    // The London arrow's shape. Points north as drawn; the map turns it.
    ctx.moveTo(20, 3);
    ctx.lineTo(34, 35);
    ctx.lineTo(20, 28);
    ctx.lineTo(6, 35);
    ctx.closePath();
  } else {
    ctx.arc(20, 20, 10, 0, Math.PI * 2);
  }
  ctx.fillStyle = colour;
  ctx.lineJoin = "round";
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = "#ffffff";
  ctx.fill();
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

// model is set only where the train can be drawn in 3D: with a known stretch of track.
type Placed = MovingNationalTrain & {
  at: LonLat;
  heading: number | null;
  slot: number;
  model: TrainModel | null;
  coords: LonLat[] | null;
  fraction: number;
};

type Fetched = { trains: MovingNationalTrain[]; paths: Record<string, LonLat[]>; receivedAt: number };

// Where every train has got to now.
function moveTrains(data: Fetched, furthest: Furthest): Placed[] {
  const elapsed = (performance.now() - data.receivedAt) / 1000;
  const taken = new Map<string, number>();
  return data.trains.map((t) => {
    let at: LonLat = [t.lon, t.lat];
    let heading: number | null = null;
    let fraction = 0;
    const coords = (t.leg && data.paths[t.leg.path]) || null;
    if (t.leg && coords) {
      const point = moveOnLeg(t.key, t.leg, coords, t.dueSec, elapsed, furthest);
      [at, heading, fraction] = [point.at, point.bearing, point.fraction];
    }
    const way = heading === null ? "" : Math.round(heading / 45) % 8;
    const place = `${at[0].toFixed(4)},${at[1].toFixed(4)},${way}`;
    const n = taken.get(place) ?? 0;
    taken.set(place, n + 1);
    const model = coords ? nationalModel(t.kind, t.headcode) : null;
    return { ...t, at, heading, slot: n % SLOTS, model, coords, fraction };
  });
}

// Passenger trains keep the model's own colours; the others are tinted like their arrows.
const toModels = (trains: Placed[]): TrainDraw[] =>
  trains.flatMap(({ key, kind, model, coords, fraction, slot }) =>
    model && coords
      ? [{ key, model, coords, fraction, slot, tint: kind === "passenger" ? undefined : KINDS[kind].colour }]
      : [],
  );

const toGeoJson = (trains: Placed[]): GeoJSON.FeatureCollection => ({
  type: "FeatureCollection",
  features: trains.map((t) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: t.at },
    properties: {
      key: t.key,
      slot: t.slot,
      model: t.model !== null,
      bearing: t.heading,
      icon: `nr-${t.heading === null ? "dot" : "arrow"}-${t.kind}`,
    },
  })),
});

// Each National Rail train in Great Britain: waiting at its station, or where it is estimated to be
// on the track beyond it, pointing the way the line runs there. An arrow from far off, a 3D train
// close in. Click one for its details.
export default function NationalTrainsLayer({ map, visible }: { map: maplibregl.Map; visible: boolean }) {
  const [status, setStatus] = useState("National Rail: loading");
  const visibleRef = useRef(visible);
  const [data, setData] = useState<{ trains: Placed[]; at: number }>({ trains: [], at: 0 });
  const trainsRef = useRef<Placed[]>([]);
  const fetchedRef = useRef<Fetched | null>(null);
  const furthestRef = useRef<Furthest>(new Map());
  const modelsRef = useRef<TrainModelLayer | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  useEffect(() => {
    visibleRef.current = visible;
    for (const id of [SOURCE, FAR_SOURCE, MODEL_LAYER])
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
  }, [map, visible]);

  useEffect(() => {
    let cancelled = false;

    const draw = () => {
      if (cancelled) return;
      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE);
      if (source) {
        modelsRef.current?.setTrains(toModels(trainsRef.current));
        return void source.setData(toGeoJson(trainsRef.current));
      }
      for (const [kind, { colour }] of Object.entries(KINDS)) {
        for (const shape of ["arrow", "dot"]) {
          const name = `nr-${shape}-${kind}`;
          if (!map.hasImage(name)) map.addImage(name, marker(colour, shape === "arrow"), { pixelRatio: 2 });
        }
      }
      map.addSource(SOURCE, { type: "geojson", data: toGeoJson(trainsRef.current) });
      const icons: Omit<maplibregl.SymbolLayerSpecification, "id"> = {
        type: "symbol",
        source: SOURCE,
        layout: {
          visibility: visibleRef.current ? "visible" : "none",
          "icon-image": ["get", "icon"],
          "icon-size": ARROW_SIZE,
          "icon-offset": OFFSET,
          "icon-rotate": ["coalesce", ["get", "bearing"], 0],
          "icon-rotation-alignment": "map",
          "icon-pitch-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      };
      map.addLayer({ ...icons, id: SOURCE, filter: ["!", ["get", "model"]] });
      map.addLayer({ ...icons, id: FAR_SOURCE, filter: ["get", "model"], maxzoom: TRAIN_MODEL_MIN_ZOOM });
      modelsRef.current = createTrainModelLayer(MODEL_LAYER);
      map.addLayer(modelsRef.current);
      map.setLayoutProperty(MODEL_LAYER, "visibility", visibleRef.current ? "visible" : "none");
      modelsRef.current.setTrains(toModels(trainsRef.current));
    };
    // The terrain source is added in the map's load handler, so it marks a map that is ready.
    const whenReady = () => (map.getSource("terrain") ? draw() : void map.once("load", draw));

    const load = () =>
      fetch("/api/national-trains/positions")
        .then((r) => r.json() as Promise<Response>)
        .then((d) => {
          if (cancelled) return;
          if (!d.trains) {
            setStatus(`National Rail: no data (${d.error ?? "unknown"})`);
            return;
          }
          // Overground and Elizabeth line trains are left to the London layer.
          const operators: readonly string[] = NWR_MOVEMENTS.tflOperators;
          const trains = d.trains
            .filter((t) => !operators.includes(t.toc))
            .sort((a, b) => a.key.localeCompare(b.key));
          fetchedRef.current = { trains, paths: d.paths ?? {}, receivedAt: performance.now() };
          trainsRef.current = moveTrains(fetchedRef.current, furthestRef.current);
          whenReady();
          setData({ trains: trainsRef.current, at: Date.now() });
          const count = trainsRef.current.length.toLocaleString("en-GB");
          const waiting = d.unplaced ? `, ${d.unplaced} not yet seen at a station` : "";
          const age = d.ageSec ?? 0;
          const latest = `, latest report ${age < 90 ? `${age} s` : `${Math.round(age / 60)} min`} ago`;
          setStatus(`${count} National Rail trains${latest}${waiting}${d.error ? " (feed interrupted)" : ""}`);
        })
        .catch((e) => {
          console.warn("[national rail] could not load positions", e);
          if (!cancelled) setStatus("National Rail: failed to load");
        });

    load();
    const refetch = setInterval(load, REFETCH_MS);
    const tick = setInterval(() => {
      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE);
      if (!source || !fetchedRef.current || !visibleRef.current) return;
      trainsRef.current = moveTrains(fetchedRef.current, furthestRef.current);
      source.setData(toGeoJson(trainsRef.current));
      modelsRef.current?.setTrains(toModels(trainsRef.current));
    }, TRAIN_TICK_MS);
    return () => {
      cancelled = true;
      clearInterval(refetch);
      clearInterval(tick);
      map.off("load", draw);
      if (modelsRef.current && map.getLayer(MODEL_LAYER)) map.removeLayer(MODEL_LAYER);
      modelsRef.current = null;
    };
  }, [map]);

  // Click an arrow to see its details; click empty map to close.
  useEffect(() => {
    const close = () => setSelectedKey(null);
    const at = (point: maplibregl.Point): string | undefined => {
      if (!visibleRef.current) return undefined;
      const layers = [SOURCE, FAR_SOURCE].filter((id) => map.getLayer(id));
      const icon = layers.length ? map.queryRenderedFeatures(point, { layers })[0] : undefined;
      // The 3D trains are not map features, so they are picked from where they were drawn.
      const model = map.getZoom() >= TRAIN_MODEL_MIN_ZOOM ? modelsRef.current?.pick(point.x, point.y) : null;
      return (icon?.properties.key as string | undefined) ?? model ?? undefined;
    };
    const onClick = (e: maplibregl.MapMouseEvent) => {
      const key = at(e.point);
      if (!key) close();
      else if (claimCard(close, CARD_RANK.train, e.originalEvent)) setSelectedKey(key);
    };
    // Only take back a cursor this layer set, so hovering over other things is left alone.
    let over = false;
    const onMove = (e: maplibregl.MapMouseEvent) => {
      const found = at(e.point) !== undefined;
      if (found) map.getCanvas().style.cursor = "pointer";
      else if (over) map.getCanvas().style.cursor = "";
      over = found;
    };
    map.on("click", onClick);
    map.on("mousemove", onMove);
    return () => {
      map.off("click", onClick);
      map.off("mousemove", onMove);
    };
  }, [map]);

  const selected = data.trains.find((t) => t.key === selectedKey) ?? null;

  // Keep the ring on the arrow and the card beside it while the map moves.
  const anchorRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const card = cardRef.current;
    // The latest place, which has moved on since the card was drawn.
    const train = trainsRef.current.find((t) => t.key === selectedKey);
    if (!anchor || !card || !train) return;
    const zoom = map.getZoom();
    const scale = zoom < 8 ? 0.3 + (Math.max(zoom - 5, 0) / 3) * 0.2 : Math.min(0.5 + ((zoom - 8) / 5) * 0.5, 1);
    const out = train.heading === null ? 0 : offsetX(train.slot) * scale;
    // The sideways offset turns with the arrow.
    const turn = (((train.heading ?? 0) - map.getBearing()) * Math.PI) / 180;
    const point = map.project(train.at);
    const drawn = train.model && zoom >= TRAIN_MODEL_MIN_ZOOM ? modelsRef.current?.screenOf(train.key) : null;
    const pos = drawn ?? { x: point.x + out * Math.cos(turn), y: point.y + out * Math.sin(turn) };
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
    const card = nationalTrainCard(selected, selected.heading, Math.round((Date.now() - data.at) / 1000));
    if (shownKey.current === selected.key) card.style.animation = "none";
    shownKey.current = selected.key;
    holder.querySelector(".info-card")?.remove();
    holder.prepend(card);
    place();
  }, [selected, data.at, visible, place]);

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
        <div className="flex flex-wrap gap-x-2">
          {Object.values(KINDS).map(({ colour, label }) => (
            <span key={label}>
              <span style={{ color: colour }}>▲</span> {label}
            </span>
          ))}
        </div>
        <div className="text-neutral-400">
          Contains public sector information licensed under the Open Government Licence v3.0 (Network Rail; NaPTAN,
          Department for Transport). Great Britain only.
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
