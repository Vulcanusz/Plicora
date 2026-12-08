# v1 release checks

## Source preview

The source can be reviewed independently of the Windows binaries. The v1 Windows binaries have not yet been approved for public distribution.

## Windows binary release

Run **Windows candidate** from GitHub Actions in a private repository. It does not publish a Release or require write permissions.

The workflow runs all four JavaScript test suites, checks locked Cargo metadata, runs RustSec and native tests, builds the NSIS installer and executable, and collects licenses, editable font source and SHA-256 checksums. It creates candidate artifacts only.

Before public redistribution, review the audit results, Windows dependency license inventory and actual notices, the Liberation source archive (including the upstream build materials), and Microsoft's WebView2 redistribution terms. Confirm the installer and portable executable launch on a clean Windows profile; measure their actual sizes and verify offline installer behavior. Keep all accompanying source and license materials available alongside downloads. The preview is unsigned. Do not publish a failed or incompletely reviewed candidate.

The maintainer reported the Fix 3 Windows functional checks as passing. The local review executed 35 JavaScript checks using storage/native fixtures; the Rust tests and new CI build have not yet run in that environment. Full-capacity WebView2 restore and memory use are not established by these tests.

The executable name is `plicora.exe` (distributed as `Plicora.exe` in the portable ZIP). The existing Tauri application identifier is deliberately unchanged to retain the same local profile. README screenshots show the current Chromium renderer with fictional data; replace them with native Windows screenshots before the binary release.
