"use client";

import { useEffect, useRef } from "react";

// Prints the current London and national trains in the browser console, once per page open.
export default function TrainLog() {
  const sent = useRef(false); // React runs effects twice in dev
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    for (const [url, tag] of [["/api/trains", "[trains]"], ["/api/national-trains", "[national rail]"]]) {
      fetch(url)
        .then((res) => res.json())
        .then((body: { text?: string; error?: string }) => console.log(body.text ?? `${tag} ${body.error}`))
        .catch((e) => console.warn(`${tag} could not load`, e));
    }
  }, []);
  return null;
}
