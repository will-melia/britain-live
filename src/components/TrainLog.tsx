"use client";

import { useEffect, useRef } from "react";

// Prints the current London trains in the browser console (and the server terminal), once per
// page open.
export default function TrainLog() {
  const sent = useRef(false); // React runs effects twice in dev
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    fetch("/api/trains")
      .then((res) => res.json())
      .then((body: { text?: string; error?: string }) => console.log(body.text ?? `[trains] ${body.error}`))
      .catch((e) => console.warn("[trains] could not load", e));
  }, []);
  return null;
}
