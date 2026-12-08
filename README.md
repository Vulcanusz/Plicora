# Plicora

An offline checklist and file organizer for application documents on Windows. Free and open source.

I started Plicora because keeping track of documents for university and visa applications was becoming frustrating. I wanted a simple checklist that could also keep my files together, without accounts or cloud storage.

- Track missing documents, deadlines and expiry dates.
- Reuse saved files and preview PDFs.
- Export application packages and back up your documents locally.

## Screenshots

Current v1 renderer in Chromium with fictional example data. These show the interface, not the native Windows/WebView2 build or persistent storage.

![Application package](docs/screenshots/packages.png)

![Review queue](docs/screenshots/review-queue.png)

## v1 — Source preview

Windows binaries have not been published from this source package. The Tauri edition uses a separate local profile from Electron; use a copy of a JSON backup to transfer documents. The portable build requires WebView2. The planned installer includes its offline installer. Builds are unsigned.

## Build from source

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), Python 3 and Node.js. From the project directory in PowerShell:

```powershell
cargo install tauri-cli --version "^2" --locked
cargo tauri build --no-bundle -- --locked
```

The executable is in `src-tauri/target/release/`. Internet is needed to install build dependencies, not for normal use with WebView2 installed.

## Tests

```powershell
foreach ($test in Get-ChildItem tests/*.test.cjs) {
    node $test.FullName
    if ($LASTEXITCODE -ne 0) { throw "Test failed: $($test.Name)" }
}
python stage.py
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

The four JavaScript suites should report 35 passing checks. Native Rust tests must also pass. See [release checks](docs/release.md) for the Windows candidate workflow.

## Planned

Country-specific checklists with official sources and review dates. For now, the country selector is a reference label; starter lists are examples, not official requirements.

## Privacy and license

Files and backups stay local and are not encrypted. Keep independent backups. See [privacy](PRIVACY.md) and [third-party notices](THIRD_PARTY_NOTICES.md).

[MIT](LICENSE). Developed with AI assistance and human review.
