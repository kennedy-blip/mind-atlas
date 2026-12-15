<script>
  /**
   * AdminInspector — diagnostics for the ADMIN role (local interface preference):
   * planned vs measured language composition, zero-TypeScript audit status,
   * Python/JS golden-vector parity board, exactly-five-store IndexedDB
   * inventory, sync queue & retry state, local operation counters, capability
   * status, export sizes/hashes, and the real-sync vs simulator distinction.
   * Nothing here sends remote telemetry.
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';
  import { auditGraph } from '../lib/graph/GraphEngineMirror.js';
  import { STORE_NAMES, default as vault } from '../lib/services/VaultStorage.js';
  import stackStats from 'virtual:mind-atlas-stack';
  import vectors from '../../backend/golden_vectors.json';

  const s = atlas.state;
  let parity = $state([]);
  let parityRun = $state(0);
  let inventory = $state(null);
  let estimate = $state(null);

  function runParityBoard() {
    const results = [];
    for (const vector of vectors.vectors) {
      const got = auditGraph({
        rootNodeId: vector.input.rootNodeId,
        nodes: vector.input.nodes,
        edges: vector.input.edges
      });
      const pass = JSON.stringify(got) === JSON.stringify(vector.expected);
      results.push({ name: vector.name, pass, count: got.length, expected: vector.expected.length });
    }
    parity = results;
    parityRun = Date.now();
  }

  async function refreshVault() {
    try {
      inventory = await vault.inventory();
      estimate = await vault.estimate();
    } catch (err) {
      atlas.toast(`Vault inventory failed: ${err && err.message ? err.message : err}`, 'error');
    }
  }

  const parityPass = $derived(parity.length > 0 && parity.every((p) => p.pass));
  const sync = $derived(s.sync);

  $effect(() => {
    if (s.activeView === 'admin' && atlas.can('admin')) {
      if (parity.length === 0) runParityBoard();
      refreshVault();
    }
  });
</script>

{#if !atlas.can('admin')}
  <div class="admin locked-view" role="region" aria-label="Admin Inspector locked">
    <h1>Admin Inspector</h1>
    <p>
      Requires the <strong>ADMIN</strong> role — switch it in the top bar. Roles are local
      interface preferences, not accounts: editing, import, export, and graph access are
      never paywalled for any role.
    </p>
  </div>
{:else}
  <div class="admin" role="region" aria-label="Admin Inspector">
    <header>
      <h1>Admin Inspector</h1>
      <p class="sub">Local diagnostics only — no telemetry leaves this device.</p>
      <div class="head-actions">
        <button type="button" onclick={() => { runParityBoard(); refreshVault(); }}>Re-run checks</button>
      </div>
    </header>

    <div class="grid">
      <!-- stack -->
      <section class="card" aria-label="Stack audit">
        <h2>Stack composition <span class="hint">measured at build time from this repository</span></h2>
        <table>
          <thead>
            <tr><th>Language</th><th>Planned</th><th>Measured</th><th>Lines</th><th>Files</th></tr>
          </thead>
          <tbody>
            {#each Object.entries(stackStats.plan) as [lang, plan] (lang)}
              <tr>
                <td>{lang.toUpperCase()}</td>
                <td>{plan}%</td>
                <td class:match={Math.abs(stackStats.measured[lang] - plan) <= 12}>{stackStats.measured[lang]}%</td>
                <td>{stackStats.lines[lang]}</td>
                <td>{stackStats.files[lang]}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        <p class="note">Total measured source lines: {stackStats.total}. Deviation from plan is informational; the hard invariant below is the TypeScript guard.</p>
      </section>

      <!-- TS guard -->
      <section class="card" aria-label="Zero TypeScript audit">
        <h2>TypeScript audit</h2>
        <p class="big" class:pass={stackStats.tsOffenders === 0}>
          {stackStats.tsOffenders === 0 ? '✔ 0.0% TypeScript — PASS' : `✖ ${stackStats.tsOffenders} offender(s) found`}
        </p>
        <p class="note">
          Enforced by <code>scripts/verify-no-ts.js</code> as the first CI step after checkout and
          again in <code>npm run build</code>. This build succeeded, so the guard passed at build time.
        </p>
      </section>

      <!-- parity -->
      <section class="card wide" aria-label="Golden vector parity board">
        <h2>Python ↔ JavaScript golden-vector parity</h2>
        <p class="note">
          The browser runs the ES2024 mirror against the static expectations in
          <code>backend/golden_vectors.json</code> right now. The Python reference
          (<code>backend/mind_graph.py</code>) runs in CI via <code>npm run test:python</code> and
          <code>node scripts/compare-parity.mjs</code> compares both outputs byte-for-byte.
        </p>
        <table>
          <thead>
            <tr><th>Vector</th><th>Findings</th><th>JS vs expected</th></tr>
          </thead>
          <tbody>
            {#each parity as p (p.name)}
              <tr>
                <td>{p.name}</td>
                <td>{p.count}</td>
                <td class:pass={p.pass} class:fail={!p.pass}>{p.pass ? '✔ MATCH' : '✖ MISMATCH'}</td>
              </tr>
            {/each}
            {#if parity.length === 0}
              <tr><td colspan="3">Not run yet.</td></tr>
            {/if}
          </tbody>
        </table>
        <p class="big" class:pass={parityPass} class:fail={!parityPass && parity.length > 0}>
          {parity.length === 0 ? '' : parityPass ? '✔ All vectors match (JavaScript side)' : '✖ Parity failure — see rows above'}
          {#if parityRun}· run {new Date(parityRun).toLocaleTimeString()}{/if}
        </p>
      </section>

      <!-- vault -->
      <section class="card" aria-label="IndexedDB vault inventory">
        <h2>Vault — exactly five object stores</h2>
        {#if inventory}
          <p class="big" class:pass={inventory.exactFiveStores}>
            {inventory.exactFiveStores ? '✔' : '✖'} {inventory.storeCount}/5 stores · db {inventory.dbName} v{inventory.version}
          </p>
          <table>
            <thead><tr><th>Store</th><th>Records</th></tr></thead>
            <tbody>
              {#each STORE_NAMES as name (name)}
                <tr>
                  <td><code>{name}</code></td>
                  <td>{inventory.counts[name] ?? '?'}</td>
                  <td class:pass={inventory.storeNames.includes(name)}>{inventory.storeNames.includes(name) ? '✔ present' : '✖ missing'}</td>
                </tr>
              {/each}
              {#each inventory.storeNames.filter((n) => !STORE_NAMES.includes(n)) as extra (extra)}
                <tr><td><code>{extra}</code></td><td>—</td><td class="fail">✖ unexpected store</td></tr>
              {/each}
            </tbody>
          </table>
          {#if estimate?.supported}
            <p class="note">Storage usage: {(estimate.usage / 1024 / 1024).toFixed(2)} MB of {(estimate.quota / 1024 / 1024 / 1024).toFixed(2)} GB quota.</p>
          {/if}
          {#if inventory.quotaWarnings?.length}
            <p class="fail">⚠ {inventory.quotaWarnings.length} quota warning(s) recorded.</p>
          {/if}
        {:else}
          <p class="note">Probing vault…</p>
        {/if}
      </section>

      <!-- sync -->
      <section class="card" aria-label="Sync queue and simulator">
        <h2>Sync queue &amp; retry</h2>
        <p class="big" class:warn={sync?.mode === 'REMOTE'}>
          {sync?.statusLabel ?? 'LOCAL ONLY'}
        </p>
        <table>
          <tbody>
            <tr><td>Mode</td><td>{sync?.mode ?? 'LOCAL_ONLY'}</td></tr>
            <tr><td>Actor</td><td><code>{sync?.actorId ?? '—'}</code></td></tr>
            <tr><td>Lamport counter</td><td>{sync?.lamport ?? 0}</td></tr>
            <tr><td>Pending / acked</td><td>{sync?.pending ?? 0} / {sync?.acked ?? 0}</td></tr>
            <tr><td>Tombstones</td><td>{sync?.tombstones ?? 0}</td></tr>
            <tr><td>Backoff policy</td><td>exponential + jitter, 5-minute max</td></tr>
          </tbody>
        </table>

        <label class="field">
          Sync endpoint (optional — blank = LOCAL ONLY, zero network requests)
          <input
            type="url"
            placeholder="https://your-endpoint.example/sync"
            value={s.syncEndpoint}
            onchange={(e) => atlas.setSyncEndpoint(e.target.value)}
          />
        </label>
        <div class="btn-row">
          <button type="button" onclick={() => atlas.testSyncConnection().then((r) => r && atlas.toast(r.message, r.ok ? 'success' : 'error', 6000))}>
            Test connection (required before sync)
          </button>
          <button type="button" onclick={() => atlas.flushSync().then((r) => r && atlas.toast(`Flushed ${r.flushed} op(s)${r.reason ? ` — ${r.reason}` : ''}.`, 'info'))}>
            Flush queue
          </button>
          {#if s.sync?.mode === 'SIMULATOR'}
            <button type="button" class="danger" onclick={() => atlas.stopSyncSimulation()}>Stop simulator</button>
          {:else}
            <button type="button" onclick={() => atlas.runSyncSimulation()}>
              Run local sync simulation
            </button>
          {/if}
        </div>
        {#if s.syncSimResult}
          <div class="sim-box" role="status">
            <strong>{s.syncSimResult.mode}</strong>
            <ul>
              {#each s.syncSimResult.conflicts as c (c.entityId)}
                <li class={c.pass ? 'pass' : 'fail'}>
                  {c.pass ? '✔' : '✖'} {c.entityId}: {JSON.stringify(c.merged)}
                </li>
              {/each}
            </ul>
            <p class="note">Isolated deterministic fixtures — no network requests are made by the simulator.</p>
          </div>
        {/if}
        {#if sync?.events?.length}
          <details>
            <summary>Queue event log ({sync.events.length})</summary>
            <ul class="log">
              {#each sync.events.slice(-12) as ev, i (i)}
                <li>{new Date(ev.at).toLocaleTimeString()} — {ev.message}</li>
              {/each}
            </ul>
          </details>
        {/if}
      </section>

      <!-- counters -->
      <section class="card" aria-label="Local operation counters">
        <h2>Local counters <span class="hint">never transmitted</span></h2>
        <table>
          <tbody>
            <tr><td>Commands executed</td><td>{s.counters.commands}</td></tr>
            <tr><td>Undo operations</td><td>{s.counters.undos}</td></tr>
            <tr><td>Exports</td><td>{s.counters.exports}</td></tr>
            <tr><td>Imports</td><td>{s.counters.imports}</td></tr>
            <tr><td>Audits</td><td>{s.counters.audits}</td></tr>
            <tr><td>Revisions saved</td><td>{s.counters.revisionsSaved}</td></tr>
            <tr><td>Undo stack depth</td><td>{s.undoStack.length} (cap 120)</td></tr>
            <tr><td>Redo stack depth</td><td>{s.redoStack.length}</td></tr>
          </tbody>
        </table>
        {#if s.lastExport}
          <p class="note">
            Last export: <strong>{s.lastExport.label}</strong> · {s.lastExport.bytes} bytes ·
            sha256 <code>{s.lastExport.sha256.slice(0, 24)}…</code> · {new Date(s.lastExport.at).toLocaleTimeString()}
          </p>
        {/if}
        {#if typeof performance !== 'undefined' && performance.memory}
          <p class="note">JS heap: {(performance.memory.usedJSHeapSize / 1048576).toFixed(1)} MB</p>
        {/if}
      </section>

      <!-- capabilities -->
      <section class="card" aria-label="Capability status">
        <h2>Capabilities</h2>
        {#if s.capabilities}
          <table>
            <tbody>
              {#each Object.entries({
                WebGL2: s.capabilities.webgl2,
                'Web Workers': s.capabilities.workers,
                OffscreenCanvas: s.capabilities.offscreenCanvas,
                IndexedDB: s.capabilities.indexedDB,
                'Storage estimate': s.capabilities.storageEstimate,
                Clipboard: s.capabilities.clipboard,
                'File downloads': s.capabilities.downloads,
                'File picker': s.capabilities.filePicker,
                'crypto.getRandomValues': s.capabilities.randomValues,
                'Capacitor native': s.capabilities.capacitor,
                'Reduced motion': s.capabilities.reducedMotion,
                'Wake Lock': s.capabilities.wakeLock,
                'Service worker': s.capabilities.serviceWorker
              }) as [label, ok] (label)}
                <tr>
                  <td>{label}</td>
                  <td class:pass={ok}>{ok ? 'ACTIVE' : 'RESTRICTED'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
          <p class="note">{s.capabilities.webgl2Detail}</p>
          {#if s.canvasFallback}
            <p class="warn">Canvas Rendering Fallback is ACTIVE — SIMULATOR ACTIVE — CANVAS FALLBACK.</p>
          {/if}
        {:else}
          <p class="note">Probe not run yet.</p>
        {/if}
      </section>

      <!-- real vs simulator -->
      <section class="card wide" aria-label="Sync honesty note">
        <h2>Real sync vs simulator</h2>
        <p class="note">
          <strong>Real sync</strong> only runs when you configure an endpoint, pass the connection
          test, and flush — it then POSTs queued operations (titles, bodies, tags, source notes,
          edges, workspace metadata, tombstones) to <em>your</em> endpoint over the network.
          Without an endpoint the app is <strong>LOCAL ONLY</strong> and makes zero network requests.
          The <strong>simulator</strong> runs isolated deterministic fixtures entirely in-memory
          and is always labelled <strong>SIMULATOR ACTIVE — NO NETWORK REQUESTS</strong>.
          There is no fake cloud sync anywhere in this application.
        </p>
      </section>
    </div>
  </div>
{/if}

<style>
  .admin {
    position: absolute;
    inset: 0;
    overflow: auto;
    padding: 16px 18px 90px;
  }
  .locked-view {
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-width: 640px;
  }
  header {
    display: flex;
    gap: 12px;
    align-items: baseline;
    flex-wrap: wrap;
    margin-bottom: 14px;
  }
  h1 {
    margin: 0;
    font-size: 17px;
  }
  .sub {
    margin: 0;
    font-size: 12.5px;
    color: var(--text-muted);
  }
  .head-actions {
    margin-left: auto;
  }
  h2 {
    margin: 0 0 8px;
    font-size: 12px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-muted);
    display: flex;
    gap: 8px;
    align-items: baseline;
    flex-wrap: wrap;
  }
  .hint {
    font-weight: 400;
    text-transform: none;
    letter-spacing: normal;
    font-size: 11px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
    gap: 12px;
  }
  .card {
    border: 1px solid var(--refract);
    border-radius: 14px;
    padding: 12px 14px;
    background: color-mix(in srgb, var(--panel) 55%, transparent);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .card.wide {
    grid-column: 1 / -1;
  }
  table {
    border-collapse: collapse;
    font-size: 12.5px;
    width: 100%;
  }
  th,
  td {
    border: 1px solid var(--refract);
    padding: 5px 8px;
    text-align: left;
  }
  th {
    color: var(--text-muted);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  td.pass,
  .pass {
    color: var(--ok);
    font-weight: 700;
  }
  td.fail,
  .fail {
    color: var(--danger);
    font-weight: 700;
  }
  .big {
    margin: 0;
    font-size: 14.5px;
    font-weight: 700;
  }
  .big.pass {
    color: var(--ok);
  }
  .big.fail {
    color: var(--danger);
  }
  .big.warn {
    color: var(--warn);
  }
  .note {
    margin: 0;
    font-size: 11.5px;
    color: var(--text-muted);
    line-height: 1.5;
  }
  code {
    font-size: 11.5px;
    background: color-mix(in srgb, var(--panel) 85%, transparent);
    border: 1px solid var(--refract);
    border-radius: 4px;
    padding: 0 4px;
    word-break: break-all;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 11px;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  input {
    background: var(--input-bg);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 12.5px;
    min-height: 38px;
    text-transform: none;
  }
  button {
    background: var(--btn-bg);
    color: var(--text);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 8px 11px;
    font-size: 12.5px;
    cursor: pointer;
    min-height: 38px;
  }
  button:hover {
    border-color: var(--accent);
  }
  .danger {
    color: var(--danger);
    border-color: color-mix(in srgb, var(--danger) 55%, transparent);
  }
  .btn-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .sim-box {
    border: 2px solid var(--warn);
    border-radius: 10px;
    padding: 8px 10px;
    font-size: 12.5px;
    background: color-mix(in srgb, var(--warn) 8%, transparent);
  }
  .sim-box ul {
    margin: 6px 0;
    padding-left: 18px;
  }
  .sim-box li.pass {
    color: var(--ok);
  }
  .sim-box li.fail {
    color: var(--danger);
  }
  .log {
    margin: 6px 0 0;
    padding-left: 16px;
    font-size: 11.5px;
    color: var(--text-muted);
    max-height: 160px;
    overflow: auto;
  }
  details summary {
    cursor: pointer;
    font-size: 12px;
    color: var(--text-muted);
  }
  .warn {
    color: var(--warn);
    font-weight: 700;
    font-size: 12.5px;
  }
  .locked-view p {
    font-size: 13.5px;
    color: var(--text-muted);
    line-height: 1.6;
  }
</style>
