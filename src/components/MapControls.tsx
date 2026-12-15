"use client";

import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useState } from "react";
import { UK_BOUNDS, pitchForZoom } from "@/lib/config";

const btn =
  "grid h-10 w-10 place-items-center text-neutral-200 transition hover:bg-white/10 hover:text-white active:scale-95 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-400";

function Icon({ children }: { children: React.ReactNode }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export default function MapControls({ map }: { map: MapLibreMap }) {
  const [bearing, setBearing] = useState(map.getBearing());
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);

  useEffect(() => {
    const onRotate = () => setBearing(map.getBearing());
    map.on("rotate", onRotate);
    return () => {
      map.off("rotate", onRotate);
    };
  }, [map]);

  function locate() {
    if (!navigator.geolocation) {
      setLocateError("Location is not available in this browser");
      return;
    }
    setLocating(true);
    setLocateError(null);
    // Browser geolocation only: nothing is sent to any upstream service.
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const { longitude, latitude } = pos.coords;
        const [w, s, e, n] = UK_BOUNDS;
        if (longitude < w || longitude > e || latitude < s || latitude > n) {
          setLocateError("You appear to be outside the UK");
          return;
        }
        map.flyTo({ center: [longitude, latitude], zoom: 14, pitch: pitchForZoom(14), duration: 2200, essential: true }, { flight: true });
      },
      () => {
        setLocating(false);
        setLocateError("Could not get your location");
      },
      { timeout: 10000 },
    );
  }

  return (
    <div className="pointer-events-none absolute right-4 top-4 z-10 flex flex-col items-end gap-2">
      <div className="pointer-events-auto flex flex-col divide-y divide-white/10 overflow-hidden rounded-2xl bg-neutral-900/70 shadow-xl shadow-black/30 ring-1 ring-white/10 backdrop-blur-xl">
        <button type="button" className={btn} aria-label="Zoom in" onClick={() => map.zoomIn()}>
          <Icon><path d="M12 5v14M5 12h14" /></Icon>
        </button>
        <button type="button" className={btn} aria-label="Zoom out" onClick={() => map.zoomOut()}>
          <Icon><path d="M5 12h14" /></Icon>
        </button>
      </div>

      <div className="pointer-events-auto flex flex-col divide-y divide-white/10 overflow-hidden rounded-2xl bg-neutral-900/70 shadow-xl shadow-black/30 ring-1 ring-white/10 backdrop-blur-xl">
        <button
          type="button"
          className={btn}
          aria-label="Reset north"
          title="Reset north"
          onClick={() => map.easeTo({ bearing: 0, duration: 600 })}
        >
          <span style={{ transform: `rotate(${-bearing}deg)` }} className="grid place-items-center">
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3 7 14h10z" fill="#f87171" />
              <path d="M12 21 7 14h10z" fill="currentColor" opacity="0.55" />
            </svg>
          </span>
        </button>
        <button
          type="button"
          className={btn}
          aria-label="Show whole UK"
          title="Show whole UK"
          onClick={() =>
            map.fitBounds(UK_BOUNDS, { padding: 40, bearing: 0, pitch: 0, duration: 2000, essential: true }, { flight: true })
          }
        >
          <Icon>
            <path d="M3 11.5 12 4l9 7.5" />
            <path d="M5.5 10v9.5h13V10" />
          </Icon>
        </button>
        <button
          type="button"
          className={`${btn} ${locating ? "animate-pulse text-sky-400" : ""}`}
          aria-label="Go to my location"
          title="Go to my location"
          onClick={locate}
        >
          <Icon>
            <circle cx="12" cy="12" r="3.5" />
            <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
          </Icon>
        </button>
      </div>

      {locateError && (
        <p
          role="status"
          className="pointer-events-auto rounded-xl bg-neutral-900/80 px-3 py-2 text-xs text-neutral-200 ring-1 ring-white/10 backdrop-blur-xl"
        >
          {locateError}
        </p>
      )}
    </div>
  );
}
