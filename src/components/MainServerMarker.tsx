"use client";

import { useEffect } from "react";

// Port 3000 is the merged-main server; branch previews use other ports.
// Marks it with a maroon header and icon so it is easy to tell apart.
export default function MainServerMarker() {
  useEffect(() => {
    if (window.location.port !== "3000") return;
    document.documentElement.dataset.main = "true";
    // Retarget the existing icon links instead of removing React-managed nodes.
    const links = document.querySelectorAll<HTMLLinkElement>("link[rel~='icon']");
    links.forEach((l) => {
      l.href = "/icon-main.svg";
      l.removeAttribute("type");
      l.removeAttribute("sizes");
    });
    if (links.length === 0) {
      const link = document.createElement("link");
      link.rel = "icon";
      link.href = "/icon-main.svg";
      document.head.appendChild(link);
    }
  }, []);
  return null;
}
