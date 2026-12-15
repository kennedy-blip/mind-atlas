/**
 * MIND-ATLAS ApkArtifactService — verified APK downloads and bootstrap packages.
 *
 * Verified artifact path (when artifacts/manifest.json exists):
 *   - loads the real URL, version, filename, byte length, checksum, signing status
 *   - downloads the APK bytes and computes SHA-256 with WebCrypto
 *   - only presents the artifact as verified when the digest matches
 *   - generates an inline SVG QR code (qrcode) for the real artifact URL
 *
 * Bootstrap path (no artifact configured):
 *   - produces a REAL .zip containing build instructions, package/version
 *     metadata, and the CI workflow reference — never labelled as an APK
 *   - computes and displays the ZIP's actual SHA-256
 *   - QR encodes clearly labelled build instructions
 *
 * No hard-coded checksum, fabricated APK URL, or fake QR target.
 */
import QRCode from 'qrcode';
import { zipSync, strToU8 } from 'fflate';
import { sha256Hex } from './GraphExport.js';

export const ARTIFACT_MANIFEST_URL = '/artifacts/manifest.json';
export const PACKAGE_ID = 'com.mindatlas.app';
export const APP_VERSION = '1.0.0-build.71';

/**
 * Fetch the CI artifact manifest. Returns null when not configured
 * (404 or offline) — the caller then shows the Bootstrap Package.
 */
export async function loadArtifactManifest(fetchImpl = fetch) {
  try {
    const res = await fetchImpl(ARTIFACT_MANIFEST_URL, { cache: 'no-store' });
    if (!res.ok) return null;
    const manifest = await res.json();
    if (!manifest || typeof manifest.url !== 'string' || typeof manifest.checksumSha256 !== 'string') {
      return null;
    }
    return {
      url: manifest.url,
      version: String(manifest.version || APP_VERSION),
      buildType: String(manifest.buildType || 'release'),
      gitTag: manifest.gitTag ? String(manifest.gitTag) : `v${manifest.version || APP_VERSION}`,
      filename: String(manifest.filename || 'app-release.apk'),
      byteLength: Number(manifest.byteLength) || 0,
      checksumSha256: String(manifest.checksumSha256).toLowerCase().replace(/^sha-256:/i, ''),
      signed: Boolean(manifest.signed),
      signedBy: manifest.signedBy ? String(manifest.signedBy) : null,
      ciRunUrl: manifest.ciRunUrl ? String(manifest.ciRunUrl) : null,
      publishedAt: manifest.publishedAt ? String(manifest.publishedAt) : null
    };
  } catch {
    return null;
  }
}

/**
 * Download the artifact bytes and verify SHA-256 against the manifest.
 * @returns {{verified: boolean, bytes: Uint8Array, computedSha256: string, manifest: object, error?: string}}
 */
export async function downloadAndVerify(manifest, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(manifest.url, { cache: 'no-store' });
    if (!res.ok) {
      return { verified: false, bytes: null, computedSha256: '', manifest, error: `Download failed: HTTP ${res.status}` };
    }
    const buffer = await res.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const computedSha256 = await sha256Hex(bytes);
    const sizeOk = manifest.byteLength > 0 ? bytes.length === manifest.byteLength : true;
    const digestOk = computedSha256 === manifest.checksumSha256;
    return {
      verified: sizeOk && digestOk,
      sizeOk,
      digestOk,
      bytes,
      computedSha256,
      manifest,
      error: !digestOk
        ? `SHA-256 mismatch: computed ${computedSha256}, manifest expects ${manifest.checksumSha256}.`
        : !sizeOk
          ? `Byte length mismatch: got ${bytes.length}, manifest expects ${manifest.byteLength}.`
          : undefined
    };
  } catch (err) {
    return { verified: false, bytes: null, computedSha256: '', manifest, error: String(err && err.message ? err.message : err) };
  }
}

/** Inline SVG QR code (string) for a real URL or labelled instruction text. */
export async function qrSvg(text, options = {}) {
  const svg = await QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: options.errorCorrectionLevel || 'M',
    margin: options.margin ?? 1,
    color: { dark: options.dark || '#e6ecf7', light: options.light || '#00000000' },
    width: options.width || 220
  });
  return svg;
}

/**
 * Build the Bootstrap Package ZIP — a real, valid archive with build
 * instructions, package/version metadata, and CI workflow instructions.
 * Explicitly NOT an installable Android application.
 */
export function createBootstrapPackage() {
  const readme = `MIND-ATLAS Bootstrap Package
===========================

This ZIP is a Bootstrap Package — it is NOT an installable Android APK.

The MIND-ATLAS Android app (${PACKAGE_ID}, version ${APP_VERSION}) is built
by continuous integration from the repository. To get an installable APK:

1. Clone the repository.
2. Run the web build:            npm ci && npm run build
3. Sync native assets:           npx cap sync android
4. Build the release APK:        cd android && chmod +x gradlew && ./gradlew assembleRelease
   The APK lands at: android/app/build/outputs/apk/release/app-release-unsigned.apk

Or open the CI workflow .github/workflows/build-and-bundle-apk.yml in the
repository and run it; the workflow uploads the APK as a build artifact and
publishes its filename, byte length, SHA-256, and signing status.

Signing: CI produces an UNSIGNED APK unless a signing step is configured with
repository secrets. Sign it yourself with apksigner before installing.

Verify any APK you download against the SHA-256 published by CI before use.
`;

  const metadata = {
    package: PACKAGE_ID,
    version: APP_VERSION,
    artifactType: 'bootstrap-package',
    installable: false,
    containsApk: false,
    format: 'application/zip',
    generatedAt: new Date().toISOString(),
    generator: 'MIND-ATLAS ApkArtifactService'
  };

  const ciInstructions = `CI build instructions (${PACKAGE_ID} ${APP_VERSION})
=====================================================

Workflow: .github/workflows/build-and-bundle-apk.yml

Steps performed by CI:
  1. Checkout repository
  2. Zero-TypeScript guard (node scripts/verify-no-ts.js) — first step after checkout
  3. Setup Node 20, Python 3.12, Java 17
  4. Parity tests: npm run test:parity
  5. npm ci
  6. Vercel web build: npm run build
  7. npx cap sync android
  8. Gradle release build: ./gradlew assembleRelease
  9. Upload the actual APK artifact
 10. Publish actual filename, byte length, SHA-256, signing status

Local equivalent:
  npm ci && npm run build && npx cap sync android
  cd android && chmod +x gradlew && ./gradlew assembleRelease
`;

  const files = {
    'README.txt': strToU8(readme),
    'metadata.json': strToU8(JSON.stringify(metadata, null, 2)),
    'CI-INSTRUCTIONS.txt': strToU8(ciInstructions),
    '.github/workflows/build-and-bundle-apk.yml.txt': strToU8(
      'See the repository file .github/workflows/build-and-bundle-apk.yml — this bootstrap package mirrors its instructions as text so the archive stays self-contained offline.\n'
    )
  };
  // Deterministic mtime pinned inside the ZIP epoch range (1980–2099).
  const bytes = zipSync(files, { level: 6, mtime: new Date('1980-01-01T00:00:00Z') });
  return { bytes, metadata };
}

/** Resolve what the hub should show: verified artifact or bootstrap package. */
export async function resolveArtifactState(fetchImpl = fetch) {
  const manifest = await loadArtifactManifest(fetchImpl);
  if (!manifest) {
    const { bytes, metadata } = createBootstrapPackage();
    const sha = await sha256Hex(bytes);
    return {
      kind: 'bootstrap',
      manifest: null,
      bytes,
      byteLength: bytes.length,
      sha256: sha,
      metadata,
      filename: `mind-atlas-bootstrap-${APP_VERSION}.zip`,
      note: 'Bootstrap Package — install the CI build for the native app. This archive is NOT an installable Android application.'
    };
  }
  return { kind: 'manifest', manifest, bytes: null, sha256: '', byteLength: 0, releaseTag: manifest.gitTag };
}

/** The release tag this build ships under (v + package version). */
export function currentReleaseTag() {
  return `v${APP_VERSION}`;
}

export default { loadArtifactManifest, downloadAndVerify, qrSvg, createBootstrapPackage, resolveArtifactState, currentReleaseTag, ARTIFACT_MANIFEST_URL, PACKAGE_ID, APP_VERSION };
