"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { WEATHER_AIR_LAYER, createWeatherAirLayer, type WeatherAirLayer } from "./weatherAirLayer";

// Rain radar, fog and cloud pictures drawn on the map. The browser only reads our own cache
// (/api/weather-maps); the Met Office buckets are called by the server collector.

export type WeatherLayerKey = "radar" | "fog" | "cloud";

type Corners = [[number, number], [number, number], [number, number], [number, number]];

type LayerStatus = {
  key: WeatherLayerKey;
  coordinates: Corners;
  kind: "observed" | "model";
  validAt: string;
  runAt: string | null;
  stale: boolean;
  url: string;
  urls?: string[]; // cloud only: packed pictures, three height levels each
  heightsM?: number[]; // cloud only: height of each level
};

type Status = {
  layers: Partial<Record<WeatherLayerKey, LayerStatus>>;
  errors: { radar?: string; model?: string };
  attribution: string;
  licenceUrl: string;
};

// Order shown in the panel.
const ORDER: readonly WeatherLayerKey[] = ["radar", "fog", "cloud"];
const LABEL: Record<WeatherLayerKey, string> = { radar: "Rain radar", fog: "Fog", cloud: "Cloud" };
const POLL_MS = 5 * 60_000; // re-reads our own cache; the server decides when the Met Office is called

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });

function ageText(iso: string, nowMs: number) {
  const min = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 60_000));
  if (min < 60) return `${min} min old`;
  const h = Math.floor(min / 60);
  return `${h} h ${min % 60} min old`;
}

export default function WeatherMapsLayer({
  map,
  enabled,
}: {
  map: maplibregl.Map;
  enabled: Record<WeatherLayerKey, boolean>;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const layerRef = useRef<WeatherAirLayer | null>(null);
  const enabledRef = useRef(enabled);
  const anyOn = enabled.radar || enabled.fog || enabled.cloud;

  // Fetch the status while any weather layer is on; nothing is requested otherwise.
  useEffect(() => {
    if (!anyOn) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/weather-maps", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as Status;
        if (!cancelled) {
          setStatus(body);
          setFailed(false);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    };
    void load();
    const poll = setInterval(load, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      cancelled = true;
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [anyOn]);

  // The pictures float in the air as one three.js layer. Add it when a weather layer is first turned on.
  useEffect(() => {
    if (!status || !anyOn) return;
    const sync = () => {
      let layer = layerRef.current;
      if (!layer) {
        layer = createWeatherAirLayer();
        layerRef.current = layer;
        map.addLayer(layer); // last, so it draws above the terrain, roads and planes
      }
      const { radar, fog, cloud } = status.layers;
      layer.setPictures({
        radar: radar && { url: radar.url, coordinates: radar.coordinates },
        fog: fog && { url: fog.url, coordinates: fog.coordinates },
        cloud: cloud?.urls && cloud.heightsM && { urls: cloud.urls, heightsM: cloud.heightsM, coordinates: cloud.coordinates },
      });
      layer.setEnabled(enabledRef.current);
    };
    if (map.isStyleLoaded()) sync();
    else map.once("idle", sync);
    return () => {
      map.off("idle", sync);
    };
  }, [map, status, anyOn]);

  // Turning layers on and off does not need a refetch.
  useEffect(() => {
    enabledRef.current = enabled;
    layerRef.current?.setEnabled(enabled);
  }, [enabled]);

  useEffect(
    () => () => {
      if (layerRef.current && map.getLayer(WEATHER_AIR_LAYER)) map.removeLayer(WEATHER_AIR_LAYER);
      layerRef.current = null;
    },
    [map],
  );

  if (!anyOn) return null;

  const shown = ORDER.filter((k) => enabled[k]);
  return (
    <div className="mt-2 max-w-64 border-t border-white/10 pt-2 text-xs text-neutral-300">
      {!status && !failed && <p>Loading weather pictures…</p>}
      {failed && !status && <p className="text-amber-300">Weather pictures are not available right now.</p>}
      {status && (
        <ul className="flex flex-col gap-1">
          {shown.map((k) => {
            const l = status.layers[k];
            if (!l) return <li key={k}>{LABEL[k]}: no picture yet</li>;
            return (
              <li key={k}>
                <span className="font-medium text-neutral-100">{LABEL[k]}</span>
                {l.kind === "observed"
                  ? ` · radar at ${time(l.validAt)}`
                  : ` · model forecast for ${time(l.validAt)}${l.runAt ? ` (run ${time(l.runAt)})` : ""}`}
                {` · ${ageText(l.validAt, now)}`}
                {l.stale && <span className="text-amber-300"> · stale</span>}
              </li>
            );
          })}
        </ul>
      )}
      {enabled.radar && (
        <div className="mt-2" aria-label="Rain rate key">
          <div
            className="h-2 rounded-full"
            style={{
              background:
                "linear-gradient(to right, #96cdff, #50a0ff, #286ef5, #1eaf37, #f5e63c, #f5961e, #e8381f, #be19a0)",
            }}
          />
          <div className="mt-0.5 flex justify-between text-[10px] text-neutral-400">
            <span>light</span>
            <span>mm/h</span>
            <span>heavy</span>
          </div>
        </div>
      )}
      {(enabled.fog || enabled.cloud) && (
        <p className="mt-2 text-neutral-400">Fog and cloud are model forecasts, not observations.</p>
      )}
      <p className="mt-2 text-neutral-400">
        Drawn in 3D: rain on a flat sheet 2 km up, fog in the lowest few hundred metres (deeper than real fog so it
        shows), cloud at the model&apos;s heights above ground. Tilt the map to see it.
      </p>
      <p className="mt-2 text-neutral-400">Not for safety-critical use.</p>
      {status && (
        <p className="mt-1 text-neutral-400">
          {status.attribution}{" "}
          <a className="underline" href={status.licenceUrl} target="_blank" rel="noreferrer">
            Licence
          </a>
        </p>
      )}
      {status && (status.errors.radar || status.errors.model) && (
        <p className="mt-1 text-amber-300">The latest update failed; showing the last good picture.</p>
      )}
    </div>
  );
}
