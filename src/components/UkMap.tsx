"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import MapControls from "./MapControls";
import MapSearch from "./MapSearch";
import {
  MAP_MAX_PITCH,
  MAP_STYLE_URL,
  START_VIEW,
  TERRAIN_ATTRIBUTION,
  TERRAIN_TILEJSON_URL,
  pitchForZoom,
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
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [roads, setRoads] = useState(true);

  useEffect(() => {
    if (!container.current) return;
    const map = new maplibregl.Map({
      container: container.current,
      style: MAP_STYLE_URL,
      center: START_VIEW.center,
      zoom: START_VIEW.zoom,
      pitch: START_VIEW.pitch,
      bearing: START_VIEW.bearing,
      maxPitch: MAP_MAX_PITCH,
      maxBounds: [-14, 48, 7, 63],
      // Never remove the attribution control (licence requirement).
      attributionControl: {
        compact: false,
        customAttribution: TERRAIN_ATTRIBUTION,
      },
    });

    // Gradual tilt: flat when zoomed out, angled when zoomed in.
    map.on("zoom", () => {
      const target = pitchForZoom(map.getZoom());
      if (Math.abs(map.getPitch() - target) > 0.05) map.setPitch(target);
    });

    map.on("load", () => {
      // Terrain
      map.addSource("terrain", {
        type: "raster-dem",
        url: TERRAIN_TILEJSON_URL,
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

    setMap(map);
    return () => {
      setMap(null);
      map.remove();
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    const apply = () => {
      for (const l of map.getStyle().layers ?? []) {
        if (isRoadLayer(l.id)) map.setLayoutProperty(l.id, "visibility", roads ? "visible" : "none");
      }
    };
    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  }, [map, roads]);

  return (
    <div className="relative h-full w-full">
      <div ref={container} className="h-full w-full" aria-label="Map of Britain" />
      {map && (
        <>
          <MapSearch map={map} />
          <MapControls map={map} />
        </>
      )}
      <label className="absolute left-4 top-[4.25rem] z-10 flex cursor-pointer items-center gap-2 rounded-2xl bg-neutral-900/70 px-3 py-2 text-sm text-neutral-200 shadow-xl shadow-black/30 ring-1 ring-white/10 backdrop-blur-xl">
        <input type="checkbox" checked={roads} onChange={(e) => setRoads(e.target.checked)} />
        Roads
      </label>
    </div>
  );
}
