# Privacy

Documents and package metadata are stored locally using IndexedDB and localStorage. Imported files are copied into the application profile. The desktop profile is separate from browser and development profiles. No account, analytics or telemetry implementation is present in the reviewed application source. Desktop network access is restricted to the application origin; the maintainer reported successful offline use in the Windows Tauri development build. The v1 release binaries have not yet been approved.

PDF preview uses bundled PDF.js to render local attachment bytes. It does not upload documents. Application storage and JSON backups are not encrypted. Other users or software with access to the profile may be able to read the data. Deletion is not secure erasure; keep independent backups. SHA-256 checks file integrity, not legal authenticity.

Installing development dependencies requires internet. Do not include real documents or backups in bug reports.
