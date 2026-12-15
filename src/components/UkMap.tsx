"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import { MAP_STYLE_URL, UK_BOUNDS } from "@/lib/config";

maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

export default function UkMap() {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!container.current) return;
    const map = new maplibregl.Map({
      container: container.current,
      style: MAP_STYLE_URL,
      bounds: UK_BOUNDS,
      fitBoundsOptions: { padding: 20 },
      // Never remove the attribution control (licence requirement).
      attributionControl: { compact: false },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    return () => map.remove();
  }, []);

  return <div ref={container} className="h-full w-full" aria-label="Map of Britain" />;
}
