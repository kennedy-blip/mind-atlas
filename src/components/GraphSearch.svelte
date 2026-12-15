<script>
  /**
   * GraphSearch — search titles, body, tags, and source-note text with
   * filters (kind, tag, edge type, connected/disconnected) plus the
   * deterministic Shortest-Path Navigator (Pro role).
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';

  const s = atlas.state;
  let query = $state('');
  let kind = $state('');
  let tag = $state('');
  let edgeType = $state('');
  let connectivity = $state('');
  let pathFrom = $state('');
  let pathTo = $state('');

  const allTags = $derived([...new Set(s.nodes.flatMap((n) => n.tags || []))].sort());

  function apply() {
    atlas.runSearch(query, { kind, tag, edgeType, connectivity });
  }

  $effect(() => {
    // reactive re-search when graph or filters change
    void s.nodes;
    void s.edges;
    apply();
  });

  function goTo(nodeId) {
    atlas.selectNode(nodeId);
    atlas.state.activeView = 'map';
    atlas.toast(`Selected “${atlas.nodeById(nodeId)?.title ?? nodeId}”.`, 'info', 2500);
  }

  function findPath() {
    if (!pathFrom || !pathTo) {
      atlas.toast('Pick both a start and an end node for the path search.', 'warning');
      return;
    }
    atlas.findPath(pathFrom, pathTo);
  }
</script>

<div class="panel" role="dialog" aria-label="Search and path navigation">
  <header>
    <h2>Search</h2>
    <button type="button" class="icon-btn" aria-label="Close search" title="Close (Escape)" onclick={() => atlas.toggleDrawer('search', false)}>✕</button>
  </header>

  <input
    type="search"
    placeholder="Search titles, body, tags, source notes…"
    aria-label="Search query"
    bind:value={query}
    oninput={apply}
  />

  {#if atlas.can('advancedFilters')}
  <div class="filters" role="group" aria-label="Search filters">
    <label>
      Kind
      <select bind:value={kind} onchange={apply}>
        <option value="">any</option>
        {#each atlas.NODE_KINDS as k}
          <option value={k}>{k}</option>
        {/each}
      </select>
    </label>
    <label>
      Tag
      <select bind:value={tag} onchange={apply}>
        <option value="">any</option>
        {#each allTags as t}
          <option value={t}>#{t}</option>
        {/each}
      </select>
    </label>
    <label>
      Edge
      <select bind:value={edgeType} onchange={apply}>
        <option value="">any</option>
        {#each atlas.EDGE_TYPES as t}
          <option value={t}>{t}</option>
        {/each}
      </select>
    </label>
    <label>
      Links
      <select bind:value={connectivity} onchange={apply}>
        <option value="">any</option>
        <option value="connected">connected</option>
        <option value="disconnected">disconnected</option>
      </select>
    </label>
  </div>
  {:else}
    <p class="locked-note">Advanced filters (kind, tag, edge type, connectivity) unlock with the PRO role — plain search stays open to everyone.</p>
  {/if}

  <div class="results" role="listbox" aria-label="Search results">
    {#if s.searchResults.length === 0}
      <p class="empty">{query || kind || tag || edgeType || connectivity ? 'No matches.' : 'Type a query or pick a filter.'}</p>
    {/if}
    {#each s.searchResults as r (r.node.id)}
      <button type="button" role="option" aria-selected={s.selectedNodeId === r.node.id} class="result" onclick={() => goTo(r.node.id)}>
        <span class="kind">{r.node.kind}</span>
        <span class="t">{r.node.title}</span>
        {#if r.node.tags?.length}<span class="tags">#{r.node.tags.join(' #')}</span>{/if}
      </button>
    {/each}
  </div>

  {#if atlas.can('pathNavigation')}
    <section class="path" aria-label="Shortest path navigator">
      <h3>Shortest-Path Navigator</h3>
      <p class="hint">Deterministic BFS; equal-length routes resolve by sorted node ID.</p>
      <div class="path-row">
        <select aria-label="Path start node" bind:value={pathFrom}>
          <option value="">from…</option>
          {#each [...s.nodes].sort((a, b) => (a.title < b.title ? -1 : 1)) as n (n.id)}
            <option value={n.id}>{n.title}</option>
          {/each}
        </select>
        <span aria-hidden="true">→</span>
        <select aria-label="Path end node" bind:value={pathTo}>
          <option value="">to…</option>
          {#each [...s.nodes].sort((a, b) => (a.title < b.title ? -1 : 1)) as n (n.id)}
            <option value={n.id}>{n.title}</option>
          {/each}
        </select>
      </div>
      <div class="path-actions">
        <button type="button" class="primary" onclick={findPath}>Find Path</button>
        <button type="button" onclick={() => atlas.clearPath()} disabled={s.pathNodes.length === 0}>Clear Path</button>
      </div>
      {#if s.pathNodes.length > 0}
        <ol class="path-list" aria-label="Current path">
          {#each s.pathNodes as pid, i (pid)}
            <li>
              {#if i > 0}<span aria-hidden="true">→ </span>{/if}
              <button type="button" class="link" onclick={() => goTo(pid)}>{atlas.nodeById(pid)?.title ?? pid}</button>
            </li>
          {/each}
        </ol>
      {/if}
    </section>
  {:else}
    <p class="locked-note">Path navigation unlocks with the PRO role (top bar) — a local interface preference; search and export stay open to everyone.</p>
  {/if}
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
    max-height: min(78vh, 700px);
    overflow: auto;
    box-shadow: 0 24px 60px rgb(0 0 0 / 0.45);
    width: min(440px, calc(100vw - 24px));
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
  h3 {
    margin: 4px 0 0;
    font-size: 13px;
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
  input[type='search'],
  select {
    background: var(--input-bg);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 13px;
    min-height: 38px;
  }
  .filters {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 11px;
    color: var(--text-muted);
  }
  .results {
    display: flex;
    flex-direction: column;
    gap: 6px;
    overflow: auto;
    max-height: 34vh;
  }
  .result {
    display: flex;
    gap: 8px;
    align-items: baseline;
    text-align: left;
    background: color-mix(in srgb, var(--panel) 70%, transparent);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 10px;
    padding: 8px 10px;
    cursor: pointer;
    min-height: 44px;
    font-size: 13px;
  }
  .result:hover,
  .result[aria-selected='true'] {
    border-color: var(--accent);
  }
  .kind {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--accent);
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 1px 6px;
    flex: none;
  }
  .t {
    flex: 1;
    font-weight: 600;
  }
  .tags {
    font-size: 11px;
    color: var(--text-muted);
  }
  .path {
    border-top: 1px dashed var(--refract);
    padding-top: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .path-row {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .path-row select {
    flex: 1;
    min-width: 0;
  }
  .path-actions {
    display: flex;
    gap: 8px;
  }
  button {
    background: var(--btn-bg);
    color: var(--text);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 7px 12px;
    font-size: 12.5px;
    cursor: pointer;
    min-height: 36px;
  }
  button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .primary {
    background: color-mix(in srgb, var(--accent) 30%, var(--btn-bg));
    border-color: var(--accent);
  }
  .path-list {
    margin: 0;
    padding-left: 18px;
    font-size: 12.5px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .link {
    background: none;
    border: none;
    color: var(--accent);
    text-decoration: underline;
    padding: 2px;
    min-height: auto;
    cursor: pointer;
    font-size: 12.5px;
  }
  .hint,
  .empty,
  .locked-note {
    font-size: 11.5px;
    color: var(--text-muted);
    margin: 0;
  }
  .locked-note {
    border: 1px dashed var(--refract);
    border-radius: 8px;
    padding: 8px;
  }
</style>
