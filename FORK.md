# Forge Steel - table fork

This is a fork of [andyaiken/forgesteel](https://github.com/andyaiken/forgesteel) for one gaming table.
It adds Google sign-in with an allowlist, and keeps each player's heroes, homebrew and session in
Firestore, so they're on every device. It's published to GitHub Pages from the `table` branch.

## Branches

| Branch | What it is |
|---|---|
| `main` | An exact mirror of upstream. Never commit to it. |
| `table` | Our build: upstream plus the changes below. GitHub Pages deploys it. |
| `upstream-sync` | Made by the daily sync workflow; merged into `table` through a PR. |

## Where our changes are

Our code lives in `src/table/`, plus these new files: `FORK.md`, `firebase.json`, `.firebaserc`,
`.env.table.example`, `scripts/table/`, `.github/workflows/table-*.yml`.

Changes to upstream's own files are kept to a few lines, each marked `FORK:`
(`git grep -n "FORK:"` lists them). After a merge, check that each one is still there:

| File | Change |
|---|---|
| `src/services/storage/storage-service-factory.ts` | Returns the Firestore storage service in the table build. |
| `src/index.tsx` | Wraps the data loader in `TableGate` (sign-in and allowlist). Turns off the indent lint rule for the file so upstream's JSX needn't be re-indented. |
| `src/components/modals/settings/settings-modal.tsx` | The Connections section (Patreon / Warehouse) becomes an Account section with sign-out. |
| `vite.config.ts` | `base` from `FORGESTEEL_BASE`; manifest and service worker paths made relative so the app works under `/forgesteel/`; adds `tableVitePlugin` (removes upstream's analytics tag from our build). |
| `src/components/main/app-routes.tsx` | The hero view route loads `TableHeroViewPage`, which shows our phone hero sheet at 600px and narrower and upstream's `HeroViewPage` otherwise. |
| `package.json`, `package-lock.json` | Adds the `firebase` dependency. |
| `.gitignore` | Ignores the Firebase emulator logs. |

Without the `VITE_FIREBASE_*` variables, none of this switches on and the app behaves exactly like
upstream (that's how the upstream tests run).

## Taking upstream changes

The **Table - sync with upstream** workflow runs daily: it updates `main`, merges it into an
`upstream-sync` branch, fixes `package-lock.json` conflicts automatically, runs the type check and
tests, and opens a PR into `table`. On any other conflict it opens an issue instead. To merge by hand:

```sh
git fetch upstream
git checkout table
git merge upstream/main
# lockfile conflict: git checkout --theirs package-lock.json && npm install --package-lock-only
npm run check
```

The workflow can't push a merge that changes upstream's own workflow files (GitHub doesn't let the
built-in token change workflows); when that happens, merge by hand as above.

## Setup

### Firebase

1. In the Firebase console, open the project (or create one) and add a **Web app**.
2. **Authentication > Sign-in method**: enable **Google** only.
3. **Authentication > Settings > Authorized domains**: add `<github-user>.github.io` (and `localhost` for development).
4. **Firestore Database**: create it (production mode).
5. Deploy the rules: `npx firebase-tools login`, then
   `npx firebase-tools deploy --only firestore:rules --project <project-id>`
   (or paste `src/table/firebase/firestore.rules` into the console's Rules tab).
6. Add members with `scripts/table/members.sh add someone@gmail.com player` (roles: `player`,
   `director`, `admin`; also `list` and `remove`). It uses the Firebase CLI login. In the console this is
   a `members` collection with one document per player: ID = lower-case Gmail address, string field `role`.

### GitHub

- Settings > Pages > Source: **GitHub Actions**.
- Settings > Secrets and variables > Actions > **Variables**: `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID`,
  `FIREBASE_APP_ID` (and optionally `FIREBASE_AUTH_DOMAIN`). These values are public identifiers, not
  secrets; the Firestore rules do the access control.
- The default branch should be `table`, so the scheduled sync workflow runs.
- Disable upstream's `Build and deploy` and `Cleanup container registry` workflows (Actions tab), which
  deploy forgesteel.net and can't run here.

### Development

```sh
cp .env.table.example .env.local   # fill in the Firebase values
npm install
npm run start                      # http://localhost:5173/
```

To try it on a phone over Wi-Fi, run `npx vite --host` and open the Network address it prints.
For Google sign-in to work there, add that IP address under Firebase console → Authentication →
Settings → Authorized domains.

### Tests

`npx vitest run` skips the cloud storage tests. To run them against the Firebase emulators (needs Java 21):

```sh
npx firebase-tools emulators:exec --only firestore,auth --project demo-table "npx vitest run src/table"
```

The deploy workflow runs the full suite this way before publishing.

## Storage model

See the comment at the top of `src/table/firebase/firebase-storage-service.ts`. In short: heroes are
`heroes/{id}` documents (gzipped JSON plus owner and a write ID); each save names the write ID it was
based on, and the rules only accept it if that is the stored one, so an out-of-date device (or a batch
of edits queued offline) can never overwrite a newer edit. A
refused save is kept as a "<name> (conflict copy)" hero. Writes don't wait for the server, so the app
keeps working offline and syncs when the connection returns.

## Phone hero sheet

`src/table/play/`. On screens 600px wide and narrower (phones; tablets keep upstream's layout), the hero
view is a play-first sheet: a name bar with a ⋯ menu (in place of upstream's top and bottom bars),
an always-visible vitals strip (stamina, recoveries, heroic resource, surges, conditions), and tabs for
Actions, Hero, Features and Retinue. It takes the same props as upstream's `HeroViewPage`, so every tap
opens upstream's own windows (ability card and rolls, Vitals, Resources, Inventory, ...) and reuses
upstream panels and logic for features, retinue, background and every number. The menu's "Full sheet"
switches the phone back to upstream's page (remembered per device). Its styles only use upstream's
theme variables and the class names of upstream components we embed: after a merge, check the hero
sheet on a 375px-wide screen.
