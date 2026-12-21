"use client";

import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { darkness, formatLux, lightPhase, luxForElevation, sunElevation } from "@/lib/sun";

export type TimeMode = "live" | "day" | "night";

const timeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const dateFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  weekday: "short",
  day: "numeric",
  month: "short",
});

// Previews jump the clock to a fixed UTC hour on the current UTC date, then let it tick.
const PREVIEW_HOUR_UTC: Record<Exclude<TimeMode, "live">, number> = { day: 12, night: 1 };

function previewOffsetMs(mode: Exclude<TimeMode, "live">, now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), PREVIEW_HOUR_UTC[mode]) - now;
}

// Clock in the corner (UK time) plus the modelled light level at the middle of the map.
// Light comes from the sun's position, not from a sensor: clear sky, no moon, no cloud.
export default function TimeOfDay({
  map,
  mode,
  onModeChange,
  onDarkness,
  onClockOffset,
}: {
  map: MapLibreMap;
  mode: TimeMode;
  onModeChange: (m: TimeMode) => void;
  onDarkness: (d: number) => void;
  // How far the clock shown is from the real time, in ms (0 live), for things that follow the time of day.
  onClockOffset?: (ms: number) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [centre, setCentre] = useState(() => map.getCenter());
  const offset = useRef(0);

  useEffect(() => {
    offset.current = mode === "live" ? 0 : previewOffsetMs(mode, Date.now());
    onClockOffset?.(offset.current);
    const tick = () => setNow(Date.now() + offset.current);
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [mode, onClockOffset]);

  useEffect(() => {
    const onMove = () => setCentre(map.getCenter());
    map.on("moveend", onMove);
    return () => {
      map.off("moveend", onMove);
    };
  }, [map]);

  const date = new Date(now);
  const elevation = sunElevation(date, centre.lat, centre.lng);
  const lux = luxForElevation(elevation);
  const phase = lightPhase(elevation);
  const dark = darkness(elevation);

  useEffect(() => {
    onDarkness(Math.round(dark * 100) / 100);
  }, [dark, onDarkness]);

  const seg = (m: TimeMode, label: string) => (
    <button
      type="button"
      aria-pressed={mode === m}
      onClick={() => onModeChange(m)}
      className={`rounded-lg px-2 py-0.5 text-xs transition focus-visible:outline-2 focus-visible:outline-sky-400 ${
        mode === m ? "bg-white/20 text-white" : "text-neutral-400 hover:text-white"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="time-of-day pointer-events-auto absolute bottom-4 left-4 z-10 w-56 max-sm:bottom-20 rounded-2xl bg-neutral-900/75 px-3 py-2 text-neutral-200 shadow-xl shadow-black/30 ring-1 ring-white/10 backdrop-blur-xl">
      <div className="flex items-baseline justify-between">
        <span className="font-mono text-2xl font-semibold tabular-nums text-white" aria-label="UK time">
          {timeFmt.format(date)}
        </span>
        <span className="text-xs text-neutral-400">{dateFmt.format(date)} UK</span>
      </div>
      <div className="mt-1 flex items-center justify-between text-sm">
        <span>{phase}</span>
        <span className="font-mono tabular-nums">{formatLux(lux)} lux</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/10 max-sm:hidden" aria-hidden="true">
        <div className="h-full rounded-full bg-amber-300/80" style={{ width: `${Math.round((1 - dark) * 100)}%` }} />
      </div>
      <div className="mt-1 flex items-center justify-between text-xs text-neutral-400">
        <span>Sun {elevation.toFixed(1)}°</span>
        <span className="flex gap-1 rounded-xl bg-black/30 p-0.5">
          {seg("live", "Live")}
          {seg("day", "Day")}
          {seg("night", "Night")}
        </span>
      </div>
      <p className="mt-1 text-[10px] leading-tight text-neutral-500">
        {mode === "day" && "Day preview, not the real time. "}
        {mode === "night" && "Night preview, not the real time. "}
        <span className="max-sm:hidden">Modelled from sun position: clear sky, no moon or cloud.</span>
      </p>
    </div>
  );
}
