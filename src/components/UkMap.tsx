"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import MapControls from "./MapControls";
import MapSearch from "./MapSearch";
import NightLayer from "./NightLayer";
import { addBuildingTextures } from "./buildingTextures";
import { addOcean } from "./oceanLayer";
import { applyStreetStyle } from "./streetStyle";
import TimeOfDay, { type TimeMode } from "./TimeOfDay";
import NationalTrainsLayer from "./NationalTrainsLayer";
import PlanesLayer from "./PlanesLayer";
import RiversLayer from "./RiversLayer";
import ShipsLayer from "./ShipsLayer";
import TrafficLayer from "./TrafficLayer";
import TrainsLayer from "./TrainsLayer";
import WeatherLayer from "./WeatherLayer";
import WeatherMapsLayer from "./WeatherMapsLayer";
import { keepGroundCache } from "./terrainCache";
import {
  MAP_MAX_PITCH,
  MAP_STYLE_URL,
  START_VIEW,
  TERRAIN_ATTRIBUTION,
  TERRAIN_EXAGGERATION,
  TERRAIN_TILEJSON_URL,
  VERTICAL_SCALE,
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

// Rail layers in the Liberty style (road_major_rail, tunnel_transit_rail, ...). They belong to the
// railway toggle, not the roads toggle.
const isStyleRailLayer = (id: string) => /_(major|transit)_rail/.test(id);
// Layers belonging to the roads toggle (road, bridge, tunnel in the Liberty style, minus rail).
const isRoadLayer = (id: string) => /^(road|bridge|tunnel)_/.test(id) && !isStyleRailLayer(id);

// Our own railway layers, drawn from the same OpenFreeMap vector tiles (no extra feed).
// class=rail is National Rail style track; class=transit is metro, tram and light rail.
// Tunnels are the underground sections (London Underground and other metros, rail tunnels).
const RAIL_LAYERS = [
  "railway-surface",
  "railway-ballast",
  "railway-sleepers",
  "railway-rails",
  "railway-metro",
  "railway-underground",
] as const;
// Closer than this, a surface line is drawn as a track (ballast, sleepers, two rails).
const TRACK_ZOOM = 14;

function addRailLayers(map: maplibregl.Map) {
  const firstSymbol = map.getStyle().layers?.find((l) => l.type === "symbol")?.id;
  const base = { source: "openmaptiles", "source-layer": "transportation", type: "line" as const };
  const layout = { "line-cap": "round" as const, "line-join": "round" as const };
  const notTunnel: maplibregl.ExpressionSpecification = ["!=", ["get", "brunnel"], "tunnel"];
  const width = (min: number, max: number): maplibregl.ExpressionSpecification => [
    "interpolate", ["exponential", 1.4], ["zoom"], 6, min * 0.5, 12, min, 18, max,
  ];
  map.addLayer(
    {
      ...base,
      id: "railway-surface",
      minzoom: 6,
      maxzoom: TRACK_ZOOM,
      filter: ["all", ["==", ["get", "class"], "rail"], notTunnel],
      layout,
      paint: { "line-color": "#7c3a5c", "line-width": width(1.2, 4) },
    },
    firstSymbol,
  );
  // Sizes in pixels grow with the map. Drawn a little wider than life so they read when tilted.
  const grow = (z14: number, z18: number): maplibregl.ExpressionSpecification => [
    "interpolate", ["exponential", 1.6], ["zoom"], TRACK_ZOOM, z14, 18, z18,
  ];
  const track = {
    ...base,
    minzoom: TRACK_ZOOM,
    filter: ["all", ["==", ["get", "class"], "rail"], notTunnel] as maplibregl.FilterSpecification,
    // Butt ends: round caps would turn each sleeper into a dot.
    layout: { "line-cap": "butt" as const, "line-join": "round" as const },
  };
  map.addLayer(
    { ...track, id: "railway-ballast", paint: { "line-color": "#a39a8d", "line-width": grow(5, 22) } },
    firstSymbol,
  );
  map.addLayer(
    {
      ...track,
      id: "railway-sleepers",
      // Dash lengths are multiples of the line width.
      paint: { "line-color": "#4d3b2c", "line-width": grow(4.5, 19), "line-dasharray": [0.18, 0.32] },
    },
    firstSymbol,
  );
  map.addLayer(
    {
      ...track,
      id: "railway-rails",
      paint: { "line-color": "#2f333a", "line-width": grow(0.7, 2), "line-gap-width": grow(1.8, 9) },
    },
    firstSymbol,
  );
  map.addLayer(
    {
      ...base,
      id: "railway-metro",
      minzoom: 10,
      filter: ["all", ["==", ["get", "class"], "transit"], notTunnel],
      layout,
      paint: { "line-color": "#d4351c", "line-width": width(1.2, 4) },
    },
    firstSymbol,
  );
  map.addLayer(
    {
      ...base,
      id: "railway-underground",
      minzoom: 10,
      filter: ["all", ["==", ["get", "brunnel"], "tunnel"], ["match", ["get", "class"], ["rail", "transit"], true, false]],
      layout: { ...layout, "line-cap": "butt" },
      paint: {
        "line-color": "#d4351c",
        "line-opacity": 0.75,
        "line-width": width(1.2, 4),
        "line-dasharray": [2, 1.5],
      },
    },
    firstSymbol,
  );
}

export default function UkMap() {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [roads, setRoads] = useState(true);
  const [railways, setRailways] = useState(true);
  const [planes, setPlanes] = useState(true);
  const [weather, setWeather] = useState(true);
  const [rivers, setRivers] = useState(true);
  const [ships, setShips] = useState(true);
  const [cars, setCars] = useState(true);
  const [trains, setTrains] = useState(true);
  const [nationalTrains, setNationalTrains] = useState(true);
  // Weather pictures start off: nothing is fetched until someone turns one on.
  const [radar, setRadar] = useState(false);
  const [fog, setFog] = useState(false);
  const [cloud, setCloud] = useState(false);
  const [timeMode, setTimeMode] = useState<TimeMode>("live");
  const [dark, setDark] = useState(0);
  const onDarkness = useCallback((d: number) => setDark(d), []);
  const [clockOffset, setClockOffset] = useState(0);
  // Phones only: whether the layer toggles and data cards are open over the map (see .map-panels in globals.css).
  const [panels, setPanels] = useState(false);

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
        // On a phone the weather card is closed by default, so its credit goes here, next to the weather.
        customAttribution: window.matchMedia("(max-width: 639.98px)").matches
          ? [TERRAIN_ATTRIBUTION, "Weather data by Open-Meteo.com, CC BY 4.0, changes noted."]
          : TERRAIN_ATTRIBUTION,
      },
    });

    keepGroundCache(map); // moving icons must not repaint the whole ground (see terrainCache.ts)

    // Gradual tilt: flat when zoomed out, angled when zoomed in.
    // Skipped during programmatic flights: setPitch() would cancel them. Those pass the target pitch themselves.
    map.on("zoom", (e) => {
      if ((e as { flight?: boolean }).flight) return;
      const target = pitchForZoom(map.getZoom());
      if (Math.abs(map.getPitch() - target) > 0.05) map.setPitch(target);
    });

    let stopOcean = () => {};
    map.on("load", () => {
      addRailLayers(map);
      // Terrain
      map.addSource("terrain", {
        type: "raster-dem",
        url: TERRAIN_TILEJSON_URL,
        encoding: "terrarium",
        tileSize: 512,
      });
      map.setTerrain({ source: "terrain", exaggeration: TERRAIN_EXAGGERATION });

      // Darker land: deeper greens and muted base colours so terrain stands out.
      const darken: Record<string, string> = {
        background: "#c9cdc0",
        park: "#6f9a58",
        landcover_wood: "#4f7d42",
        landcover_grass: "#78a35f",
        landuse_residential: "#b8b8b0",
        landuse_pitch: "#8aa872",
        landuse_track: "#8aa872",
        landuse_cemetery: "#86a46c",
      };
      for (const [id, colour] of Object.entries(darken)) {
        if (!map.getLayer(id)) continue;
        const prop = id === "background" ? "background-color" : "fill-color";
        map.setPaintProperty(id, prop, colour);
        if (id === "landuse_residential") map.setPaintProperty(id, "fill-opacity", 0.7);
      }

      stopOcean = addOcean(map);

      // Height-tinted land (lowland dark green -> highland olive/grey) plus hillshade.
      const firstNonFill = map
        .getStyle()
        .layers.find((l) => l.type !== "background" && l.type !== "fill")?.id;
      map.addLayer(
        {
          id: "relief-colour",
          type: "color-relief",
          source: "terrain",
          paint: {
            "color-relief-opacity": 0.6,
            "color-relief-color": [
              "interpolate",
              ["linear"],
              ["elevation"],
              0, "rgba(30,60,35,0)",
              2, "#1f4024",
              100, "#2b5128",
              300, "#46602f",
              500, "#6a6a3c",
              700, "#857a55",
              900, "#9a9179",
              1100, "#b4afa4",
            ],
          },
        },
        firstNonFill,
      );
      map.addLayer(
        {
          id: "relief-shade",
          type: "hillshade",
          source: "terrain",
          paint: {
            "hillshade-exaggeration": 0.7,
            "hillshade-shadow-color": "#10200f",
            "hillshade-highlight-color": "#e8efe0",
            "hillshade-accent-color": "#2a3a22",
          },
        },
        firstNonFill,
      );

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
        map.setPaintProperty("building-3d", "fill-extrusion-height", ["*", VERTICAL_SCALE, ["coalesce", ["get", "render_height"], 0]]);
        map.setPaintProperty("building-3d", "fill-extrusion-base", ["*", VERTICAL_SCALE, ["coalesce", ["get", "render_min_height"], 0]]);
        map.setPaintProperty("building-3d", "fill-extrusion-vertical-gradient", true);
        addBuildingTextures(map);
      }
      applyStreetStyle(map);
    });

    setMap(map);
    return () => {
      setMap(null);
      stopOcean();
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

  useEffect(() => {
    if (!map) return;
    const apply = () => {
      const visibility = railways ? "visible" : "none";
      for (const l of map.getStyle().layers ?? []) {
        if (isStyleRailLayer(l.id) || (RAIL_LAYERS as readonly string[]).includes(l.id)) {
          map.setLayoutProperty(l.id, "visibility", visibility);
        }
      }
    };
    if (map.getLayer("railway-underground")) apply();
    else map.once("load", apply);
  }, [map, railways]);

  return (
    <div className="relative h-full w-full">
      <div ref={container} className="h-full w-full" aria-label="Map of Britain" />
      {map && (
        <>
          <MapSearch map={map} />
          <MapControls map={map} />
          <TimeOfDay map={map} mode={timeMode} onModeChange={setTimeMode} onDarkness={onDarkness} onClockOffset={setClockOffset} />
        </>
      )}
      <button
        type="button"
        aria-expanded={panels}
        aria-controls="map-panels"
        onClick={() => setPanels(!panels)}
        className="absolute left-4 top-[4.25rem] z-10 rounded-2xl bg-neutral-900/80 px-3 py-2 text-left text-sm text-neutral-100 shadow-xl shadow-black/30 ring-1 ring-white/10 backdrop-blur-xl sm:hidden"
      >
        {panels ? "Close" : "Layers & data sources"}
        {cars && !panels && <span className="block text-[10px] uppercase tracking-wide text-neutral-400">Traffic is simulated</span>}
      </button>
      <div id="map-panels" className={panels ? "map-panels map-panels-open" : "map-panels"}>
        {map && <PlanesLayer map={map} visible={planes} />}
        {map && <WeatherLayer map={map} visible={weather} />}
        {map && <RiversLayer map={map} visible={rivers} />}
        {/* Draws nothing itself; kept here so its map layers are added after the three above. */}
        {map && <NightLayer map={map} dark={dark} />}
        <div className="layer-toggles absolute left-4 top-[4.25rem] z-10 flex max-h-[calc(100%-16rem)] flex-col gap-1 overflow-y-auto rounded-2xl bg-neutral-900/70 px-3 py-2 text-sm text-neutral-200 shadow-xl shadow-black/30 ring-1 ring-white/10 backdrop-blur-xl">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={roads} onChange={(e) => setRoads(e.target.checked)} />
            Roads
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={railways} onChange={(e) => setRailways(e.target.checked)} />
            Railways &amp; Underground
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={planes} onChange={(e) => setPlanes(e.target.checked)} />
            Planes &amp; helicopters
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={weather} onChange={(e) => setWeather(e.target.checked)} />
            Weather
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={rivers} onChange={(e) => setRivers(e.target.checked)} />
            Rivers &amp; floods
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={ships} onChange={(e) => setShips(e.target.checked)} />
            Ships
          </label>
          <label className="flex cursor-pointer items-center gap-2" title="Simulated traffic: an illustration, not vehicle positions. Shaped by live London road disruptions (TfL) and typical measured speeds on motorways and main roads (National Highways) where available. Zoom in close to street level.">
            <input type="checkbox" checked={cars} onChange={(e) => setCars(e.target.checked)} />
            Cars
            <span className="text-[10px] uppercase tracking-wide opacity-60">Simulated traffic</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={trains} onChange={(e) => setTrains(e.target.checked)} />
            London trains
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={nationalTrains} onChange={(e) => setNationalTrains(e.target.checked)} />
            National Rail trains
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={radar} onChange={(e) => setRadar(e.target.checked)} />
            Rain radar
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={fog} onChange={(e) => setFog(e.target.checked)} />
            Fog
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={cloud} onChange={(e) => setCloud(e.target.checked)} />
            Cloud
          </label>
          {map && <WeatherMapsLayer map={map} enabled={{ radar, fog, cloud }} />}
          {map && <ShipsLayer map={map} visible={ships} />}
          {map && <TrafficLayer map={map} visible={cars} night={dark} roads={roads} clockOffsetMs={clockOffset} />}
          {map && <TrainsLayer map={map} visible={trains} />}
          {map && <NationalTrainsLayer map={map} visible={nationalTrains} />}
        </div>
      </div>
    </div>
  );
}
