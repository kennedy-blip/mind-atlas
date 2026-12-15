<script>
  /**
   * WorkspaceSwitcher — create, rename, duplicate, archive, delete, open.
   * The generated demo workspace is labelled GENERATED DEMO and deletable.
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';

  const s = atlas.state;
  let newTitle = $state('');
  let renamingId = $state(null);
  let renameValue = $state('');
  let confirmDeleteId = $state(null);

  function fmtDate(ts) {
    try {
      return new Date(ts).toLocaleString();
    } catch {
      return String(ts);
    }
  }

  async function create() {
    try {
      await atlas.createWorkspace(newTitle);
      newTitle = '';
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function open(id) {
    try {
      await atlas.openWorkspace(id);
      atlas.toggleDrawer('workspaces', false);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function rename(id) {
    try {
      await atlas.renameWorkspace(id, renameValue);
      renamingId = null;
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function duplicate(id) {
    try {
      await atlas.duplicateWorkspace(id);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function toggleArchive(ws) {
    try {
      await atlas.archiveWorkspace(ws.id, !ws.archived);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function remove(id) {
    try {
      await atlas.deleteWorkspace(id);
      confirmDeleteId = null;
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }
</script>

<div class="panel" role="dialog" aria-label="Workspaces">
  <header>
    <h2>Workspaces</h2>
    <button type="button" class="icon-btn" aria-label="Close workspace switcher" title="Close (Escape)" onclick={() => atlas.toggleDrawer('workspaces', false)}>✕</button>
  </header>

  <div class="create-row">
    <input
      type="text"
      placeholder="New workspace title…"
      aria-label="New workspace title"
      bind:value={newTitle}
      onkeydown={(e) => e.key === 'Enter' && create()}
    />
    <button type="button" class="primary" onclick={create} disabled={!newTitle.trim()}>Create</button>
  </div>

  <ul class="list">
    {#each s.workspaces as ws (ws.id)}
      <li class:active={ws.id === s.activeWorkspaceId} class:archived={ws.archived}>
        <button type="button" class="open-btn" onclick={() => open(ws.id)}>
          <span class="title">
            {ws.title}
            {#if ws.demo}<span class="badge demo">GENERATED DEMO</span>{/if}
            {#if ws.archived}<span class="badge arch">ARCHIVED</span>{/if}
            {#if ws.id === s.activeWorkspaceId}<span class="badge open">OPEN</span>{/if}
          </span>
          <span class="meta">rev {ws.revision ?? 1} · updated {fmtDate(ws.updatedAt)}</span>
        </button>
        <div class="row-actions">
          {#if renamingId === ws.id}
            <input
              type="text"
              aria-label="Rename workspace"
              bind:value={renameValue}
              onkeydown={(e) => {
                if (e.key === 'Enter') rename(ws.id);
                if (e.key === 'Escape') renamingId = null;
              }}
            />
            <button type="button" class="primary" onclick={() => rename(ws.id)}>Save</button>
          {:else}
            <button type="button" title="Rename workspace" aria-label="Rename {ws.title}" onclick={() => { renamingId = ws.id; renameValue = ws.title; }}>Rename</button>
            <button type="button" title="Duplicate workspace" aria-label="Duplicate {ws.title}" onclick={() => duplicate(ws.id)}>Duplicate</button>
            <button type="button" title={ws.archived ? 'Unarchive' : 'Archive'} aria-label="Archive {ws.title}" onclick={() => toggleArchive(ws)}>{ws.archived ? 'Unarchive' : 'Archive'}</button>
            {#if confirmDeleteId === ws.id}
              <button type="button" class="danger" title="Confirm delete — removes workspace, nodes, edges, revisions" aria-label="Confirm delete {ws.title}" onclick={() => remove(ws.id)}>Confirm delete</button>
              <button type="button" onclick={() => (confirmDeleteId = null)}>Cancel</button>
            {:else}
              <button type="button" class="danger" title="Delete workspace" aria-label="Delete {ws.title}" onclick={() => (confirmDeleteId = ws.id)}>Delete</button>
            {/if}
          {/if}
        </div>
      </li>
    {/each}
  </ul>

  {#if s.workspaces.length === 0}
    <p class="empty">No workspaces yet — create one above, or run the Graph Demo from the Hardware Gatekeeper.</p>
  {/if}

  <footer class="hint">
    Storage: <strong>{s.storageStatus}</strong> · {s.storageInfo ? `${s.storageInfo.storeCount} IndexedDB stores (${s.storageInfo.storeNames.join(', ')})` : 'probing vault…'}
  </footer>
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 10px;
    background: var(--glass-fallback);
    border: 1px solid var(--refract);
    border-radius: 16px;
    padding: 14px;
    max-height: min(72vh, 640px);
    overflow: auto;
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
  .create-row {
    display: flex;
    gap: 8px;
  }
  input[type='text'] {
    flex: 1;
    min-width: 0;
    background: var(--input-bg);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 13px;
  }
  button {
    background: var(--btn-bg);
    color: var(--text);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 12px;
    cursor: pointer;
    min-height: 32px;
  }
  button:hover:not(:disabled) {
    border-color: var(--accent);
  }
  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .primary {
    background: color-mix(in srgb, var(--accent) 30%, var(--btn-bg));
    border-color: var(--accent);
  }
  .danger {
    color: var(--danger);
    border-color: color-mix(in srgb, var(--danger) 55%, transparent);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow: auto;
  }
  li {
    border: 1px solid var(--refract);
    border-radius: 12px;
    padding: 8px;
    background: color-mix(in srgb, var(--panel) 70%, transparent);
  }
  li.active {
    border-color: var(--accent);
  }
  li.archived {
    opacity: 0.7;
  }
  .open-btn {
    width: 100%;
    text-align: left;
    display: flex;
    flex-direction: column;
    gap: 3px;
    background: transparent;
    border: none;
    padding: 4px;
    min-height: 44px;
  }
  .title {
    font-weight: 600;
    font-size: 13.5px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .meta {
    font-size: 11px;
    color: var(--text-muted);
  }
  .badge {
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.06em;
    padding: 2px 6px;
    border-radius: 999px;
    border: 1px solid currentColor;
  }
  .badge.demo {
    color: var(--demo);
  }
  .badge.arch {
    color: var(--text-muted);
  }
  .badge.open {
    color: var(--accent);
  }
  .row-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px dashed var(--refract);
  }
  .row-actions input {
    flex: 1;
    min-width: 120px;
  }
  .empty,
  .hint {
    font-size: 11.5px;
    color: var(--text-muted);
    margin: 0;
  }
</style>
