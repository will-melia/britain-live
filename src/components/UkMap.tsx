"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import {
  MAP_MAX_PITCH,
  MAP_PITCH,
  MAP_STYLE_URL,
  TERRAIN_ATTRIBUTION,
  UK_BOUNDS,
} from "@/lib/config";

maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

// OpenFreeMap building tiles carry only: colour (OSM building:colour), render_height,
// render_min_height, hide_3d. There is no building type, so the order is
// OSM colour tag first, then a height ramp as fallback.
const BUILDING_COLOUR: maplibregl.ExpressionSpecification = [
  "case",
  ["has", "colour"],
  ["to-color", ["get", "colour"], "#d9d4cc"],
  [
    "interpolate",
    ["linear"],
    ["coalesce", ["get", "render_height"], 6],
    0, "#e6d9c4",
    10, "#d8c3a5",
    25, "#c4a98a",
    60, "#a8a3b0",
    120, "#8791a8",
    250, "#6b7a99",
  ],
];

// Layers belonging to the roads toggle (road, bridge, tunnel, rail in the Liberty style).
const isRoadLayer = (id: string) => /^(road|bridge|tunnel)_/.test(id);

export default function UkMap() {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [roads, setRoads] = useState(true);

  useEffect(() => {
    if (!container.current) return;
    const map = new maplibregl.Map({
      container: container.current,
      style: MAP_STYLE_URL,
      bounds: UK_BOUNDS,
      fitBoundsOptions: { padding: 20, pitch: MAP_PITCH },
      pitch: MAP_PITCH,
      maxPitch: MAP_MAX_PITCH,
      maxBounds: [-14, 48, 7, 63],
      // Never remove the attribution control (licence requirement).
      attributionControl: {
        compact: false,
        customAttribution: TERRAIN_ATTRIBUTION,
      },
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), "top-right");

    map.on("load", () => {
      // Terrain
      map.addSource("terrain", {
        type: "raster-dem",
        url: "https://tiles.mapterhorn.com/tilejson.json",
        encoding: "terrarium",
        tileSize: 512,
      });
      map.setTerrain({ source: "terrain", exaggeration: 1.4 });

      // Sky and fog (experimental in MapLibre; needs terrain)
      map.setSky({
        "sky-color": "#8cbfe8",
        "horizon-color": "#e4eef6",
        "fog-color": "#dfe7ee",
        "sky-horizon-blend": 0.6,
        "horizon-fog-blend": 0.7,
        "fog-ground-blend": 0.4,
      });

      // Buildings coloured by tag, height as fallback.
      if (map.getLayer("building-3d")) {
        map.setPaintProperty("building-3d", "fill-extrusion-color", BUILDING_COLOUR);
        map.setPaintProperty("building-3d", "fill-extrusion-opacity", 0.92);
        map.setPaintProperty("building-3d", "fill-extrusion-vertical-gradient", true);
      }
    });

    return () => {
      mapRef.current = null;
      map.remove();
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      for (const l of map.getStyle().layers ?? []) {
        if (isRoadLayer(l.id)) map.setLayoutProperty(l.id, "visibility", roads ? "visible" : "none");
      }
    };
    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  }, [roads]);

  return (
    <div className="relative h-full w-full">
      <div ref={container} className="h-full w-full" aria-label="Map of Britain" />
      <label className="absolute left-3 top-3 flex items-center gap-2 rounded bg-white/90 px-3 py-1.5 text-sm text-neutral-800 shadow">
        <input type="checkbox" checked={roads} onChange={(e) => setRoads(e.target.checked)} />
        Roads
      </label>
    </div>
  );
}
