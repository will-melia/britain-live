"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { PLANES_MODEL_LAYER, createPlanesModelLayer, type PlanesModelLayer } from "./planesModelLayer";

type PlanesResponse = {
  count: number;
  ageSec: number;
  stale: boolean;
  planes: {
    icao24: string;
    callsign: string | null;
    lat: number;
    lon: number;
    headingDeg: number | null; // direction of travel, degrees clockwise from north
  }[];
  error?: string;
};

// One 3D airliner per aircraft at its reported lat/lon, pointing along its track. Fetched once on load; no movement yet.
export default function PlanesLayer({ map, visible }: { map: maplibregl.Map; visible: boolean }) {
  const [status, setStatus] = useState("Planes: loading");
  // The layer is added after an async fetch, so it reads the latest toggle state from a ref.
  const visibleRef = useRef(visible);
  const layerRef = useRef<PlanesModelLayer | null>(null);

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

        const moving = d.planes.flatMap((p) =>
          // Aircraft with no reported track (mostly parked ones) are not drawn.
          typeof p.headingDeg === "number"
            ? [{ icao24: p.icao24, lat: p.lat, lon: p.lon, headingDeg: p.headingDeg }]
            : [],
        );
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

  if (!visible) return null;

  return (
    <div className="absolute bottom-8 left-4 z-10 max-w-xs rounded-xl bg-neutral-900/70 px-3 py-2 text-xs text-neutral-200 ring-1 ring-white/10 backdrop-blur-xl">
      <div>{status}</div>
      <div className="text-neutral-400">Aircraft data from adsb.lol, ODbL 1.0.</div>
    </div>
  );
}
