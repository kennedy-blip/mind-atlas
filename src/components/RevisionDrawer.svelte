<script>
  /**
   * RevisionDrawer — named and autosaved snapshots, stable-ID graph diff,
   * and restore-after-confirmation (current state is preserved first).
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';

  const s = atlas.state;
  let newName = $state('');
  let pickA = $state('');
  let pickB = $state('');
  let confirmRestore = $state(null);

  const sorted = $derived([...s.revisions].sort((a, b) => b.createdAt - a.createdAt));

  $effect(() => {
    if (!pickA && sorted[0]) pickA = sorted[0].revisionId;
    if (!pickB && sorted[1]) pickB = sorted[1].revisionId;
  });

  function fmt(ts) {
    try {
      return new Date(ts).toLocaleString();
    } catch {
      return String(ts);
    }
  }

  async function save() {
    try {
      await atlas.saveRevision(newName.trim() || 'Manual save');
      newName = '';
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  function compare() {
    try {
      atlas.compareRevisions(pickA, pickB);
      const d = s.revisionDiff;
      atlas.toast(`Diff: ${d.nodes.filter((n) => n.change === 'added').length} added, ${d.nodes.filter((n) => n.change === 'removed').length} removed, ${d.nodes.filter((n) => n.change === 'modified').length} modified nodes · ${d.edges.length} edge change(s).`, 'success', 5000);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function restore(id) {
    try {
      await atlas.restoreRevision(id);
      confirmRestore = null;
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  const changeIcon = { added: '✚ added', removed: '✖ removed', modified: '✎ modified' };
</script>

<div class="revisions" role="region" aria-label="Revisions and graph diff">
  <header>
    <div>
      <h1>Revisions</h1>
      <p class="sub">Named and autosaved snapshots (debounced — never saved per animation frame). Restore always preserves your current state first.</p>
    </div>
    <div class="save-row">
      <input type="text" placeholder="Revision name…" aria-label="Revision name" bind:value={newName} onkeydown={(e) => e.key === 'Enter' && save()} />
      <button type="button" class="primary" onclick={save}>Save revision (Ctrl+S)</button>
    </div>
  </header>

  <div class="cols">
    <section aria-label="Saved revisions">
      <h2>Snapshots ({sorted.length})</h2>
      <ul class="rev-list">
        {#each sorted as rev (rev.revisionId)}
          <li class="rev" class:current={rev.revisionId === pickA}>
            <div class="rev-head">
              <strong>{rev.name}</strong>
              {#if rev.autosave}<span class="badge">AUTOSAVE</span>{/if}
            </div>
            <div class="rev-meta">
              {fmt(rev.createdAt)} · {rev.summary?.nodes ?? rev.nodes?.length ?? '?'} nodes · {rev.summary?.edges ?? rev.edges?.length ?? '?'} edges
            </div>
            <div class="rev-actions">
              <button type="button" onclick={() => (pickA = rev.revisionId)} aria-pressed={pickA === rev.revisionId}>Diff A</button>
              <button type="button" onclick={() => (pickB = rev.revisionId)} aria-pressed={pickB === rev.revisionId}>Diff B</button>
              {#if confirmRestore === rev.revisionId}
                <button type="button" class="danger" onclick={() => restore(rev.revisionId)}>Confirm restore</button>
                <button type="button" onclick={() => (confirmRestore = null)}>Cancel</button>
              {:else}
                <button type="button" class="warn" onclick={() => (confirmRestore = rev.revisionId)}>Restore…</button>
              {/if}
              <button type="button" class="danger" aria-label="Delete revision {rev.name}" onclick={() => atlas.deleteRevision(rev.revisionId).catch((err) => atlas.toast(String(err.message), 'error'))}>Delete</button>
            </div>
            {#if confirmRestore === rev.revisionId}
              <p class="confirm-note" role="alert">Restore “{rev.name}”? Your current graph will first be saved as “Pre-restore snapshot”.</p>
            {/if}
          </li>
        {/each}
        {#if sorted.length === 0}
          <li class="empty">No revisions yet — press Ctrl+S or use the button above.</li>
        {/if}
      </ul>
    </section>

    <section aria-label="Revision diff">
      <h2>Graph diff</h2>
      {#if !atlas.can('revisionDiff')}
        <p class="empty">
          Revision diff unlocks with the PRO role — a local interface preference.
          Saving, listing, and restoring revisions stay available to every role.
        </p>
      {:else}
      <div class="diff-controls">
        <select aria-label="Compare from revision" bind:value={pickA}>
          <option value="">A…</option>
          {#each sorted as rev (rev.revisionId)}
            <option value={rev.revisionId}>{rev.name} · {fmt(rev.createdAt)}</option>
          {/each}
        </select>
        <span aria-hidden="true">→</span>
        <select aria-label="Compare to revision" bind:value={pickB}>
          <option value="">B…</option>
          {#each sorted as rev (rev.revisionId)}
            <option value={rev.revisionId}>{rev.name} · {fmt(rev.createdAt)}</option>
          {/each}
        </select>
        <button type="button" class="primary" onclick={compare} disabled={!pickA || !pickB || pickA === pickB}>Compare</button>
      </div>

      {#if s.revisionDiff}
        {@const d = s.revisionDiff}
        <div class="diff-summary" aria-live="polite">
          Comparing {s.revisions.find((r) => r.revisionId === d.a)?.name ?? d.a} → {s.revisions.find((r) => r.revisionId === d.b)?.name ?? d.b}:
          <strong>{d.nodes.length}</strong> node change(s), <strong>{d.edges.length}</strong> edge change(s).
        </div>

        <h3>Nodes</h3>
        <ul class="diff-list">
          {#each d.nodes as item (item.id)}
            <li>
              <span class="chg {item.change}">{changeIcon[item.change]}</span>
              <span class="id">{item.id}</span>
              <span class="name">{item.after?.title ?? item.before?.title ?? ''}</span>
              {#if item.fields?.length}
                <span class="fields">fields: {item.fields.join(', ')}</span>
                <details>
                  <summary>before / after</summary>
                  <pre>{JSON.stringify(item.before, null, 2)}</pre>
                  <pre>{JSON.stringify(item.after, null, 2)}</pre>
                </details>
              {/if}
            </li>
          {/each}
          {#if d.nodes.length === 0}
            <li class="empty">No node differences.</li>
          {/if}
        </ul>

        <h3>Edges</h3>
        <ul class="diff-list">
          {#each d.edges as item (item.id)}
            <li>
              <span class="chg {item.change}">{changeIcon[item.change]}</span>
              <span class="id">{item.id}</span>
              <span class="name">
                {item.after?.type ?? item.before?.type}:
                {atlas.nodeById(item.after?.fromId ?? item.before?.fromId)?.title ?? item.after?.fromId ?? item.before?.fromId}
                →
                {atlas.nodeById(item.after?.toId ?? item.before?.toId)?.title ?? item.after?.toId ?? item.before?.toId}
              </span>
            </li>
          {/each}
          {#if d.edges.length === 0}
            <li class="empty">No edge differences.</li>
          {/if}
        </ul>
      {:else}
        <p class="empty">Pick two snapshots and press Compare. Nodes and edges are matched by stable IDs.</p>
      {/if}
      {/if}
    </section>
  </div>
</div>

<style>
  .revisions {
    position: absolute;
    inset: 0;
    overflow: auto;
    padding: 16px 18px 90px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  header {
    display: flex;
    justify-content: space-between;
    gap: 14px;
    flex-wrap: wrap;
    align-items: flex-start;
  }
  h1 {
    margin: 0 0 4px;
    font-size: 17px;
  }
  h2 {
    margin: 0 0 8px;
    font-size: 12.5px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  h3 {
    margin: 14px 0 6px;
    font-size: 12px;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  .sub {
    margin: 0;
    font-size: 12.5px;
    color: var(--text-muted);
    max-width: 640px;
  }
  .save-row {
    display: flex;
    gap: 8px;
  }
  input,
  select {
    background: var(--input-bg);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 13px;
    min-height: 40px;
  }
  button {
    background: var(--btn-bg);
    color: var(--text);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 8px 12px;
    font-size: 12.5px;
    cursor: pointer;
    min-height: 38px;
  }
  button:hover:not(:disabled) {
    border-color: var(--accent);
  }
  button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .primary {
    background: color-mix(in srgb, var(--accent) 32%, var(--btn-bg));
    border-color: var(--accent);
  }
  .danger {
    color: var(--danger);
    border-color: color-mix(in srgb, var(--danger) 55%, transparent);
  }
  .warn {
    color: var(--warn);
    border-color: color-mix(in srgb, var(--warn) 55%, transparent);
  }
  .cols {
    display: grid;
    grid-template-columns: minmax(280px, 1fr) minmax(320px, 1.4fr);
    gap: 16px;
    align-items: start;
  }
  .rev-list,
  .diff-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .rev {
    border: 1px solid var(--refract);
    border-radius: 12px;
    padding: 10px 12px;
    background: color-mix(in srgb, var(--panel) 55%, transparent);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .rev.current {
    border-color: var(--accent);
  }
  .rev-head {
    display: flex;
    gap: 8px;
    align-items: center;
    font-size: 13.5px;
  }
  .badge {
    font-size: 9.5px;
    font-weight: 800;
    letter-spacing: 0.07em;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 1px 7px;
    color: var(--accent);
  }
  .rev-meta {
    font-size: 11.5px;
    color: var(--text-muted);
  }
  .rev-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .rev-actions button {
    min-height: 32px;
    padding: 5px 9px;
    font-size: 11.5px;
  }
  .confirm-note {
    margin: 0;
    font-size: 12px;
    color: var(--warn);
    border: 1px dashed var(--warn);
    border-radius: 8px;
    padding: 6px 9px;
  }
  .diff-controls {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }
  .diff-summary {
    font-size: 12.5px;
    color: var(--text-muted);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 8px 10px;
    background: color-mix(in srgb, var(--panel) 50%, transparent);
  }
  .diff-list li {
    border: 1px solid var(--refract);
    border-radius: 10px;
    padding: 8px 10px;
    font-size: 12.5px;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: baseline;
    background: color-mix(in srgb, var(--panel) 45%, transparent);
  }
  .chg {
    font-size: 11px;
    font-weight: 800;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 1px 8px;
    flex: none;
  }
  .chg.added {
    color: var(--ok);
  }
  .chg.removed {
    color: var(--danger);
  }
  .chg.modified {
    color: var(--warn);
  }
  .id {
    font-family: ui-monospace, monospace;
    font-size: 11px;
    color: var(--text-muted);
  }
  .name {
    font-weight: 600;
  }
  .fields {
    font-size: 11px;
    color: var(--text-muted);
    width: 100%;
  }
  details {
    width: 100%;
    font-size: 11.5px;
  }
  pre {
    background: color-mix(in srgb, var(--panel) 85%, transparent);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 8px;
    overflow: auto;
    max-height: 180px;
    font-size: 11px;
  }
  .empty {
    color: var(--text-muted);
    font-size: 13px;
    border: 1px dashed var(--refract);
    border-radius: 10px;
    padding: 12px;
    margin: 0;
    list-style: none;
  }
  @media (max-width: 900px) {
    .cols {
      grid-template-columns: 1fr;
    }
  }
</style>
