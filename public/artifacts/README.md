# public/artifacts

This directory holds the **real** CI artifact manifest consumed by the APK
Download Hub (`src/lib/services/ApkArtifactService.js`).

## manifest.json

CI (`.github/workflows/build-and-bundle-apk.yml`) publishes a manifest with
values measured from the bytes Gradle produced — never hard-coded:

```json
{
  "url": "https://github.com/<owner>/<repo>/actions/runs/<id>/artifacts",
  "version": "1.0.0-build.71",
  "buildType": "release",
  "gitTag": "v1.0.0-build.71",
  "filename": "app-release-unsigned.apk",
  "byteLength": 1234567,
  "checksumSha256": "<64 hex chars, sha256 of the actual APK bytes>",
  "signed": false,
  "signedBy": null,
  "ciRunUrl": "https://github.com/<owner>/<repo>/actions/runs/<id>",
  "publishedAt": "2026-01-01T00:00:00Z"
}
```

The APK Download Hub renders a **RELEASE APK** tag chip from `buildType` +
`gitTag` (falling back to `v<version>`), alongside the signed/unsigned state.

Rules:

- When this file is **absent** (e.g. local builds), the hub shows the
  **Bootstrap Package** — a real `.zip` with build instructions — and never
  fabricates an APK URL, checksum, or QR target.
- When present, the hub downloads the APK bytes, recomputes SHA-256 with
  WebCrypto, and only presents the download as **verified** when the digest
  matches the manifest.
- QR codes encode the real artifact URL (verified path) or clearly labelled
  build instructions (bootstrap path).
