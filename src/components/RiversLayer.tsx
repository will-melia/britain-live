"use client";

import * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { ENV_AGENCY } from "@/lib/feeds";
import type { Flood, RiverLevel } from "@/lib/floodsParse";
import { pitchForZoom } from "@/lib/config";

type RiversResponse = { ageSec: number; stale: boolean; floods?: Flood[]; levels?: RiverLevel[]; error?: string | null };

const REFETCH_MS = 5 * 60_000; // re-reads the shared server cache; the server decides when to call upstream
const NEW_WITHIN_MS = 24 * 3_600_000;
const SOURCE = "river-levels";
const HIT = "river-levels-hit"; // invisible, wider than the dot so it is easy to click

// Flood water icon: a house standing in waves. Static markup only.
const ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11 12 4l8 7"/><path d="M7 9.5V13M17 9.5V13"/><path d="M2 16.5q2.5-2 5 0t5 0 5 0 5 0"/><path d="M2 20.5q2.5-2 5 0t5 0 5 0 5 0"/></svg>`;

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// Popup contents are built with textContent: the text comes from upstream.
function popupContent(title: string, lines: string[]) {
  const root = document.createElement("div");
  root.className = "river-popup";
  const h = document.createElement("strong");
  h.textContent = title;
  root.append(h);
  for (const line of lines) {
    const p = document.createElement("p");
    p.textContent = line;
    root.append(p);
  }
  return root;
}

function floodMarker(flood: Flood) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = `flood-marker flood-marker-${flood.severity}`;
  el.title = `${flood.severityLabel}: ${flood.area}`;
  el.setAttribute("aria-label", el.title);
  el.innerHTML = `<span class="flood-ring"></span><span class="flood-ring"></span><span class="flood-icon">${ICON}</span>`;
  const popup = new maplibregl.Popup({ offset: 22, maxWidth: "300px" }).setDOMContent(
    popupContent(flood.severityLabel, [
      flood.area,
      `${flood.water}${flood.tidal ? " (tidal)" : ""}. Raised ${when(flood.raisedAt)}.`,
      flood.message,
      ENV_AGENCY.attribution,
    ]),
  );
  return new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([flood.lon, flood.lat]).setPopup(popup);
}

const toGeoJson = (levels: RiverLevel[]): GeoJSON.FeatureCollection => ({
  type: "FeatureCollection",
  features: levels.map((l) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [l.lon, l.lat] },
    properties: { ...l },
  })),
});

export default function RiversLayer({ map, visible }: { map: maplibregl.Map; visible: boolean }) {
  const [status, setStatus] = useState("Rivers: loading");
  const [floods, setFloods] = useState<Flood[]>([]);
  const [loadedAt, setLoadedAt] = useState(0);
  const [open, setOpen] = useState(false);
  const markers = useRef(new Map<string, maplibregl.Marker>());
  const visibleRef = useRef(visible);

  useEffect(() => {
    visibleRef.current = visible;
    for (const m of markers.current.values()) {
      m.getElement().style.display = visible ? "" : "none";
      if (!visible) m.getPopup()?.remove();
    }
    for (const id of [SOURCE, HIT]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    }
  }, [map, visible]);

  useEffect(() => {
    let cancelled = false;
    let levels: RiverLevel[] = [];
    const current = markers.current;
    const clear = () => {
      current.forEach((m) => m.remove());
      current.clear();
    };

    // River gauges as small dots, shown once zoomed in.
    const drawLevels = () => {
      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE);
      if (source) {
        source.setData(toGeoJson(levels));
        return;
      }
      map.addSource(SOURCE, { type: "geojson", data: toGeoJson(levels) });
      map.addLayer({
        id: SOURCE,
        type: "circle",
        source: SOURCE,
        minzoom: 8,
        layout: { visibility: visibleRef.current ? "visible" : "none" },
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 2.5, 14, 6],
          "circle-color": "#38bdf8",
          "circle-stroke-color": "#0c4a6e",
          "circle-stroke-width": 1.5,
        },
      });
      map.addLayer({
        id: HIT,
        type: "circle",
        source: SOURCE,
        minzoom: 8,
        layout: { visibility: visibleRef.current ? "visible" : "none" },
        paint: { "circle-radius": 14, "circle-opacity": 0 },
      });
    };
    // The terrain source is added in the map's load handler, so it marks a map that is ready.
    const whenReady = () => (map.getSource("terrain") ? drawLevels() : void map.once("load", drawLevels));

    const onClick = (e: maplibregl.MapLayerMouseEvent) => {
      const l = e.features?.[0]?.properties as RiverLevel | undefined;
      if (!l) return;
      new maplibregl.Popup({ maxWidth: "260px" })
        .setLngLat([l.lon, l.lat])
        .setDOMContent(
          popupContent(l.name, [
            `River gauge on ${l.river}${l.town ? `, near ${l.town}` : ""}.`,
            `Level ${l.value.toFixed(2)} ${l.unit}, measured ${when(l.at)}.`,
            ENV_AGENCY.attribution,
          ]),
        )
        .addTo(map);
    };
    const onEnter = () => (map.getCanvas().style.cursor = "pointer");
    const onLeave = () => (map.getCanvas().style.cursor = "");
    map.on("click", HIT, onClick);
    map.on("mouseenter", HIT, onEnter);
    map.on("mouseleave", HIT, onLeave);

    const load = () =>
      fetch("/api/rivers")
        .then((r) => r.json() as Promise<RiversResponse>)
        .then((d) => {
          if (cancelled) return;
          if (!d.floods || !d.levels) {
            setStatus(`Rivers: no data (${d.error ?? "unknown"})`);
            return;
          }
          const openId = [...current].find(([, m]) => m.getPopup()?.isOpen())?.[0];
          clear();
          // Least severe first, so severe warnings are drawn on top.
          for (const f of [...d.floods].reverse()) {
            const marker = floodMarker(f).addTo(map);
            marker.getElement().style.display = visibleRef.current ? "" : "none";
            current.set(f.id, marker);
          }
          if (openId && visibleRef.current) current.get(openId)?.togglePopup();
          levels = d.levels;
          whenReady();
          setFloods(d.floods);
          setLoadedAt(Date.now());
          const mins = Math.round(d.ageSec / 60);
          setStatus(`${d.levels.length} river gauges, data ${mins} min old${d.stale ? " (stale)" : ""}`);
        })
        .catch((e) => {
          console.warn("[rivers] failed", e);
          if (!cancelled) setStatus("Rivers: failed to load");
        });

    load();
    const refetch = setInterval(load, REFETCH_MS);
    return () => {
      cancelled = true;
      clearInterval(refetch);
      clear();
      map.off("load", drawLevels);
      map.off("click", HIT, onClick);
      map.off("mouseenter", HIT, onEnter);
      map.off("mouseleave", HIT, onLeave);
    };
  }, [map]);

  if (!visible) return null;

  const count = (severity: number) => floods.filter((f) => f.severity === severity).length;
  const flyTo = (f: Flood) => {
    map.flyTo({ center: [f.lon, f.lat], zoom: 11, pitch: pitchForZoom(11), duration: 2200, essential: true }, { flight: true });
    const marker = markers.current.get(f.id);
    if (marker && !marker.getPopup()?.isOpen()) marker.togglePopup();
  };

  return (
    <div className="absolute bottom-10 left-4 z-10 w-72 rounded-xl bg-neutral-900/80 px-3 py-2 text-xs text-neutral-200 ring-1 ring-white/10 backdrop-blur-xl">
      <button type="button" className="flex w-full items-center justify-between gap-2 text-left font-semibold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>
          Floods: {count(1)} severe, {count(2)} warnings, {count(3)} alerts
        </span>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <ul className="my-1 max-h-48 overflow-y-auto">
          {floods.length === 0 && <li className="py-1 text-neutral-400">No flood warnings or alerts in this data.</li>}
          {floods.map((f) => (
            <li key={f.id}>
              <button type="button" className="w-full rounded px-1 py-1 text-left hover:bg-white/10" onClick={() => flyTo(f)}>
                {loadedAt - Date.parse(f.raisedAt) < NEW_WITHIN_MS && <span className="mr-1 rounded bg-sky-600 px-1 font-semibold">New</span>}
                <span className="font-semibold">{f.severityLabel}</span>: {f.area}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div>{status}</div>
      <div className="text-neutral-400">
        England only. Beta data, not for safety-critical use and not an official warning service. Check{" "}
        <a className="underline" href="https://check-for-flooding.service.gov.uk" target="_blank" rel="noreferrer">
          GOV.UK flood warnings
        </a>
        . {ENV_AGENCY.attribution}
      </div>
    </div>
  );
}
