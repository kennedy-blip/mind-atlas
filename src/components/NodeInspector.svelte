<script>
  /**
   * NodeInspector — contextual editor for the selected node: title, kind,
   * body, tags, source notes (URL stored as text only — never fetched),
   * connections with typed edges, and structural actions.
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';

  const s = atlas.state;
  let editTitle = $state('');
  let editBody = $state('');
  let editKind = $state('topic');
  let editTags = $state('');
  let noteDraft = $state({ title: '', url: '', quotation: '', date: '' });
  let reparentTarget = $state('');

  const node = $derived(s.selectedNodeId ? atlas.nodeById(s.selectedNodeId) : null);
  const incoming = $derived(node ? s.edges.filter((e) => e.toId === node.id) : []);
  const outgoing = $derived(node ? s.edges.filter((e) => e.fromId === node.id) : []);
  const parentEdge = $derived(incoming.find((e) => e.type === 'parent') || null);
  const parentOptions = $derived(
    s.nodes.filter((n) => n.id !== node?.id).sort((a, b) => (a.title < b.title ? -1 : 1))
  );

  $effect(() => {
    if (node) {
      editTitle = node.title;
      editBody = node.body || '';
      editKind = node.kind || 'topic';
      editTags = (node.tags || []).join(', ');
      reparentTarget = parentEdge?.fromId || '';
    }
  });

  async function save() {
    if (!node) return;
    try {
      await atlas.updateNode(node.id, {
        title: editTitle,
        body: editBody,
        kind: editKind,
        tags: editTags.split(',').map((t) => t.trim()).filter(Boolean)
      });
      atlas.toast('Node saved.', 'success', 1800);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function addChild() {
    if (!node) return;
    try {
      await atlas.addNode('topic', 'New child', node.id);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function addSibling() {
    if (!node) return;
    try {
      await atlas.addNode('topic', 'New sibling', parentEdge?.fromId || null);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  function startConnect() {
    if (!node) return;
    atlas.setRelationshipTool('related');
    atlas.state.connectFromId = node.id;
    atlas.toast(`Connect from “${node.title}” — now click the target node.`, 'info', 4000);
  }

  async function applyReparent() {
    if (!node) return;
    try {
      await atlas.reparentNode(node.id, reparentTarget || null);
      atlas.toast('Parent updated.', 'success', 2000);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
      reparentTarget = parentEdge?.fromId || '';
    }
  }

  function askDelete() {
    if (!node) return;
    window.dispatchEvent(new CustomEvent('mind-atlas:delete-node', { detail: { nodeId: node.id } }));
  }

  async function addNote() {
    if (!node) return;
    if (!noteDraft.title && !noteDraft.url && !noteDraft.quotation) {
      atlas.toast('Fill in at least one source-note field (title, URL text, or quotation).', 'warning');
      return;
    }
    try {
      const sourceNotes = [...(node.sourceNotes || []), { ...noteDraft }];
      await atlas.updateNode(node.id, { sourceNotes });
      noteDraft = { title: '', url: '', quotation: '', date: '' };
      atlas.toast('Source note added (stored as text — never fetched).', 'success');
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function removeNote(index) {
    if (!node) return;
    const sourceNotes = (node.sourceNotes || []).filter((_, i) => i !== index);
    await atlas.updateNode(node.id, { sourceNotes });
  }

  async function removeEdge(id) {
    try {
      await atlas.removeEdge(id);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  function edgeLabel(type) {
    const icons = { parent: '▼', reference: '↗', supports: '✚', contradicts: '✖', derived_from: '⤷', related: '∞' };
    return `${icons[type] || '•'} ${type}`;
  }
</script>

{#if node}
  <div class="panel" role="region" aria-label="Node inspector">
    <header>
      <span class="kind-badge">{node.kind}</span>
      <button type="button" class="icon-btn" aria-label="Close inspector" title="Close (Escape)" onclick={() => atlas.clearSelection()}>✕</button>
    </header>

    <label class="field">
      <span>Title</span>
      <input type="text" bind:value={editTitle} aria-label="Node title" onkeydown={(e) => e.key === 'Enter' && save()} />
    </label>

    <label class="field">
      <span>Kind</span>
      <select bind:value={editKind} aria-label="Node kind">
        {#each atlas.NODE_KINDS as k}
          <option value={k}>{k}</option>
        {/each}
      </select>
    </label>

    <label class="field">
      <span>Body</span>
      <textarea rows="4" bind:value={editBody} aria-label="Node body"></textarea>
    </label>

    <label class="field">
      <span>Tags (comma separated)</span>
      <input type="text" bind:value={editTags} aria-label="Node tags" placeholder="solar, finance" />
    </label>

    <div class="actions">
      <button type="button" class="primary" onclick={save}>Save (F2)</button>
      <button type="button" onclick={addChild} title="Tab">+ Child</button>
      <button type="button" onclick={addSibling} title="Enter">+ Sibling</button>
      <button type="button" onclick={startConnect}>Connect…</button>
      <button type="button" onclick={() => atlas.setCollapsed(node.id, !node.collapsed)}>
        {node.collapsed ? 'Expand' : 'Collapse'}
      </button>
      <button type="button" class="danger" onclick={askDelete} title="Delete/Backspace">Delete…</button>
    </div>

    <section aria-label="Reparent">
      <h3>Parent</h3>
      <div class="reparent">
        <select bind:value={reparentTarget} aria-label="New parent node" onchange={applyReparent}>
          <option value="">(no parent — free node)</option>
          {#each parentOptions as p (p.id)}
            <option value={p.id}>{p.title}</option>
          {/each}
        </select>
      </div>
      <p class="hint">Cycle prevention is enforced: a descendant can never become this node’s parent.</p>
    </section>

    <section aria-label="Connections">
      <h3>Connections ({incoming.length + outgoing.length})</h3>
      <ul class="edges">
        {#each incoming as e (e.id)}
          <li>
            <span class="dir">←</span>
            <button type="button" class="link" onclick={() => atlas.selectNode(e.fromId)}>{atlas.nodeById(e.fromId)?.title ?? e.fromId}</button>
            <span class="etype" class:contra={e.type === 'contradicts'} class:supports={e.type === 'supports'}>{edgeLabel(e.type)}</span>
            {#if e.label}<span class="elabel">“{e.label}”</span>{/if}
            <button type="button" class="mini" aria-label="Remove edge {e.id}" title="Remove this relationship" onclick={() => removeEdge(e.id)}>✕</button>
          </li>
        {/each}
        {#each outgoing as e (e.id)}
          <li>
            <span class="dir">→</span>
            <button type="button" class="link" onclick={() => atlas.selectNode(e.toId)}>{atlas.nodeById(e.toId)?.title ?? e.toId}</button>
            <span class="etype" class:contra={e.type === 'contradicts'} class:supports={e.type === 'supports'}>{edgeLabel(e.type)}</span>
            {#if e.label}<span class="elabel">“{e.label}”</span>{/if}
            <button type="button" class="mini" aria-label="Remove edge {e.id}" title="Remove this relationship" onclick={() => removeEdge(e.id)}>✕</button>
          </li>
        {/each}
        {#if incoming.length + outgoing.length === 0}
          <li class="empty">No edges yet — use Connect… or add a child.</li>
        {/if}
      </ul>
    </section>

    <section aria-label="Source notes">
      <h3>Source notes ({(node.sourceNotes || []).length})</h3>
      <ul class="notes">
        {#each (node.sourceNotes || []) as note, i (i)}
          <li>
            <strong>{note.title || 'Untitled note'}</strong>
            {#if note.url}<div class="note-url">🔗 {note.url} <span class="hint">(text only — not fetched)</span></div>{/if}
            {#if note.quotation}<blockquote>“{note.quotation}”</blockquote>{/if}
            {#if note.date}<div class="hint">date: {note.date}</div>{/if}
            <button type="button" class="mini" aria-label="Remove source note {i + 1}" onclick={() => removeNote(i)}>Remove</button>
          </li>
        {/each}
      </ul>
      <div class="note-form">
        <input type="text" placeholder="Source title" aria-label="Source note title" bind:value={noteDraft.title} />
        <input type="text" placeholder="URL (stored as text only)" aria-label="Source note URL as text" bind:value={noteDraft.url} />
        <input type="text" placeholder="Quotation" aria-label="Source note quotation" bind:value={noteDraft.quotation} />
        <input type="text" placeholder="Date (YYYY-MM-DD)" aria-label="Source note date" bind:value={noteDraft.date} />
        <button type="button" onclick={addNote}>Add source note</button>
      </div>
    </section>

    <p class="hint">Position: x {Math.round(node.positionMilli.x / 1000)}px · y {Math.round(node.positionMilli.y / 1000)}px (integer milli stored)</p>
  </div>
{:else}
  <div class="panel empty-panel" role="region" aria-label="Node inspector">
    <p>Select a node on the canvas or in the outline to inspect it.</p>
    <p class="hint">Tip: Tab adds a child, Enter adds a sibling, F2 edits the title.</p>
  </div>
{/if}

<style>
  .panel {
    background: var(--glass-fallback);
    border: 1px solid var(--refract);
    border-radius: 16px;
    padding: 14px;
    width: min(360px, calc(100vw - 24px));
    max-height: min(82vh, 760px);
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-shadow: 0 24px 60px rgb(0 0 0 / 0.45);
  }
  .empty-panel {
    color: var(--text-muted);
    font-size: 13px;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .kind-badge {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--accent);
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 3px 9px;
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
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 11px;
    color: var(--text-muted);
    letter-spacing: 0.03em;
    text-transform: uppercase;
  }
  input,
  select,
  textarea {
    background: var(--input-bg);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 13px;
    font-family: inherit;
    text-transform: none;
    letter-spacing: normal;
  }
  textarea {
    resize: vertical;
    min-height: 72px;
  }
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  button {
    background: var(--btn-bg);
    color: var(--text);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 12px;
    cursor: pointer;
    min-height: 36px;
  }
  button:hover {
    border-color: var(--accent);
  }
  .primary {
    background: color-mix(in srgb, var(--accent) 30%, var(--btn-bg));
    border-color: var(--accent);
  }
  .danger {
    color: var(--danger);
    border-color: color-mix(in srgb, var(--danger) 55%, transparent);
  }
  h3 {
    margin: 6px 0 4px;
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  .edges,
  .notes {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12.5px;
  }
  .edges li {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
    background: color-mix(in srgb, var(--panel) 65%, transparent);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 5px 7px;
  }
  .dir {
    color: var(--text-muted);
  }
  .link {
    background: none;
    border: none;
    color: var(--accent);
    cursor: pointer;
    padding: 4px 2px;
    min-height: auto;
    text-decoration: underline;
    font-size: 12.5px;
  }
  .etype {
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.04em;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 1px 7px;
    color: var(--edge-ref);
  }
  .etype.contra {
    color: var(--danger);
  }
  .etype.supports {
    color: var(--ok);
  }
  .elabel {
    color: var(--text-muted);
    font-style: italic;
    font-size: 11px;
  }
  .mini {
    margin-left: auto;
    min-height: 26px;
    padding: 2px 7px;
    font-size: 11px;
  }
  .notes li {
    border: 1px dashed var(--refract);
    border-radius: 8px;
    padding: 7px 9px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    align-items: flex-start;
  }
  blockquote {
    margin: 0;
    font-size: 12px;
    color: var(--text-muted);
    border-left: 3px solid var(--accent);
    padding-left: 8px;
  }
  .note-url {
    font-size: 11.5px;
    word-break: break-all;
  }
  .note-form {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 6px;
  }
  .hint {
    font-size: 11px;
    color: var(--text-muted);
    margin: 0;
    text-transform: none;
    letter-spacing: normal;
  }
  .empty {
    color: var(--text-muted);
    font-style: italic;
  }
</style>
