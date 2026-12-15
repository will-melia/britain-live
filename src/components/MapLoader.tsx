"use client";

import dynamic from "next/dynamic";

// MapLibre needs the browser, so it is never rendered on the server.
const UkMap = dynamic(() => import("./UkMap"), { ssr: false });

export default function MapLoader() {
  return <UkMap />;
}
