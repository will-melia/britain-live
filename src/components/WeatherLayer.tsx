"use client";

import * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { describeWeather } from "@/lib/weatherCodes";

type City = { name: string; lat: number; lon: number; tempC: number; code: number; isDay: boolean };
type WeatherResponse = { ageSec: number; stale: boolean; cities?: City[]; error?: string };

const REFETCH_MS = 5 * 60_000; // re-reads the shared server cache; the server decides when Open-Meteo is called
// City chips are for the wider view; from this zoom they would sit over the streets.
const HIDE_FROM_ZOOM = 14;

// A small icon + temperature chip floating above each city, drawn as HTML markers.
export default function WeatherLayer({ map, visible }: { map: maplibregl.Map; visible: boolean }) {
  const [status, setStatus] = useState("Weather: loading");
  const markers = useRef<maplibregl.Marker[]>([]);
  const visibleRef = useRef(visible);

  useEffect(() => {
    visibleRef.current = visible;
    const apply = () => {
      for (const m of markers.current) m.getElement().style.display = visible && map.getZoom() < HIDE_FROM_ZOOM ? "" : "none";
    };
    apply();
    map.on("zoom", apply);
    return () => {
      map.off("zoom", apply);
    };
  }, [map, visible]);

  useEffect(() => {
    let cancelled = false;
    const clear = () => {
      markers.current.forEach((m) => m.remove());
      markers.current = [];
    };

    const load = () =>
      fetch("/api/weather")
        .then((r) => r.json() as Promise<WeatherResponse>)
        .then((d) => {
          if (cancelled) return;
          if (!d.cities) {
            setStatus(`Weather: no data (${d.error ?? "unknown"})`);
            return;
          }
          clear();
          for (const c of d.cities) {
            const { icon, label } = describeWeather(c.code, c.isDay);
            const el = document.createElement("div");
            el.className = "weather-chip";
            el.title = `${c.name}: ${label}, ${c.tempC}°C`;
            el.setAttribute("role", "img");
            el.setAttribute("aria-label", `${c.name}: ${label}, ${c.tempC} degrees Celsius`);
            el.style.display = visibleRef.current && map.getZoom() < HIDE_FROM_ZOOM ? "" : "none";
            const i = document.createElement("span");
            i.textContent = icon;
            const t = document.createElement("span");
            t.textContent = `${c.tempC}°`;
            el.append(i, t);
            // Anchored at the bottom, lifted so the chip floats above the city point.
            markers.current.push(
              new maplibregl.Marker({ element: el, anchor: "bottom", offset: [0, -14] }).setLngLat([c.lon, c.lat]).addTo(map),
            );
          }
          const mins = Math.round(d.ageSec / 60);
          setStatus(`Weather: ${d.cities.length} cities, data ${mins} min old${d.stale ? " (stale)" : ""}`);
        })
        .catch((e) => {
          console.warn("[weather] failed", e);
          if (!cancelled) setStatus("Weather: failed to load");
        });

    load();
    const refetch = setInterval(load, REFETCH_MS);
    return () => {
      cancelled = true;
      clearInterval(refetch);
      clear();
    };
  }, [map]);

  if (!visible) return null;
  return (
    <div className="absolute bottom-8 right-4 z-10 max-w-xs rounded-xl bg-neutral-900/70 px-3 py-2 text-xs text-neutral-200 ring-1 ring-white/10 backdrop-blur-xl">
      <div>{status}</div>
      <div className="text-neutral-400">Weather data by Open-Meteo.com, CC BY 4.0, changes noted.</div>
    </div>
  );
}
