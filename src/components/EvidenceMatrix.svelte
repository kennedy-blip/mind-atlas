<script>
  /**
   * EvidenceMatrix — summarizes ONLY explicitly drawn supports/contradicts
   * edges. This is a graph view, not an AI-generated assessment of truth.
   * Pro role (local interface preference) — never paywalls editing.
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';

  const s = atlas.state;

  // Rows = claims; columns = sources & claims that participate in evidence edges.
  const evidenceEdges = $derived(
    s.edges.filter((e) => (e.type === 'supports' || e.type === 'contradicts') && atlas.nodeById(e.fromId) && atlas.nodeById(e.toId))
  );

  const claims = $derived(
    [...s.nodes]
      .filter((n) => n.kind === 'claim' || evidenceEdges.some((e) => e.toId === n.id))
      .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
  );

  const evidencers = $derived(
    [...new Set(evidenceEdges.map((e) => e.fromId))]
      .map((id) => atlas.nodeById(id))
      .filter(Boolean)
      .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
  );

  function cell(fromId, toId) {
    return evidenceEdges.filter((e) => e.fromId === fromId && e.toId === toId);
  }

  const summary = $derived({
    supports: evidenceEdges.filter((e) => e.type === 'supports').length,
    contradicts: evidenceEdges.filter((e) => e.type === 'contradicts').length,
    unaddressed: claims.filter((c) => !evidenceEdges.some((e) => e.toId === c.id)).length
  });

  async function createEdge(fromId, toId, type) {
    try {
      await atlas.addEdge(fromId, toId, type);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  let linkFrom = $state('');
  let linkTo = $state('');
  let linkType = $state('supports');
</script>

<div class="matrix-wrap" role="region" aria-label="Evidence and contradiction matrix">
  <header>
    <h1>Evidence &amp; Contradiction Matrix</h1>
    <p class="notice" role="note">
      ⚠ This matrix summarizes <strong>only explicitly drawn</strong> <code>supports</code> and
      <code>contradicts</code> edges in this workspace. It is a graph view —
      <strong>not an AI-generated assessment of truth</strong>. Nothing here was inferred.
    </p>
    <div class="summary" aria-live="polite">
      <span class="pill ok">✚ {summary.supports} supports</span>
      <span class="pill no">✖ {summary.contradicts} contradicts</span>
      <span class="pill warn">○ {summary.unaddressed} claim(s) with no evidence edges</span>
    </div>
  </header>

  {#if !atlas.can('evidence')}
    <p class="locked">The Evidence Matrix view is hidden for the STANDARD role. Switch to PRO or ADMIN in the top bar — roles are local interface preferences; editing, import, and export are never paywalled.</p>
  {:else if claims.length === 0 || evidencers.length === 0}
    <p class="empty">No evidence edges yet. Draw a <code>supports</code> or <code>contradicts</code> edge on the canvas, or create one below.</p>
  {:else}
    <div class="scroller">
      <table>
        <caption class="sr-only">Claims by evidence source</caption>
        <thead>
          <tr>
            <th scope="col">Claim ↓ / Evidence →</th>
            {#each evidencers as ev (ev.id)}
              <th scope="col">
                <span class="src-kind">{ev.kind}</span>
                {ev.title}
              </th>
            {/each}
          </tr>
        </thead>
        <tbody>
          {#each claims as claim (claim.id)}
            <tr>
              <th scope="row">
                <span class="claim-kind">{claim.kind}</span>
                {claim.title}
              </th>
              {#each evidencers as ev (ev.id)}
                {@const hits = cell(ev.id, claim.id)}
                <td>
                  {#if hits.length > 0}
                    {#each hits as hit (hit.id)}
                      <button
                        type="button"
                        class="edge-cell {hit.type}"
                        title="{hit.type}: {ev.title} → {claim.title}{hit.label ? ` (${hit.label})` : ''} — click to open"
                        onclick={() => { atlas.selectEdge(hit.id); atlas.state.activeView = 'map'; }}
                      >
                        {hit.type === 'supports' ? '✚ supports' : '✖ contradicts'}
                        {#if hit.label}<span class="lbl">“{hit.label}”</span>{/if}
                      </button>
                    {/each}
                  {:else}
                    <button
                      type="button"
                      class="edge-cell none"
                      title="No evidence edge. Click to draw supports from {ev.title} to {claim.title}."
                      onclick={() => createEdge(ev.id, claim.id, 'supports')}
                    >
                      <span aria-hidden="true">○</span><span class="sr-only">No edge — click to add supports</span>
                    </button>
                  {/if}
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  <section class="create" aria-label="Create evidence edge">
    <h2>Draw an explicit evidence edge</h2>
    <div class="row">
      <select aria-label="Evidence source node" bind:value={linkFrom}>
        <option value="">source…</option>
        {#each [...s.nodes].sort((a, b) => (a.title < b.title ? -1 : 1)) as n (n.id)}
          <option value={n.id}>{n.title}</option>
        {/each}
      </select>
      <select aria-label="Relationship type" bind:value={linkType}>
        <option value="supports">supports</option>
        <option value="contradicts">contradicts</option>
      </select>
      <select aria-label="Target claim node" bind:value={linkTo}>
        <option value="">target claim…</option>
        {#each claims as n (n.id)}
          <option value={n.id}>{n.title}</option>
        {/each}
      </select>
      <button
        type="button"
        class="primary"
        disabled={!linkFrom || !linkTo}
        onclick={() => createEdge(linkFrom, linkTo, linkType).then(() => { linkFrom = ''; linkTo = ''; })}
      >Draw edge</button>
    </div>
  </section>
</div>

<style>
  .matrix-wrap {
    position: absolute;
    inset: 0;
    overflow: auto;
    padding: 14px 16px 90px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  h1 {
    margin: 0 0 6px;
    font-size: 17px;
    letter-spacing: 0.02em;
  }
  h2 {
    margin: 0;
    font-size: 12px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  .notice {
    margin: 0;
    font-size: 12.5px;
    color: var(--text-muted);
    border: 1px dashed var(--warn);
    border-radius: 10px;
    padding: 8px 12px;
    background: color-mix(in srgb, var(--warn) 8%, transparent);
    max-width: 860px;
  }
  code {
    font-size: 11.5px;
    background: color-mix(in srgb, var(--panel) 80%, transparent);
    padding: 1px 5px;
    border-radius: 4px;
  }
  .summary {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 8px;
  }
  .pill {
    font-size: 11.5px;
    font-weight: 700;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 3px 10px;
    letter-spacing: 0.03em;
  }
  .pill.ok {
    color: var(--ok);
  }
  .pill.no {
    color: var(--danger);
  }
  .pill.warn {
    color: var(--warn);
  }
  .scroller {
    overflow: auto;
    border: 1px solid var(--refract);
    border-radius: 12px;
    background: color-mix(in srgb, var(--panel) 55%, transparent);
  }
  table {
    border-collapse: collapse;
    font-size: 12.5px;
    min-width: 100%;
  }
  th,
  td {
    border: 1px solid var(--refract);
    padding: 8px 10px;
    text-align: left;
    vertical-align: top;
  }
  thead th {
    position: sticky;
    top: 0;
    background: var(--panel);
    z-index: 1;
    font-size: 12px;
    max-width: 180px;
  }
  tbody th {
    background: color-mix(in srgb, var(--panel) 75%, transparent);
    font-weight: 600;
    max-width: 260px;
    position: sticky;
    left: 0;
    z-index: 1;
  }
  .src-kind,
  .claim-kind {
    display: block;
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--accent);
    font-weight: 700;
  }
  .edge-cell {
    display: inline-flex;
    flex-direction: column;
    gap: 2px;
    align-items: flex-start;
    border-radius: 8px;
    padding: 5px 9px;
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
    min-height: 34px;
    background: transparent;
    border: 1px solid currentColor;
    color: var(--text-muted);
  }
  .edge-cell.supports {
    color: var(--ok);
    background: color-mix(in srgb, var(--ok) 12%, transparent);
  }
  .edge-cell.contradicts {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 12%, transparent);
  }
  .edge-cell.none {
    color: var(--text-muted);
    border-style: dashed;
    opacity: 0.7;
  }
  .edge-cell:hover {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .lbl {
    font-weight: 400;
    font-style: italic;
    font-size: 10.5px;
    color: var(--text-muted);
  }
  .create {
    border: 1px solid var(--refract);
    border-radius: 12px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    background: color-mix(in srgb, var(--panel) 45%, transparent);
    max-width: 860px;
  }
  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  select {
    background: var(--input-bg);
    border: 1px solid var(--refract);
    color: var(--text);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 13px;
    min-height: 40px;
    flex: 1;
    min-width: 140px;
  }
  button {
    background: var(--btn-bg);
    color: var(--text);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 8px 14px;
    font-size: 13px;
    cursor: pointer;
    min-height: 40px;
  }
  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .primary {
    background: color-mix(in srgb, var(--accent) 32%, var(--btn-bg));
    border-color: var(--accent);
  }
  .empty,
  .locked {
    color: var(--text-muted);
    font-size: 13.5px;
    border: 1px dashed var(--refract);
    padding: 14px;
    border-radius: 10px;
    max-width: 720px;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
</style>
