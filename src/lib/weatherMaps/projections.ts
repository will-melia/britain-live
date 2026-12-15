// Map projections for the Met Office grids. Pure maths, no imports, so it runs in the server
// collector and in plain `node` scripts.
//
// - UKV 2km model files use a Lambert azimuthal equal-area grid (parameters are in the NetCDF
//   `lambert_azimuthal_equal_area` variable).
// - The UK radar composite uses the British National Grid (OSGB36 transverse Mercator).
//
// Longitude and latitude are in degrees. Eastings, northings and x, y are in metres.

const RAD = Math.PI / 180;

// ---- Lambert azimuthal equal-area, ellipsoidal (Snyder, Map Projections, eq. 24-xx) ----

export type Laea = {
  forward(lon: number, lat: number): [number, number];
  inverse(x: number, y: number): [number, number];
};

export function makeLaea(opts: {
  lon0: number; // longitude_of_projection_origin
  lat0: number; // latitude_of_projection_origin
  a: number; // semi_major_axis
  b: number; // semi_minor_axis
}): Laea {
  const { a, b } = opts;
  const e2 = 1 - (b * b) / (a * a);
  const e = Math.sqrt(e2);
  const lon0 = opts.lon0 * RAD;
  const phi1 = opts.lat0 * RAD;

  const q = (phi: number) => {
    const s = Math.sin(phi);
    return (1 - e2) * (s / (1 - e2 * s * s) - (1 / (2 * e)) * Math.log((1 - e * s) / (1 + e * s)));
  };
  const qp = q(Math.PI / 2);
  const q1 = q(phi1);
  const beta1 = Math.asin(q1 / qp);
  const Rq = a * Math.sqrt(qp / 2);
  const m1 = Math.cos(phi1) / Math.sqrt(1 - e2 * Math.sin(phi1) ** 2);
  const D = (a * m1) / (Rq * Math.cos(beta1));
  const sb1 = Math.sin(beta1);
  const cb1 = Math.cos(beta1);

  // Authalic latitude back to geodetic latitude (series, accurate to well under a metre).
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const c2 = e2 / 3 + (31 * e4) / 180 + (517 * e6) / 5040;
  const c4 = (23 * e4) / 360 + (251 * e6) / 3780;
  const c6 = (761 * e6) / 45360;

  return {
    forward(lonDeg, latDeg) {
      const phi = latDeg * RAD;
      const dl = lonDeg * RAD - lon0;
      const beta = Math.asin(q(phi) / qp);
      const denom = 1 + sb1 * Math.sin(beta) + cb1 * Math.cos(beta) * Math.cos(dl);
      const B = Rq * Math.sqrt(2 / denom);
      return [
        B * D * Math.cos(beta) * Math.sin(dl),
        (B / D) * (cb1 * Math.sin(beta) - sb1 * Math.cos(beta) * Math.cos(dl)),
      ];
    },
    inverse(x, y) {
      const rho = Math.hypot(x / D, D * y);
      if (rho === 0) return [opts.lon0, opts.lat0];
      const C = 2 * Math.asin(rho / (2 * Rq));
      const sC = Math.sin(C);
      const cC = Math.cos(C);
      const beta = Math.asin(cC * sb1 + (D * y * sC * cb1) / rho);
      const lon = lon0 + Math.atan2(x * sC, D * rho * cb1 * cC - D * D * y * sb1 * sC);
      const phi =
        beta + c2 * Math.sin(2 * beta) + c4 * Math.sin(4 * beta) + c6 * Math.sin(6 * beta);
      return [lon / RAD, phi / RAD];
    },
  };
}

// ---- British National Grid (OSGB36), forward only: lon/lat -> easting/northing ----
// Ordnance Survey "A guide to coordinate systems in Great Britain". WGS84 lon/lat is used as if
// it were OSGB36; the datum shift is under about 100 m, far below the 1 km radar cells.

const OS = {
  a: 6377563.396,
  b: 6356256.909,
  F0: 0.9996012717,
  phi0: 49 * RAD,
  lam0: -2 * RAD,
  N0: -100000,
  E0: 400000,
};

export function lonLatToBng(lonDeg: number, latDeg: number): [number, number] {
  const { a, b, F0, phi0, lam0, N0, E0 } = OS;
  const phi = latDeg * RAD;
  const lam = lonDeg * RAD;
  const e2 = 1 - (b * b) / (a * a);
  const n = (a - b) / (a + b);
  const sin = Math.sin(phi);
  const cos = Math.cos(phi);
  const tan = Math.tan(phi);
  const nu = (a * F0) / Math.sqrt(1 - e2 * sin * sin);
  const rho = (a * F0 * (1 - e2)) / (1 - e2 * sin * sin) ** 1.5;
  const eta2 = nu / rho - 1;
  const dphi = phi - phi0;
  const sphi = phi + phi0;
  const M =
    b *
    F0 *
    ((1 + n + (5 / 4) * n ** 2 + (5 / 4) * n ** 3) * dphi -
      (3 * n + 3 * n ** 2 + (21 / 8) * n ** 3) * Math.sin(dphi) * Math.cos(sphi) +
      ((15 / 8) * n ** 2 + (15 / 8) * n ** 3) * Math.sin(2 * dphi) * Math.cos(2 * sphi) -
      (35 / 24) * n ** 3 * Math.sin(3 * dphi) * Math.cos(3 * sphi));
  const I = M + N0;
  const II = (nu / 2) * sin * cos;
  const III = (nu / 24) * sin * cos ** 3 * (5 - tan ** 2 + 9 * eta2);
  const IIIA = (nu / 720) * sin * cos ** 5 * (61 - 58 * tan ** 2 + tan ** 4);
  const IV = nu * cos;
  const V = (nu / 6) * cos ** 3 * (nu / rho - tan ** 2);
  const VI = (nu / 120) * cos ** 5 * (5 - 18 * tan ** 2 + tan ** 4 + 14 * eta2 - 58 * tan ** 2 * eta2);
  const dl = lam - lam0;
  return [E0 + IV * dl + V * dl ** 3 + VI * dl ** 5, I + II * dl ** 2 + III * dl ** 4 + IIIA * dl ** 6];
}

// ---- Web Mercator helpers (the map's own projection) ----

export const MERC_R = 6378137;

export function mercYToLat(yMerc: number): number {
  return (2 * Math.atan(Math.exp(yMerc / MERC_R)) - Math.PI / 2) / RAD;
}
export function latToMercY(latDeg: number): number {
  return MERC_R * Math.log(Math.tan(Math.PI / 4 + (latDeg * RAD) / 2));
}
export function lonToMercX(lonDeg: number): number {
  return MERC_R * lonDeg * RAD;
}
export function mercXToLon(xMerc: number): number {
  return xMerc / MERC_R / RAD;
}
