import MainServerMarker from "@/components/MainServerMarker";
import MapLoader from "@/components/MapLoader";
import TrainLog from "@/components/TrainLog";
import { LICENCE_CHECKED } from "@/lib/config";


export default function Home() {
  return (
    <main className="flex h-dvh flex-col bg-neutral-950 text-neutral-100">
      <MainServerMarker />
      <TrainLog />
      <header className="flex items-baseline justify-between px-4 py-2">
        <h1 className="text-lg font-semibold">Britain Live</h1>
        <p className="text-xs text-neutral-400">Layers coming: planes, weather, grid, rivers</p>
      </header>
      <div className="min-h-0 flex-1">
        <MapLoader />
      </div>
      <footer className="px-4 py-2 text-xs text-neutral-400">
        Data feeds and licences are listed in THIRD_PARTY_NOTICES.md. Licences checked {LICENCE_CHECKED}.
      </footer>
    </main>
  );
}
