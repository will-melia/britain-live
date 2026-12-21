"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import type { Corridor, Incident, SiteProfile } from "@/lib/trafficRealParse";
import { setRaisedBridges } from "./streetStyle";
import { createTrafficLayer, TRAFFIC_LAYER, type TrafficLayer as TrafficModelLayer } from "./trafficModelLayer";

// Simulated cars on the roads, from street level. The cars are an illustration, not vehicle positions: the roads come
// from the map tiles the browser already loads, and the traffic is shaped by two real sources where they have data:
// live road disruptions in London (TfL: slower or shut roads, marked on the map) and typical measured speeds and flows
// on motorways and main roads (National Highways, for this hour of the week). Both come from our own server's caches
// (/api/traffic-real), so this adds no upstream calls however many people look. With no data the cars drive as before.
// London's simulated buses follow real TfL routes, from our server's saved copy (/api/bus-routes, read by the layer).
// `night` is the map clock's darkness, 0 (day) to 1 (full night): headlights, tail lights and a dimmer look follow it.
// While the cars show, road bridges are drawn as raised decks for them to drive on, in place of the map's flat
// bridge roads (which dip with the terrain under them). `roads` is the Roads toggle: the decks follow it.

const INCIDENTS_SOURCE = "traffic-incidents";
const INCIDENTS_LAYER = "traffic-incidents-dot";
const INCIDENTS_POLL_MS = 60_000;
const SPEEDS_POLL_MS = 60 * 60_000;

type IncidentsBody = { incidents: Incident[]; corridors: Corridor[]; fetchedAt: string };
type SpeedsBody = { sites: SiteProfile[]; from: string; to: string };

const incidentGeoJson = (incidents: Incident[]) => ({
  type: "FeatureCollection" as const,
  features: incidents
    .filter((i) => i.closed || i.severity >= 2)
    .map((i) => ({
      type: "Feature" as const,
      geometry: { type: "Point" as const, coordinates: [i.lon, i.lat] },
      properties: { closed: i.closed ? 1 : 0, severity: i.severity, text: i.text },
    })),
});

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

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
  const incidentsRef = useRef<IncidentsBody | null>(null);
  const speedsRef = useRef<SpeedsBody | null>(null);
  const [incidents, setIncidents] = useState<IncidentsBody | null>(null);
  const [speeds, setSpeeds] = useState<SpeedsBody | null>(null);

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
      // Data that arrived before the layer existed.
      if (incidentsRef.current || speedsRef.current)
        layer.setRealTraffic({
          ...(incidentsRef.current ? { incidents: incidentsRef.current.incidents, corridors: incidentsRef.current.corridors } : {}),
          ...(speedsRef.current ? { sites: speedsRef.current.sites } : {}),
        });
      // Real disruptions as small dots: red where the road is shut, amber where it is slowed.
      if (!map.getSource(INCIDENTS_SOURCE))
        map.addSource(INCIDENTS_SOURCE, { type: "geojson", data: incidentGeoJson(incidentsRef.current?.incidents ?? []) });
      if (!map.getLayer(INCIDENTS_LAYER))
        map.addLayer({
          id: INCIDENTS_LAYER,
          type: "circle",
          source: INCIDENTS_SOURCE,
          minzoom: 11,
          layout: { visibility: visibleRef.current ? "visible" : "none" },
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 3, 16, 6],
            "circle-color": ["case", ["==", ["get", "closed"], 1], "#ef4444", "#f59e0b"],
            "circle-opacity": 0.85,
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1.2,
            "circle-stroke-opacity": 0.9,
            "circle-pitch-alignment": "viewport",
          },
        });
    };
    if (map.isStyleLoaded()) add();
    else map.once("load", add);
    return () => {
      map.off("load", add);
      if (map.getLayer(TRAFFIC_LAYER)) map.removeLayer(TRAFFIC_LAYER);
      if (map.getStyle()) {
        if (map.getLayer(INCIDENTS_LAYER)) map.removeLayer(INCIDENTS_LAYER);
        if (map.getSource(INCIDENTS_SOURCE)) map.removeSource(INCIDENTS_SOURCE);
        setRaisedBridges(map, false);
      }
      layerRef.current = null;
    };
  }, [map]);

  // Real traffic, read from our own server while the cars show: disruptions every minute, speeds hourly (the server
  // fetches speeds about once a week). A failed read just leaves what the cars already have.
  useEffect(() => {
    if (!visible) return;
    let stopped = false;
    const readIncidents = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch("/api/traffic-real", { cache: "no-store" });
        if (!res.ok || stopped) return;
        const body = (await res.json()) as IncidentsBody;
        incidentsRef.current = body;
        setIncidents(body);
        layerRef.current?.setRealTraffic({ incidents: body.incidents, corridors: body.corridors });
        (map.getSource(INCIDENTS_SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(incidentGeoJson(body.incidents));
      } catch {
        // Offline or the server is busy: try again next minute.
      }
    };
    const readSpeeds = async () => {
      try {
        const res = await fetch("/api/traffic-real/speeds");
        if (!res.ok || stopped) return;
        const body = (await res.json()) as SpeedsBody;
        speedsRef.current = body;
        setSpeeds(body);
        layerRef.current?.setRealTraffic({ sites: body.sites });
      } catch {
        // Not now.
      }
    };
    void readIncidents();
    void readSpeeds();
    const a = setInterval(readIncidents, INCIDENTS_POLL_MS);
    const b = setInterval(readSpeeds, SPEEDS_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(a);
      clearInterval(b);
    };
  }, [map, visible]);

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
    if (map.getLayer(INCIDENTS_LAYER)) map.setLayoutProperty(INCIDENTS_LAYER, "visibility", visible ? "visible" : "none");
  }, [map, visible]);

  useEffect(() => {
    roadsRef.current = roads;
    layerRef.current?.setDecks(roads);
  }, [roads]);

  if (!visible) return null;

  const live = incidents?.incidents.filter((i) => i.closed || i.severity >= 2).length ?? 0;
  const shaped = [
    incidents ? `${live} live London road disruption${live === 1 ? "" : "s"} (TfL)` : null,
    speeds ? `typical speeds for this hour on motorways and main roads (National Highways, week to ${day(speeds.to)}; their live feed is paused)` : null,
  ].filter(Boolean);

  return (
    <div className="mt-1 max-w-52 border-t border-white/10 pt-1 text-xs">
      <div>
        Simulated traffic, an illustration. In London, buses follow real TfL routes but their positions are made up, not live.{" "}
        {shaped.length ? `Shaped by ${shaped.join(" and ")} where they cover the road.` : "No real traffic data loaded yet."}
      </div>
      {incidents && (
        <div className="text-neutral-400">
          <span className="text-red-400">●</span> road shut <span className="text-amber-400">●</span> slowed
        </div>
      )}
      <div className="text-neutral-400">
        Powered by TfL Open Data. Contains OS data © Crown copyright and database rights 2016 and Geomni UK Map data © and database
        rights [2019].{" "}
        {speeds && "Contains National Highways data © Crown copyright, licensed under the Open Government Licence v3.0."}
      </div>
    </div>
  );
}
