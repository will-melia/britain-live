"use client";

import type { ExpressionSpecification, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useRef } from "react";
import places from "@/data/places.json";
import { ROOFS, setFacadeDarkness } from "./buildingTextures";

// Night look for the map, driven by `dark` (0 = day, 1 = full night).
// Draws a dark wash over the land, then lights: a glow for every place in places.json,
// glowing residential areas, and amber roads. No feed: the places file ships with the app.

type Place = [name: string, lat: number, lon: number, nation: string, population: number];

const DIM = "night-dim";
const CITY_GLOW = "night-city-glow";
const CITY_CORE = "night-city-core";
const URBAN = "night-urban-glow";
const ROAD_MAJOR = "night-road-major";
const ROAD_MINOR = "night-road-minor";
// Plain-coloured building layers. Wall images are redrawn separately by setFacadeDarkness.
const BUILDING = "building-3d";
const TINTED = [BUILDING, ROOFS];

// The city glows are for the wide view: at street level they would be bright blobs over the roads.
const CITY_FADE_ZOOM = 13;
const CITY_GONE_ZOOM = 15;
// Likewise the orange of built-up land, which is turned down close in so the streets and cars read against it.
const URBAN_FAR = 0.55;
const URBAN_NEAR = 0.14;

const SKY_DAY = { sky: "#8cbfe8", horizon: "#e4eef6", fog: "#dfe7ee" };
const SKY_NIGHT = { sky: "#030814", horizon: "#16223f", fog: "#0a1124" };

function hex(c: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as [number, number, number];
}
function mix(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hex(a);
  const [br, bg, bb] = hex(b);
  const f = (x: number, y: number) => Math.round(x + (y - x) * t);
  return `rgb(${f(ar, br)},${f(ag, bg)},${f(ab, bb)})`;
}

const placeGeoJson = (): GeoJSON.FeatureCollection => ({
  type: "FeatureCollection",
  features: (places as Place[]).map(([name, lat, lon, , pop]) => ({
    type: "Feature",
    properties: { name, pop },
    geometry: { type: "Point", coordinates: [lon, lat] },
  })),
});

// Radius grows with population and with zoom.
function radius(scale: number): ExpressionSpecification {
  const byPop = (z: number): ExpressionSpecification => [
    "interpolate", ["linear"], ["get", "pop"],
    0, 1.5 * z * scale,
    20_000, 4 * z * scale,
    300_000, 12 * z * scale,
    9_000_000, 34 * z * scale,
  ];
  return ["interpolate", ["linear"], ["zoom"], 4, byPop(0.5), 8, byPop(1.4), 12, byPop(3)];
}

export default function NightLayer({ map, dark }: { map: MapLibreMap; dark: number }) {
  const ready = useRef(false);
  const baseColours = useRef(new Map<string, ExpressionSpecification>());
  const darkRef = useRef(dark);

  const apply = useRef((d: number) => {
    if (!ready.current) return;
    const set = (id: string, prop: string, value: unknown) => {
      if (map.getLayer(id)) map.setPaintProperty(id, prop as "fill-opacity", value as never);
    };
    set(DIM, "fill-opacity", d * 0.86);
    const fade = (zoomFrom: number, near: number, zoomTo: number, far: number): ExpressionSpecification => [
      "interpolate", ["linear"], ["zoom"], zoomFrom, near, zoomTo, far,
    ];
    set(CITY_GLOW, "circle-opacity", fade(CITY_FADE_ZOOM, d * 0.5, CITY_GONE_ZOOM, 0));
    set(CITY_CORE, "circle-opacity", fade(CITY_FADE_ZOOM, d * 0.95, CITY_GONE_ZOOM, 0));
    set(URBAN, "fill-opacity", fade(14, d * URBAN_FAR, 16, d * URBAN_NEAR));
    set(ROAD_MAJOR, "line-opacity", d * 0.95);
    set(ROAD_MINOR, "line-opacity", d * 0.6);
    map.setSky({
      "sky-color": mix(SKY_DAY.sky, SKY_NIGHT.sky, d),
      "horizon-color": mix(SKY_DAY.horizon, SKY_NIGHT.horizon, d),
      "fog-color": mix(SKY_DAY.fog, SKY_NIGHT.fog, d),
      "sky-horizon-blend": 0.6,
      "horizon-fog-blend": 0.7,
      "fog-ground-blend": 0.4,
    });
    // Buildings: scale each channel down, keeping a cool tint. Their own colours stay the base.
    const k = 1 - 0.88 * d;
    const c: ExpressionSpecification = ["var", "c"];
    for (const [id, colour] of baseColours.current) {
      if (!map.getLayer(id)) continue;
      map.setPaintProperty(id, "fill-extrusion-color", [
        "let", "c", ["to-rgba", colour],
        ["rgb", ["*", ["at", 0, c], k * 0.85], ["*", ["at", 1, c], k * 0.92], ["*", ["at", 2, c], Math.min(1, k * 1.15)]],
      ] as ExpressionSpecification);
    }
    setFacadeDarkness(map, d);
  });

  useEffect(() => {
    let cancelled = false;
    const init = () => {
      if (cancelled || ready.current) return;
      const before = map.getStyle().layers?.find((l) => l.type === "symbol")?.id;
      for (const id of TINTED) {
        const paint = map.getLayer(id) && map.getPaintProperty(id, "fill-extrusion-color");
        if (paint) baseColours.current.set(id, paint as ExpressionSpecification);
      }

      map.addSource("night-places", { type: "geojson", data: placeGeoJson() });
      map.addSource("night-world", {
        type: "geojson",
        data: {
          type: "Feature",
          properties: {},
          geometry: { type: "Polygon", coordinates: [[[-30, 40], [20, 40], [20, 70], [-30, 70], [-30, 40]]] },
        },
      });
      map.addLayer({ id: DIM, type: "fill", source: "night-world", paint: { "fill-color": "#04091a", "fill-opacity": 0 } }, before);
      map.addLayer(
        {
          id: URBAN, type: "fill", source: "openmaptiles", "source-layer": "landuse", minzoom: 8,
          filter: ["match", ["get", "class"], ["residential", "commercial", "retail", "industrial"], true, false],
          paint: { "fill-color": "#ff9a3c", "fill-opacity": 0 },
        },
        before,
      );
      map.addLayer(
        {
          id: ROAD_MINOR, type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 12,
          filter: ["all", ["!=", ["get", "brunnel"], "tunnel"], ["match", ["get", "class"], ["tertiary", "minor", "service"], true, false]],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#ffc27a",
            "line-opacity": 0,
            "line-width": ["interpolate", ["exponential", 1.4], ["zoom"], 12, 0.4, 16, 2, 19, 6],
          },
        },
        before,
      );
      map.addLayer(
        {
          id: ROAD_MAJOR, type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 5,
          filter: ["all", ["!=", ["get", "brunnel"], "tunnel"], ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary"], true, false]],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#ffb04a",
            "line-opacity": 0,
            "line-width": ["interpolate", ["exponential", 1.4], ["zoom"], 5, 0.5, 10, 1.4, 16, 4, 19, 10],
          },
        },
        before,
      );
      map.addLayer(
        {
          id: CITY_GLOW, type: "circle", source: "night-places", maxzoom: CITY_GONE_ZOOM,
          paint: {
            "circle-color": "#ff9a3c",
            "circle-radius": radius(1.6),
            "circle-blur": 1,
            "circle-opacity": 0,
            "circle-pitch-alignment": "map",
          },
        },
        before,
      );
      map.addLayer(
        {
          id: CITY_CORE, type: "circle", source: "night-places", maxzoom: CITY_GONE_ZOOM,
          paint: {
            "circle-color": "#ffe2a8",
            "circle-radius": radius(0.5),
            "circle-blur": 0.6,
            "circle-opacity": 0,
          },
        },
        before,
      );
      ready.current = true;
      apply.current(darkRef.current);
    };
    if (map.isStyleLoaded() && map.getLayer(BUILDING)) init();
    else map.once("load", init);
    return () => {
      cancelled = true;
    };
  }, [map]);

  useEffect(() => {
    darkRef.current = dark;
    apply.current(dark);
  }, [dark]);

  return null;
}
