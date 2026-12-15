"use client";

import { IconLayer, LineLayer } from "@deck.gl/layers";
import { MapboxOverlay } from "@deck.gl/mapbox";
import type * as maplibregl from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { TERRAIN_EXAGGERATION } from "@/lib/config";

type Plane = {
  icao24: string;
  callsign: string | null;
  lat: number;
  lon: number;
  altM: number | null; // metres above sea level, null when the feed gives none
  onGround: boolean;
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

// Plane silhouette pointing straight up (north), as a data URL for deck.gl's IconLayer.
function planeIconUrl(): string {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.translate(size / 2, size / 2);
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
  return canvas.toDataURL("image/png");
}

const overlays = new WeakMap<maplibregl.Map, MapboxOverlay>();

// Height drawn on the map: real altitude times the terrain exaggeration.
const drawnAlt = (p: Plane) => (p.altM ?? 0) * TERRAIN_EXAGGERATION;

// Planes at their real altitude over the 3D map (deck.gl, drawn inside the MapLibre scene so hills
// and buildings hide them correctly). Each plane has a thin line down to the ground to show its height.
// Fetched once on load; no movement yet.
export default function PlanesLayer({ map }: { map: maplibregl.Map }) {
  const [status, setStatus] = useState("Planes: loading");
  const [planes, setPlanes] = useState<Plane[]>([]);
  const [ageSec, setAgeSec] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const overlayRef = useRef<MapboxOverlay | null>(null);
  const iconUrl = useMemo(() => (typeof document === "undefined" ? "" : planeIconUrl()), []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/planes")
      .then((r) => r.json() as Promise<PlanesResponse>)
      .then((d) => {
        if (cancelled) return;
        if (!d.planes) {
          setStatus(`Planes: no data (${d.error ?? "unknown"})`);
          return;
        }
        console.log(`[planes] ${d.count} aircraft (south circle), data age ${d.ageSec}s${d.stale ? " STALE" : ""}`);
        // Drawn: has a track, has an altitude. Aircraft with no reported track are mostly parked.
        const shown = d.planes.filter((p) => typeof p.headingDeg === "number" && p.altM !== null);
        setPlanes(shown);
        setAgeSec(d.ageSec);
        setStatus(`Planes: ${shown.length} shown of ${d.count}, data ${d.ageSec}s old${d.stale ? " (stale)" : ""}`);
      })
      .catch((e) => {
        console.warn("[planes] failed", e);
        if (!cancelled) setStatus("Planes: failed to load");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // One deck.gl overlay for the life of the map. It is not removed on cleanup: React Strict Mode runs
  // effects twice, and deck.gl refuses a second overlay on a WebGL context the first one still holds.
  // map.remove() (in UkMap) tears it down with the map.
  useEffect(() => {
    // @deck.gl/mapbox 9.4.2 reads the old map.transform, which MapLibre 6 no longer has (it only
    // needs the map's height in pixels). Remove this shim once deck.gl supports MapLibre 6.
    const legacy = map as unknown as { transform?: { height: number } };
    if (!legacy.transform) {
      Object.defineProperty(legacy, "transform", {
        configurable: true,
        value: {
          get height() {
            return map.getContainer().clientHeight;
          },
        },
      });
    }
    let overlay = overlays.get(map);
    if (!overlay) {
      overlay = new MapboxOverlay({ interleaved: true, layers: [] });
      map.addControl(overlay as unknown as maplibregl.IControl);
      overlays.set(map, overlay);
    }
    overlayRef.current = overlay;
    return () => {
      overlayRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    overlayRef.current?.setProps({
      layers: [
        new LineLayer<Plane>({
          id: "planes-altitude-lines",
          data: planes,
          getSourcePosition: (p) => [p.lon, p.lat, 0],
          getTargetPosition: (p) => [p.lon, p.lat, drawnAlt(p)],
          getColor: [255, 255, 255, 90],
          getWidth: 1,
          widthUnits: "pixels",
        }),
        new IconLayer<Plane>({
          id: "planes-icons",
          data: planes,
          pickable: true,
          iconAtlas: iconUrl,
          iconMapping: { plane: { x: 0, y: 0, width: 64, height: 64, mask: false } },
          getIcon: () => "plane",
          getPosition: (p) => [p.lon, p.lat, drawnAlt(p)],
          // adsb.lol "track" is clockwise from north; deck.gl angles are counter-clockwise.
          getAngle: (p) => -(p.headingDeg ?? 0),
          // Lie flat in the map plane (not facing the camera), so heading stays right when the map turns.
          billboard: false,
          sizeUnits: "meters",
          getSize: 4000,
          sizeMinPixels: 14,
          sizeMaxPixels: 48,
          onClick: (info) => setSelectedId(info.object ? (info.object as Plane).icao24 : null),
        }),
      ],
    });
  }, [planes, iconUrl]);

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
              {Math.round((selected.altM ?? 0) * M_TO_FT).toLocaleString("en-GB")} ft (
              {(selected.altM ?? 0).toLocaleString("en-GB")} m)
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
