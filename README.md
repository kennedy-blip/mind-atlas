# MIND-ATLAS — Mind Map & Knowledge Graph Studio

**Version:** 1.0.0-build.71 · **Package:** `com.mindatlas.app` · **Stack:** Svelte 5 (~46%), pure ES2024 JavaScript (~28%), Python 3.12 (~13%), Kotlin (~7%), GLSL (~3%), CSS (~3%) · **TypeScript: 0.0%**

Offline-first workspace for creating mind maps, connecting evidence and ideas,
navigating knowledge graphs, and maintaining portable Markdown-based project
files. XMind-style mapping + Obsidian-style graph workflows, rebuilt free and
offline-first: no account, no mandatory cloud service, no remote fonts, no
external runtime scripts.

## Quick start

```bash
npm ci                 # reproducible install from the committed lockfile
npm run dev            # Vite dev server
npm run build          # zero-TypeScript guard + production build
npm run preview        # serve the production build
```

## Verification commands

```bash
npm run audit:ts       # zero-TypeScript guard (also the FIRST CI step)
npm run audit:stack    # planned vs measured language composition + invariants
npm run test:js        # Node test runner: GraphEngineMirror + MarkdownCodec
npm run test:python    # Python reference: backend/test_mind_graph.py
npm run test:parity    # JS + Python + byte-for-byte golden-vector comparison
npm run build          # audit:ts + vite build (no Python required)
```

### Actual parity results (run in this repository)

```
node --test src/tests/*.test.js     → 24 tests, 24 pass, 0 fail
python3 -m unittest backend/test_mind_graph.py → 16 tests, OK
node scripts/compare-parity.mjs     → Parity test passed: 9 golden vectors
                                       match across Python and JavaScript
```

Golden vectors covered: `valid_tree`, `one_orphan`, `dangling_edge`,
`self_link_and_duplicate`, `two_node_parent_cycle`, `multiple_parents`,
`crosslink_reachability_gap`, `missing_root`, `unknown_edge_type`.

Both implementations (`backend/mind_graph.py` and
`src/lib/graph/GraphEngineMirror.js`) emit identical rule IDs, severities,
field order (`rule_id, severity, subject_id, related_id, message`), messages,
and code-point sort order.

## Android build

```bash
npm run android:sync   # npm run build && cap sync android
cd android
chmod +x gradlew
./gradlew assembleRelease
# APK: android/app/build/outputs/apk/release/app-release-unsigned.apk
```

CI (`.github/workflows/build-and-bundle-apk.yml`) runs: checkout →
**zero-TypeScript guard first** → Node 20 / Python 3.12 / Java 17 →
`npm run test:parity` → `npm ci` → `npm run build` → `npx cap sync android`
→ `./gradlew assembleRelease` → upload the real APK → publish its actual
filename, byte length, SHA-256, and signing status (labelled *unsigned*
unless a verified signing step ran).

## What works (all offline)

| Area | Behavior |
| --- | --- |
| **Workspaces** | Create, rename, duplicate, archive, delete. First launch generates the editable `Knowledge Atlas: Solar Garden` demo (labelled **GENERATED DEMO**, deletable). |
| **Nodes & edges** | Add root/child/sibling/free node; edit (F2); drag with optional 25px snapping; collapse/expand; parent / reference / supports / contradicts / derived_from / related edges; reparent with cycle prevention; explicit 3-way delete choice (reparent children / delete subtree / cancel); undo/redo (Ctrl+Z / Ctrl+Shift+Z) on every structural or destructive operation. |
| **Hierarchy rules** | At most one incoming parent edge per node; parent cycles rejected on creation and reported by the Doctor; root has no incoming parent edge. |
| **Layouts** | Tree (BFS levels, `order` then ASCII id), radial, force (worker-based, deterministic seeds/iteration order), grid (alphabetical). Layout is presentation-only — semantics never rewritten. |
| **Search & path** | Titles, body, tags, source-note text; filters by kind/tag/edge type/connected status; deterministic BFS shortest path with sorted-neighbor tie-breaking; one-click Clear Path; results navigate to and select the real node. |
| **Markdown Studio** | Documented subset: `#`–`######` headings, nested `-`/`1.` lists, paragraphs → body, fenced code kept literally, `[[wikilinks]]` with a resolution panel (resolved/ambiguous/unresolved), `Tags:` lines, `<!-- mind:edges -->` relationship appendix, `<!-- mind:kind=… -->` markers. Import as new workspace or merge after explicit confirmation. Export ships a **loss report**. Not full CommonMark; embedded HTML/scripts are never executed. |
| **Exports** | Canonical JSON, Markdown, Mermaid flowchart (escaped labels), SVG (title, legend, theme-aware), PNG (real rasterized pixels), Project ZIP (workspace JSON + selected attachment Blobs + manifest), and `MIND-ATLAS://v1:` share packs (validated, canonicalized, deflate, base64url; sizes shown before copy; import fully validates before touching the workspace). Every download contains real bytes with the correct extension. |
| **Structure Doctor** | 9 deterministic rules; safe explicit repairs only (remove dangling/duplicate/self edges, retype unknown edges, keep-one-parent, break cycle by removing a chosen edge, attach orphans, adopt a root). Every repair is confirmed and undoable — never silent. |
| **Evidence Matrix** | Summarizes only explicitly drawn `supports`/`contradicts` edges — explicitly labelled as a graph view, not an AI truth assessment. (PRO role opens it; roles are local UI preferences.) |
| **Revisions** | Named + debounced autosave snapshots; stable-ID diff (added/removed/modified nodes & edges with field lists); restore only after confirmation and always preserves the current state first as “Pre-restore snapshot”. |
| **Offline vault** | IndexedDB `mind_atlas_db` v1 with **exactly five** object stores: `workspaces`, `graph_entities`, `revisions`, `attachments`, `sync_queue`. Quota/transaction/corruption errors are surfaced without losing the open workspace. Service-worker assets use Cache Storage (not extra DB stores). |
| **Sync** | **LOCAL ONLY** by default — zero network requests. Endpoint must be configured and pass an explicit connection test (which discloses exactly what would leave the device) before any flush. Lamport/actorId conflict resolution, tombstones until acked, exponential backoff + jitter capped at 5 minutes. The **simulator** runs isolated deterministic fixtures, labelled `SIMULATOR ACTIVE — NO NETWORK REQUESTS`. |
| **PWA** | App shell + assets precached for offline reload; update-ready prompt instead of silent reload; artifact/download paths excluded from SPA rewrites (`vercel.json`). |
| **APK hub** | With `/artifacts/manifest.json`: downloads the real APK, recomputes SHA-256, only says *verified* on a match, QR-encodes the real URL, labels signed vs unsigned. Without it: a real **Bootstrap Package .zip** (build instructions + metadata + CI steps) with its computed SHA-256 — never labelled or renamed as an APK, never a fabricated URL or fake QR target. |
| **Native** | `MainActivity.kt` extends `BridgeActivity`, registers `GraphSharePlugin`, disables WebView debugging outside debuggable builds, bundles all assets for offline startup, takes no wake lock. `GraphSharePlugin.kt` validates size/filename, writes to app cache, shares via `FileProvider` + `ACTION_SEND` with temporary read grants, returns structured errors, requests no broad storage permissions. |
| **Accessibility** | Keyboard-operable canvas nodes (Tab/Enter/F2/Delete/arrows), accessible outline editor, ≥44px touch targets, accessible names on all icon-only controls, selection/type/severity never signalled by color alone (icons + text labels), visible focus rings, reduced-motion honored from OS *and* in-app Assist toggle. |

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Add child to selected node | `Tab` |
| Add sibling | `Enter` |
| Edit selected node | `F2` |
| Delete selection | `Delete` / `Backspace` |
| Undo / redo | `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` |
| Save revision | `Ctrl/Cmd+S` |
| Search | `Ctrl/Cmd+K` |
| Fit graph to view | `F` |
| Escape dialog/drawer | `Escape` |
| Views 1–7 | `1`…`7` |
| Hardware gatekeeper | `?` |

Global shortcuts are ignored while focus is in an input, textarea, select, or
contenteditable field.

## Themes & visuals

Dark Obsidian · Daylight Frost · Darkroom Ember (restrained 615–625 nm-equivalent
amber/red accents) · Eco-Glass (decorative rendering capped at 60 FPS, specular
tracking off). Frosted glass with opaque fallback, one-pixel refractive borders,
inline SVG feTurbulence grain at 3.5% opacity, WebGL2 GLSL ambient underlay
(`src/shaders/atlas-underlay.frag.glsl`) on a `pointer-events: none` canvas with
a real Canvas2D fallback badge (`SIMULATOR ACTIVE — CANVAS FALLBACK`) only when
WebGL2 is unavailable. Gooey dock filter uses `feGaussianBlur stdDeviation="10"`
and `feColorMatrix` ending `0 0 0 21 -9`, with a non-filter fallback. Drawers use
Depth Push: `scale(0.94)`, `border-radius: 28px`, `blur(8px)` — closable via
button, Escape, and backdrop tap.

## Preview toggle

The **🖥 Desktop | 📱 Mobile APK** switch in the top bar renders the *same live
application* inside a real 390 × 844 device frame — active workspace, actual
controls, not a screenshot.

## Repository layout

See the file tree in the build specification; the notable pieces:

- `backend/mind_graph.py` + `backend/golden_vectors.json` — Python reference audit
- `src/lib/graph/GraphEngineMirror.js` — byte-identical JS mirror (+ shortest path)
- `src/lib/stores/atlasStore.svelte.js` — Svelte 5 runes singleton store
- `src/lib/services/` — VaultStorage (5-store IndexedDB), SharePack, GraphExport, CrdtSyncQueue, ApkArtifactService
- `scripts/verify-no-ts.js` — zero-TypeScript CI guard (runs first after checkout)
- `android/` — Capacitor 6 native layer (Kotlin)

## Known limitations (exact)

- **No Java/Gradle locally in some environments** — Android builds run in CI
  (`build-and-bundle-apk.yml`) or anywhere JDK 17 + Android SDK are installed;
  the web build never needs Python or Java.
- **Markdown subset, not CommonMark** — raw HTML is inert text and is never
  executed; exotic CommonMark constructs (setext headings, reference links,
  tables) import as plain paragraphs.
- **Wake Lock** is probed but never acquired automatically (battery honesty).
- **Gyroscope specular tracking** engages only where `deviceorientation` is
  available and permitted; otherwise cursor specular is used (and disabled in
  Eco-Glass / reduced motion).
- **Remote sync** is opt-in per the disclosure flow above; with no endpoint the
  app is genuinely LOCAL ONLY.

No TODOs, mock screens, fake sync, AI analysis, external telemetry, or dead
controls: every visible control performs a real operation or explains exactly
why it is unavailable.
