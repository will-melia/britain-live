# Britain Live

Live map of Britain: planes, weather, power grid and flood data, with an AI brief that cites its numbers. Public demo, no ads, no paid tier in MVP.

Read PLAN.md and THIRD_PARTY_NOTICES.md before coding. If they conflict with this file, stop and ask.

## Commands

- Install: `npm install`
- Dev: `npm run dev`
- Build: `npm run build`
- Typecheck: `npx tsc --noEmit`
- Lint: `npm run lint`
- Test: `npm test`
- Gate before commit: build, typecheck, lint, test. No push on red.

Update these commands in the same PR if scripts change. Do not guess commands.

## How we work

- One task per branch, branch name `agent/<task>`. Never commit to main. Never force push.
- Only touch files your task owns. If you need a file another agent owns, stop and report.
- Small commits, message explains why. Push branch, open draft PR, summarise diff and test results.
- Never merge your own PR. Will merges.
- If a test fails twice for the same reason, stop and report. Do not thrash.
- Never commit secrets. Keys in `.env.local` only, names in `.env.example`.

## Merging rules

- main is the good, deployable version. Agents never work on it directly.
- Start every branch from latest main: fetch first, then branch. Stale branches cause conflicts.
- Before opening a PR: update your branch with latest main, resolve conflicts in your branch, rerun the full gate. Never resolve conflicts on main.
- PR is ready only when: gate green, diff only touches files your task owns, summary says what changed and how it was tested, reviewer agent has no serious findings open.
- Will merges one PR at a time, squash merge, then deletes the branch and worktree.
- After a merge, other open branches update from new main before their next push. Do not stack branches on other agent branches unless the task says so.
- Conflict in a file you do not own: stop and report to Will. Do not guess the other agent's intent.
- Broken main is priority zero: stop new work, fix or revert the merge first, gate green before anything else merges.
- No auto-merge in MVP. Low-risk auto-merge only after Will enables it in writing here.

## Data rules, no exceptions

- Server-side collectors only, one shared cache. Upstream feeds are never called per visitor.
- Planes: adsb.lol only, ODbL, poll 120 to 180 seconds depending on key limit, interpolate in browser, show data age. Never OpenSky in the live product.
- Weather: Open-Meteo, attribution next to data, free tier is non-commercial only, no ads or paid tier in MVP, cache 20 cities every 15 minutes.
- Grid: Carbon Intensity API CC BY 4.0, poll 30 minutes. Elexon BMRS with exact attribution: Contains BMRS data © Elexon Limited copyright and database right 2026. No Market Index data.
- Floods: Environment Agency, Open Government Licence, attribution required, England only, beta, not safety-critical. Label it.
- Map: MapLibre plus OpenFreeMap, attribution always visible, never remove attribution control. Do not use tile.openstreetmap.org for heavy traffic.
- Ships: no AISStream. Trains: only after National Rail registration.
- Stale data is labelled stale with age. Never present stale as live.
- Every feed has timeout, retry with backoff, rate-limit respect, health status.

## AI brief rules

- No LLM in the data path. Code computes facts and anomalies, model only explains.
- Every number in a brief must exist in input facts and cite a fact ID.
- Validator must reject a brief with an uncited or invented number.

## Code conventions

- TypeScript strict, no `any` without a comment explaining why.
- Components in `src/components/`, collectors in `collectors/`, feed config in `src/lib/feeds.ts`.
- Ports and database names come from env, each worktree uses its own.
- Tests for collector parsing use recorded fixtures, never live upstream calls in tests.
- When a task is done, check the app is running locally (`curl` the dev URL). If it isn't, start the dev server in the background and give the user the local URL.

## Gotchas

- Worktrees do not share `node_modules` or `.env`. Install and copy env per worktree.
- Two agents editing the same file causes merge conflicts. File ownership prevents this.
- Long sessions waste quota. Finish the task, summarise, start fresh for the next task.
