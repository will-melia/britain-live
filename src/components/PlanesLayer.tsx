"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect, useState } from "react";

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

const SOURCE = "planes";
const ICON = "plane-icon";
const ICON_LAYER = "planes-icons";

// Draws a plane silhouette pointing straight up (north), so rotating by the heading is all it needs.
function planeIcon(): ImageData {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const c = size / 2;
  ctx.translate(c, c);
  ctx.beginPath();
  ctx.moveTo(0, -28); // nose
  ctx.lineTo(4, -14);
  ctx.lineTo(26, 2); // right wing tip
  ctx.lineTo(26, 8);
  ctx.lineTo(4, 3);
  ctx.lineTo(3, 18);
  ctx.lineTo(12, 25); // right tailplane
  ctx.lineTo(12, 29);
  ctx.lineTo(0, 25);
  ctx.lineTo(-12, 29);
  ctx.lineTo(-12, 25);
  ctx.lineTo(-3, 18);
  ctx.lineTo(-4, 3);
  ctx.lineTo(-26, 8);
  ctx.lineTo(-26, 2); // left wing tip
  ctx.lineTo(-4, -14);
  ctx.closePath();
  ctx.fillStyle = "#ff3b30";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#ffffff";
  ctx.lineJoin = "round";
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

// One plane icon per aircraft at its reported lat/lon, pointing along its track. Fetched once on load; no movement yet.
export default function PlanesLayer({ map }: { map: maplibregl.Map }) {
  const [status, setStatus] = useState("Planes: loading");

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

        const data: GeoJSON.FeatureCollection = {
          type: "FeatureCollection",
          features: d.planes.map((p) => ({
            type: "Feature",
            // GeoJSON and MapLibre order is [longitude, latitude].
            geometry: { type: "Point", coordinates: [p.lon, p.lat] },
            properties: { icao24: p.icao24, callsign: p.callsign, heading: p.headingDeg },
          })),
        };
        const existing = map.getSource(SOURCE) as maplibregl.GeoJSONSource | undefined;
        if (existing) {
          existing.setData(data);
        } else {
          map.addSource(SOURCE, { type: "geojson", data });
          map.addImage(ICON, planeIcon(), { pixelRatio: 2 });
          const hasHeading: maplibregl.ExpressionSpecification = ["==", ["typeof", ["get", "heading"]], "number"];
          // No "before" layer: added last, so these draw above everything else on the map.
          map.addLayer({
            id: ICON_LAYER,
            type: "symbol",
            source: SOURCE,
            // Aircraft with no reported track (mostly parked ones) are not drawn.
            filter: hasHeading,
            layout: {
              "icon-image": ICON,
              // adsb.lol "track" is clockwise from north, which is also MapLibre's rotate direction.
              "icon-rotate": ["get", "heading"],
              // Rotate relative to north, not the screen, so heading stays right when the map turns.
              "icon-rotation-alignment": "map",
              // Lie flat on the ground when the map is tilted.
              "icon-pitch-alignment": "map",
              "icon-allow-overlap": true,
              "icon-ignore-placement": true,
              "icon-size": ["interpolate", ["linear"], ["zoom"], 5, 0.6, 9, 1, 14, 1.8],
            },
          });
        }
        const shown = d.planes.filter((p) => typeof p.headingDeg === "number").length;
        setStatus(`Planes: ${shown} shown of ${d.count}, data ${d.ageSec}s old${d.stale ? " (stale)" : ""}`);
      })
      .catch((e) => {
        console.warn("[planes] failed", e);
        if (!cancelled) setStatus("Planes: failed to load");
      });

    return () => {
      cancelled = true;
    };
  }, [map]);

  return (
    <div className="absolute bottom-8 left-4 z-10 max-w-xs rounded-xl bg-neutral-900/70 px-3 py-2 text-xs text-neutral-200 ring-1 ring-white/10 backdrop-blur-xl">
      <div>{status}</div>
      <div className="text-neutral-400">Aircraft data from adsb.lol, ODbL 1.0.</div>
    </div>
  );
}
