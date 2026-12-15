"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { PLANES_MODEL_LAYER, createPlanesModelLayer, type PlanesModelLayer } from "./planesModelLayer";

type Plane = {
  icao24: string;
  callsign: string | null;
  lat: number;
  lon: number;
  altM: number | null; // metres above sea level, null when the feed gives none
  speedMs: number | null;
  headingDeg: number | null; // direction of travel, degrees clockwise from north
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

// One 3D airliner per aircraft at its reported lat/lon, heading and altitude. Click one for its details.
// Fetched once on load; no movement yet.
export default function PlanesLayer({ map, visible }: { map: maplibregl.Map; visible: boolean }) {
  const [status, setStatus] = useState("Planes: loading");
  // The layer is added after an async fetch, so it reads the latest toggle state from a ref.
  const visibleRef = useRef(visible);
  const layerRef = useRef<PlanesModelLayer | null>(null);
  const [planes, setPlanes] = useState<Plane[]>([]);
  const [ageSec, setAgeSec] = useState(0);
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

    Promise.all([fetch("/api/planes").then((r) => r.json() as Promise<PlanesResponse>), styleReady])
      .then(([d]) => {
        if (cancelled) return;
        if (!d.planes) {
          setStatus(`Planes: no data (${d.error ?? "unknown"})`);
          return;
        }
        console.log(`[planes] ${d.count} aircraft (south circle), data age ${d.ageSec}s${d.stale ? " STALE" : ""}`);
        console.table(d.planes);

        // Aircraft with no reported track (mostly parked ones) are not drawn.
        const moving = d.planes.flatMap((p) =>
          typeof p.headingDeg === "number"
            ? [{ icao24: p.icao24, lat: p.lat, lon: p.lon, headingDeg: p.headingDeg, altM: p.altM }]
            : [],
        );
        setPlanes(d.planes.filter((p) => typeof p.headingDeg === "number"));
        setAgeSec(d.ageSec);
        let layer = layerRef.current;
        if (!layer) {
          layer = createPlanesModelLayer();
          layerRef.current = layer;
          // No "before" layer: added last, so it draws above everything else on the map.
          map.addLayer(layer);
          map.setLayoutProperty(PLANES_MODEL_LAYER, "visibility", visibleRef.current ? "visible" : "none");
        }
        layer.setPlanes(moving);
        const shown = d.planes.filter((p) => typeof p.headingDeg === "number").length;
        setStatus(`Planes: ${shown} shown of ${d.count}, data ${d.ageSec}s old${d.stale ? " (stale)" : ""}`);
      })
      .catch((e) => {
        console.warn("[planes] failed", e);
        if (!cancelled) setStatus("Planes: failed to load");
      });

    return () => {
      cancelled = true;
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
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [map]);

  if (!visible) return null;

  const selected = planes.find((p) => p.icao24 === selectedId) ?? null;

  return (
    <>
      <div className="absolute bottom-8 left-4 z-10 max-w-xs rounded-xl bg-neutral-900/70 px-3 py-2 text-xs text-neutral-200 ring-1 ring-white/10 backdrop-blur-xl">
        <div>{status}</div>
        <div className="text-neutral-400">Aircraft data from adsb.lol, ODbL 1.0.</div>
      </div>
      {selected && (
        <div className="absolute bottom-24 left-4 z-10 w-56 rounded-xl bg-neutral-900/80 px-3 py-2 text-xs text-neutral-200 ring-1 ring-white/10 backdrop-blur-xl">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-white">{selected.callsign ?? selected.icao24}</span>
            <button
              type="button"
              aria-label="Close plane details"
              className="text-neutral-400 hover:text-white"
              onClick={() => setSelectedId(null)}
            >
              ×
            </button>
          </div>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            <dt className="text-neutral-400">Altitude</dt>
            <dd>
              {selected.altM === null
                ? "unknown"
                : `${Math.round(selected.altM * M_TO_FT).toLocaleString("en-GB")} ft (${selected.altM.toLocaleString("en-GB")} m)`}
            </dd>
            <dt className="text-neutral-400">Speed</dt>
            <dd>{selected.speedMs === null ? "unknown" : `${Math.round(selected.speedMs * MS_TO_KT)} kt`}</dd>
            <dt className="text-neutral-400">Heading</dt>
            <dd>{Math.round(selected.headingDeg ?? 0)}°</dd>
            <dt className="text-neutral-400">Data age</dt>
            <dd>{ageSec}s</dd>
          </dl>
        </div>
      )}
    </>
  );
}
