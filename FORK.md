# Forge Steel fork

This is a fork of [andyaiken/forgesteel](https://github.com/andyaiken/forgesteel) for our gaming table.
It adds Google sign-in with an allowlist, and keeps each player's heroes, homebrew and session in
Firestore, so they're on every device. It's published to GitHub Pages from `main`.

## Branch

One branch, `main`: upstream plus the changes below. Pushing it deploys to GitHub Pages. Upstream is
tracked through the `upstream` remote (`git remote add upstream https://github.com/andyaiken/forgesteel.git`):

- What we changed: `git diff upstream/main...main`
- A PR for upstream: branch from `upstream/main`, not from `main`
- Never use GitHub's **Sync fork > Discard commits**: it offers that when a merge conflicts, and it
  throws away all our changes. Merge by hand as below.
- Merge upstream in; don't rebase onto it (that rewrites the published history).

## Where our changes are

Our code lives in `src/fork/`, plus these new files: `FORK.md`, `firebase.json`, `.firebaserc`,
`.env.table.example`, `scripts/fork/`, `.github/workflows/table-*.yml`, and `.github/README.md`
(with `.github/readme/`), which GitHub shows on the repo's front page in place of upstream's `readme.md`.

Some file and code names still say "table" (`TableGate`, `table-pages.yml`, `.env.table.example`, ...),
from before the folder was renamed `src/fork/`; they're the fork's code all the same. The
`forgesteel-table-full-sheet` setting keeps its name so players' choices aren't lost.

Changes to upstream's own files are kept to a few lines, each marked `FORK:`
(`git grep -n "FORK:"` lists them). After a merge, check that each one is still there:

| File | Change |
|---|---|
| `src/services/storage/storage-service-factory.ts` | Returns the Firestore storage service when the build has Firebase settings. |
| `src/index.tsx` | Wraps the data loader in `TableGate` (sign-in and allowlist), and mounts `TableAi` (keeps the AI tools' view of heroes and sourcebooks current) inside the data providers. Turns off the indent lint rule for the file so upstream's JSX needn't be re-indented. |
| `src/components/modals/settings/settings-modal.tsx` | The Connections section (Patreon / Warehouse) becomes an Account section with sign-out. |
| `vite.config.ts` | `base` from `FORGESTEEL_BASE`; manifest and service worker paths made relative so the app works under `/forgesteel/`; adds `tableVitePlugin` (removes upstream's analytics tag from our build, and points the home-screen icon at ours); the manifest's three icons point at ours in `public/fork/`. |
| `src/enums/hero-modal-type.ts`, `src/hooks/use-modals.tsx`, `src/components/modals/hero-vitals/hero-vitals-modal.tsx`, `src/components/panels/health/health-panel.tsx` | A `Recoveries` window type that opens the Vitals window on its Recoveries side, passed down as an optional `initialPage`; the phone sheet's recoveries tile uses it. |
| `src/components/main/main.tsx` | Tells the AI tools whether a window (drawer) is open, so AI saves wait until it's closed: hero windows keep their own copy of the hero and save it on each tap. |
| `src/components/main/app-routes.tsx` | The hero view route loads `TableHeroViewPage`, which shows our phone hero sheet at 600px and narrower and upstream's `HeroViewPage` otherwise. |
| `src/components/pages/heroes/hero-list/hero-list-page.tsx` | Adds `TablePinButton` ("Pin a Hero from the Table", directors and admins only) and `TableRestoreDeletedButton` ("Restore a Deleted Hero") to the Add menu. |
| `src/components/pages/heroes/hero-view/hero-view-page.tsx` | Adds a Restore button (`TableHistory.button`) to the hero page's bar, between Copy and Export. |
| `src/components/controls/header-text/header-text.tsx`, `src/components/panels/hero-overview/hero-overview-panel.tsx` | An optional `extraTags` slot next to the plain-text tags; hero cards put `TablePinTag` (a pinned hero's player) there. |
| `src/contexts/data-context.tsx` | `DataManager.current`, plus `showStoredHero` and `forgetHero`: lets the storage service show heroes changed elsewhere (another device, the director) and pinned or unpinned heroes, without saving them again. |
| `package.json`, `package-lock.json` | Adds the `firebase` and `@tabwire/page` dependencies. |
| `.gitignore` | Ignores the Firebase emulator logs. |

Without the `VITE_FIREBASE_*` variables (and in test runs), sign-in, cloud storage and the director
features stay off and the app keeps its data in the browser, as upstream does; the phone hero sheet
still applies at phone widths, since it doesn't depend on Firebase.

## Taking upstream changes

We take upstream changes by hand, when we choose to:

```sh
git fetch upstream
git checkout main && git merge upstream/main
# lockfile conflict: git checkout --theirs package-lock.json && npm install --package-lock-only
npm run check
# then the emulator and browser tests (see Tests), and the merge traps below
git push origin main
```

Pushing `main` deploys it; the deploy workflow runs the tests first and doesn't publish if they fail.

## Setup

### Firebase

1. In the Firebase console, open the project (or create one) and add a **Web app**.
2. **Authentication > Sign-in method**: enable **Google** only.
3. **Authentication > Settings > Authorized domains**: add `<github-user>.github.io` (and `localhost` for development).
4. **Firestore Database**: create it (production mode).
5. Deploy the rules: `npx firebase-tools login`, then
   `npx firebase-tools deploy --only firestore:rules --project <project-id>`
   (or paste `src/fork/firebase/firestore.rules` into the console's Rules tab).
6. Add members with `scripts/fork/members.sh add someone@gmail.com player` (roles: `player`,
   `director`, `admin`; also `list` and `remove`). Players see and change only their own heroes.
   Directors (the DM) and admins see and change everyone's, and can pin other players' heroes to their
   own hero list (Heroes → Add → Pin a Hero from the Table). It uses the Firebase CLI login. In the console this is
   a `members` collection with one document per player: ID = lower-case Gmail address, string field `role`.

### GitHub

- Settings > Pages > Source: **GitHub Actions**.
- Settings > Secrets and variables > Actions > **Variables**: `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID`,
  `FIREBASE_APP_ID` (and optionally `FIREBASE_AUTH_DOMAIN`). These values are public identifiers, not
  secrets; the Firestore rules do the access control.
- The default branch stays `main`.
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
npx firebase-tools emulators:exec --only firestore,auth --project demo-table "npx vitest run src/fork"
```

The deploy workflow runs the full suite this way before publishing.

`scripts/fork/browser-test.mjs` runs the real app with Firebase sign-in and sync on, in Chrome, against the emulators: a
player on a phone and a director, signed in through the auth emulator, save, pin, see each other's changes
live (including through the AI tools), and unpin. It's the only test that runs the Firebase build in a browser, so run it after an upstream
merge (needs Java 21 and Chrome):

```sh
npx firebase-tools emulators:exec --only firestore,auth --project demo-table "node scripts/fork/browser-test.mjs /tmp/shots"
```

## Storage model

See the comment at the top of `src/fork/firebase/firebase-storage-service.ts`. In short: heroes are
`heroes/{id}` documents (gzipped JSON plus owner and a write ID); each save names the write ID it was
based on, and the rules only accept it if that is the stored one, so an out-of-date device (or a batch
of edits queued offline) can never overwrite a newer edit. A
refused save is kept as a "<name> (conflict copy)" hero. Writes don't wait for the server, so the app
keeps working offline and syncs when the connection returns.

Changes made elsewhere show up at once, through the `data-context.tsx` hook. Every hero object the app
holds carries the version it came from (`tableVersion`, never stored), and a save names that version: an
edit made on a copy from before someone else's change (the hero builder keeps its own copy) becomes a
conflict copy instead of undoing that change.

Directors and admins: the rules let them read and save every hero (never change its owner, never delete
someone else's). Their pins are `users/{uid}/state/pins`
(`ids`, and `view`: each pinned hero's folder and active flag in their list). A pinned hero joins the
folder it was pinned from, with its player's name in a tag on its card. Moving it to another folder or
hiding it (the eye button) only changes `view`; the hero itself isn't saved, and keeps its owner's folder
and active flag when it is. Deleting it only unpins it. A player whose hero was changed by someone else
gets a one-line "<name> changed <hero>" message.

Hero IDs come from hero files, so two players who import the same file have heroes with the same ID. The
second one's first save is refused, and their hero is kept as "<name> (copy)", with a message saying why.

Session, homebrew sourcebooks and sourcebook settings are saved whole, with the same check: each save
names the version it replaces, and the rules refuse it if another device has saved since. There is no
copy for these; the player is told to reload, and the newer version is kept.

### Kept versions (history)

The first time a hero is changed on a day, its version from before the change is kept as
`heroHistory/{heroID}/entries/{YYYY-MM-DD}`. A hero nobody changes gets nothing. Its last version is also
kept when it's deleted (`…-deleted-HHMMSS`), and its current version before an older one is restored
over it (`…-restore-HHMMSS`), so a restore can be undone. `heroHistory/{heroID}` lists the entries
(name, "Level 3 Dwarf Fury", kind) and says whether the hero is deleted; it stays when the hero is
deleted. Every save goes through the storage service, so this covers players, directors, pinned heroes
and AI saves alike. Days are the device's local days.

The rules let anyone who may change a hero keep a version of it, and nobody change or delete one: not a
device, an AI, or a bug in the app. Of two devices keeping the same day's version, the first wins and
the second is refused (quietly). The hero's owner, directors and admins can read a hero's history.
History is tied to the hero's owner: if a deleted hero's ID is later stored by someone else (two players
importing the same hero file), they can't touch the old owner's history, and their own versions of that
hero aren't kept (accepted; it needs a deleted hero and a reused file).

Restoring, in the app:
- **A hero's versions:** the Restore button on the hero page (between Copy and Export), or Restore in
  the phone sheet's ⋯ menu. Restoring replaces the hero's content and keeps its folder and visibility.
- **Deleted heroes:** Add → Restore a Deleted Hero lists the player's own deleted heroes, as they were
  when deleted. A restored hero goes back to its folder.

It runs in the app, so a bug there could skip keeping a version; it can't damage one already kept.
Nothing ever removes old versions; at this table's size they stay far inside Firestore's free limits.

Signing out wipes this browser's offline copy first. If another tab of the app keeps it open, signing out
stops and asks the player to close the other tabs.

Signing in works in the app installed to an iPhone or iPad home screen (checked December 2026). Google's
sign-in popup is known to misbehave in installed apps on some iOS versions; if it ever does, players sign
in in Safari instead, or we switch to the redirect sign-in.

Known gap, accepted to keep this simple: if a player edits offline, the app is closed before it
reconnects, and meanwhile someone else changes the same hero, the offline edit is lost when the app
reconnects (Firestore resends it, the rules refuse it, and the page that could have kept it as a copy is
gone). Nothing on the server is overwritten. Signing out waits for unsent saves, and asks before throwing
them away.

## Phone hero sheet

`src/fork/play/`. On screens 600px wide and narrower (phones; tablets keep upstream's layout), the hero
view is a play-first sheet: a name bar with a ⋯ menu (in place of upstream's top and bottom bars),
an always-visible vitals strip (stamina, recoveries, heroic resource, surges, conditions), and tabs for
Actions, Hero, Features and Retinue. The tabs are pages in a sideways scroll-snap pager, so a swipe moves
to the next one and each keeps its own scroll. The vitals float over the pages and shrink by exactly as
much as the page scrolls (`VITALS_SHRINK`, kept in step with the `--collapse` sums in the styles), so the
list never moves on its own. It takes the same props as upstream's `HeroViewPage`, so every tap
opens upstream's own windows (ability card and rolls, Vitals, Resources, Inventory, ...) and reuses
upstream panels and logic for retinue, background and every number. The Features tab is our own list
(`phone-features.tsx`): the heroic resource and how it's gained first, then features grouped by where
they come from, each with the start of its text; tapping opens upstream's feature window. On the Hero tab,
roll modifiers use upstream's `RollModifierPanel`, and tapping Skills or Languages opens upstream's rules
reference on that page, as upstream's sidebar does. The menu's "Full sheet" switches the phone back to
upstream's page (remembered per device).

## AI assistants (Tabwire)

Players can let their AI assistant (Claude, ChatGPT, Claude Code, …) read and change their heroes, and
the heroes they've pinned, while Forge Steel is open in a tab. It goes through
[Tabwire](https://github.com/marcigo36/tabwire-mcp): each player sets up their own Tabwire relay once
(free, on their own Cloudflare account, `npx tabwire-relay deploy`), then connects the browser in
Settings → Account → Connect an AI assistant, and adds the address it shows to their AI app as a
connector. Calls run in the open tab, through the same storage as the app's own saves, so the version
checks, live updates and pinning all apply.

The tools (`src/fork/ai/`) don't know the hero format; they treat the app's data as a tree of JSON:

- `read(path)`: `/heroes`, `/heroes/<id>` (a computed sheet, steps and choices still open, the choices
  made so far, and an outline of the stored hero), `/heroes/<id>/<path>` (any part of the stored hero),
  `/library/<list>/<id>/…` (every list in the sourcebooks: ancestries, classes, kits, perks…). Anything
  over about 24,000 characters comes back as an outline of its parts, so no result gets near the size
  AI apps accept (Claude Code cuts tool results at 25,000 tokens).
- `search(query, under)`: finds things by name under a path, and returns their paths.
- `check_hero_changes` and `save_hero_changes`: JSON Patch (RFC 6902) on the stored hero; a `copy` can
  take its `from` from the library. The changes go to a copy, then the app's own load-time upgrade
  (`HeroUpdateLogic.updateHero`) and level-up run, and the result reports the sheet, what's still open,
  errors (including values of the wrong kind, removed fields and levels outside 1 to 10), and any value
  the app changed or dropped. Saving needs the hero's version (a hash of its content), runs one save
  at a time, and is refused while a hero editor or any window is open (a hero window would save its
  own older copy on the next tap). Like every save in the app, it's kept on the device first: if
  another device changed the hero at the same moment, it becomes a conflict copy.

Paths can't contain `__proto__`, `constructor` or `prototype`, so changes can't reach JavaScript's
object machinery.

The AI never calls upstream's pregen converter (`PregenLogic.pregenToHero`): it loops forever on a build
with a choice it can't fill (upstream only feeds it complete sample heroes). `heroToPregen` is safe and
gives the "choices made" summary.

## Other pages on the same domain

Every GitHub Pages project of this account shares one origin, `https://marcigo36.github.io` (the path
doesn't separate them; `/tabwire-mcp/` is already there). Any script on any of them can read this app's
sign-in tokens and offline copy, and act as the signed-in player. So, for every page on that domain:

- no third-party scripts (analytics, CDN libraries, embeds) and no code we don't control;
- no service worker on a root site (a `marcigo36.github.io` repo): it could intercept `/forgesteel/`.

If that ever has to change, move this app to its own origin first: a free GitHub organization
(`<org>.github.io`) or a custom domain, and update the Firebase authorized domain.

## Merge traps

Most upstream changes that affect us fail loudly: a conflict on a `FORK:` line, or a type error
(`FirebaseStorageService` implements upstream's `StorageService`; the phone sheet takes
`HeroViewPage`'s props and imports upstream components, logic and enums by path). Fix those and
move on. The traps below merge cleanly and pass the type check and tests, but still break something.
After each upstream sync, go through this list.

### Phone hero sheet (`src/fork/play/`)

| Trap | What breaks | How to check |
|---|---|---|
| **Class names we style.** Upstream's `.header-text-panel`, `.header-text-content`, `.header-text`, `.stats-row`, `.stats-row-caption`, `.choices-section.compact`, `.selectable-row`, `.pill`; antd's `.ant-btn`, `.ant-btn-dangerous`, `.ant-tag`, `.ant-tag-filled`, `.ant-tag-warning`, `.ant-tag-error`, `.ant-statistic`, `.ant-statistic-title`, `.ant-statistic-content`. | A rename (or an antd major upgrade) silently drops our overrides: section titles grow, the blue pills shrink, condition tags go pale, the Background list loses its rows. | Look at every tab on a 375px-wide screen. `grep -n "\.ant-\|header-text\|stats-row\|choices-section\|selectable-row\|pill" src/fork/play/phone-hero-page.scss` lists them. |
| **Theme variables.** `--fs-accent`, `--fs-accent-wash`, `--fs-canvas`, `--fs-card-outline`, `--fs-chrome`, `--fs-chrome-edge`, `--fs-chrome-text`, `--fs-control-surface`, `--fs-shadow-raised`, `--fs-surface-raised`, `--fs-surface-sunken`, `--fs-text-muted`, `--fs-text-strong`, and `html[data-theme]`. | A renamed variable resolves to nothing: transparent cards, missing bars, unreadable dark mode. | Check light and dark theme. `git diff <old>..<new> -- src/style/tokens.scss` for removed names. |
| **Logic we copied instead of calling.** `getCost` in `phone-abilities.tsx` repeats the cost modifiers of upstream's ability card; `useAbilityGroups` decides which abilities show (standard abilities per `options.shownStandardAbilities`, free strikes via `HeroLogic.applyAbilityCustomization` and `AbilityData.freeStrikeMelee/Ranged`). | If upstream changes how costs or standard abilities work, the phone list disagrees with the desktop sheet. | Open the same hero on desktop and phone; compare the ability list and costs. Check upstream's diff of `ability-panel` and `hero-view` for cost or ability-list changes. |
| **Which features the Features tab lists.** `listedTypes` in `phone-features.tsx` copies the default filter of upstream's `FeaturesPanel` (`features-panel.tsx`); `getGroups` repeats the per-source calls of `HeroLogic.getFeatures` (`FeatureLogic.getFeaturesFromAncestry`, `...Culture`, `...Career`, `...Class`, `...Complication`, `...Customization`, `...Title`, `...Item`) to learn where each feature came from. | A new feature type upstream lists would be missing on phones; a new feature source in `HeroLogic.getFeatures`, or a renamed `FeatureLogic` call, drops features into "Other" (or breaks the type check). | Compare the filter in upstream's `features-panel.tsx` after a merge; open a few heroes' Features tab and check nothing sits in "Other" unexpectedly. |
| **New things on upstream's hero sheet.** A new tab, panel or hero data on `HeroViewPage`. | It appears on desktop and tablets but not on our phone sheet. | Skim upstream's diff of `src/components/pages/heroes/hero-view/`. |
| **New hero windows.** Our ⋯ menu lists `HeroModalType` values by hand (`phone-menu.tsx`). | A new upstream window isn't reachable from the phone menu. | Compare `src/enums/hero-modal-type.ts` with the list in `phone-menu.tsx`. |
| **App bars.** Upstream pages draw their own top and bottom bars, so our phone page has none by not rendering upstream's page. The "Full sheet" return button sits 72px up, above upstream's bottom bar. | If upstream moves the bars into a shared layout, phones get two sets of bars; if the bottom bar changes height, the return button overlaps it. | Open a hero on a phone, and the Full sheet from its menu. |
| **Upstream goes mobile.** Upstream switches to its compact layout below 1000px (`data-loader.tsx`); ours takes over at 600px. | If upstream ships its own phone layout, we may no longer need ours. | Read upstream's release notes; if theirs is good enough, remove the `app-routes.tsx` hook and `src/fork/play/`. |

### Sign-in and storage

| Trap | What breaks | How to check |
|---|---|---|
| **iOS status bar colour.** `src/fork/status-tint.ts` gives iOS home-screen apps a solid status bar in the top bars' colour, `--fs-chrome`. | If upstream renames that token or gives the top bars another colour, the status bar no longer matches (or the blurry haze comes back if the token is gone). No conflict shows. | Check `--fs-chrome` still exists in `src/style/tokens.scss` and is what `.app-header` uses. |
| **Data kept outside `StorageService`.** Only what goes through `StorageService` syncs (heroes, homebrew, session, hidden sourcebooks). Upstream keeps other things in the browser: options, theme, recent heroes, feature flags. | If upstream moves something players care about out of `StorageService` (or adds new data straight to the browser), it stops syncing between devices without any error. | Check upstream's diff of `src/services/storage/` and new `localStorage` / `localforage` use (`git grep -n "localStorage\.\|localforage"`). |
| **New ways to connect elsewhere.** We hide Patreon and Warehouse by replacing the Connections section in `settings-modal.tsx`, and the "Local" storage tag in the footer with `.table-build .data-loader .load-states .ant-tag` (`table-gate.scss`). | A new connection setting somewhere else, or a renamed footer class, shows up in our build and confuses players. | Look at Settings and the footer after a merge. |
| **Upstream's analytics tag.** `table-vite-plugin.ts` removes it from `index.html` by pattern, and puts a do-nothing `gtag` in its place, because upstream calls `gtag` directly (on every hero save). | Not silent: if upstream rewords the tag, the build stops with an error naming the plugin. Update the pattern. If upstream starts calling another analytics function the same way, saves in the table build throw: the browser test catches that. | Run `scripts/fork/browser-test.mjs`. |
| **Our app icon.** `public/fork/` holds our icons: the home-screen icon (`apple-touch-icon.png`, 180px, no transparency, as iOS wants), `icon-192.png` and `icon-512.png` (rounded), and `icon-maskable-512.png` (the shield inside Android's safe circle). The manifest points at them, and `table-vite-plugin.ts` swaps `index.html`'s home-screen icon link. The browser tab keeps upstream's `shield.png`. | Not silent if upstream moves its home-screen icon link: the build stops with an error naming the plugin. If upstream adds or renames manifest icons, the `FORK:` lines conflict. If it adds a new kind of icon elsewhere (a new `<link>` in `index.html`), ours won't be used for it. | Look at `index.html` and the manifest's `icons` after a merge. |
| **How upstream changes heroes in memory.** Live updates go through `DataManager` (`showStoredHero`, `forgetHero`) and the heroes reducer. | If upstream renames `DataManager` or replaces its reducer, the hook needs moving; the type check flags a removed class or method. If upstream keeps more hero copies of its own (like the builder's), edits on them may need the same version check. | Type check; the browser test (live updates both ways). |
| **Notices outside the app's tree.** `table-notices.tsx` sets antd's `ConfigProvider.config({ holderRender })` to upstream's `AppTheme`, so our notices follow light and dark theme. | If upstream renames `AppTheme`, the type check flags it. If upstream sets `ConfigProvider.config` itself, the two settings overwrite each other. | `git grep -n "ConfigProvider.config"`. |
| **Upstream's own deploy workflows** (`digitalocean.yml`, `do-registry-cleanup.yml`). | A new upstream workflow would run in our fork and fail (it has none of upstream's secrets). | Check `.github/workflows/` for new files after a merge; disable them in the repo's Actions settings. |

### Pinning (`src/fork/components/table-pin-*`)

| Trap | What breaks | How to check |
|---|---|---|
| **The pin tag's slot.** `HeaderText` only draws its tag row when it's given `tags` (the hero card passes `[]` when the folder is hidden); `extraTags` sits in that row. | If upstream stops passing `tags` there, or moves hero cards off `HeaderText`, pinned heroes lose their player tag without any error. | Pin a hero and look at its card in the hero list. |
| **The pin window over the Add menu.** The window is a drawer in a React root of its own, at z-index 1100, above antd's popover (1030). The Add menu closes because a click in the window counts as outside it. | If upstream turns the Add menu into something else (a modal, a page) or changes z-indexes, the window can open behind it, or the menu can stay open over it. | Add → Pin a Hero from the Table on a phone and a laptop; the browser test checks the menu closes. |
| **What a pinned hero's "view" covers.** The director's own folder and active flag of a pinned hero are kept with the pins (`view`), not in the hero. Upstream's Party window and hero list read exactly those two fields. | If upstream adds another per-list field to heroes (a favourite, a sort order), a director setting it on a pinned hero changes the player's hero. | Check upstream's diff of `src/models/hero.ts` for new fields the hero list sets. |

### Kept versions (`src/fork/components/table-history-window.tsx`)

| Trap | What breaks | How to check |
|---|---|---|
| **The Restore button in the hero bar.** It's one entry in upstream's `ButtonGroup` list in `hero-view-page.tsx`. | Not silent: if upstream reworks that bar, the merge conflicts there. If it moves the bar elsewhere, the button goes with the list or is lost; the browser test checks it sits between Copy and Export. | Run `scripts/fork/browser-test.mjs`. |
| **Restore Deleted Hero in the Add menu.** It sits next to the pin button and shares its trap: a drawer in its own React root above the Add menu's popover. | As for the pin window. | The browser test opens it from the Add menu and restores a hero. |

### AI tools (`src/fork/ai/`)

| Trap | What breaks | How to check |
|---|---|---|
| **The builder's steps.** `missingSteps` in `hero-tools.ts` copies what upstream's builder counts as unfinished outside feature choices (name, ancestry, culture parts, career and inciting incident, class characteristics and subclasses), from `getPageState` in `hero-edit-page.tsx`. | If upstream adds a builder step, the AI isn't told it's missing; the hero still saves. | Check upstream's diff of `getPageState`. |
| **What a change runs.** A change runs `HeroLogic.setLevel` when the level changed, then `HeroUpdateLogic.updateHero` and `updateKitDamageBonusSelections`, as upstream's level-up, load and save do. | If upstream adds work to its builder's operations that its load-time upgrade doesn't repeat, an AI change can leave a hero that differs from one built by hand. | Compare `hero-edit-page.tsx`'s set… functions with the list above. |
| **Hero windows.** AI saves wait while Main's `drawer` is set (the `FORK:` line in `main.tsx`), because upstream's hero windows (`use-modals.tsx`) are drawers that keep a copy of the hero and save it on each tap. | If upstream opens hero windows some other way (a modal of their own, a page), an AI save made while one is open is undone by the window's next save, with no notice. | Check how `use-modals.tsx` opens hero windows; the browser test opens Vitals and checks the AI waits. |
| **Fields only the storage uses.** `tableVersion` is hidden from the AI and can't be changed; so can't `id`. | A new storage-only field would show to the AI and could be changed. | Add it to `PRIVATE_FIELDS` in `hero-tools.ts`. |

## Plan: offering the phone sheet upstream (later)

Not started; the fork comes first. Upstream's owner invited phone work in issue #47 ("I've not attempted
to get the app to render at phone size - feel free to take a look at it"). If upstream takes it, the
`app-routes.tsx` hook and the phone-sheet merge traps go away.

1. Open an issue on andyaiken/forgesteel with iPhone SE screenshots (Actions, Hero, menu, dying hero,
   dark theme) and ask whether a PR is welcome, and how he'd want it switched (automatic below 600px,
   or a setting).
2. If yes, port it to upstream's conventions:
   - move `src/fork/play/` into `src/components/pages/heroes/hero-view/` (or wherever he says);
     choose between the two pages inside `HeroViewPage` itself instead of through the route;
   - drop the fork-only parts: the `forgesteel-table-full-sheet` key becomes an upstream option;
   - replace copied logic with shared helpers: export the ability-card cost calculation and the
     ability grouping from upstream's code so the card and the phone list use the same functions;
   - add phone sizes (375 × 667) to `scripts/screenshots/` and run `npm run screenshots`;
   - `npm run check` must pass (lint, type check, tests).
3. Keep the PR to the hero sheet only; offer other pages separately.
4. Once merged and synced, delete our copy and the `app-routes.tsx` hook, and remove the phone rows
   from "Merge traps".
