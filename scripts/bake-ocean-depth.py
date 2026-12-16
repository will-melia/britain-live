#!/usr/bin/env python3
"""Bake public/ocean-depth.png: seabed depth shading drawn over the sea on the map.

Run once, by hand. The app ships the PNG and never calls the data source.
Source: NOAA NCEI ETOPO 2022 (15 arc-second), US government work, public domain.
Needs numpy and Pillow.

    curl -g -o etopo.asc "https://coastwatch.pfeg.noaa.gov/erddap/griddap/ETOPO_2022_v1_15s.esriAscii?z%5B(42):4:(66)%5D%5B(-28):4:(16)%5D"
    python3 scripts/bake-ocean-depth.py etopo.asc public/ocean-depth.png
"""

import sys

import numpy as np
from PIL import Image

# Must match DEPTH_CORNERS in src/components/oceanLayer.ts.
WEST, EAST, SOUTH, NORTH = -28.0, 16.0, 42.0, 66.0
WIDTH = 2048


def merc(lat):
    return np.degrees(np.log(np.tan(np.pi / 4 + np.radians(lat) / 2)))


def box_blur(a, r):
    for axis in (0, 1):
        pad = [(r + 1, r) if i == axis else (0, 0) for i in range(2)]
        c = np.cumsum(np.pad(a, pad, mode="edge"), axis=axis, dtype=np.float64)
        n = 2 * r + 1
        a = (np.take(c, range(n, c.shape[axis]), axis) - np.take(c, range(0, c.shape[axis] - n), axis)) / n
    return a


def open_sea(z, limit):
    """Cells deeper than `limit` that connect to the deep Atlantic (drops lochs and inland basins)."""
    water = z < limit
    seen = np.zeros_like(water)
    seen[:, 0] = water[:, 0]
    while True:
        grown = seen.copy()
        grown[1:] |= seen[:-1]
        grown[:-1] |= seen[1:]
        grown[:, 1:] |= seen[:, :-1]
        grown[:, :-1] |= seen[:, 1:]
        grown &= water
        # Sweep along rows and columns as well, so this converges in few passes.
        for axis in (0, 1):
            for step in (1, -1):
                g = np.moveaxis(grown, axis, 0)[::step]
                w = np.moveaxis(water, axis, 0)[::step]
                for i in range(1, g.shape[0]):
                    g[i] |= g[i - 1] & w[i]
        if np.array_equal(grown, seen):
            return seen
        seen = grown


def main(src, dst):
    with open(src) as f:
        head = dict(f.readline().split() for _ in range(6))
        z = np.fromstring(f.read(), sep=" ", dtype=np.float32)
    cols, rows, cell = int(head["ncols"]), int(head["nrows"]), float(head["cellsize"])
    z = z.reshape(rows, cols)  # first row is the northern edge
    west, south = float(head["xllcenter"]), float(head["yllcenter"])

    # Use the shallowest of each 3x3 block, so deep shading stays off the coast.
    p = np.pad(z, 1, mode="edge")
    shallow = np.max([p[y : y + rows, x : x + cols] for y in range(3) for x in range(3)], axis=0)
    sea = box_blur(open_sea(shallow, -8.0).astype(np.float64), 1)

    # Resample to Web Mercator, which is how the map stretches an image.
    height = round(WIDTH * (merc(NORTH) - merc(SOUTH)) / (EAST - WEST))
    lon = WEST + (np.arange(WIDTH) + 0.5) * (EAST - WEST) / WIDTH
    my = merc(NORTH) - (np.arange(height) + 0.5) * (merc(NORTH) - merc(SOUTH)) / height
    lat = np.degrees(2 * np.arctan(np.exp(np.radians(my))) - np.pi / 2)
    fx = np.clip((lon - west) / cell, 0, cols - 1.001)
    fy = np.clip(rows - 1 - (lat - south) / cell, 0, rows - 1.001)

    def sample(a):
        x0, y0 = fx.astype(int), fy.astype(int)
        tx, ty = fx - x0, (fy - y0)[:, None]
        top = a[y0][:, x0] * (1 - tx) + a[y0][:, x0 + 1] * tx
        bot = a[y0 + 1][:, x0] * (1 - tx) + a[y0 + 1][:, x0 + 1] * tx
        return top * (1 - ty) + bot * ty

    depth = np.maximum(0, -sample(box_blur(shallow.astype(np.float64), 1)))
    mask = sample(sea)

    # Depth tint: most of the detail around Britain is in the top 200 m.
    stops = [0, 12, 30, 50, 80, 120, 200, 600, 1500, 3000, 5000]
    alpha = np.interp(depth, stops, [0, 0, 0.10, 0.20, 0.32, 0.43, 0.54, 0.68, 0.79, 0.88, 0.92])
    rgb = np.stack(
        [np.interp(depth, stops, c) for c in zip(*[
            (70, 130, 190), (70, 130, 190), (52, 112, 180), (40, 98, 170), (30, 84, 158), (24, 72, 144),
            (19, 60, 128), (14, 48, 110), (10, 38, 94), (7, 28, 76), (5, 20, 60)])],
        axis=-1,
    )

    # Seabed relief, lit from the north-west. A square root of depth keeps the shallow banks
    # visible next to the much taller shelf edge.
    surface = -np.sqrt(box_blur(depth, 1))
    dy, dx = np.gradient(surface)
    slope = np.clip((dx + dy) * 0.55, -3, 3)
    broad = surface - box_blur(surface, 9)
    relief = np.tanh(slope * 0.9 + broad * 0.22)
    relief *= np.clip((depth - 12) / 25, 0, 1)
    light = np.clip(relief, 0, 1)[..., None]
    dark = np.clip(-relief, 0, 1)[..., None]
    rgb = rgb * (1 - 0.55 * light) + np.array([150, 205, 235]) * 0.55 * light
    rgb = rgb * (1 - 0.6 * dark) + np.array([3, 16, 48]) * 0.6 * dark
    alpha = np.clip(alpha + 0.22 * np.abs(relief), 0, 0.94) * mask

    # Fade out at the edges of the image so no rectangle shows when the map is tilted.
    edge_x = np.clip(np.minimum(np.arange(WIDTH), WIDTH - 1 - np.arange(WIDTH)) / (WIDTH * 0.07), 0, 1)
    edge_y = np.clip(np.minimum(np.arange(height), height - 1 - np.arange(height)) / (height * 0.07), 0, 1)
    alpha *= edge_x[None, :] * edge_y[:, None]

    rgba = np.dstack([rgb, alpha * 255]).round().astype(np.uint8)
    rgba[rgba[..., 3] == 0] = 0
    # Colour and alpha steps of 4 are invisible here and make the file much smaller.
    rgba = (rgba // 4) * 4
    Image.fromarray(rgba, "RGBA").save(dst, optimize=True)
    print(f"wrote {dst}: {WIDTH}x{height}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
