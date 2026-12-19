"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import { createTrafficLayer, TRAFFIC_LAYER } from "./trafficModelLayer";

// Simulated cars on the roads, from street level. Illustration only: there is no live traffic feed, and the
// roads come from the map tiles the browser already loads, so this adds no upstream calls.
export default function TrafficLayer({ map, visible }: { map: maplibregl.Map; visible: boolean }) {
  const visibleRef = useRef(visible);

  useEffect(() => {
    const add = () => {
      if (map.getLayer(TRAFFIC_LAYER)) return;
      const layer = createTrafficLayer();
      // No "before" layer: added last, so cars draw above the roads and take part in the depth test with buildings.
      map.addLayer(layer);
      map.setLayoutProperty(TRAFFIC_LAYER, "visibility", visibleRef.current ? "visible" : "none");
    };
    if (map.isStyleLoaded()) add();
    else map.once("load", add);
    return () => {
      map.off("load", add);
      if (map.getLayer(TRAFFIC_LAYER)) map.removeLayer(TRAFFIC_LAYER);
    };
  }, [map]);

  useEffect(() => {
    visibleRef.current = visible;
    if (map.getLayer(TRAFFIC_LAYER)) map.setLayoutProperty(TRAFFIC_LAYER, "visibility", visible ? "visible" : "none");
  }, [map, visible]);

  return null;
}
