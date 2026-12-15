<script>
  /**
   * ApkDownloadHub — verified APK downloads (manifest + SHA-256 re-check +
   * QR of the real URL) or the honest Bootstrap Package (a real ZIP, never
   * labelled as an APK) when no CI artifact is configured.
   */
  import { onMount } from 'svelte';
  import { atlas } from '../lib/stores/atlasStore.svelte.js';
  import {
    resolveArtifactState,
    downloadAndVerify,
    qrSvg,
    currentReleaseTag,
    PACKAGE_ID,
    APP_VERSION
  } from '../lib/services/ApkArtifactService.js';
  import { downloadBytes } from '../lib/services/GraphExport.js';

  let state = $state({ kind: 'loading' });
  let qrMarkup = $state('');
  let verifying = $state(false);
  let verifyResult = $state(null);
  let showInstructions = $state(false);
  let copied = $state('');

  const CI_URL = 'https://github.com/kennedy-blip/mind-atlas/actions/workflows/build-and-bundle-apk.yml';
  const BUILD_COMMAND = 'npm ci && npm run build && npx cap sync android && cd android && chmod +x gradlew && ./gradlew assembleRelease';

  onMount(async () => {
    state = await resolveArtifactState();
    const qrTarget =
      state.kind === 'manifest'
        ? state.manifest.url
        : `MIND-ATLAS Bootstrap Package ${APP_VERSION} (${PACKAGE_ID}) — NOT an APK. Build the real app: ${BUILD_COMMAND}`;
    try {
      qrMarkup = await qrSvg(qrTarget, { width: 200 });
    } catch (err) {
      atlas.toast(`QR generation failed: ${err && err.message ? err.message : err}`, 'error');
    }
  });

  async function download() {
    try {
      if (state.kind === 'manifest') {
        verifying = true;
        const result = await downloadAndVerify(state.manifest);
        verifying = false;
        verifyResult = result;
        if (result.verified) {
          downloadBytes(result.bytes, state.manifest.filename, 'application/vnd.android.package-archive');
          atlas.toast(`APK verified — SHA-256 matches the manifest (${result.bytes.length} bytes). Download started.`, 'success', 6500);
        } else {
          atlas.toast(`Verification FAILED — not offering the download: ${result.error}`, 'error', 9000);
        }
      } else {
        downloadBytes(state.bytes, state.filename, 'application/zip');
        atlas.toast(`Bootstrap Package downloaded: ${state.filename} (${state.bytes.length} bytes, sha256 ${state.sha256.slice(0, 16)}…). This is a ZIP, not an APK.`, 'success', 7000);
      }
    } catch (err) {
      verifying = false;
      atlas.toast(String(err && err.message ? err.message : err), 'error');
    }
  }

  async function copyBuildCommand() {
    try {
      await navigator.clipboard.writeText(BUILD_COMMAND);
      copied = 'cmd';
      setTimeout(() => (copied = ''), 1800);
    } catch {
      atlas.toast('Clipboard unavailable — select the command text manually.', 'warning');
    }
  }

  async function copySha() {
    const sha = state.kind === 'manifest' ? (verifyResult?.computedSha256 || state.manifest.checksumSha256) : state.sha256;
    try {
      await navigator.clipboard.writeText(sha);
      copied = 'sha';
      setTimeout(() => (copied = ''), 1800);
    } catch {
      atlas.toast('Clipboard unavailable.', 'warning');
    }
  }
</script>

<div class="hub" role="dialog" aria-label="APK download hub">
  <header>
    <h2>APK Download Hub</h2>
    <button type="button" class="icon-btn" aria-label="Close APK hub" title="Close (Escape)" onclick={() => atlas.closeDrawers()}>✕</button>
  </header>

  {#if state.kind === 'loading'}
    <p class="muted">Checking for a CI artifact manifest at /artifacts/manifest.json…</p>
  {:else if state.kind === 'manifest'}
    {@const m = state.manifest}
    <div class="artifact verified-artifact">
      <div class="release-head">
        <span class="release-tag" role="status">RELEASE APK</span>
        <span class="release-tag ghost">{m.gitTag}</span>
        <span class="release-tag ghost">{(m.buildType || 'release').toUpperCase()}</span>
        <span class="release-tag {m.signed ? 'signed' : 'unsigned'}">
          {m.signed ? 'SIGNED' : 'UNSIGNED'}
        </span>
      </div>
      <h3>CI release artifact configured</h3>
      <table>
        <tbody>
          <tr><td>File</td><td><code>{m.filename}</code></td></tr>
          <tr><td>Version</td><td>{m.version}</td></tr>
          <tr><td>Release tag</td><td><code>{m.gitTag}</code> · build type: {m.buildType || 'release'}</td></tr>
          <tr><td>Byte length</td><td>{m.byteLength.toLocaleString()} bytes</td></tr>
          <tr><td>SHA-256 (manifest)</td><td><code class="sha">{m.checksumSha256}</code></td></tr>
          <tr>
            <td>Signing</td>
            <td class:ok={m.signed} class:warn={!m.signed}>
              {m.signed ? `SIGNED${m.signedBy ? ` by ${m.signedBy}` : ''}` : 'UNSIGNED — sign with apksigner before installing'}
            </td>
          </tr>
          {#if m.ciRunUrl}
            <tr><td>CI run</td><td><a href={m.ciRunUrl} target="_blank" rel="noopener noreferrer">{m.ciRunUrl}</a></td></tr>
          {/if}
        </tbody>
      </table>

      <div class="qr" aria-label="QR code for the artifact URL">
        {@html qrMarkup}
        <p class="muted">QR encodes the real artifact URL above.</p>
      </div>

      <div class="btn-row">
        <button type="button" class="primary" onclick={download} disabled={verifying}>
          {verifying ? 'Downloading & verifying SHA-256…' : `Download & verify ${m.filename}`}
        </button>
        <button type="button" onclick={copySha}>{copied === 'sha' ? '✔ Copied' : 'Copy manifest SHA-256'}</button>
      </div>

      {#if verifyResult}
        <p class="verify" class:ok={verifyResult.verified} class:fail={!verifyResult.verified} role="status">
          {#if verifyResult.verified}
            ✔ Verified: downloaded bytes hash to {verifyResult.computedSha256} — matches the manifest ({verifyResult.bytes.length} bytes).
          {:else}
            ✖ {verifyResult.error} The file was NOT presented as verified.
          {/if}
        </p>
      {/if}
    </div>
  {:else}
    <div class="artifact bootstrap">
      <div class="release-head">
        <span class="release-tag" role="status">RELEASE APK</span>
        <span class="release-tag ghost">{currentReleaseTag()}</span>
        <span class="release-tag ghost">BUILT BY CI</span>
        <span class="release-tag unsigned">AWAITING ARTIFACT</span>
      </div>
      <h3>Bootstrap Package — install the CI release build for the native app</h3>
      <p class="muted">
        The RELEASE APK for tag <code>{currentReleaseTag()}</code> is produced by
        <code>.github/workflows/build-and-bundle-apk.yml</code>. No artifact manifest is configured
        at <code>/artifacts/manifest.json</code> yet, so there is <strong>no APK to offer</strong> —
        and this app will not fabricate one. The button below produces a real <strong>.zip</strong>
        with build instructions, package/version metadata, and the CI workflow steps.
        <strong>It is NOT an installable Android application.</strong>
      </p>
      <table>
        <tbody>
          <tr><td>File</td><td><code>{state.filename}</code></td></tr>
          <tr><td>Release tag</td><td><code>{currentReleaseTag()}</code> · package {PACKAGE_ID}</td></tr>
          <tr><td>Type</td><td>application/zip (NOT an APK)</td></tr>
          <tr><td>Byte length</td><td>{state.byteLength.toLocaleString()} bytes</td></tr>
          <tr><td>SHA-256 (computed)</td><td><code class="sha">{state.sha256}</code></td></tr>
          <tr><td>Package</td><td><code>{PACKAGE_ID}</code> · {APP_VERSION}</td></tr>
        </tbody>
      </table>

      <div class="qr" aria-label="QR code with build instructions">
        {@html qrMarkup}
        <p class="muted">QR encodes clearly labelled build instructions (no fake download target).</p>
      </div>

      <div class="btn-row">
        <button type="button" class="primary" onclick={download}>Download Bootstrap Package (.zip)</button>
        <button type="button" onclick={copyBuildCommand}>{copied === 'cmd' ? '✔ Copied' : 'Copy build command'}</button>
        <button type="button" onclick={() => (showInstructions = !showInstructions)} aria-expanded={showInstructions}>
          Open CI instructions
        </button>
      </div>

      <pre class="cmd">{BUILD_COMMAND}</pre>

      {#if showInstructions}
        <div class="instructions" role="region" aria-label="CI instructions">
          <h4>CI workflow — .github/workflows/build-and-bundle-apk.yml</h4>
          <ol>
            <li>Checkout repository</li>
            <li>Zero-TypeScript guard runs first: <code>node scripts/verify-no-ts.js</code></li>
            <li>Setup Node 20, Python 3.12, Java 17</li>
            <li><code>npm run test:parity</code> — Python ↔ JS golden-vector comparison</li>
            <li><code>npm ci</code> then <code>npm run build</code> (Vercel web build)</li>
            <li><code>npx cap sync android</code></li>
            <li><code>./gradlew assembleRelease</code></li>
            <li>Upload the actual APK; publish filename, byte length, SHA-256, signing status</li>
          </ol>
          <p class="muted">
            Run it on GitHub:
            <a href={CI_URL} target="_blank" rel="noopener noreferrer">{CI_URL}</a>
          </p>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .hub {
    background: var(--glass-fallback);
    border: 1px solid var(--refract);
    border-radius: 16px;
    padding: 14px 16px;
    width: min(560px, calc(100vw - 24px));
    max-height: min(84vh, 760px);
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
  h3 {
    margin: 0;
    font-size: 14px;
  }
  h4 {
    margin: 0 0 6px;
    font-size: 12.5px;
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
  .artifact {
    border: 1px solid var(--refract);
    border-radius: 12px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    background: color-mix(in srgb, var(--panel) 55%, transparent);
  }
  .release-head {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    align-items: center;
    padding-bottom: 8px;
    border-bottom: 1px dashed var(--refract);
  }
  .release-tag {
    font-size: 10px;
    font-weight: 900;
    letter-spacing: 0.1em;
    border: 1.5px solid currentColor;
    border-radius: 999px;
    padding: 3px 11px;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .release-tag.ghost {
    color: var(--text-muted);
    background: transparent;
    font-weight: 700;
    border-width: 1px;
  }
  .release-tag.signed {
    color: var(--ok);
    background: color-mix(in srgb, var(--ok) 12%, transparent);
  }
  .release-tag.unsigned {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 12%, transparent);
  }
  .artifact.bootstrap {
    border-color: color-mix(in srgb, var(--warn) 60%, var(--refract));
  }
  .verified-artifact {
    border-color: color-mix(in srgb, var(--ok) 50%, var(--refract));
  }
  table {
    border-collapse: collapse;
    font-size: 12.5px;
    width: 100%;
  }
  td {
    border: 1px solid var(--refract);
    padding: 6px 9px;
    vertical-align: top;
  }
  td:first-child {
    color: var(--text-muted);
    white-space: nowrap;
    width: 140px;
  }
  code {
    font-size: 11.5px;
    word-break: break-all;
  }
  .sha {
    font-size: 10.5px;
  }
  .ok {
    color: var(--ok);
    font-weight: 700;
  }
  .warn {
    color: var(--warn);
    font-weight: 700;
  }
  .fail {
    color: var(--danger);
    font-weight: 700;
  }
  .qr {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: 8px;
    border: 1px dashed var(--refract);
    border-radius: 10px;
    background: #ffffff0d;
  }
  .qr :global(svg) {
    background: transparent;
    border-radius: 8px;
  }
  .btn-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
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
  button:hover:not(:disabled) {
    border-color: var(--accent);
  }
  button:disabled {
    opacity: 0.6;
    cursor: progress;
  }
  .primary {
    background: color-mix(in srgb, var(--accent) 32%, var(--btn-bg));
    border-color: var(--accent);
    font-weight: 650;
  }
  .muted {
    margin: 0;
    font-size: 12px;
    color: var(--text-muted);
    line-height: 1.55;
  }
  .verify {
    margin: 0;
    font-size: 12.5px;
    border-radius: 8px;
    padding: 8px 10px;
    border: 1px solid currentColor;
  }
  .verify.ok {
    background: color-mix(in srgb, var(--ok) 10%, transparent);
  }
  .verify.fail {
    background: color-mix(in srgb, var(--danger) 10%, transparent);
  }
  .cmd {
    margin: 0;
    font-size: 11.5px;
    background: color-mix(in srgb, var(--panel) 85%, transparent);
    border: 1px solid var(--refract);
    border-radius: 8px;
    padding: 9px 11px;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-all;
  }
  .instructions {
    border-top: 1px dashed var(--refract);
    padding-top: 10px;
    font-size: 12.5px;
    color: var(--text-muted);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .instructions ol {
    margin: 0;
    padding-left: 20px;
    line-height: 1.6;
  }
  a {
    color: var(--accent);
    word-break: break-all;
  }
</style>
