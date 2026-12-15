"use client";

import type { Map as MapLibreMap } from "maplibre-gl";
import { pitchForZoom } from "@/lib/config";
import { useEffect, useMemo, useRef, useState } from "react";

// [name, lat, lon, region, population]. GeoNames, CC BY 4.0. Loaded on first use.
type Place = [string, number, number, string, number];

const norm = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

function search(places: { place: Place; key: string }[], query: string): Place[] {
  const q = norm(query);
  if (!q) return [];
  const starts: Place[] = [];
  const contains: Place[] = [];
  // places is already sorted by population, biggest first.
  for (const { place, key } of places) {
    if (key.startsWith(q)) starts.push(place);
    else if (key.includes(q)) contains.push(place);
    if (starts.length >= 6) break;
  }
  return [...starts, ...contains].slice(0, 6);
}

function zoomFor(pop: number) {
  if (pop > 500_000) return 11.5;
  if (pop > 50_000) return 13;
  return 14;
}

export default function MapSearch({ map }: { map: MapLibreMap }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [index, setIndex] = useState<{ place: Place; key: string }[] | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // Load the place list the first time the box is used.
  function ensureLoaded() {
    if (index) return;
    import("@/data/places.json").then((m) => {
      const list = (m.default as Place[]).map((place) => ({ place, key: norm(place[0]) }));
      setIndex(list);
    });
  }

  // "/" or Cmd/Ctrl+K focuses the search box.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const typing = (e.target as HTMLElement)?.matches?.("input, textarea");
      if ((e.key === "/" && !typing) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k")) {
        e.preventDefault();
        input.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const results = useMemo(() => (index ? search(index, query) : []), [index, query]);

  function choose(p: Place) {
    setQuery(p[0]);
    setOpen(false);
    input.current?.blur();
    const zoom = zoomFor(p[4]);
    map.flyTo({ center: [p[2], p[1]], zoom, pitch: pitchForZoom(zoom), duration: 2600, essential: true }, { flight: true });
  }

  const showList = open && query.trim().length > 0;

  return (
    <div className="absolute left-4 top-4 z-30 w-[min(22rem,calc(100%-6.5rem))]">
      <div className="flex items-center gap-2 rounded-2xl bg-neutral-900/70 px-3 shadow-xl shadow-black/30 ring-1 ring-white/10 backdrop-blur-xl focus-within:ring-sky-400/70">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 text-neutral-400" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5" />
          <path d="m20 20-4-4" />
        </svg>
        <input
          ref={input}
          value={query}
          role="combobox"
          aria-expanded={showList}
          aria-controls="place-results"
          aria-label="Search for a place in the UK"
          placeholder="Search a UK town or city"
          autoComplete="off"
          spellCheck={false}
          className="h-10 w-full bg-transparent text-sm text-neutral-100 outline-none placeholder:text-neutral-500"
          onFocus={() => {
            ensureLoaded();
            setOpen(true);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, results.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter" && results[active]) {
              choose(results[active]);
            } else if (e.key === "Escape") {
              setOpen(false);
              input.current?.blur();
            }
          }}
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear search"
            className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-neutral-400 hover:bg-white/10 hover:text-white"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQuery("");
              input.current?.focus();
            }}
          >
            ×
          </button>
        ) : (
          <kbd className="hidden shrink-0 rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] text-neutral-400 sm:block">/</kbd>
        )}
      </div>

      {showList && (
        <ul
          id="place-results"
          role="listbox"
          className="mt-2 overflow-hidden rounded-2xl bg-neutral-900 py-1 shadow-xl shadow-black/30 ring-1 ring-white/10 backdrop-blur-xl"
        >
          {!index && <li className="px-4 py-2.5 text-sm text-neutral-400">Loading places…</li>}
          {index && results.length === 0 && (
            <li className="px-4 py-2.5 text-sm text-neutral-400">No UK place found</li>
          )}
          {results.map((p, i) => (
            <li
              key={`${p[0]}-${p[1]}-${p[2]}`}
              role="option"
              aria-selected={i === active}
              className={`flex cursor-pointer items-baseline justify-between gap-3 px-4 py-2.5 text-sm ${i === active ? "bg-white/10" : ""}`}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(p);
              }}
            >
              <span className="truncate text-neutral-100">{p[0]}</span>
              <span className="shrink-0 text-xs text-neutral-500">{p[3]}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
