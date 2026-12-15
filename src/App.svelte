<script>
  /**
   * App.svelte — MIND-ATLAS shell: skippable ≤1.5s splash, compact chrome
   * (≤8% of the viewport), full-bleed surface, Depth Push drawers, mobile
   * APK frame toggle (live 390×844 device frame over the real app), global
   * keyboard shortcuts, themes, and RBAC role switching.
   */
  import { onMount } from 'svelte';
  import { atlas } from './lib/stores/atlasStore.svelte.js';
  import AtlasCanvas from './components/AtlasCanvas.svelte';
  import GraphInspector from './components/GraphInspector.svelte';
  import MarkdownStudio from './components/MarkdownStudio.svelte';
  import EvidenceMatrix from './components/EvidenceMatrix.svelte';
  import StructureDoctor from './components/StructureDoctor.svelte';
  import RevisionDrawer from './components/RevisionDrawer.svelte';
  import AdminInspector from './components/AdminInspector.svelte';
  import NavigationDock from './components/NavigationDock.svelte';
  import WorkspaceSwitcher from './components/WorkspaceSwitcher.svelte';
  import NodeInspector from './components/NodeInspector.svelte';
  import GraphSearch from './components/GraphSearch.svelte';
  import HardwareGatekeeper from './components/HardwareGatekeeper.svelte';
  import ApkDownloadHub from './components/ApkDownloadHub.svelte';

  const s = atlas.state;
  let gatekeeperOpen = $state(false);
  let deleteDialog = $state(null); // { nodeId }
  let deleteStrategy = $state('reparent');
  let splashProgress = $state(0);
  let frameScale = $state(1);
  let roleMenu = $state(false);
  let updateReady = $state(false);

  const workspace = $derived(s.workspaces.find((w) => w.id === s.activeWorkspaceId));
  const depthPush = $derived(atlas.anyDrawerOpen() || gatekeeperOpen || !!deleteDialog);

  const viewTitles = {
    map: 'Atlas Canvas',
    outline: 'Outline',
    markdown: 'Markdown Studio',
    evidence: 'Evidence Matrix',
    doctor: 'Structure Doctor',
    revisions: 'Revisions',
    admin: 'Admin Inspector'
  };

  onMount(() => {
    // splash: skippable, auto-dismiss at 1.5s max
    const start = performance.now();
    let raf;
    const tick = (t) => {
      splashProgress = Math.min(1, (t - start) / 1400);
      if (splashProgress < 1 && s.splashVisible) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const timer = setTimeout(() => atlas.dismissSplash(), 1500);
    const skip = () => atlas.dismissSplash();
    window.addEventListener('pointerdown', skip, { once: true });
    window.addEventListener('keydown', skip, { once: true });

    atlas.init();

    // theme restore
    try {
      const stored = localStorage.getItem('mind-atlas-theme');
      if (stored) atlas.setTheme(stored);
      else atlas.setTheme('obsidian');
    } catch {
      atlas.setTheme('obsidian');
    }

    // reduced-motion listener
    try {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      const apply = () => atlas.setAssistMode(mq.matches || s.assistMode);
      mq.addEventListener?.('change', apply);
    } catch {
      /* ignore */
    }

    // delete-node dialog bridge (canvas / outline / inspector)
    const onDelete = (e) => {
      const id = e.detail?.nodeId;
      if (id && atlas.nodeById(id)) {
        deleteDialog = { nodeId: id };
        deleteStrategy = 'reparent';
      }
    };
    window.addEventListener('mind-atlas:delete-node', onDelete);

    // PWA update-ready prompt and store-level toasts from main.js
    const onUpdateReady = () => (updateReady = true);
    const onStoreToast = (e) => {
      if (e.detail?.message) atlas.toast(e.detail.message, e.detail.tone || 'info', 6000);
    };
    window.addEventListener('mind-atlas:sw-update-ready', onUpdateReady);
    window.addEventListener('mind-atlas:toast', onStoreToast);

    // APK frame scaling
    const fitFrame = () => {
      const avail = Math.min(window.innerHeight - 120, 844);
      frameScale = Math.min(1, avail / 844, (window.innerWidth - 40) / 390);
    };
    fitFrame();
    window.addEventListener('resize', fitFrame);

    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      window.removeEventListener('mind-atlas:delete-node', onDelete);
      window.removeEventListener('mind-atlas:sw-update-ready', onUpdateReady);
      window.removeEventListener('mind-atlas:toast', onStoreToast);
      window.removeEventListener('resize', fitFrame);
    };
  });

  /* -------------------------------------------------- global shortcuts */

  function isTypingTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  function onKeydown(e) {
    if (s.splashVisible) {
      atlas.dismissSplash();
      return;
    }
    const typing = isTypingTarget(e.target);
    const mod = e.ctrlKey || e.metaKey;

    // Escape always works (close dialogs/drawers)
    if (e.key === 'Escape') {
      if (deleteDialog) {
        deleteDialog = null;
        e.preventDefault();
        return;
      }
      if (gatekeeperOpen) {
        gatekeeperOpen = false;
        e.preventDefault();
        return;
      }
      if (atlas.anyDrawerOpen()) {
        atlas.closeDrawers();
        e.preventDefault();
        return;
      }
      if (s.relationshipTool) {
        atlas.setRelationshipTool(null);
        s.connectFromId = null;
        e.preventDefault();
        return;
      }
      if (s.activeView !== 'map') {
        atlas.setView('map');
        e.preventDefault();
      }
      return;
    }

    if (typing) return; // ignore global shortcuts while typing

    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      atlas.toggleDrawer('search', true);
      return;
    }
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) atlas.redo();
      else atlas.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      atlas.saveRevision('Manual save (Ctrl+S)').catch((err) => atlas.toast(String(err.message), 'error'));
      return;
    }
    if (mod && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      document.getElementById('export-popover')?.remove();
      atlas.exportJSON().catch((err) => atlas.toast(String(err.message), 'error'));
      return;
    }
    if (mod) return;

    switch (e.key) {
      case 'F':
      case 'f':
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('mind-atlas:fit-view'));
        break;
      case '1':
        atlas.setView('map');
        break;
      case '2':
        atlas.setView('outline');
        break;
      case '3':
        atlas.setView('markdown');
        break;
      case '4':
        if (atlas.can('evidence')) atlas.setView('evidence');
        else atlas.toast('Evidence Matrix needs the PRO role (top bar).', 'warning', 4500);
        break;
      case '5':
        atlas.setView('doctor');
        break;
      case '6':
        atlas.setView('revisions');
        break;
      case '7':
        if (atlas.can('admin')) atlas.setView('admin');
        else atlas.toast('Admin Inspector needs the ADMIN role (top bar).', 'warning', 4500);
        break;
      case '?':
        gatekeeperOpen = !gatekeeperOpen;
        break;
      default:
        break;
    }
  }

  async function confirmDelete() {
    const { nodeId } = deleteDialog;
    deleteDialog = null;
    try {
      await atlas.deleteNode(nodeId, deleteStrategy);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  function setRole(role) {
    atlas.setRole(role);
    roleMenu = false;
  }

  function themeLabel(t) {
    return { obsidian: 'Dark Obsidian', daylight: 'Daylight Frost', ember: 'Darkroom Ember', eco: 'Eco-Glass' }[t] || t;
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div
  class="shell"
  data-shell={s.frameMode}
  data-theme={s.theme}
  class:depth-push={depthPush}
>
  {#if s.splashVisible}
    <div class="splash" role="status" aria-label="Loading MIND-ATLAS">
      <div class="splash-card">
        <div class="logo" aria-hidden="true">
          <svg viewBox="0 0 64 64" width="56" height="56" fill="none" stroke="currentColor" stroke-width="2.4">
            <circle cx="32" cy="32" r="6" />
            <circle cx="12" cy="16" r="4.5" />
            <circle cx="52" cy="14" r="4.5" />
            <circle cx="14" cy="50" r="4.5" />
            <circle cx="50" cy="48" r="4.5" />
            <path d="M27 28L15 18M37 27L49 16M28 37L16 47M37 37L47 45" />
          </svg>
        </div>
        <h1>MIND-ATLAS</h1>
        <p>Mind Map &amp; Knowledge Graph Studio · offline-first</p>
        <div class="splash-bar" aria-hidden="true"><span style="width:{Math.round(splashProgress * 100)}%"></span></div>
        <button type="button" class="skip" onclick={() => atlas.dismissSplash()}>Skip intro (any key)</button>
      </div>
    </div>
  {/if}

  <div class="device-frame" class:active={s.frameMode === 'apk'} style="--frame-scale: {frameScale}">
    {#if s.frameMode === 'apk'}
      <div class="frame-notch" aria-hidden="true"></div>
    {/if}

    <div class="workspace-layer">
      <!-- compact top chrome -->
      <header class="topbar">
        <div class="brand">
          <span class="mark" aria-hidden="true">◈</span>
          <button
            type="button"
            class="ws-btn"
            aria-label="Open workspace switcher"
            title="Workspaces"
            onclick={() => atlas.toggleDrawer('workspaces', true)}
          >
            {workspace?.title ?? 'No workspace'}
            {#if workspace?.demo}<span class="badge demo">GENERATED DEMO</span>{/if}
          </button>
        </div>

        <span class="view-title" aria-live="polite">{viewTitles[s.activeView]}</span>

        <div class="top-actions">
          <span
            class="sync-chip"
            class:sim={s.sync?.mode === 'SIMULATOR'}
            title={s.sync?.statusLabel ?? 'LOCAL ONLY'}
          >
            {s.sync?.mode === 'SIMULATOR' ? 'SIMULATOR ACTIVE — NO NETWORK REQUESTS' : s.sync?.mode === 'REMOTE' ? (s.sync?.statusLabel ?? 'REMOTE') : 'LOCAL ONLY'}
          </span>

          {#if s.exportProgress.active}
            <span class="export-chip" role="status" aria-live="polite">
              ⟳ {s.exportProgress.label} {s.exportProgress.percent}%
            </span>
          {/if}

          <span class="role-chip" title="Local interface preference — never an account or a paywall">
            ROLE:
            <button type="button" class="role-pick" aria-haspopup="menu" aria-expanded={roleMenu} onclick={() => (roleMenu = !roleMenu)}>
              {s.rbacRole.toUpperCase()} ▾
            </button>
            {#if roleMenu}
              <span class="role-menu" role="menu">
                {#each atlas.ROLES as r (r)}
                  <button type="button" role="menuitemradio" aria-checked={s.rbacRole === r} class:current={s.rbacRole === r} onclick={() => setRole(r)}>
                    {r.toUpperCase()}
                    <small>{r === 'standard' ? 'canvas · outline · markdown · search · export' : r === 'pro' ? '+ filters · path · evidence · diff' : '+ parity · vault · sync · diagnostics'}</small>
                  </button>
                {/each}
              </span>
            {/if}
          </span>

          <label class="theme-pick" title="Theme">
            <span class="sr-only">Theme</span>
            <select value={s.theme} onchange={(e) => atlas.setTheme(e.target.value)} aria-label="Theme">
              {#each atlas.THEMES as t (t)}
                <option value={t}>{themeLabel(t)}</option>
              {/each}
            </select>
          </label>

          <button
            type="button"
            class="icon-btn"
            aria-pressed={s.assistMode}
            title="Assist mode: reduce motion"
            aria-label="Toggle assist mode (reduced motion)"
            onclick={() => atlas.setAssistMode(!s.assistMode)}
          >{s.assistMode ? '🐢' : '🐇'}</button>

          <button
            type="button"
            class="icon-btn"
            title="Hardware gatekeeper (?)"
            aria-label="Open hardware gatekeeper"
            onclick={() => (gatekeeperOpen = !gatekeeperOpen)}
          >⚙</button>

          <button
            type="button"
            class="frame-toggle"
            aria-pressed={s.frameMode === 'apk'}
            title="Toggle Desktop | Mobile APK frame preview"
            onclick={() => atlas.setFrameMode(s.frameMode === 'apk' ? 'desktop' : 'apk')}
          >
            {s.frameMode === 'apk' ? '🖥 Desktop' : '📱 Mobile APK'}
          </button>
        </div>
      </header>

      <!-- main surface -->
      <main class="surface" aria-label="{viewTitles[s.activeView]} surface">
        {#if !s.initialized}
          <div class="boot" role="status">Opening offline vault…</div>
        {:else if s.initError}
          <div class="boot error" role="alert">
            <p>Vault problem: {s.initError}</p>
            <p class="muted">Your last in-memory graph is still editable; persistence will retry on the next change.</p>
            <button type="button" onclick={() => { s.initError = null; atlas.schedulePersist(); }}>Retry persistence</button>
          </div>
        {:else if s.workspaces.length === 0}
          <div class="boot" role="status">
            <p>No workspaces exist yet.</p>
            <div class="row-btns">
              <button type="button" onclick={() => atlas.createWorkspace('My first atlas').catch((err) => atlas.toast(String(err.message), 'error'))}>
                Create workspace
              </button>
              <button type="button" onclick={() => atlas.runGraphDemo().catch((err) => atlas.toast(String(err.message), 'error'))}>
                Regenerate demo (GENERATED DEMO)
              </button>
            </div>
          </div>
        {:else}
          {#if s.activeView === 'map'}
            <AtlasCanvas />
          {:else if s.activeView === 'outline'}
            <GraphInspector />
          {:else if s.activeView === 'markdown'}
            <MarkdownStudio />
          {:else if s.activeView === 'evidence'}
            <EvidenceMatrix />
          {:else if s.activeView === 'doctor'}
            <StructureDoctor />
          {:else if s.activeView === 'revisions'}
            <RevisionDrawer />
          {:else if s.activeView === 'admin'}
            <AdminInspector />
          {/if}
        {/if}

        <NavigationDock />
      </main>

      <!-- drawers (Depth Push over the workspace layer) -->
      {#if s.drawers.workspaces}
        <div class="drawer" role="dialog" aria-label="Workspace switcher drawer">
          <WorkspaceSwitcher />
        </div>
      {/if}
      {#if s.drawers.inspector}
        <div class="drawer right" role="dialog" aria-label="Node inspector drawer">
          <NodeInspector />
        </div>
      {/if}
      {#if s.drawers.search}
        <div class="drawer" role="dialog" aria-label="Search drawer">
          <GraphSearch />
        </div>
      {/if}
      {#if s.drawers.apk}
        <div class="drawer" role="dialog" aria-label="APK hub drawer">
          <ApkDownloadHub />
        </div>
      {/if}
      {#if depthPush && (atlas.anyDrawerOpen() || gatekeeperOpen)}
        <button
          type="button"
          class="backdrop"
          aria-label="Close drawer"
          onclick={() => {
            atlas.closeDrawers();
            gatekeeperOpen = false;
          }}
        ></button>
      {/if}
    </div>

    {#if s.frameMode === 'apk'}
      <div class="frame-home" aria-hidden="true"></div>
    {/if}
  </div>

  <!-- toasts -->
  <div class="toasts" role="status" aria-live="polite">
    {#each s.toasts as t (t.id)}
      <div class="toast {t.tone}">{t.message}</div>
    {/each}
  </div>

  <!-- update-ready prompt (never reloads mid-edit silently) -->
  {#if updateReady}
    <div class="update-bar" role="alert">
      <span>A new version of MIND-ATLAS is ready.</span>
      {#if s.processing}
        <span class="muted">Finish your current export/edit first — reload is deferred.</span>
      {/if}
      <button type="button" onclick={() => window.location.reload()}>Reload now</button>
      <button type="button" onclick={() => (updateReady = false)}>Later</button>
    </div>
  {/if}

  <!-- gatekeeper modal -->
  {#if gatekeeperOpen}
    <div class="modal-backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && (gatekeeperOpen = false)}>
      <HardwareGatekeeper />
    </div>
  {/if}

  <!-- delete node explicit-choice dialog -->
  {#if deleteDialog}
    {@const node = atlas.nodeById(deleteDialog.nodeId)}
    {@const childCount = atlas.childrenOf(deleteDialog.nodeId).length}
    <div class="modal-backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && (deleteDialog = null)}>
      <div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="del-title">
        <h2 id="del-title">Delete “{node?.title}”?</h2>
        <p class="muted">
          This node has {childCount} direct child{childCount === 1 ? '' : 's'}.
          Choose exactly what should happen — nothing is deleted implicitly.
        </p>
        <div class="strategies" role="radiogroup" aria-label="Delete strategy">
          <label class:strategy-active={deleteStrategy === 'reparent'}>
            <input type="radio" name="del-strategy" value="reparent" bind:group={deleteStrategy} disabled={childCount === 0} />
            <strong>Reparent children</strong>
            <small>Move the {childCount} child{childCount === 1 ? '' : 's'} to this node’s parent, then delete the node.</small>
          </label>
          <label class:strategy-active={deleteStrategy === 'subtree'}>
            <input type="radio" name="del-strategy" value="subtree" bind:group={deleteStrategy} />
            <strong>Delete subtree</strong>
            <small>Delete this node and every descendant ({childCount > 0 ? 'including all children' : 'no children — just this node'}). Undoable.</small>
          </label>
          <label class:strategy-active={deleteStrategy === 'cancel'}>
            <input type="radio" name="del-strategy" value="cancel" bind:group={deleteStrategy} />
            <strong>Cancel</strong>
            <small>Keep everything as it is.</small>
          </label>
        </div>
        <div class="modal-actions">
          <button type="button" onclick={() => (deleteDialog = null)}>Close</button>
          <button type="button" class="danger" onclick={confirmDelete}>
            {deleteStrategy === 'cancel' ? 'Cancel' : deleteStrategy === 'subtree' ? 'Delete subtree' : 'Reparent & delete'}
          </button>
        </div>
      </div>
    </div>
  {/if}

  <!-- first-run capability note -->
  {#if s.initialized && !s.splashVisible && s.capabilities && !s.capabilities.randomValues}
    <div class="global-warning" role="alert">
      ⚠ Secure randomness unavailable — actions that create nodes, edges, or workspaces are
      disabled and explain why. Everything else keeps working.
    </div>
  {/if}
</div>

<style>
  .shell {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    color: var(--text);
    font-family: var(--font);
    overflow: hidden;
  }

  /* ------------------------------------------------------------ splash */
  .splash {
    position: fixed;
    inset: 0;
    z-index: 100;
    display: grid;
    place-items: center;
    background: var(--bg);
    cursor: pointer;
  }
  .splash-card {
    text-align: center;
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: center;
    animation: fade-in 300ms ease;
  }
  .logo {
    color: var(--accent);
  }
  .splash h1 {
    margin: 0;
    font-size: 26px;
    letter-spacing: 0.14em;
  }
  .splash p {
    margin: 0;
    font-size: 12.5px;
    color: var(--text-muted);
  }
  .splash-bar {
    width: 220px;
    height: 4px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    overflow: hidden;
  }
  .splash-bar span {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width 120ms linear;
  }
  .skip {
    margin-top: 8px;
    background: none;
    border: 1px solid var(--refract);
    color: var(--text-muted);
    border-radius: 999px;
    font-size: 11px;
    padding: 6px 14px;
    cursor: pointer;
    min-height: 32px;
  }
  @keyframes fade-in {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  /* ------------------------------------------------------------ frame */
  .device-frame {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .device-frame.active {
    width: 390px;
    height: 844px;
    max-width: 100vw;
    max-height: 100vh;
    margin: auto;
    border: 10px solid #15181f;
    border-radius: 42px;
    overflow: hidden;
    box-shadow: 0 30px 80px rgb(0 0 0 / 0.6), inset 0 0 0 2px #2a2f3d;
    transform: scale(var(--frame-scale, 1));
    transform-origin: center;
    background: var(--bg);
    flex: none;
  }
  .frame-notch {
    position: absolute;
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    width: 130px;
    height: 24px;
    background: #15181f;
    border-radius: 0 0 14px 14px;
    z-index: 80;
    pointer-events: none;
  }
  .frame-home {
    position: absolute;
    bottom: 6px;
    left: 50%;
    transform: translateX(-50%);
    width: 120px;
    height: 4px;
    border-radius: 999px;
    background: #3a4152;
    z-index: 80;
    pointer-events: none;
  }
  :global(.shell[data-shell='apk']) .topbar {
    padding-top: 26px;
    height: auto;
    min-height: 62px;
    flex-wrap: wrap;
    row-gap: 4px;
  }
  /* Inside the 390px device frame the chrome reflows to mobile layout
     regardless of window width — this is the live app, not a screenshot. */
  :global(.shell[data-shell='apk']) .view-title,
  :global(.shell[data-shell='apk']) .theme-pick,
  :global(.shell[data-shell='apk']) .sync-chip {
    display: none;
  }
  :global(.shell[data-shell='apk']) .ws-btn {
    max-width: 150px;
    font-size: 11.5px;
  }
  :global(.shell[data-shell='apk']) .top-actions {
    gap: 5px;
  }
  :global(.shell[data-shell='apk']) .toasts {
    top: 96px;
    width: calc(100% - 24px);
  }

  /* ------------------------------------------------------------ depth push */
  .workspace-layer {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    transform-origin: center;
    transition:
      transform 260ms cubic-bezier(0.2, 0.9, 0.3, 1),
      border-radius 260ms ease,
      filter 260ms ease;
    border-radius: 0;
    overflow: hidden;
  }
  .shell.depth-push .workspace-layer {
    transform: scale(0.94);
    border-radius: 28px;
    filter: blur(8px);
  }
  :global(html[data-reduced-motion='true']) .workspace-layer {
    transition: none;
  }
  :global(html[data-reduced-motion='true']) .shell.depth-push .workspace-layer {
    filter: none;
  }

  /* ------------------------------------------------------------ topbar */
  .topbar {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 40px;
    padding: 0 10px;
    border-bottom: 1px solid var(--refract);
    background: color-mix(in srgb, var(--glass) 86%, transparent);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    z-index: 10;
    flex: none;
  }
  @supports not (backdrop-filter: blur(1px)) {
    .topbar {
      background: var(--glass-fallback);
    }
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .mark {
    color: var(--accent);
    font-size: 15px;
  }
  .ws-btn {
    background: none;
    border: 1px solid transparent;
    color: var(--text);
    font-size: 12.5px;
    font-weight: 650;
    padding: 5px 9px;
    border-radius: 8px;
    cursor: pointer;
    display: inline-flex;
    gap: 7px;
    align-items: center;
    max-width: 34vw;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-height: 32px;
  }
  .ws-btn:hover,
  .ws-btn:focus-visible {
    border-color: var(--refract);
    outline: none;
  }
  .badge.demo {
    font-size: 8.5px;
    font-weight: 800;
    letter-spacing: 0.07em;
    color: var(--demo);
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 1px 6px;
    flex: none;
  }
  .view-title {
    font-size: 11px;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--text-muted);
    flex: none;
  }
  .top-actions {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .sync-chip {
    font-size: 9.5px;
    font-weight: 800;
    letter-spacing: 0.06em;
    color: var(--ok);
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 3px 9px;
    white-space: nowrap;
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sync-chip.sim {
    color: var(--edge-ref);
    border-style: dashed;
  }
  .export-chip {
    font-size: 9.5px;
    font-weight: 800;
    letter-spacing: 0.06em;
    color: var(--accent);
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 3px 9px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .role-chip {
    position: relative;
    font-size: 9.5px;
    font-weight: 800;
    letter-spacing: 0.06em;
    color: var(--text-muted);
    display: inline-flex;
    gap: 4px;
    align-items: center;
  }
  .role-pick {
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    border: 1px solid var(--accent);
    color: var(--accent);
    font-size: 9.5px;
    font-weight: 800;
    letter-spacing: 0.06em;
    border-radius: 999px;
    padding: 4px 9px;
    cursor: pointer;
    min-height: 26px;
  }
  .role-menu {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    background: var(--glass-fallback);
    border: 1px solid var(--refract);
    border-radius: 12px;
    padding: 7px;
    z-index: 70;
    width: 250px;
    box-shadow: 0 18px 44px rgb(0 0 0 / 0.5);
  }
  .role-menu button {
    text-align: left;
    background: transparent;
    border: 1px solid transparent;
    color: var(--text);
    font-size: 11.5px;
    font-weight: 800;
    letter-spacing: 0.05em;
    border-radius: 8px;
    padding: 8px 10px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-height: 44px;
  }
  .role-menu button small {
    font-weight: 400;
    letter-spacing: normal;
    color: var(--text-muted);
    font-size: 10.5px;
  }
  .role-menu button.current,
  .role-menu button:hover {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .theme-pick select {
    background: var(--input-bg);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 8px;
    font-size: 11px;
    padding: 5px 6px;
    min-height: 30px;
    max-width: 140px;
  }
  .icon-btn {
    background: transparent;
    border: 1px solid var(--refract);
    border-radius: 8px;
    color: var(--text);
    width: 32px;
    height: 32px;
    min-width: 32px;
    cursor: pointer;
    font-size: 13px;
    display: grid;
    place-items: center;
  }
  .icon-btn[aria-pressed='true'] {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .frame-toggle {
    background: color-mix(in srgb, var(--accent) 20%, transparent);
    border: 1px solid var(--accent);
    color: var(--text);
    font-size: 11px;
    font-weight: 700;
    border-radius: 999px;
    padding: 6px 11px;
    cursor: pointer;
    white-space: nowrap;
    min-height: 32px;
  }
  .frame-toggle[aria-pressed='true'] {
    background: var(--accent);
    color: var(--bg);
  }

  /* ------------------------------------------------------------ surface */
  .surface {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  .boot {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--text-muted);
    font-size: 14px;
    text-align: center;
    padding: 30px;
  }
  .boot.error {
    flex-direction: column;
    gap: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .muted {
    color: var(--text-muted);
    font-size: 12.5px;
  }
  .boot button {
    background: var(--btn-bg);
    border: 1px solid var(--accent);
    color: var(--text);
    border-radius: 8px;
    padding: 9px 14px;
    cursor: pointer;
    min-height: 40px;
  }
  .row-btns {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    justify-content: center;
    margin-top: 10px;
  }

  /* ------------------------------------------------------------ drawers */
  .drawer {
    position: absolute;
    top: 12px;
    left: 12px;
    bottom: 76px;
    z-index: 40;
    max-width: calc(100% - 24px);
    animation: drawer-in 220ms cubic-bezier(0.2, 0.9, 0.3, 1);
  }
  .drawer.right {
    left: auto;
    right: 12px;
  }
  @keyframes drawer-in {
    from {
      opacity: 0;
      transform: translateY(10px) scale(0.985);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }
  :global(html[data-reduced-motion='true']) .drawer {
    animation: none;
  }
  .backdrop {
    position: absolute;
    inset: 0;
    z-index: 35;
    background: rgb(0 0 0 / 0.35);
    border: none;
    cursor: pointer;
    animation: fade-in 180ms ease;
  }

  /* ------------------------------------------------------------ toasts */
  .toasts {
    position: fixed;
    top: 52px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 90;
    display: flex;
    flex-direction: column;
    gap: 7px;
    width: min(560px, calc(100vw - 24px));
    pointer-events: none;
  }
  .toast {
    background: var(--glass-fallback);
    border: 1px solid var(--refract);
    border-left-width: 4px;
    border-radius: 10px;
    padding: 9px 13px;
    font-size: 12.5px;
    box-shadow: 0 14px 34px rgb(0 0 0 / 0.4);
    animation: toast-in 200ms ease;
    pointer-events: auto;
  }
  .toast.success {
    border-left-color: var(--ok);
  }
  .toast.error {
    border-left-color: var(--danger);
  }
  .toast.warning {
    border-left-color: var(--warn);
  }
  .toast.info {
    border-left-color: var(--accent);
  }
  @keyframes toast-in {
    from {
      opacity: 0;
      transform: translateY(-8px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }
  :global(html[data-reduced-motion='true']) .toast {
    animation: none;
  }

  /* ------------------------------------------------------------ modals */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 0.55);
    display: grid;
    place-items: center;
    z-index: 85;
    padding: 18px;
    overflow: auto;
  }
  .modal {
    background: var(--glass-fallback);
    border: 1px solid var(--refract);
    border-radius: 18px;
    padding: 18px 20px;
    max-width: 520px;
    width: 100%;
    box-shadow: 0 30px 80px rgb(0 0 0 / 0.55);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .modal h2 {
    margin: 0;
    font-size: 16.5px;
  }
  .modal p {
    margin: 0;
    font-size: 13px;
    line-height: 1.55;
    color: var(--text-muted);
  }
  .strategies {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .strategies label {
    display: grid;
    grid-template-columns: auto 1fr;
    grid-template-rows: auto auto;
    column-gap: 10px;
    row-gap: 2px;
    align-items: center;
    border: 1px solid var(--refract);
    border-radius: 12px;
    padding: 10px 12px;
    cursor: pointer;
    min-height: 56px;
  }
  .strategies label.strategy-active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .strategies input {
    grid-row: 1 / 3;
    width: 18px;
    height: 18px;
    accent-color: var(--accent);
  }
  .strategies strong {
    font-size: 13.5px;
  }
  .strategies small {
    grid-column: 2;
    font-size: 11.5px;
    color: var(--text-muted);
  }
  .modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .modal-actions button {
    background: var(--btn-bg);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 10px;
    padding: 10px 16px;
    font-size: 13px;
    cursor: pointer;
    min-height: 44px;
  }
  .modal-actions .danger {
    background: color-mix(in srgb, var(--danger) 26%, var(--btn-bg));
    border-color: var(--danger);
    color: var(--text);
    font-weight: 650;
  }

  /* ------------------------------------------------------------ misc */
  .update-bar {
    position: fixed;
    bottom: 78px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 92;
    display: flex;
    gap: 10px;
    align-items: center;
    background: var(--glass-fallback);
    border: 1px solid var(--accent);
    border-radius: 12px;
    padding: 10px 14px;
    font-size: 12.5px;
    box-shadow: 0 18px 44px rgb(0 0 0 / 0.5);
  }
  .update-bar button {
    background: var(--btn-bg);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 8px;
    padding: 7px 11px;
    cursor: pointer;
    min-height: 36px;
  }
  .global-warning {
    position: fixed;
    top: 48px;
    left: 12px;
    z-index: 91;
    max-width: 420px;
    background: color-mix(in srgb, var(--warn) 16%, var(--glass-fallback));
    border: 1px solid var(--warn);
    color: var(--text);
    border-radius: 10px;
    padding: 9px 12px;
    font-size: 12px;
    box-shadow: 0 14px 34px rgb(0 0 0 / 0.4);
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  /* mobile shell: drawers still overlay; topbar wraps gracefully */
  @media (max-width: 720px) {
    .view-title {
      display: none;
    }
    .sync-chip {
      max-width: 120px;
      font-size: 8.5px;
    }
    .theme-pick {
      display: none;
    }
    .drawer {
      top: auto;
      bottom: 70px;
      max-height: 70vh;
      left: 8px;
      right: 8px;
    }
    .drawer.right {
      left: 8px;
      right: 8px;
    }
    .frame-toggle {
      font-size: 0;
      padding: 6px 9px;
    }
    .frame-toggle::after {
      content: '📱';
      font-size: 14px;
    }
    .shell[data-shell='apk'] .frame-toggle::after {
      content: '🖥';
    }
  }
</style>
