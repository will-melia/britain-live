"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import { setRaisedBridges } from "./streetStyle";
import { createTrafficLayer, TRAFFIC_LAYER, type TrafficLayer as TrafficModelLayer } from "./trafficModelLayer";

// Simulated cars on the roads, from street level. Illustration only: there is no live traffic feed, and the
// roads come from the map tiles the browser already loads, so this adds no upstream calls.
// `night` is the map clock's darkness, 0 (day) to 1 (full night): headlights, tail lights and a dimmer look follow it.
// While the cars show, road bridges are drawn as raised decks for them to drive on, in place of the map's flat
// bridge roads (which dip with the terrain under them). `roads` is the Roads toggle: the decks follow it.
// `clockOffsetMs` is how far the map's clock is from real time (Day / Night previews): how many cars there are
// follows the time of day and week it shows (see trafficDemand.ts).
export default function TrafficLayer({
  map,
  visible,
  night,
  roads,
  clockOffsetMs,
}: {
  map: maplibregl.Map;
  visible: boolean;
  night: number;
  roads: boolean;
  clockOffsetMs: number;
}) {
  const visibleRef = useRef(visible);
  const roadsRef = useRef(roads);
  const nightRef = useRef(night);
  const clockRef = useRef(clockOffsetMs);
  const layerRef = useRef<TrafficModelLayer | null>(null);

  useEffect(() => {
    const add = () => {
      if (map.getLayer(TRAFFIC_LAYER)) return;
      const layer = createTrafficLayer();
      layer.setNight(nightRef.current);
      layer.setDecks(roadsRef.current);
      layer.setClockOffset(clockRef.current);
      layerRef.current = layer;
      // No "before" layer: added last, so cars draw above the roads and take part in the depth test with buildings.
      map.addLayer(layer);
      map.setLayoutProperty(TRAFFIC_LAYER, "visibility", visibleRef.current ? "visible" : "none");
      setRaisedBridges(map, visibleRef.current);
    };
    if (map.isStyleLoaded()) add();
    else map.once("load", add);
    return () => {
      map.off("load", add);
      if (map.getLayer(TRAFFIC_LAYER)) map.removeLayer(TRAFFIC_LAYER);
      if (map.getStyle()) setRaisedBridges(map, false);
      layerRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    nightRef.current = night;
    layerRef.current?.setNight(night);
  }, [night]);

  useEffect(() => {
    clockRef.current = clockOffsetMs;
    layerRef.current?.setClockOffset(clockOffsetMs);
  }, [clockOffsetMs]);

  useEffect(() => {
    visibleRef.current = visible;
    if (map.getLayer(TRAFFIC_LAYER)) {
      map.setLayoutProperty(TRAFFIC_LAYER, "visibility", visible ? "visible" : "none");
      setRaisedBridges(map, visible);
    }
  }, [map, visible]);

  useEffect(() => {
    roadsRef.current = roads;
    layerRef.current?.setDecks(roads);
  }, [roads]);

  return null;
}
