# Third-party notices

Plicora's own code is MIT-licensed. Bundled components retain their own licenses and copyright notices.

- [PDF.js 6.5.438](https://github.com/mozilla/pdf.js/tree/v6.5.438): Apache-2.0. Notices for fonts, CMaps, ICC and decoders are retained in `vendor/pdfjs`.
- [Tauri 2.13.0](https://github.com/tauri-apps/tauri), Tauri Build 2.8.0, Dialog 2.9.0 and other Rust dependencies are resolved in `src-tauri/Cargo.lock`. Cargo metadata and available crate notices are collected by CI for review; the lockfile alone does not establish license compliance.
- Microsoft WebView2 is subject to Microsoft's separate redistribution terms. The NSIS configuration requests the offline installer. Electron is not included in this edition.

## Liberation fonts

PDF.js ships unmodified Liberation Sans 1.07.4 fonts, licensed under GPL v2 with the Liberation font exception. Preserve `vendor/pdfjs/standard_fonts/LICENSE_LIBERATION`. The upstream [source project](https://github.com/liberationfonts/liberation-1.7-fonts) identifies the [editable source release](https://releases.pagure.org/liberation-fonts/liberation-fonts-1.07.4.tar.gz). CI attempts to obtain this archive and includes it with candidate binaries. Review provenance and correspondence before public redistribution; an archive hash alone is not proof of compliance.

## Logo

The maintainer confirmed permission to use and distribute the existing logo. See [logo provenance](docs/logo.md).
