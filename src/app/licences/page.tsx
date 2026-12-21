import type { Metadata } from "next";
import Link from "next/link";
import { LICENCE_CHECKED } from "@/lib/config";

export const metadata: Metadata = {
  title: "Data sources and licences · Britain Live",
  description: "Where every layer of Britain Live comes from, under which licence, and what the site does and does not promise.",
};

const link = "underline underline-offset-2 hover:text-white";

function A({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a className={link} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

// One entry per model: [what it is, credit]. All are bundled files, no runtime calls.
const MODELS: [string, React.ReactNode][] = [
  ["Airliner", <>“Airplane” by Poly by Google, <A href="https://poly.pizza/m/a3XrQkLNna9">via Poly Pizza</A>, CC BY 3.0. Unchanged.</>],
  ["Wide-body airliner", <>“Airplane” by Poly by Google, <A href="https://poly.pizza/m/8ciDd9k8wha">via Poly Pizza</A>, CC BY 3.0. Recoloured, turned, resized.</>],
  ["Helicopter", <>“Helicopter” by jeremy, <A href="https://poly.pizza/m/eb7b31pjGtQ">via Poly Pizza</A>, CC BY 3.0. Recoloured, turned, resized.</>],
  ["Light aircraft", <>“Small Airplane” by Vojtěch Balák, <A href="https://poly.pizza/m/7cvx6ex-xfL">via Poly Pizza</A>, CC BY 3.0. Recoloured, turned, resized.</>],
  ["Business jet", <>“Jet” by Poly by Google, <A href="https://poly.pizza/m/bgUY8zN2Bq9">via Poly Pizza</A>, CC BY 3.0. Recoloured, turned, resized.</>],
  ["Fighter jet", <>“Jet” by jeremy, <A href="https://poly.pizza/m/6fyLMORhgGK">via Poly Pizza</A>, CC BY 3.0. Recoloured, turned, resized.</>],
  ["Hang glider", <>“Hang glider” by Poly by Google, <A href="https://poly.pizza/m/bIRUD686yoA">via Poly Pizza</A>, CC BY 3.0. Recoloured, turned, resized.</>],
  ["Hot air balloon", <>“Hot Air Balloon” by jeremy, <A href="https://poly.pizza/m/ascrGCCFjFx">via Poly Pizza</A>, CC BY 3.0. Recoloured, turned, resized.</>],
  ["Drone", <>“Drone” by Silly Fear, <A href="https://poly.pizza/m/3Ae_y67lzvd">via Poly Pizza</A>, CC BY 3.0. Recoloured, turned, resized.</>],
  ["Parachute", <>“Parachute” by Poly by Google, <A href="https://poly.pizza/m/2QKxlN6I5VE">via Poly Pizza</A>, CC BY 3.0. Recoloured, turned, resized.</>],
  ["Cargo ship and tanker", <>“Tugboat” by Poly by Google, <A href="https://poly.pizza/m/eEbXA8_6MeJ">via Poly Pizza</A>, CC BY 3.0. Crates removed, pipes added, textures resized.</>],
  ["Passenger ship", <>“Cruise ship” by Poly by Google, <A href="https://poly.pizza/m/dgLCxDWhnZQ">via Poly Pizza</A>, CC BY 3.0. Textures resized.</>],
  ["Fishing boat", <>“Boat” by Poly by Google, <A href="https://poly.pizza/m/d2QPCNGeGp3">via Poly Pizza</A>, CC BY 3.0. Textures resized.</>],
  ["Leisure boat", <>“Sailboat” by Poly by Google, <A href="https://poly.pizza/m/7AOnch2wREC">via Poly Pizza</A>, CC BY 3.0. Textures resized.</>],
  ["Tug", <>“Boat” by Poly by Google, <A href="https://poly.pizza/m/84-DYhLzxNq">via Poly Pizza</A>, CC BY 3.0. Textures resized.</>],
  ["Rescue boat", <>“Houseboat” by Poly by Google, <A href="https://poly.pizza/m/6tC1nYlbK3w">via Poly Pizza</A>, CC BY 3.0. Smoke removed, textures resized.</>],
  ["Naval ship", <>“low poly battleship” by angelo raffaele Catalano, <A href="https://poly.pizza/m/cqV6mUkn7Ow">via Poly Pizza</A>, CC BY 3.0. Textures resized.</>],
  ["Pickup truck", <>“Pickup Truck” by Quaternius, <A href="https://poly.pizza/m/qn4grQgHm8">via Poly Pizza</A>, CC0 1.0. Recoloured, turned, resized.</>],
  ["Trains", <>Train Kit by <A href="https://kenney.nl/assets/train-kit">Kenney</A>, CC0 1.0. Carriages joined.</>],
];

export default function LicencesPage() {
  const h2 = "mt-8 text-base font-semibold text-neutral-100";
  const ul = "mt-2 list-disc space-y-1.5 pl-5";
  return (
    <main className="min-h-dvh bg-neutral-950 px-4 py-8 text-sm leading-relaxed text-neutral-300">
      <div className="mx-auto max-w-3xl">
        <p>
          <Link className={link} href="/">
            ← Back to the map
          </Link>
        </p>
        <h1 className="mt-4 text-2xl font-semibold text-neutral-100">Data sources and licences</h1>
        <p className="mt-2 text-neutral-400">
          Britain Live is a free, non-commercial hobby project. It has no adverts, accounts, payments or paid features.
          Licences checked {LICENCE_CHECKED}. This page is not legal advice.
        </p>

        <h2 className={h2}>Please read</h2>
        <ul className={ul}>
          <li>
            Nothing here is safety-critical. Do not use Britain Live for navigation, flying, sailing, travel decisions,
            flood decisions or anything else where a wrong or late position could cause harm. Data can be late, wrong
            or missing, and the site is provided as it is, with no promise that it works.
          </li>
          <li>
            River and flood information is for England only, comes from a beta service, and is not an official warning
            service. For warnings, go to{" "}
            <A href="https://check-for-flooding.service.gov.uk">check-for-flooding.service.gov.uk</A>.
          </li>
          <li>
            Positions of trains and planes are estimates between updates. Train positions are estimated from arrival
            predictions or movement reports, not from GPS. Ships carry transponders their crews set up by hand, so
            names, sizes and destinations can be wrong.
          </li>
          <li>
            Britain Live is not affiliated with, or endorsed by, any organisation named on this page, including adsb.lol,
            Open-Meteo, NESO, Elexon, the Environment Agency, the Met Office, Transport for London, Network Rail, Open
            Waters, AISHub, OpenFreeMap or OpenStreetMap.
          </li>
        </ul>

        <h2 className={h2}>Data feeds</h2>
        <ul className={ul}>
          <li>
            <strong className="text-neutral-100">Planes.</strong> Aircraft data from <A href="https://adsb.lol">adsb.lol</A>,{" "}
            <A href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</A>. The aircraft list this site shows is a
            derived database, and it is available under ODbL 1.0 from <code>/api/planes</code> (JSON, refreshed every few
            minutes, with the source named in each response).
          </li>
          <li>
            <strong className="text-neutral-100">Ships.</strong> <A href="https://openwaters.io/ais/">Open Waters AIS</A>.
            Contains information from the Open Waters AIS volunteer database, available under the{" "}
            <A href="https://opendatacommons.org/licenses/odbl/1-0/">Open Database License (ODbL) 1.0</A>. Data:{" "}
            <A href="https://www.aishub.net">AISHub contributors</A>. Data delivered by{" "}
            <A href="https://www.barentswatch.no/en/articles/api-terms-and-conditions/">BarentsWatch</A>; AIS data from
            the Norwegian Coastal Administration under{" "}
            <A href="https://data.norge.no/nlod/en/2.0">NLOD 2.0</A>. Ship positions are shown on the map only and are
            not offered as a download or feed. Not for navigation.
          </li>
          <li>
            <strong className="text-neutral-100">Weather.</strong> Weather data by <A href="https://open-meteo.com">Open-Meteo.com</A>,{" "}
            <A href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</A>, changes noted.
          </li>
          <li>
            <strong className="text-neutral-100">Rain radar, fog and cloud.</strong> Met Office data © Crown copyright,{" "}
            <A href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</A>. Reprojected and coloured for this
            map (changes made). The pictures drawn from it are offered under CC BY-SA 4.0 too. These are a free, unsupported
            Met Office service, and fog and cloud are model forecasts, not observations.
          </li>
          <li>
            <strong className="text-neutral-100">Rivers and flood warnings.</strong> This uses Environment Agency flood and
            river level data from the real-time data API (Beta). Contains Environment Agency information © Environment
            Agency and database right, under the{" "}
            <A href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/">Open Government Licence v3.0</A>.
          </li>
          <li>
            <strong className="text-neutral-100">London trains, bus routes and road disruptions.</strong> Powered by TfL Open Data. Contains OS data © Crown
            copyright and database rights 2016 and Geomni UK Map data © and database rights 2019. Train positions are
            estimated from arrival predictions, not GPS. Buses are simulated, not live.
          </li>
          <li>
            <strong className="text-neutral-100">Road traffic.</strong> The cars, buses, trams and people on the roads are
            simulated, not real vehicles or people. Contains National Highways data © Crown copyright (a typical week of
            speeds, not live). Contains public sector information (Department for Transport road traffic statistics, table
            TRA0307). Both licensed under the{" "}
            <A href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/">Open Government Licence v3.0</A>.
          </li>
          <li>
            <strong className="text-neutral-100">National Rail trains.</strong> Contains public sector information licensed
            under the{" "}
            <A href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/">Open Government Licence v3.0</A>{" "}
            (Network Rail Train Movements; NaPTAN, Department for Transport). Location names: Network Rail.
          </li>
          <li>
            <strong className="text-neutral-100">Places.</strong> Place names from <A href="https://www.geonames.org">GeoNames</A>,{" "}
            <A href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</A>.
          </li>
          <li>
            <strong className="text-neutral-100">Seabed depth.</strong> NOAA National Centers for Environmental Information,
            2022: ETOPO 2022 15 Arc-Second Global Relief Model,{" "}
            <A href="https://doi.org/10.25921/fd45-gt74">doi.org/10.25921/fd45-gt74</A>. Not for navigation.
          </li>
        </ul>

        <h2 className={h2}>Map</h2>
        <ul className={ul}>
          <li>
            Map: <A href="https://openfreemap.org">OpenFreeMap</A>, <A href="https://openmaptiles.org">OpenMapTiles</A>, data
            from <A href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</A> (ODbL). Rail, Underground
            and tram track shapes are built from OpenStreetMap too, as a file that is itself offered under ODbL 1.0.
          </li>
          <li>
            Terrain: <A href="https://mapterhorn.com/attribution">© Mapterhorn</A>, with UK terrain from the Environment
            Agency, Scottish Government and Welsh Government (Natural Resources Wales) LiDAR, under the Open Government
            Licence.
          </li>
          <li>
            Drawn with <A href="https://maplibre.org">MapLibre GL JS</A> (BSD-3-Clause). The attribution control on the map
            stays visible.
          </li>
        </ul>

        <h2 className={h2}>Software</h2>
        <ul className={ul}>
          <li>
            Rain radar files are read with <A href="https://github.com/usnistgov/h5wasm">h5wasm</A>, software developed by
            the National Institute of Standards and Technology (NIST), used unchanged.
          </li>
          <li>
            Built with Next.js, React, three.js and KafkaJS (MIT licences) and MapLibre GL JS (BSD-3-Clause). Their licence
            texts ship with the packages.
          </li>
        </ul>

        <h2 className={h2}>3D models</h2>
        <ul className={ul}>
          {MODELS.map(([what, credit]) => (
            <li key={what}>
              <strong className="text-neutral-100">{what}.</strong> {credit}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-neutral-400">
          CC BY 3.0 is at{" "}
          <A href="https://creativecommons.org/licenses/by/3.0/">creativecommons.org/licenses/by/3.0</A>. Where a model was
          changed, the change is described above.
        </p>

        <h2 className={h2}>Privacy</h2>
        <ul className={ul}>
          <li>No accounts, no adverts, no analytics, no tracking and no cookies of our own.</li>
          <li>
            The map loads its tiles straight from OpenFreeMap and Mapterhorn, so those services see your IP address and the area you are looking at,
            as with any web map. Nothing else on this page is fetched from third parties by your browser.
          </li>
          <li>
            Live data comes from our own server, which fetches each feed on a fixed schedule, so the number of visitors
            does not change how often the sources are called.
          </li>
        </ul>
      </div>
    </main>
  );
}
