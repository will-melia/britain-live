"use client";

import { useEffect } from "react";

// Port 3000 is the merged-main server; branch previews use other ports.
// Marks it with a maroon header and icon so it is easy to tell apart.
export default function MainServerMarker() {
  useEffect(() => {
    if (window.location.port !== "3000") return;
    document.documentElement.dataset.main = "true";
    document.querySelectorAll("link[rel~='icon']").forEach((l) => l.remove());
    const link = document.createElement("link");
    link.rel = "icon";
    link.href = "/icon-main.svg";
    document.head.appendChild(link);
  }, []);
  return null;
}
