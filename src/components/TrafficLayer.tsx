"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import { createTrafficLayer, TRAFFIC_LAYER, type TrafficLayer as TrafficModelLayer } from "./trafficModelLayer";

// Simulated cars on the roads, from street level. Illustration only: there is no live traffic feed, and the
// roads come from the map tiles the browser already loads, so this adds no upstream calls.
// `night` is the map clock's darkness, 0 (day) to 1 (full night): headlights, tail lights and a dimmer look follow it.
export default function TrafficLayer({ map, visible, night }: { map: maplibregl.Map; visible: boolean; night: number }) {
  const visibleRef = useRef(visible);
  const nightRef = useRef(night);
  const layerRef = useRef<TrafficModelLayer | null>(null);

  useEffect(() => {
    const add = () => {
      if (map.getLayer(TRAFFIC_LAYER)) return;
      const layer = createTrafficLayer();
      layer.setNight(nightRef.current);
      layerRef.current = layer;
      // No "before" layer: added last, so cars draw above the roads and take part in the depth test with buildings.
      map.addLayer(layer);
      map.setLayoutProperty(TRAFFIC_LAYER, "visibility", visibleRef.current ? "visible" : "none");
    };
    if (map.isStyleLoaded()) add();
    else map.once("load", add);
    return () => {
      map.off("load", add);
      if (map.getLayer(TRAFFIC_LAYER)) map.removeLayer(TRAFFIC_LAYER);
      layerRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    nightRef.current = night;
    layerRef.current?.setNight(night);
  }, [night]);

  useEffect(() => {
    visibleRef.current = visible;
    if (map.getLayer(TRAFFIC_LAYER)) map.setLayoutProperty(TRAFFIC_LAYER, "visibility", visible ? "visible" : "none");
  }, [map, visible]);

  return null;
}
