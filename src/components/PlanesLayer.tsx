"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { aircraftKind, type AircraftKind } from "@/lib/aircraftKind";
import { airlineFromCallsign } from "@/lib/airlines";
import { MODELS } from "./aircraftModels";
import { PLANES_MODEL_LAYER, createPlanesModelLayer, type PlanesModelLayer } from "./planesModelLayer";

type Plane = {
  icao24: string;
  callsign: string | null;
  lat: number;
  lon: number;
  altM: number | null; // metres above sea level, null when the feed gives none
  speedMs: number | null;
  headingDeg: number | null; // direction of travel, degrees clockwise from north
  registration: string | null;
  aircraftType: string | null;
  category?: string | null; // ADS-B emitter category, e.g. A7 for rotorcraft
  vertRateMs: number | null;
  posAgeSec: number | null; // how old the position already was when the server fetched it
};

type PlanesResponse = {
  count: number;
  ageSec: number;
  stale: boolean;
  planes: Plane[];
  error?: string;
};

const M_TO_FT = 3.28084;
const MS_TO_KT = 1.94384;
const M_PER_DEG_LAT = 111_320;
// Real pitch is only a few degrees, too little to see from above. Draw it this many times steeper, capped.
const PITCH_EXAGGERATION = 4;
const MAX_PITCH_DEG = 25;
const TICK_MS = 1000 / 3; // planes move 3 times a second
const REFETCH_MS = 60_000; // re-reads the shared server cache; the server decides when adsb.lol is called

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
          setStatus(
            `Planes: ${shownPlanes.length} shown of ${d.count}, data ${d.ageSec}s old, moving by dead reckoning${d.stale ? " (stale)" : ""}`,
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
    const onClick = (e: maplibregl.MapMouseEvent) => {
      if (!visibleRef.current) return;
      setSelectedId(layerRef.current?.pick(e.point.x, e.point.y) ?? null);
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

  // Keep the box and ring glued to the selected plane while the map moves (direct DOM writes, no re-render).
  const anchorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selectedId) return;
    const place = () => {
      const el = anchorRef.current;
      if (!el) return;
      const pos = layerRef.current?.screenOf(selectedId);
      if (!pos) {
        el.style.display = "none";
        return;
      }
      el.style.display = "block";
      el.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    };
    place();
    map.on("render", place);
    return () => {
      map.off("render", place);
    };
  }, [map, selectedId]);

  if (!visible) return null;

  const selected = planes.find((p) => p.icao24 === selectedId) ?? null;

  return (
    <>
      <div className="absolute bottom-8 left-4 z-10 max-w-xs rounded-xl bg-neutral-900/70 px-3 py-2 text-xs text-neutral-200 ring-1 ring-white/10 backdrop-blur-xl">
        <div>{status}</div>
        <div className="text-neutral-400">Aircraft data from adsb.lol, ODbL 1.0.</div>
      </div>
      {selected && (
        <div ref={anchorRef} className="pointer-events-none absolute left-0 top-0 z-10" style={{ display: "none" }}>
          <div className="absolute -left-5 -top-5 h-10 w-10 rounded-full border-2 border-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.7)]" />
          <div className="pointer-events-auto absolute bottom-7 left-1/2 w-60 -translate-x-1/2 rounded-xl bg-neutral-900/90 text-xs text-neutral-200 shadow-xl ring-1 ring-white/10 backdrop-blur-xl">
            <div className="flex items-center justify-between rounded-t-xl bg-amber-400 px-3 py-1.5 text-neutral-900">
              <span className="text-sm font-bold">{selected.callsign ?? selected.icao24.toUpperCase()}</span>
              <span className="font-medium">{selected.aircraftType ?? ""}</span>
              <button
                type="button"
                aria-label="Close plane details"
                className="ml-2 text-base leading-none hover:opacity-60"
                onClick={() => setSelectedId(null)}
              >
                ×
              </button>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 px-3 py-2">
              {airlineFromCallsign(selected.callsign) && (
                <>
                  <dt className="text-neutral-400">Airline</dt>
                  <dd>{airlineFromCallsign(selected.callsign)}</dd>
                </>
              )}
              <dt className="text-neutral-400">Registration</dt>
              <dd>{selected.registration ?? "unknown"}</dd>
              <dt className="text-neutral-400">Altitude</dt>
              <dd>
                {selected.altM === null
                  ? "unknown"
                  : `${Math.round(selected.altM * M_TO_FT).toLocaleString("en-GB")} ft`}
                {selected.vertRateMs !== null && Math.abs(selected.vertRateMs) >= 0.5
                  ? selected.vertRateMs > 0
                    ? " ▲"
                    : " ▼"
                  : ""}
              </dd>
              <dt className="text-neutral-400">Vertical</dt>
              <dd>
                {selected.vertRateMs === null
                  ? "unknown"
                  : Math.abs(selected.vertRateMs) < 0.5
                    ? "level"
                    : `${selected.vertRateMs > 0 ? "climbing" : "descending"} ${Math.abs(Math.round(selected.vertRateMs * M_TO_FT * 60)).toLocaleString("en-GB")} ft/min`}
              </dd>
              <dt className="text-neutral-400">Speed</dt>
              <dd>{selected.speedMs === null ? "unknown" : `${Math.round(selected.speedMs * MS_TO_KT)} kt`}</dd>
              <dt className="text-neutral-400">Heading</dt>
              <dd>{Math.round(selected.headingDeg ?? 0)}°</dd>
              <dt className="text-neutral-400">Data age</dt>
              <dd>{ageSec}s at last refresh</dd>
            </dl>
            <div className="absolute left-1/2 top-full h-0 w-0 -translate-x-1/2 border-x-8 border-t-8 border-x-transparent border-t-neutral-900/90" />
          </div>
        </div>
      )}
    </>
  );
}
