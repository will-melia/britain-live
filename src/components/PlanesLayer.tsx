"use client";

import type * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isHelicopter } from "@/lib/aircraft";
import { aircraftKind, type AircraftKind } from "@/lib/aircraftKind";
import { MODELS } from "./aircraftModels";
import { CARD_RANK, claimCard } from "./oneCard";
import { planeCard, type Plane } from "./planeCard";
import { PLANES_MODEL_LAYER, createPlanesModelLayer, type PlanesModelLayer } from "./planesModelLayer";

type PlanesResponse = {
  count: number;
  ageSec: number;
  stale: boolean;
  planes: Plane[];
  error?: string;
};

const M_PER_DEG_LAT = 111_320;
// Real pitch is only a few degrees, too little to see from above. Draw it this many times steeper, capped.
const PITCH_EXAGGERATION = 4;
const MAX_PITCH_DEG = 25;
const TICK_MS = 1000 / 3; // planes move 3 times a second
const REFETCH_MS = 60_000; // re-reads the shared server cache; the server decides when adsb.lol is called
const CARD_GAP_PX = 28; // between a plane and its card
const EDGE_PX = 8;

// Dead reckoning: where a plane is now if it kept its reported speed and heading since its position was reported.
type Mover = { lat: number; lon: number; headingDeg: number; speedMs: number | null; altM: number | null; vertRateMs: number | null };

// Climb or descent angle from vertical rate and ground speed, exaggerated so it is visible.
function pitchDeg(p: Mover) {
  if (!p.speedMs || p.vertRateMs === null) return 0;
  const deg = (Math.atan2(p.vertRateMs, p.speedMs) * 180) / Math.PI * PITCH_EXAGGERATION;
  return Math.max(-MAX_PITCH_DEG, Math.min(MAX_PITCH_DEG, deg));
}

// Position and altitude now, if the plane kept its speed, heading and vertical rate since it was reported.
function advance(p: Mover, elapsedSec: number) {
  const altM = p.altM === null ? null : Math.max(0, p.altM + (p.vertRateMs ?? 0) * Math.max(elapsedSec, 0));
  if (!p.speedMs || elapsedSec <= 0) return { lat: p.lat, lon: p.lon, altM };
  const dist = p.speedMs * elapsedSec;
  const h = (p.headingDeg * Math.PI) / 180;
  return {
    altM,
    lat: p.lat + (dist * Math.cos(h)) / M_PER_DEG_LAT,
    lon: p.lon + (dist * Math.sin(h)) / (M_PER_DEG_LAT * Math.cos((p.lat * Math.PI) / 180)),
  };
}

// One 3D model per aircraft (airliner, helicopter and so on) at its reported lat/lon, heading and altitude. Click one for its details.
// Fetched once on load; no movement yet.
export default function PlanesLayer({ map, visible }: { map: maplibregl.Map; visible: boolean }) {
  const [status, setStatus] = useState("Planes: loading");
  // The layer is added after an async fetch, so it reads the latest toggle state from a ref.
  const visibleRef = useRef(visible);
  const layerRef = useRef<PlanesModelLayer | null>(null);
  const [planes, setPlanes] = useState<Plane[]>([]);
  const [ageSec, setAgeSec] = useState(0);
  // Last reported positions, and the performance.now() time they describe (receipt time minus their age).
  const baseRef = useRef<{ t0: number; planes: (Plane & { headingDeg: number; kind: AircraftKind })[] }>({ t0: 0, planes: [] });
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    visibleRef.current = visible;
    if (map.getLayer(PLANES_MODEL_LAYER)) map.setLayoutProperty(PLANES_MODEL_LAYER, "visibility", visible ? "visible" : "none");
  }, [map, visible]);

  useEffect(() => {
    let cancelled = false;
    const styleReady = new Promise<void>((resolve) => {
      if (map.isStyleLoaded()) resolve();
      else map.once("load", () => resolve());
    });

    const load = () =>
      Promise.all([fetch("/api/planes").then((r) => r.json() as Promise<PlanesResponse>), styleReady])
        .then(([d]) => {
          if (cancelled) return;
          if (!d.planes) {
            setStatus(`Planes: no data (${d.error ?? "unknown"})`);
            return;
          }
          // Aircraft with no reported track (mostly parked ones) are not drawn, nor are towers.
          const shownPlanes = d.planes.flatMap((p) => {
            const kind = aircraftKind(p.aircraftType, p.category);
            return kind && typeof p.headingDeg === "number" ? [{ ...p, headingDeg: p.headingDeg, kind }] : [];
          });
          // The positions were already this old when we received them: our server's cache age plus the feed's own.
          const t0 = performance.now() - d.ageSec * 1000;
          baseRef.current = { t0, planes: shownPlanes.map((p) => ({ ...p })) };
          const elapsed = (performance.now() - t0) / 1000;
          const now = shownPlanes.map((p) => {
            const pos = advance(p, elapsed + (p.posAgeSec ?? 0));
            return {
              icao24: p.icao24,
              kind: p.kind,
              lat: pos.lat,
              lon: pos.lon,
              headingDeg: p.headingDeg,
              altM: pos.altM,
              pitchDeg: MODELS[p.kind].pitches ? pitchDeg(p) : 0,
            };
          });
          setPlanes(shownPlanes);
          setAgeSec(d.ageSec);
          let layer = layerRef.current;
          if (!layer) {
            layer = createPlanesModelLayer();
            layerRef.current = layer;
            // No "before" layer: added last, so it draws above everything else on the map.
            map.addLayer(layer);
            map.setLayoutProperty(PLANES_MODEL_LAYER, "visibility", visibleRef.current ? "visible" : "none");
          }
          layer.setPlanes(now);
          const helicopters = shownPlanes.filter((p) => isHelicopter(p.category, p.aircraftType)).length;
          setStatus(
            `Planes: ${shownPlanes.length} shown of ${d.count} (${helicopters} helicopter${helicopters === 1 ? "" : "s"}), data ${d.ageSec}s old, moving by dead reckoning${d.stale ? " (stale)" : ""}`,
          );
        })
        .catch((e) => {
          console.warn("[planes] failed", e);
          if (!cancelled) setStatus("Planes: failed to load");
        });

    load();
    // Reads the shared server cache only, so this does not add upstream calls however many visitors there are.
    const refetch = setInterval(load, REFETCH_MS);
    // Three times a second, move every plane to where its speed and heading say it is now.
    const tick = setInterval(() => {
      const layer = layerRef.current;
      const { t0, planes: base } = baseRef.current;
      if (!layer || !base.length || !visibleRef.current) return;
      const elapsed = (performance.now() - t0) / 1000;
      layer.movePlanes(
        base.map((p) => ({ icao24: p.icao24, ...advance(p, elapsed + (p.posAgeSec ?? 0)) })),
      );
    }, TICK_MS);

    return () => {
      cancelled = true;
      clearInterval(refetch);
      clearInterval(tick);
      if (layerRef.current && map.getLayer(PLANES_MODEL_LAYER)) map.removeLayer(PLANES_MODEL_LAYER);
      layerRef.current = null;
    };
  }, [map]);

  // Click a plane to see its details; click empty map to close.
  useEffect(() => {
    const close = () => setSelectedId(null);
    const onClick = (e: maplibregl.MapMouseEvent) => {
      if (!visibleRef.current) return;
      const id = layerRef.current?.pick(e.point.x, e.point.y) ?? null;
      if (!id) close();
      else if (claimCard(close, CARD_RANK.plane, e.originalEvent)) setSelectedId(id);
    };
    const onMove = (e: maplibregl.MapMouseEvent) => {
      if (!visibleRef.current) return;
      map.getCanvas().style.cursor = layerRef.current?.pick(e.point.x, e.point.y) ? "pointer" : "";
    };
    map.on("click", onClick);
    map.on("mousemove", onMove);
    return () => {
      map.off("click", onClick);
      map.off("mousemove", onMove);
    };
  }, [map]);

  const selected = planes.find((p) => p.icao24 === selectedId) ?? null;

  // Keep the ring on the selected plane and the card beside it while the map moves (direct DOM writes, no re-render).
  const anchorRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const card = cardRef.current;
    if (!anchor || !card || !selectedId) return;
    const pos = layerRef.current?.screenOf(selectedId);
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    if (!pos || pos.x < 0 || pos.y < 0 || pos.x > width || pos.y > height) {
      anchor.style.display = "none";
      return;
    }
    anchor.style.display = "block";
    anchor.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    // To the right of the plane if it fits, otherwise the left, and never past the edge of the map.
    const { offsetWidth: w, offsetHeight: h } = card;
    const side = pos.x + CARD_GAP_PX + w <= width - EDGE_PX ? pos.x + CARD_GAP_PX : pos.x - CARD_GAP_PX - w;
    const clamp = (v: number, max: number) => Math.max(EDGE_PX, Math.min(v, max - EDGE_PX));
    card.style.transform = `translate(${clamp(side, width - w) - pos.x}px, ${clamp(pos.y - h / 2, height - h) - pos.y}px)`;
  }, [map, selectedId]);

  // Draw the card, and again whenever fresh data arrives.
  const shownId = useRef<string | null>(null);
  useEffect(() => {
    const holder = cardRef.current;
    if (!holder || !selected) {
      shownId.current = null;
      return;
    }
    const sinceFetch = (performance.now() - baseRef.current.t0) / 1000;
    const card = planeCard(selected, sinceFetch + (selected.posAgeSec ?? 0));
    // Only animate in when a different aircraft is picked, not on every refresh.
    if (shownId.current === selected.icao24) card.style.animation = "none";
    shownId.current = selected.icao24;
    holder.querySelector(".info-card")?.remove();
    holder.prepend(card);
    place();
  }, [selected, ageSec, visible, place]);

  useEffect(() => {
    map.on("render", place);
    return () => {
      map.off("render", place);
    };
  }, [map, place]);

  if (!visible) return null;

  return (
    <>
      <div className="absolute bottom-8 left-4 z-10 max-w-xs sm:left-[15.5rem] rounded-xl bg-neutral-900/70 px-3 py-2 text-xs text-neutral-200 ring-1 ring-white/10 backdrop-blur-xl">
        <div>{status}</div>
        <div className="text-neutral-400">Aircraft data from adsb.lol, ODbL 1.0.</div>
      </div>
      {selected &&
        // Placed over the map itself: on a phone the status box above sits in a panel that can be closed.
        createPortal(
          <div ref={anchorRef} className="pointer-events-none absolute left-0 top-0 z-40" style={{ display: "none" }}>
            <div className="absolute -left-5 -top-5 h-10 w-10 rounded-full border-2 border-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.7)]" />
            <div ref={cardRef} className="pointer-events-auto absolute left-0 top-0 w-72">
              <button type="button" aria-label="Close aircraft details" className="card-close z-10" onClick={() => setSelectedId(null)}>
                ×
              </button>
            </div>
          </div>,
          map.getContainer().parentElement!,
        )}
    </>
  );
}
