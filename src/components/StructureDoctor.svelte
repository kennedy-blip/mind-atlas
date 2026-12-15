<script>
  /**
   * StructureDoctor — deterministic graph findings with safe, explicit
   * repairs. Never silently restructures the graph: every repair requires
   * an explicit user action and is undoable.
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';

  const s = atlas.state;
  let confirmKey = $state(null); // rule:subject:action pending confirmation
  let multiParentChoice = $state({});
  let cycleEdgeChoice = $state({});
  let rootChoice = $state('');
  let retypeChoice = $state({});

  const RULE_META = {
    MISSING_ROOT: { label: 'Missing root', hint: 'The workspace root node is missing or does not exist.' },
    DANGLING_EDGE: { label: 'Dangling edge', hint: 'An edge references a node that does not exist.' },
    UNKNOWN_EDGE_TYPE: { label: 'Unknown edge type', hint: 'An edge uses a type outside the supported set.' },
    SELF_LINK: { label: 'Self link', hint: 'An edge connects a node to itself.' },
    DUPLICATE_EDGE: { label: 'Duplicate edge', hint: 'The same (from, to, type) relationship exists more than once.' },
    MULTIPLE_PARENTS: { label: 'Multiple parents', hint: 'A node has more than one incoming parent edge — hierarchy allows at most one.' },
    PARENT_CYCLE: { label: 'Parent cycle', hint: 'A directed cycle exists among parent edges — the hierarchy must stay acyclic.' },
    ORPHAN_NODE: { label: 'Orphan node', hint: 'A non-root node has no valid incident edges.' },
    UNREACHABLE_NODE: { label: 'Unreachable node', hint: 'A node is not reachable from the root through parent edges.' }
  };

  const grouped = $derived.by(() => {
    const g = { ERROR: [], WARNING: [] };
    for (const f of s.auditFindings) (g[f.severity] || (g[f.severity] = [])).push(f);
    return g;
  });

  function incomingParentEdges(nodeId) {
    return s.edges.filter((e) => e.type === 'parent' && e.toId === nodeId).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  function cycleEdges(finding) {
    const members = finding.message.replace(/^Parent cycle detected among nodes: /, '').replace(/\.$/, '').split(', ');
    return s.edges
      .filter((e) => e.type === 'parent' && members.includes(e.fromId) && members.includes(e.toId))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  function run() {
    try {
      const findings = atlas.runStructureAudit();
      atlas.toast(`Structure Doctor: ${findings.length} finding${findings.length === 1 ? '' : 's'}.`, findings.length ? 'warning' : 'success');
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function repair(finding, action, option = null) {
    const key = `${finding.rule_id}:${finding.subject_id}:${action}:${option ?? ''}`;
    if (confirmKey !== key) {
      confirmKey = key;
      atlas.toast(`Confirm: apply “${action}” for ${finding.rule_id} on ${finding.subject_id}?`, 'info', 4000);
      return;
    }
    confirmKey = null;
    try {
      await atlas.repairFinding(finding, action, option);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  function severityIcon(sev) {
    return sev === 'ERROR' ? '✖ ERROR' : '▲ WARNING';
  }
</script>

<div class="doctor" role="region" aria-label="Graph Structure Doctor">
  <header>
    <div>
      <h1>Graph Structure Doctor</h1>
      <p class="sub">
        Deterministic audit (mirrors the Python reference exactly). Repairs are
        <strong>explicit and never silent</strong> — the graph is never restructured without your action.
        {#if s.auditRanAt}Last run: {new Date(s.auditRanAt).toLocaleTimeString()}.{/if}
      </p>
    </div>
    <div class="head-actions">
      <button type="button" class="primary" onclick={run}>Run audit</button>
      <button type="button" onclick={() => atlas.undo()} disabled={s.undoStack.length === 0} title="Every repair is undoable">Undo repair</button>
    </div>
  </header>

  {#if s.auditFindings.length === 0 && s.auditRanAt > 0}
    <p class="clean" role="status">✔ No structural issues found. The hierarchy is a clean tree with no dangling, duplicate, or orphaned records.</p>
  {:else if s.auditRanAt === 0}
    <p class="idle">Press <strong>Run audit</strong> to inspect: missing root, dangling edges, unknown edge types, self links, duplicate relationships, multiple parents, parent cycles, orphan nodes, and unreachable nodes.</p>
  {/if}

  {#each ['ERROR', 'WARNING'] as sev (sev)}
    {#if grouped[sev]?.length}
      <section aria-label="{sev} findings">
        <h2 class={sev.toLowerCase()}>{severityIcon(sev)} — {grouped[sev].length}</h2>
        <ul class="findings">
          {#each grouped[sev] as f (`${f.rule_id}:${f.subject_id}:${f.related_id}:${f.message}`)}
            <li class="finding">
              <div class="f-head">
                <span class="rule" data-sev={f.severity}>{f.rule_id}</span>
                <span class="subject">subject: <code>{f.subject_id}</code>{f.related_id ? ` · related: <code>${f.related_id}</code>` : ''}</span>
              </div>
              <p class="msg">{f.message}</p>
              <p class="meta">{RULE_META[f.rule_id]?.hint ?? ''}</p>

              <div class="repairs">
                {#if f.rule_id === 'DANGLING_EDGE' || f.rule_id === 'SELF_LINK' || f.rule_id === 'DUPLICATE_EDGE'}
                  <button type="button" class="fix" onclick={() => repair(f, 'remove')}>Remove edge {f.subject_id}</button>
                {:else if f.rule_id === 'UNKNOWN_EDGE_TYPE'}
                  <select aria-label="Replacement type for edge {f.subject_id}" bind:value={retypeChoice[f.subject_id]}>
                    <option value="">retype to…</option>
                    {#each atlas.EDGE_TYPES as t (t)}
                      <option value={t}>{t}</option>
                    {/each}
                  </select>
                  {#if retypeChoice[f.subject_id]}
                    <button type="button" class="fix" onclick={() => repair(f, 'retype', retypeChoice[f.subject_id])}>Retype edge</button>
                  {/if}
                  <button type="button" class="fix danger" onclick={() => repair(f, 'remove')}>Delete edge</button>
                {:else if f.rule_id === 'MULTIPLE_PARENTS'}
                  {@const inc = incomingParentEdges(f.subject_id)}
                  <span class="keep-label">Keep parent edge:</span>
                  {#each inc as e (e.id)}
                    <label class="radio">
                      <input type="radio" name="keep-{f.subject_id}" value={e.id} bind:group={multiParentChoice[f.subject_id]} />
                      {e.id} ← {atlas.nodeById(e.fromId)?.title ?? e.fromId}
                    </label>
                  {/each}
                  <button
                    type="button"
                    class="fix"
                    disabled={!multiParentChoice[f.subject_id]}
                    onclick={() => repair(f, 'keep', multiParentChoice[f.subject_id])}
                  >Remove other parent edges</button>
                {:else if f.rule_id === 'PARENT_CYCLE'}
                  <span class="keep-label">Break cycle by removing:</span>
                  {#each cycleEdges(f) as e (e.id)}
                    <label class="radio">
                      <input type="radio" name="cycle-{f.subject_id}" value={e.id} bind:group={cycleEdgeChoice[f.subject_id]} />
                      {e.id}: {atlas.nodeById(e.fromId)?.title ?? e.fromId} → {atlas.nodeById(e.toId)?.title ?? e.toId}
                    </label>
                  {/each}
                  <button
                    type="button"
                    class="fix"
                    disabled={!cycleEdgeChoice[f.subject_id]}
                    onclick={() => repair(f, 'break', cycleEdgeChoice[f.subject_id])}
                  >Remove selected edge</button>
                {:else if f.rule_id === 'ORPHAN_NODE'}
                  <button type="button" class="fix" onclick={() => repair(f, 'connect')}>Connect to root with parent edge</button>
                  <button type="button" class="fix danger" onclick={() => repair(f, 'delete')}>Delete orphan node</button>
                {:else if f.rule_id === 'UNREACHABLE_NODE'}
                  <button type="button" class="fix" onclick={() => repair(f, 'attach')}>Attach under root</button>
                {:else if f.rule_id === 'MISSING_ROOT'}
                  <select aria-label="Adopt root node" bind:value={rootChoice}>
                    <option value="">adopt node as root…</option>
                    {#each [...s.nodes].sort((a, b) => (a.id < b.id ? -1 : 1)) as n (n.id)}
                      <option value={n.id}>{n.title} ({n.id})</option>
                    {/each}
                  </select>
                  <button type="button" class="fix" disabled={!rootChoice} onclick={() => repair(f, 'adopt', rootChoice)}>Adopt as root</button>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/each}

  {#if s.auditFindings.length > 0}
    <p class="foot">Findings are sorted by rule, subject, related id, then message — byte-identical to <code>backend/mind_graph.py</code>.</p>
  {/if}
</div>

<style>
  .doctor {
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
  .sub {
    margin: 0;
    font-size: 12.5px;
    color: var(--text-muted);
    max-width: 720px;
  }
  .head-actions {
    display: flex;
    gap: 8px;
  }
  h2 {
    margin: 0 0 8px;
    font-size: 12.5px;
    letter-spacing: 0.06em;
  }
  h2.error {
    color: var(--danger);
  }
  h2.warning {
    color: var(--warn);
  }
  button,
  select {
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
    font-weight: 650;
  }
  .findings {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .finding {
    border: 1px solid var(--refract);
    border-left-width: 4px;
    border-radius: 12px;
    padding: 10px 14px;
    background: color-mix(in srgb, var(--panel) 55%, transparent);
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-width: 900px;
  }
  .finding:has([data-sev='ERROR']) {
    border-left-color: var(--danger);
  }
  .finding:has([data-sev='WARNING']) {
    border-left-color: var(--warn);
  }
  .f-head {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    align-items: center;
  }
  .rule {
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.06em;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 2px 9px;
  }
  .rule[data-sev='ERROR'] {
    color: var(--danger);
  }
  .rule[data-sev='WARNING'] {
    color: var(--warn);
  }
  .subject {
    font-size: 11.5px;
    color: var(--text-muted);
  }
  code {
    font-size: 11.5px;
    background: color-mix(in srgb, var(--panel) 85%, transparent);
    border: 1px solid var(--refract);
    padding: 0 5px;
    border-radius: 4px;
  }
  .msg {
    margin: 0;
    font-size: 13.5px;
    font-weight: 600;
  }
  .meta {
    margin: 0;
    font-size: 11.5px;
    color: var(--text-muted);
  }
  .repairs {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    margin-top: 4px;
    padding-top: 8px;
    border-top: 1px dashed var(--refract);
  }
  .fix {
    font-size: 12px;
    padding: 6px 10px;
    min-height: 34px;
    border-color: color-mix(in srgb, var(--accent) 60%, var(--refract));
  }
  .fix.danger {
    color: var(--danger);
    border-color: color-mix(in srgb, var(--danger) 55%, transparent);
  }
  .keep-label {
    font-size: 11.5px;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .radio {
    display: inline-flex;
    gap: 5px;
    align-items: center;
    font-size: 12px;
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 5px 9px;
    min-height: 34px;
    cursor: pointer;
  }
  .radio input {
    accent-color: var(--accent);
  }
  .clean,
  .idle,
  .foot {
    font-size: 13px;
    color: var(--text-muted);
    border: 1px dashed var(--refract);
    border-radius: 10px;
    padding: 12px 14px;
    max-width: 860px;
    margin: 0;
  }
  .clean {
    border-color: var(--ok);
    color: var(--ok);
  }
  select {
    min-height: 34px;
    padding: 5px 8px;
    font-size: 12px;
    background: var(--input-bg);
  }
</style>
