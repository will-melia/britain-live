"use client";

import * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import type { Ship } from "@/lib/shipsParse";
import { fitPopup } from "./infoCard";
import { CARD_RANK, claimCard } from "./oneCard";
import { KINDS, shipCard } from "./shipCard";
import { SHIPS_MODEL_LAYER, SHIPS_MODEL_MIN_ZOOM, createShipsModelLayer, type ShipsModelLayer } from "./shipsModelLayer";

type ShipsResponse = { ageSec: number; stale: boolean; ships?: Ship[]; error?: string | null };

const REFETCH_MS = 60_000; // re-reads the shared server cache; the server decides when to call upstream
const SOURCE = "ships";

// An arrow pointing north for ships under way, a dot for ships that are still.
function icon(colour: string, moving: boolean): ImageData {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.beginPath();
  if (moving) {
    ctx.moveTo(16, 2);
    ctx.lineTo(25, 28);
    ctx.lineTo(16, 23);
    ctx.lineTo(7, 28);
    ctx.closePath();
  } else {
    ctx.arc(16, 16, 7, 0, Math.PI * 2);
  }
  ctx.fillStyle = colour;
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "#0f172a";
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

const toGeoJson = (ships: Ship[]): GeoJSON.FeatureCollection => ({
  type: "FeatureCollection",
  features: ships.map((s) => {
    const moving = s.course !== null && (s.knots ?? 0) > 0.5;
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: [s.lon, s.lat] },
      properties: { ...s, icon: `ship-${s.kind}-${moving ? "moving" : "still"}`, rotate: moving ? s.course : 0 },
    };
  }),
});

export default function ShipsLayer({ map, visible }: { map: maplibregl.Map; visible: boolean }) {
  const [status, setStatus] = useState("Ships: loading");
  const visibleRef = useRef(visible);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const modelsRef = useRef<ShipsModelLayer | null>(null);

  useEffect(() => {
    visibleRef.current = visible;
    if (!visible) popupRef.current?.remove();
    for (const id of [SOURCE, SHIPS_MODEL_LAYER]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    }
  }, [map, visible]);

  useEffect(() => {
    let cancelled = false;
    let ships: Ship[] = [];

    const draw = () => {
      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE);
      if (source) {
        source.setData(toGeoJson(ships));
        modelsRef.current?.setShips(ships);
        return;
      }
      for (const [kind, { colour }] of Object.entries(KINDS)) {
        for (const moving of [true, false]) {
          const id = `ship-${kind}-${moving ? "moving" : "still"}`;
          if (!map.hasImage(id)) map.addImage(id, icon(colour, moving), { pixelRatio: 1.5 });
        }
      }
      map.addSource(SOURCE, { type: "geojson", data: toGeoJson(ships) });
      map.addLayer({
        id: SOURCE,
        type: "symbol",
        source: SOURCE,
        maxzoom: SHIPS_MODEL_MIN_ZOOM, // the 3D boats take over from here
        layout: {
          visibility: visibleRef.current ? "visible" : "none",
          "icon-image": ["get", "icon"],
          "icon-rotate": ["get", "rotate"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 5, 0.5, 10, 0.8, 15, 1.2],
        },
      });
      const models = createShipsModelLayer();
      modelsRef.current = models;
      map.addLayer(models);
      map.setLayoutProperty(SHIPS_MODEL_LAYER, "visibility", visibleRef.current ? "visible" : "none");
      models.setShips(ships);
    };
    // The terrain source is added in the map's load handler, so it marks a map that is ready.
    const whenReady = () => (map.getSource("terrain") ? draw() : void map.once("load", draw));

    const close = () => void popupRef.current?.remove();
    const onClick = (e: maplibregl.MapLayerMouseEvent) => {
      const ship = e.features?.[0]?.properties as Ship | undefined;
      if (!ship) return;
      // Vector properties drop null values, so look the ship up again.
      openCard(ship.mmsi, e.originalEvent);
    };
    const openCard = (mmsi: number, click: Event) => {
      const full = ships.find((s) => s.mmsi === mmsi);
      if (!full || !claimCard(close, CARD_RANK.ship, click)) return;
      popupRef.current?.remove();
      popupRef.current = new maplibregl.Popup({ className: "card-popup", maxWidth: "none", offset: 14 })
        .setLngLat([full.lon, full.lat])
        .setDOMContent(shipCard(full, Date.now()))
        .addTo(map);
      fitPopup(map, popupRef.current);
    };
    // The 3D boats are not map features, so they are picked from where they were drawn.
    const pickModel = (e: maplibregl.MapMouseEvent) =>
      visibleRef.current && map.getZoom() >= SHIPS_MODEL_MIN_ZOOM ? (modelsRef.current?.pick(e.point.x, e.point.y) ?? null) : null;
    const onModelClick = (e: maplibregl.MapMouseEvent) => {
      const mmsi = pickModel(e);
      if (mmsi !== null) openCard(mmsi, e.originalEvent);
    };
    // Only take back a cursor this layer set, so plane hovering is left alone.
    let overBoat = false;
    const onModelMove = (e: maplibregl.MapMouseEvent) => {
      const over = pickModel(e) !== null;
      if (over) map.getCanvas().style.cursor = "pointer";
      else if (overBoat) map.getCanvas().style.cursor = "";
      overBoat = over;
    };
    map.on("click", onModelClick);
    map.on("mousemove", onModelMove);
    const onEnter = () => (map.getCanvas().style.cursor = "pointer");
    const onLeave = () => (map.getCanvas().style.cursor = "");
    map.on("click", SOURCE, onClick);
    map.on("mouseenter", SOURCE, onEnter);
    map.on("mouseleave", SOURCE, onLeave);

    const load = () =>
      fetch("/api/ships")
        .then((r) => r.json() as Promise<ShipsResponse>)
        .then((d) => {
          if (cancelled) return;
          if (!d.ships) {
            setStatus(`Ships: no data (${d.error ?? "unknown"})`);
            return;
          }
          ships = d.ships;
          whenReady();
          const age = d.ageSec < 90 ? `${d.ageSec} s` : `${Math.round(d.ageSec / 60)} min`;
          setStatus(`${d.ships.length} ships, fetched ${age} ago${d.stale ? " (stale)" : ""}`);
        })
        .catch((e) => {
          console.warn("[ships] failed", e);
          if (!cancelled) setStatus("Ships: failed to load");
        });

    load();
    const refetch = setInterval(load, REFETCH_MS);
    return () => {
      cancelled = true;
      clearInterval(refetch);
      popupRef.current?.remove();
      map.off("load", draw);
      map.off("click", SOURCE, onClick);
      map.off("mouseenter", SOURCE, onEnter);
      map.off("mouseleave", SOURCE, onLeave);
      map.off("click", onModelClick);
      map.off("mousemove", onModelMove);
      if (modelsRef.current && map.getLayer(SHIPS_MODEL_LAYER)) map.removeLayer(SHIPS_MODEL_LAYER);
      modelsRef.current = null;
    };
  }, [map]);

  if (!visible) return null;
  const link = "underline";
  return (
    <div className="mt-1 max-w-52 border-t border-white/10 pt-1 text-xs">
      <div>{status}</div>
      <div className="text-neutral-400">
        <a className={link} href="https://openwaters.io/ais/" target="_blank" rel="noreferrer">
          Open Waters AIS
        </a>{" "}
        (volunteer data ODbL). Data:{" "}
        <a className={link} href="https://www.aishub.net" target="_blank" rel="noreferrer">
          AISHub contributors
        </a>
        . BarentsWatch, Norwegian Coastal Administration (NLOD 2.0). Not for navigation.
      </div>
    </div>
  );
}
