<script>
  /**
   * MarkdownStudio — direct Markdown editor with parse preview, validation
   * messages, wikilink resolution panel, and working import/export actions.
   * Documents the supported subset; does NOT claim full CommonMark.
   */
  import { atlas } from '../lib/stores/atlasStore.svelte.js';
  import { exportMarkdown } from '../lib/markdown/MarkdownCodec.js';

  const s = atlas.state;
  let confirmMode = $state(null); // 'new' | 'merge'
  let exportPanel = $state(null);
  let copyState = $state('');

  const preview = $derived(s.markdownPreview);

  $effect(() => {
    if (s.activeView === 'markdown' && !s.markdownDraft) {
      const result = atlas.exportMarkdownText();
      atlas.setMarkdownDraft(result.text);
    }
  });

  function onInput(e) {
    atlas.setMarkdownDraft(e.target.value);
  }

  function refreshFromGraph() {
    const result = atlas.exportMarkdownText();
    atlas.setMarkdownDraft(result.text);
    atlas.toast('Editor refreshed from the current graph.', 'success', 2200);
  }

  function doExport() {
    try {
      const result = atlas.exportMarkdownText();
      exportPanel = result;
      atlas.setMarkdownDraft(result.text);
      atlas
        .exportMarkdownDownload()
        .then(() => atlas.toast(`Markdown downloaded with ${result.lossReport.length} loss-report item(s).`, 'success'))
        .catch((err) => atlas.toast(String(err.message), 'error'));
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function copyExport() {
    try {
      const result = atlas.exportMarkdownText();
      await navigator.clipboard.writeText(result.text);
      exportPanel = result;
      copyState = 'copied';
      setTimeout(() => (copyState = ''), 1600);
    } catch {
      atlas.toast('Clipboard unavailable — use Download instead.', 'warning');
    }
  }

  function askImport(mode) {
    if (!s.markdownDraft.trim()) {
      atlas.toast('The editor is empty — paste or write Markdown first.', 'warning');
      return;
    }
    confirmMode = mode;
  }

  async function runImport() {
    const mode = confirmMode;
    confirmMode = null;
    try {
      await atlas.importMarkdown(s.markdownDraft, mode);
      atlas.toast('Import complete — see the resolution panel for wikilink results.', 'success', 5000);
    } catch (err) {
      atlas.toast(String(err && err.message ? err.message : err), 'error', 7000);
    }
  }

  function renderTree(nodes, depth = 0) {
    return { nodes, depth };
  }

  const resolvedCount = $derived(preview?.resolutions.filter((r) => r.status === 'resolved').length ?? 0);
  const ambiguousCount = $derived(preview?.resolutions.filter((r) => r.status === 'ambiguous').length ?? 0);
  const unresolvedCount = $derived(preview?.resolutions.filter((r) => r.status === 'unresolved').length ?? 0);
</script>

<div class="studio" role="region" aria-label="Markdown Studio">
  <header class="bar">
    <div class="title-block">
      <h1>Markdown Studio</h1>
      <p class="subset">
        Documented subset: <code>#</code>–<code>######</code> headings, nested <code>-</code>/<code>1.</code> lists,
        paragraphs → body, fenced code kept literally, <code>[[wikilinks]]</code>,
        <code>Tags:</code> lines, and a <code>&lt;!-- mind:edges --&gt;</code> relationship appendix.
        <strong>Not full CommonMark</strong> — embedded HTML/scripts are never executed.
      </p>
    </div>
    <div class="actions">
      <button type="button" onclick={refreshFromGraph} title="Replace the editor content with an export of the current graph">From graph</button>
      <button type="button" onclick={doExport} title="Download .md with a loss report">Export ↓</button>
      <button type="button" onclick={copyExport} title="Copy Markdown to clipboard">{copyState === 'copied' ? '✔ Copied' : 'Copy'}</button>
      <button type="button" class="primary" onclick={() => askImport('new')} title="Import into a brand-new workspace">Import → new workspace</button>
      <button type="button" onclick={() => askImport('merge')} title="Merge into the open workspace after confirmation">Merge → open workspace</button>
    </div>
  </header>

  <div class="split">
    <section class="editor-pane" aria-label="Markdown editor">
      <textarea
        spellcheck="true"
        aria-label="Markdown editor"
        placeholder={'# My topic\n\nBody paragraph.\n\nTags: #idea\n\n## Child\n\n- Nested item\n\n## Relationships\n<!-- mind:edges -->\n- [[Child]] --supports--> [[My topic]]'}
        value={s.markdownDraft}
        oninput={onInput}
      ></textarea>
      <div class="editor-foot" aria-live="polite">
        {s.markdownDraft.length} chars · {s.markdownDraft.split('\n').length} lines
        {#if preview}
          · parsed {preview.flatCount} node(s)
          · {preview.warnings.filter((w) => w.level === 'error').length} error(s)
          · {preview.warnings.filter((w) => w.level === 'warning').length} warning(s)
        {/if}
      </div>
    </section>

    <section class="preview-pane" aria-label="Parse preview and validation">
      <h2>Parse preview</h2>
      {#if preview}
        {#if preview.warnings.length > 0}
          <ul class="warnings" role="status">
            {#each preview.warnings as w, i (i)}
              <li class={w.level}>{w.level === 'error' ? '✖' : '▲'} {w.message}</li>
            {/each}
          </ul>
        {:else}
          <p class="ok-note">✔ No validation problems.</p>
        {/if}

        <div class="tree-preview" aria-label="Parsed hierarchy">
          {#each preview.roots as root, i (i)}
            {@const _ = renderTree(preview.roots)}
            <ul>
              <li>
                <span class="pt-title">{root.title}</span>
                <span class="pt-kind">{root.kind}</span>
                {#if root.tags?.length}<span class="pt-tags">#{root.tags.join(' #')}</span>{/if}
                {#if root.body}<p class="pt-body">{root.body.slice(0, 140)}{root.body.length > 140 ? '…' : ''}</p>{/if}
                {#each root.children as child (child)}
                  <ul>
                    <li>
                      <span class="pt-title">{child.title}</span>
                      <span class="pt-kind">{child.kind}</span>
                      {#if child.body}<p class="pt-body">{child.body.slice(0, 100)}{child.body.length > 100 ? '…' : ''}</p>{/if}
                    </li>
                  </ul>
                {/each}
              </li>
            </ul>
          {/each}
          {#if preview.roots.length === 0}
            <p class="muted">Nothing parsed yet.</p>
          {/if}
        </div>

        <h2>Wikilink resolution</h2>
        <div class="res-counts" aria-live="polite">
          <span class="pill ok">✔ {resolvedCount} resolved</span>
          <span class="pill warn">? {ambiguousCount} ambiguous</span>
          <span class="pill bad">✖ {unresolvedCount} unresolved</span>
        </div>
        {#if preview.resolutions.length > 0}
          <table class="res-table">
            <thead>
              <tr><th scope="col">Link</th><th scope="col">From</th><th scope="col">Status</th></tr>
            </thead>
            <tbody>
              {#each preview.resolutions as r, i (i)}
                <tr>
                  <td><code>[[{r.target}]]</code></td>
                  <td>{r.fromTitle}</td>
                  <td class="st-{r.status}">
                    {r.status}
                    {#if r.status === 'ambiguous'}— matches: {r.matchTitles.join(', ')}{/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}
          <p class="muted">No <code>[[wikilinks]]</code> in the document.</p>
        {/if}

        {#if preview.edgeLines.length > 0}
          <h2>Relationship appendix lines ({preview.edgeLines.length})</h2>
          <ul class="edge-lines">
            {#each preview.edgeLines as line, i (i)}
              <li><code>[[{line.from}]] --{line.type}--> [[{line.to}]]</code></li>
            {/each}
          </ul>
        {/if}
      {/if}

      {#if s.markdownImportResult}
        <h2>Last import result</h2>
        <div class="import-result" role="status">
          <p>
            Mode: <strong>{s.markdownImportResult.mode}</strong> ·
            created <strong>{s.markdownImportResult.created}</strong> node(s) ·
            <strong>{s.markdownImportResult.edges}</strong> edge(s)
          </p>
          {#if s.markdownImportResult.warnings?.length}
            <ul class="warnings">
              {#each s.markdownImportResult.warnings as w, i (`imp-${i}`)}
                <li class={w.level}>{w.level === 'error' ? '✖' : '▲'} {w.message}</li>
              {/each}
            </ul>
          {/if}
          {#if s.markdownImportResult.resolutions?.length}
            <h3>Wikilink resolutions</h3>
            <table class="res-table">
              <thead><tr><th scope="col">Link</th><th scope="col">From</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {#each s.markdownImportResult.resolutions as r, i (`imp-res-${i}`)}
                  <tr>
                    <td><code>[[{r.target}]]</code></td>
                    <td>{r.fromTitle}</td>
                    <td class="st-{r.status}">
                      {r.status}
                      {#if r.status === 'ambiguous'}— matches: {r.matchTitles.join(', ')}{/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
          {#if s.markdownImportResult.appendixAmbiguous?.length}
            <p class="warn-line">▲ {s.markdownImportResult.appendixAmbiguous.length} appendix relationship line(s) could not resolve both titles and were skipped.</p>
          {/if}
        </div>
      {/if}

      {#if exportPanel}
        <h2>Export loss report</h2>
        <ul class="loss" role="status">
          {#each exportPanel.lossReport as item, i (i)}
            <li>▲ {item}</li>
          {/each}
          {#if exportPanel.lossReport.length === 0}
            <li class="ok">✔ No lossy aspects detected for this graph.</li>
          {/if}
        </ul>
      {/if}
    </section>
  </div>

  {#if confirmMode}
    <div class="modal-backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && (confirmMode = null)}>
      <div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="md-import-title">
        <h2 id="md-import-title">
          {confirmMode === 'new' ? 'Import as a new workspace?' : 'Merge into the open workspace?'}
        </h2>
        {#if confirmMode === 'new'}
          <p>A brand-new workspace will be created from this document ({preview?.flatCount ?? 0} nodes). Your current workspace stays untouched.</p>
        {:else}
          <p>
            {preview?.flatCount ?? 0} parsed nodes will be merged into
            <strong>{s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.title}</strong>.
            Existing titles are matched instead of duplicated; new hierarchy nodes are added under the current root.
            This action is undoable.
          </p>
        {/if}
        <div class="modal-actions">
          <button type="button" onclick={() => (confirmMode = null)}>Cancel</button>
          <button type="button" class="primary" onclick={runImport}>
            {confirmMode === 'new' ? 'Create workspace & import' : 'Confirm merge'}
          </button>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .studio {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .bar {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding: 10px 14px;
    border-bottom: 1px solid var(--refract);
    background: color-mix(in srgb, var(--glass) 78%, transparent);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
  }
  h1 {
    margin: 0 0 3px;
    font-size: 15.5px;
  }
  .subset {
    margin: 0;
    font-size: 11.5px;
    color: var(--text-muted);
    max-width: 720px;
  }
  code {
    font-size: 11px;
    background: color-mix(in srgb, var(--panel) 80%, transparent);
    border: 1px solid var(--refract);
    border-radius: 4px;
    padding: 0 4px;
  }
  .actions {
    display: flex;
    gap: 7px;
    flex-wrap: wrap;
    align-items: flex-start;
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
  .primary {
    background: color-mix(in srgb, var(--accent) 32%, var(--btn-bg));
    border-color: var(--accent);
  }
  .split {
    flex: 1;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    min-height: 0;
  }
  .editor-pane {
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--refract);
    min-height: 0;
  }
  textarea {
    flex: 1;
    resize: none;
    border: none;
    background: color-mix(in srgb, var(--panel) 40%, transparent);
    color: var(--text);
    padding: 14px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px;
    line-height: 1.55;
    outline: none;
    min-height: 0;
  }
  textarea:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .editor-foot {
    padding: 6px 12px;
    font-size: 11px;
    color: var(--text-muted);
    border-top: 1px solid var(--refract);
    font-variant-numeric: tabular-nums;
  }
  .preview-pane {
    overflow: auto;
    padding: 12px 14px 40px;
  }
  h2 {
    margin: 14px 0 6px;
    font-size: 11.5px;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  h2:first-child {
    margin-top: 0;
  }
  .warnings {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12.5px;
  }
  .warnings li.error {
    color: var(--danger);
  }
  .warnings li.warning {
    color: var(--warn);
  }
  .ok-note {
    color: var(--ok);
    font-size: 12.5px;
    margin: 0;
  }
  .tree-preview ul {
    list-style: none;
    margin: 4px 0;
    padding-left: 18px;
    border-left: 1px dashed var(--refract);
  }
  .tree-preview > ul {
    padding-left: 0;
    border-left: none;
  }
  .pt-title {
    font-weight: 650;
    font-size: 13.5px;
  }
  .pt-kind {
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--accent);
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 0 6px;
    margin-left: 6px;
  }
  .pt-tags {
    font-size: 11px;
    color: var(--text-muted);
    margin-left: 6px;
  }
  .pt-body {
    margin: 2px 0 6px;
    font-size: 12px;
    color: var(--text-muted);
    white-space: pre-wrap;
  }
  .res-counts {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 8px;
  }
  .pill {
    font-size: 11.5px;
    font-weight: 700;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 3px 10px;
  }
  .pill.ok {
    color: var(--ok);
  }
  .pill.warn {
    color: var(--warn);
  }
  .pill.bad {
    color: var(--danger);
  }
  .res-table {
    border-collapse: collapse;
    font-size: 12.5px;
    width: 100%;
  }
  .res-table th,
  .res-table td {
    border: 1px solid var(--refract);
    padding: 6px 8px;
    text-align: left;
  }
  .st-resolved {
    color: var(--ok);
  }
  .st-ambiguous {
    color: var(--warn);
  }
  .st-unresolved {
    color: var(--danger);
  }
  .loss,
  .edge-lines {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 12.5px;
    color: var(--warn);
  }
  .edge-lines li {
    color: var(--text-muted);
  }
  .loss .ok {
    color: var(--ok);
  }
  .muted {
    color: var(--text-muted);
    font-size: 12.5px;
  }
  .import-result {
    border: 1px solid color-mix(in srgb, var(--ok) 50%, var(--refract));
    border-radius: 10px;
    padding: 10px 12px;
    background: color-mix(in srgb, var(--ok) 7%, transparent);
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12.5px;
  }
  .import-result h3 {
    margin: 6px 0 0;
    font-size: 11.5px;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  .warn-line {
    margin: 0;
    color: var(--warn);
    font-size: 12px;
  }
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 0.55);
    display: grid;
    place-items: center;
    z-index: 60;
    padding: 20px;
  }
  .modal {
    background: var(--glass-fallback);
    border: 1px solid var(--refract);
    border-radius: 16px;
    padding: 18px 20px;
    max-width: 480px;
    box-shadow: 0 30px 80px rgb(0 0 0 / 0.55);
  }
  .modal h2 {
    margin: 0 0 8px;
    font-size: 15px;
    text-transform: none;
    letter-spacing: normal;
    color: var(--text);
  }
  .modal p {
    font-size: 13px;
    color: var(--text-muted);
    line-height: 1.5;
  }
  .modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 14px;
  }
  @media (max-width: 880px) {
    .split {
      grid-template-columns: 1fr;
      grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
    }
    .editor-pane {
      border-right: none;
      border-bottom: 1px solid var(--refract);
    }
  }
</style>
