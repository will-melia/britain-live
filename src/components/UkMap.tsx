"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import MapControls from "./MapControls";
import MapSearch from "./MapSearch";
import { MAP_STYLE_URL, START_VIEW, pitchForZoom, TERRAIN_TILEJSON_URL, UK_BOUNDS } from "@/lib/config";

maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

export default function UkMap() {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);

  useEffect(() => {
    if (!container.current) return;
    const map = new maplibregl.Map({
      container: container.current,
      style: MAP_STYLE_URL,
      center: START_VIEW.center,
      zoom: START_VIEW.zoom,
      pitch: START_VIEW.pitch,
      bearing: START_VIEW.bearing,
      maxPitch: 85,
      maxBounds: UK_BOUNDS,
      // Never remove the attribution control (licence requirement).
      attributionControl: { compact: false },
    });

    // Gradual tilt: flat when zoomed out, angled when zoomed in.
    map.on("zoom", () => {
      const target = pitchForZoom(map.getZoom());
      if (Math.abs(map.getPitch() - target) > 0.05) map.setPitch(target);
    });

    map.on("load", () => {
      // Terrain: Mapterhorn elevation tiles (Terrarium). Attribution comes from its tilejson.
      map.addSource("terrain", { type: "raster-dem", url: TERRAIN_TILEJSON_URL });
      map.setTerrain({ source: "terrain", exaggeration: 1.4 });

      // Sky and fog (experimental in MapLibre; fog needs terrain).
      map.setSky({
        "sky-color": "#6fa8dc",
        "horizon-color": "#dbe9f5",
        "fog-color": "#dbe9f5",
        "sky-horizon-blend": 0.6,
        "horizon-fog-blend": 0.7,
        "fog-ground-blend": 0.3,
      });

      // Buildings: colour from the OSM `colour` tag where the tile carries it, plain otherwise.
      // No textures yet.
      map.setPaintProperty("building-3d", "fill-extrusion-color", [
        "coalesce",
        ["to-color", ["get", "colour"], "hsl(35,8%,85%)"],
        "hsl(35,8%,85%)",
      ]);
      map.setPaintProperty("building-3d", "fill-extrusion-opacity", 0.92);
      map.setPaintProperty("building-3d", "fill-extrusion-vertical-gradient", true);
    });
    setMap(map);
    return () => {
      setMap(null);
      map.remove();
    };
  }, []);

  return (
    <div className="relative h-full w-full">
      <div ref={container} className="h-full w-full" aria-label="Map of Britain" />
      {map && (
        <>
          <MapSearch map={map} />
          <MapControls map={map} />
        </>
      )}
    </div>
  );
}
