<script>
  /**
   * HardwareGatekeeper — probes actual support for WebGL2, workers,
   * OffscreenCanvas, IndexedDB persistence, storage estimate, clipboard,
   * downloads/file picker, crypto randomness, Capacitor native runtime,
   * reduced motion, and Wake Lock. Badges never claim ACTIVE unless the
   * real probe succeeded. One-tap checks: Run Graph Demo, Run Local Sync
   * Simulation, and Canvas Rendering Fallback.
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';

  const s = atlas.state;
  let reprobeAt = $state(0);

  const checks = $derived(
    s.capabilities
      ? [
          { id: 'webgl2', label: 'WebGL2 rendering', ok: s.capabilities.webgl2, detail: s.capabilities.webgl2Detail },
          { id: 'workers', label: 'Web Workers', ok: s.capabilities.workers, detail: s.capabilities.workers ? 'Force layout runs in a dedicated worker' : 'Force layout falls back to main thread' },
          { id: 'offscreen', label: 'OffscreenCanvas', ok: s.capabilities.offscreenCanvas, detail: s.capabilities.offscreenCanvas ? 'Available for background raster work' : 'Not available — main-thread canvas only' },
          { id: 'idb', label: 'IndexedDB persistence', ok: s.capabilities.indexedDB, detail: s.capabilities.indexedDB ? 'mind_atlas_db with exactly five object stores' : 'Storage unavailable — session-only editing' },
          { id: 'estimate', label: 'Storage estimate', ok: s.capabilities.storageEstimate, detail: s.capabilities.storageEstimate ? `${((s.capabilities.storageUsage || 0) / 1048576).toFixed(2)} MB used / ${((s.capabilities.storageQuota || 0) / 1073741824).toFixed(2)} GB quota` : 'navigator.storage.estimate() unavailable' },
          { id: 'clipboard', label: 'Clipboard API', ok: s.capabilities.clipboard, detail: s.capabilities.clipboard ? 'Copy actions enabled' : 'Copy falls back to a warning — use downloads' },
          { id: 'downloads', label: 'File downloads', ok: s.capabilities.downloads, detail: s.capabilities.downloads ? 'All exports produce real bytes via object URLs' : 'Downloads blocked by the browser' },
          { id: 'picker', label: 'File picker', ok: s.capabilities.filePicker, detail: s.capabilities.filePicker ? 'showOpenFilePicker available' : 'Uses <input type=file> fallback' },
          { id: 'random', label: 'crypto.getRandomValues', ok: s.capabilities.randomValues, detail: s.capabilities.randomValues ? 'ID creation enabled' : 'ID-creating actions are DISABLED and explained' },
          { id: 'cap', label: 'Capacitor native runtime', ok: s.capabilities.capacitor, detail: s.capabilities.capacitor ? 'Native bridge detected' : 'Running as a web app — share plugin activates inside the APK' },
          { id: 'motion', label: 'Reduced motion preference', ok: s.capabilities.reducedMotion, detail: s.capabilities.reducedMotion ? 'reduce — animations suppressed' : 'no-preference — springs allowed (unless Assist mode is on)' },
          { id: 'wake', label: 'Wake Lock', ok: s.capabilities.wakeLock, detail: s.capabilities.wakeLock ? 'Available (never acquired automatically)' : 'Unavailable — screen may sleep during long sessions' }
        ]
      : []
  );

  async function reprobe() {
    await atlas.probeCapabilities();
    reprobeAt = Date.now();
    atlas.toast('Capabilities re-probed.', 'success', 2000);
  }

  async function runDemo() {
    try {
      await atlas.runGraphDemo();
      atlas.closeDrawers();
      atlas.state.activeView = 'map';
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error', 6000);
    }
  }

  async function runSim() {
    try {
      const result = await atlas.runSyncSimulation();
      atlas.toast(result.mode, 'success', 6000);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  function toggleFallback() {
    if (!s.capabilities?.webgl2) {
      atlas.toast('WebGL2 is genuinely unavailable — the Canvas fallback is already active (SIMULATOR ACTIVE — CANVAS FALLBACK).', 'warning', 6000);
      return;
    }
    s.canvasFallback = !s.canvasFallback;
    atlas.toast(
      s.canvasFallback
        ? 'Canvas Rendering Fallback activated — SIMULATOR ACTIVE — CANVAS FALLBACK.'
        : 'WebGL2 underlay restored.',
      'info',
      4500
    );
  }

  function badge(ok, extra = '') {
    if (extra === 'sim') return 'SIMULATOR ACTIVE';
    return ok ? 'ACTIVE' : 'RESTRICTED';
  }
</script>

<div class="gate" role="dialog" aria-label="Hardware gatekeeper">
  <header>
    <h2>Hardware Gatekeeper</h2>
    <button type="button" class="icon-btn" aria-label="Close gatekeeper" title="Close (Escape)" onclick={() => atlas.closeDrawers()}>✕</button>
  </header>
  <p class="sub">
    Every badge reflects a real probe run in this browser — nothing is reported as
    ACTIVE unless the feature actually works. {#if reprobeAt}Last probe: {new Date(reprobeAt).toLocaleTimeString()}.{/if}
  </p>

  <ul class="checks">
    {#each checks as c (c.id)}
      <li>
        <div class="check-head">
          <span class="label">{c.label}</span>
          <span class="badge" class:active={c.ok} class:restricted={!c.ok}>{badge(c.ok)}</span>
        </div>
        <p class="detail">{c.detail}</p>
      </li>
    {/each}
    {#if s.canvasFallback}
      <li>
        <div class="check-head">
          <span class="label">Canvas rendering fallback</span>
          <span class="badge sim">SIMULATOR ACTIVE</span>
        </div>
        <p class="detail">SIMULATOR ACTIVE — CANVAS FALLBACK (WebGL2 unavailable or manually overridden).</p>
      </li>
    {/if}
    {#if s.sync?.mode === 'SIMULATOR'}
      <li>
        <div class="check-head">
          <span class="label">Sync</span>
          <span class="badge sim">SIMULATOR ACTIVE</span>
        </div>
        <p class="detail">SIMULATOR ACTIVE — NO NETWORK REQUESTS.</p>
      </li>
    {/if}
  </ul>

  <div class="taps">
    <button type="button" class="primary" onclick={runDemo}>Run Graph Demo</button>
    <button type="button" onclick={runSim}>Run Local Sync Simulation</button>
    <button type="button" onclick={toggleFallback}>Canvas Rendering Fallback</button>
    <button type="button" onclick={reprobe}>Re-probe hardware</button>
  </div>
  <p class="sub">
    Run Graph Demo opens the real generated demo workspace (GENERATED DEMO) — fully editable
    local data. The sync simulation uses isolated fixtures and never touches the network.
    The fallback badge appears only when WebGL2 is unavailable or you override it.
  </p>
</div>

<style>
  .gate {
    background: var(--glass-fallback);
    border: 1px solid var(--refract);
    border-radius: 16px;
    padding: 14px 16px;
    width: min(560px, calc(100vw - 24px));
    max-height: min(80vh, 720px);
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-shadow: 0 24px 60px rgb(0 0 0 / 0.45);
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  h2 {
    margin: 0;
    font-size: 15px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  .icon-btn {
    border: 1px solid var(--refract);
    background: transparent;
    color: var(--text);
    border-radius: 8px;
    width: 32px;
    height: 32px;
    cursor: pointer;
  }
  .sub {
    margin: 0;
    font-size: 11.5px;
    color: var(--text-muted);
    line-height: 1.5;
  }
  .checks {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .checks li {
    border: 1px solid var(--refract);
    border-radius: 10px;
    padding: 8px 10px;
    background: color-mix(in srgb, var(--panel) 55%, transparent);
  }
  .check-head {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    align-items: center;
  }
  .label {
    font-size: 13px;
    font-weight: 600;
  }
  .badge {
    font-size: 9.5px;
    font-weight: 800;
    letter-spacing: 0.07em;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 2px 9px;
    flex: none;
  }
  .badge.active {
    color: var(--ok);
  }
  .badge.restricted {
    color: var(--warn);
  }
  .badge.sim {
    color: var(--edge-ref);
    border-style: dashed;
  }
  .detail {
    margin: 4px 0 0;
    font-size: 11.5px;
    color: var(--text-muted);
  }
  .taps {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 4px;
    border-top: 1px dashed var(--refract);
  }
  button {
    background: var(--btn-bg);
    color: var(--text);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 9px 13px;
    font-size: 12.5px;
    cursor: pointer;
    min-height: 42px;
  }
  button:hover {
    border-color: var(--accent);
  }
  .primary {
    background: color-mix(in srgb, var(--accent) 32%, var(--btn-bg));
    border-color: var(--accent);
    font-weight: 650;
  }
</style>
