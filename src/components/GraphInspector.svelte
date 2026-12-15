<script>
  /**
   * GraphInspector — keyboard-first hierarchical Outline editor plus
   * graph-level tools (stats, layout, filters, bulk tags, edge editor).
   * This is the accessible alternative for users who cannot drive the
   * visual canvas: full operation coverage without pointer interaction.
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';

  const s = atlas.state;
  let focusedId = $state(null);
  let editingId = $state(null);
  let editValue = $state('');
  let bulkAdd = $state('');
  let bulkRemove = $state('');
  let edgeDraft = $state({ fromId: '', toId: '', type: 'related', label: '' });

  const ws = $derived(s.workspaces.find((w) => w.id === s.activeWorkspaceId));

  const tree = $derived.by(() => {
    const parentOf = new Map();
    for (const e of s.edges) {
      if (e.type === 'parent' && !parentOf.has(e.toId)) parentOf.set(e.toId, e.fromId);
    }
    const children = new Map();
    for (const n of s.nodes) {
      const pid = parentOf.get(n.id) ?? (n.id === ws?.rootNodeId ? null : '__orphan__');
      if (!children.has(pid)) children.set(pid, []);
      children.get(pid).push(n);
    }
    for (const [, list] of children) {
      list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : 1));
    }
    const rows = [];
    const walk = (pid, depth) => {
      for (const n of children.get(pid) || []) {
        rows.push({ node: n, depth });
        if (!n.collapsed) walk(n.id, depth + 1);
      }
    };
    walk(ws?.rootNodeId ?? null, 0);
    walk('__orphan__', 0);
    // any nodes not reached (e.g. cycles) appended deterministically
    const seen = new Set(rows.map((r) => r.node.id));
    for (const n of [...s.nodes].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      if (!seen.has(n.id)) rows.push({ node: n, depth: 0, flagged: true });
    }
    return rows;
  });

  const stats = $derived({
    nodes: s.nodes.length,
    edges: s.edges.length,
    kinds: s.nodes.reduce((acc, n) => ((acc[n.kind] = (acc[n.kind] || 0) + 1), acc), {}),
    orphans: s.auditFindings.filter((f) => f.rule_id === 'ORPHAN_NODE').length
  });

  const incoming = $derived(s.selectedEdgeId ? s.edges.find((e) => e.id === s.selectedEdgeId) : null);

  function focusRow(id) {
    focusedId = id;
    atlas.selectNode(id);
    requestAnimationFrame(() => document.getElementById(`outline-${id}`)?.focus());
  }

  function startEdit(node) {
    editingId = node.id;
    editValue = node.title;
    requestAnimationFrame(() => document.getElementById(`outline-edit-${node.id}`)?.focus());
  }

  async function commitEdit() {
    if (!editingId) return;
    const id = editingId;
    const value = editValue;
    editingId = null;
    try {
      await atlas.updateNode(id, { title: value });
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function onKeyDown(e, row) {
    const node = row.node;
    if (editingId) return;
    const stop = () => e.preventDefault();
    switch (e.key) {
      case 'F2':
        stop();
        startEdit(node);
        break;
      case 'Tab': {
        stop();
        if (e.shiftKey) {
          // outdent: reparent to grandparent
          const parentId = atlas.parentEdgeOf(node.id)?.fromId || null;
          if (parentId) {
            const grand = atlas.parentEdgeOf(parentId)?.fromId || null;
            try {
              await atlas.reparentNode(node.id, grand);
              focusRow(node.id);
            } catch (err) {
              atlas.toast(String(err.message), 'error');
            }
          }
        } else {
          // indent: reparent under previous visible sibling
          const idx = tree.findIndex((r) => r.node.id === node.id);
          const prev = tree[idx - 1];
          if (prev && prev.depth >= row.depth) {
            try {
              await atlas.reparentNode(node.id, prev.node.id);
              focusRow(node.id);
            } catch (err) {
              atlas.toast(String(err.message), 'error');
            }
          } else {
            atlas.toast('No previous sibling to indent under.', 'info', 2200);
          }
        }
        break;
      }
      case 'Enter':
        stop();
        startEdit(node);
        break;
      case 'Delete':
      case 'Backspace':
        stop();
        window.dispatchEvent(new CustomEvent('mind-atlas:delete-node', { detail: { nodeId: node.id } }));
        break;
      case 'ArrowDown': {
        stop();
        const idx = tree.findIndex((r) => r.node.id === node.id);
        const next = tree[idx + 1];
        if (next) focusRow(next.node.id);
        break;
      }
      case 'ArrowUp': {
        stop();
        const idx = tree.findIndex((r) => r.node.id === node.id);
        const prev = tree[idx - 1];
        if (prev) focusRow(prev.node.id);
        break;
      }
      case 'ArrowRight':
        stop();
        if (node.collapsed) await atlas.setCollapsed(node.id, false);
        else {
          const kids = tree.find((r) => r.depth === row.depth + 1 && tree.findIndex((x) => x.node.id === r.node.id) > tree.findIndex((x) => x.node.id === node.id));
          if (kids) focusRow(kids.node.id);
        }
        break;
      case 'ArrowLeft':
        stop();
        if (!node.collapsed && atlas.childrenOf(node.id).length) await atlas.setCollapsed(node.id, true);
        else {
          const parentId = atlas.parentEdgeOf(node.id)?.fromId;
          if (parentId) focusRow(parentId);
        }
        break;
      default:
        break;
    }
  }

  async function applyBulk() {
    const ids = s.multiSelectedIds.length ? s.multiSelectedIds : s.nodes.map((n) => n.id);
    const add = bulkAdd.split(',').map((t) => t.trim()).filter(Boolean);
    const remove = bulkRemove.split(',').map((t) => t.trim()).filter(Boolean);
    if (!add.length && !remove.length) {
      atlas.toast('Enter tags to add or remove first.', 'warning');
      return;
    }
    try {
      await atlas.bulkTagEdit(ids, add, remove);
      bulkAdd = '';
      bulkRemove = '';
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function addEdgeDraft() {
    try {
      await atlas.addEdge(edgeDraft.fromId, edgeDraft.toId, edgeDraft.type, edgeDraft.label);
      edgeDraft = { fromId: '', toId: '', type: 'related', label: '' };
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  function center(id) {
    window.dispatchEvent(new CustomEvent('mind-atlas:center-node', { detail: id }));
    atlas.state.activeView = 'map';
  }
</script>

<div class="inspector" role="region" aria-label="Graph inspector and outline">
  <header class="bar">
    <div class="stats" aria-live="polite">
      <strong>{stats.nodes}</strong> nodes · <strong>{stats.edges}</strong> edges ·
      {#each Object.entries(stats.kinds) as [k, c] (k)}
        <span class="stat-chip">{k}: {c}</span>
      {/each}
      {#if stats.orphans > 0}<span class="stat-chip warn">{stats.orphans} orphan</span>{/if}
    </div>
    <div class="tools">
      <label class="mini-field">
        Layout
        <select value={s.layoutMode} onchange={(e) => atlas.setLayout(e.target.value).catch((err) => atlas.toast(String(err.message), 'error'))}>
          {#each ['tree', 'radial', 'force', 'grid'] as mode (mode)}
            <option value={mode}>{mode}</option>
          {/each}
        </select>
      </label>
      <button type="button" onclick={() => { atlas.addNode('topic', 'New root-level node', null).catch((err) => atlas.toast(String(err.message), 'error')); }}>+ Free node</button>
      <button type="button" onclick={() => window.dispatchEvent(new CustomEvent('mind-atlas:fit-view'))}>Fit</button>
    </div>
  </header>

  <div class="split">
    <section class="outline" aria-label="Outline editor">
      <h2>Outline <span class="hint">Tab indent · Shift+Tab outdent · F2 rename · Enter edit · ⌃⌄ navigate · Del delete</span></h2>
      <ul class="tree" role="tree" aria-label="Workspace outline">
        {#each tree as row (row.node.id)}
          <li role="none">
            <div
              id="outline-{row.node.id}"
              role="treeitem"
              aria-level={row.depth + 1}
              aria-selected={s.selectedNodeId === row.node.id}
              aria-expanded={row.node.collapsed ? 'false' : atlas.childrenOf(row.node.id).length ? 'true' : undefined}
              class="row"
              class:selected={s.selectedNodeId === row.node.id}
              class:in-path={s.pathNodes.includes(row.node.id)}
              style="--depth:{row.depth}"
              tabindex={focusedId === row.node.id || (!focusedId && row.depth === 0) ? 0 : -1}
              onclick={() => focusRow(row.node.id)}
              ondblclick={() => startEdit(row.node)}
              onkeydown={(e) => onKeyDown(e, row)}
            >
              <button
                type="button"
                class="twist"
                aria-label={row.node.collapsed ? 'Expand' : 'Collapse'}
                disabled={atlas.childrenOf(row.node.id).length === 0}
                onclick={(e) => { e.stopPropagation(); atlas.setCollapsed(row.node.id, !row.node.collapsed); }}
              >
                {atlas.childrenOf(row.node.id).length === 0 ? '·' : row.node.collapsed ? '▸' : '▾'}
              </button>
              {#if editingId === row.node.id}
                <input
                  id="outline-edit-{row.node.id}"
                  class="rename"
                  bind:value={editValue}
                  onkeydown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') commitEdit();
                    if (e.key === 'Escape') editingId = null;
                  }}
                  onblur={commitEdit}
                  aria-label="Rename node"
                />
              {:else}
                <span class="kind" data-kind={row.node.kind}>{row.node.kind}</span>
                <span class="title">{row.node.title}</span>
                {#if row.flagged}<span class="flag" title="Not reachable in the hierarchy — run the Structure Doctor">⚠ structural</span>{/if}
                {#if row.node.tags?.length}<span class="tags">#{row.node.tags.join(' #')}</span>{/if}
                {#if row.node.sourceNotes?.length}<span class="flag src" title="Has source notes">§ {row.node.sourceNotes.length}</span>{/if}
                <span class="row-actions">
                  <button type="button" class="mini" title="Add child (Tab)" aria-label="Add child to {row.node.title}" onclick={(e) => { e.stopPropagation(); atlas.addNode('topic', 'New child', row.node.id).catch((err) => atlas.toast(String(err.message), 'error')); }}>+c</button>
                  <button type="button" class="mini" title="Center on canvas" aria-label="Show {row.node.title} on canvas" onclick={(e) => { e.stopPropagation(); center(row.node.id); }}>⌖</button>
                </span>
              {/if}
            </div>
          </li>
        {/each}
        {#if tree.length === 0}
          <li class="empty">No nodes yet — add a free node or import Markdown.</li>
        {/if}
      </ul>
    </section>

    <section class="side" aria-label="Graph tools">
      <div class="card">
        <h2>Selected node</h2>
        {#if s.selectedNodeId && atlas.nodeById(s.selectedNodeId)}
          {@const n = atlas.nodeById(s.selectedNodeId)}
          <p class="sel-title">{n.title}</p>
          <p class="hint">{n.kind} · {n.body ? `${n.body.length} body chars` : 'no body'} · {atlas.childrenOf(n.id).length} children</p>
          <div class="row-btns">
            <button type="button" onclick={() => atlas.toggleDrawer('inspector', true)}>Open inspector</button>
            <button type="button" onclick={() => startEdit(n)}>Rename</button>
          </div>
        {:else}
          <p class="hint">Nothing selected — click a row.</p>
        {/if}
      </div>

      <div class="card">
        <h2>Relationships</h2>
        {#if incoming}
          <p class="sel-title">Edge ▣ {incoming.type}</p>
          <p class="hint">{atlas.nodeById(incoming.fromId)?.title} → {atlas.nodeById(incoming.toId)?.title} ({incoming.id})</p>
          <label class="mini-field">Label
            <input type="text" value={incoming.label || ''} aria-label="Edge label" onchange={async (e) => {
              try {
                await atlas.removeEdge(incoming.id);
                await atlas.addEdge(incoming.fromId, incoming.toId, incoming.type, e.target.value);
              } catch (err) {
                atlas.toast(String(err.message), 'error');
              }
            }} />
          </label>
          <button type="button" class="danger" onclick={() => atlas.removeEdge(incoming.id).catch((err) => atlas.toast(String(err.message), 'error'))}>Remove edge</button>
        {:else}
          <p class="hint">Select an edge on the canvas to edit it, or create one:</p>
          <div class="edge-form">
            <select aria-label="Edge source" bind:value={edgeDraft.fromId}>
              <option value="">from…</option>
              {#each [...s.nodes].sort((a, b) => (a.title < b.title ? -1 : 1)) as n (n.id)}
                <option value={n.id}>{n.title}</option>
              {/each}
            </select>
            <select aria-label="Edge type" bind:value={edgeDraft.type}>
              {#each atlas.EDGE_TYPES as t (t)}
                <option value={t}>{t}</option>
              {/each}
            </select>
            <select aria-label="Edge target" bind:value={edgeDraft.toId}>
              <option value="">to…</option>
              {#each [...s.nodes].sort((a, b) => (a.title < b.title ? -1 : 1)) as n (n.id)}
                <option value={n.id}>{n.title}</option>
              {/each}
            </select>
            <input type="text" placeholder="label (optional)" aria-label="Edge label" bind:value={edgeDraft.label} />
            <button type="button" class="primary" onclick={addEdgeDraft} disabled={!edgeDraft.fromId || !edgeDraft.toId}>Connect</button>
          </div>
        {/if}
      </div>

      <div class="card">
        <h2>Bulk tags</h2>
        <p class="hint">Applies to {s.multiSelectedIds.length || 'all'} selected/all nodes.</p>
        <input type="text" placeholder="add: a, b" aria-label="Tags to add" bind:value={bulkAdd} />
        <input type="text" placeholder="remove: c" aria-label="Tags to remove" bind:value={bulkRemove} />
        <button type="button" class="primary" onclick={applyBulk}>Apply tags</button>
      </div>

      <div class="card">
        <h2>History</h2>
        <div class="row-btns">
          <button type="button" onclick={() => atlas.undo()} disabled={s.undoStack.length === 0}>Undo ({s.undoStack.length})</button>
          <button type="button" onclick={() => atlas.redo()} disabled={s.redoStack.length === 0}>Redo ({s.redoStack.length})</button>
          <button type="button" onclick={() => atlas.saveRevision().catch((err) => atlas.toast(String(err.message), 'error'))}>Save revision</button>
        </div>
      </div>
    </section>
  </div>
</div>

<style>
  .inspector {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    background: transparent;
    overflow: hidden;
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    border-bottom: 1px solid var(--refract);
    background: color-mix(in srgb, var(--glass) 78%, transparent);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
  }
  .stats {
    font-size: 12px;
    color: var(--text-muted);
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .stat-chip {
    border: 1px solid var(--refract);
    border-radius: 999px;
    padding: 1px 8px;
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .stat-chip.warn {
    color: var(--warn);
    border-color: var(--warn);
  }
  .tools {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .mini-field {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    font-size: 11px;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  select,
  input {
    background: var(--input-bg);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 8px;
    padding: 7px 9px;
    font-size: 12.5px;
    min-height: 34px;
  }
  button {
    background: var(--btn-bg);
    color: var(--text);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 12px;
    cursor: pointer;
    min-height: 34px;
  }
  button:hover:not(:disabled) {
    border-color: var(--accent);
  }
  button:disabled {
    opacity: 0.45;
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
  .split {
    flex: 1;
    display: grid;
    grid-template-columns: minmax(0, 1.5fr) minmax(260px, 1fr);
    min-height: 0;
  }
  .outline {
    overflow: auto;
    padding: 10px 12px;
    border-right: 1px solid var(--refract);
  }
  .side {
    overflow: auto;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  h2 {
    margin: 0 0 8px;
    font-size: 11.5px;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--text-muted);
    display: flex;
    gap: 8px;
    align-items: baseline;
    flex-wrap: wrap;
  }
  .hint {
    font-size: 11px;
    color: var(--text-muted);
    font-weight: 400;
    text-transform: none;
    letter-spacing: normal;
    margin: 0;
  }
  .tree {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    padding-left: calc(8px + var(--depth) * 22px);
    border: 1px solid transparent;
    border-radius: 8px;
    cursor: pointer;
    min-height: 40px;
    font-size: 13.5px;
  }
  .row:hover {
    background: color-mix(in srgb, var(--panel) 60%, transparent);
    border-color: var(--refract);
  }
  .row:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 1px;
  }
  .row.selected {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    border-color: var(--accent);
  }
  .row.in-path {
    border-color: var(--path);
    box-shadow: inset 3px 0 0 var(--path);
  }
  .twist {
    width: 26px;
    min-width: 26px;
    min-height: 26px;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
  }
  .kind {
    font-size: 9.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 1px 6px;
    color: var(--accent);
    flex: none;
  }
  .kind[data-kind='claim'] {
    color: var(--ok);
  }
  .kind[data-kind='source'] {
    color: var(--edge-ref);
  }
  .kind[data-kind='contradicts'] {
    color: var(--danger);
  }
  .kind[data-kind='question'] {
    color: var(--warn);
  }
  .title {
    font-weight: 600;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tags {
    font-size: 11px;
    color: var(--text-muted);
  }
  .flag {
    font-size: 10px;
    color: var(--warn);
    border: 1px dashed currentColor;
    border-radius: 999px;
    padding: 1px 6px;
    flex: none;
  }
  .flag.src {
    color: var(--edge-ref);
    border-style: solid;
  }
  .row-actions {
    display: flex;
    gap: 4px;
    opacity: 0;
    flex: none;
  }
  .row:hover .row-actions,
  .row:focus-within .row-actions {
    opacity: 1;
  }
  .mini {
    min-height: 26px;
    min-width: 30px;
    padding: 2px 6px;
    font-size: 11px;
  }
  .rename {
    flex: 1;
  }
  .card {
    border: 1px solid var(--refract);
    border-radius: 12px;
    padding: 10px 12px;
    background: color-mix(in srgb, var(--panel) 55%, transparent);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sel-title {
    margin: 0;
    font-weight: 650;
    font-size: 14px;
  }
  .row-btns {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .edge-form {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .empty {
    color: var(--text-muted);
    font-size: 13px;
    padding: 12px;
  }
  @media (max-width: 860px) {
    .split {
      grid-template-columns: 1fr;
      grid-template-rows: minmax(0, 1.4fr) minmax(0, 1fr);
    }
    .outline {
      border-right: none;
      border-bottom: 1px solid var(--refract);
    }
  }
</style>
