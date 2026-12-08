'use strict';

// Output names, validation report and ZIP serialization.

// Windows-compatible components; preserve Unicode and avoid splitting surrogate pairs.
function safeName(s) {
    let name = String(s).normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f\x7f]/gu, '_').trim().replace(/[. ]+$/u,'');
    name = Array.from(name, c => /[\uD800-\uDFFF]/u.test(c) ? '_' : c).slice(0, 100).join('');
    while (name.length > 110) name = Array.from(name).slice(0,-1).join('');
    name = name.replace(/[. ]+$/u,'') || 'document';
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)(?:\s*\.|$)/iu.test(name)) name = '_' + name;
    return name;
}
function safeFilename(s) {
    const ext = String(s).match(/\.[A-Za-z0-9]{1,12}$/)?.[0] || "";
    return safeName(ext ? String(s).slice(0,-ext.length) : s) + ext;
}
function outputNames(p) {
    const used = new Set();
    return includedDocs(p).map((d,i) => {
        const ext = d.file.name.match(/\.[A-Za-z0-9]{1,12}$/)?.[0] || '';
        // Bound the prefix independently so the index remains visible.
        const prefix = p.profile.prefix ? Array.from(safeName(p.profile.prefix)).slice(0,24).join('') + '_' : '';
        const base = safeName(prefix + String(i+1).padStart(2,'0') + '_' + d.name);
        let name = base + ext, n = 1;
        while (used.has(name.normalize('NFC').toLowerCase())) name = base + '_' + n++ + ext;
        used.add(name.normalize('NFC').toLowerCase());
        return {d,name};
    });
}

// Work on a snapshot: never promote a stored review to a successful integrity check.
async function report(p) {
    const snapshot = JSON.parse(JSON.stringify(p));
    const integrity = new Map();
    for (const d of snapshot.docs) {
        if (!d.file) continue;
        let result = 'Unverified attachment';
        try {
            const blob = await getFile(d.file.id);
            if (!blob) result = 'Attachment missing from storage';
            else if (!attachmentMatches(blob, d.file)) result = 'Attachment metadata mismatch';
            else if (d.file.sha256) result = await verifyAttachment(blob, d.file) ? 'SHA-256 verified' : 'Attachment SHA-256 mismatch';
        } catch { result = 'Attachment could not be verified'; }
        integrity.set(d.id, result);
        d.fileMissing = result !== 'SHA-256 verified';
        if (d.fileMissing) d.reviewedFileId = null;
    }
    const statuses = dependencyStatuses(snapshot), included = new Set(includedDocs(snapshot));
    const failed = [...integrity.values()].filter(x => x !== 'SHA-256 verified').length;
    const rows = [{ok: integrity.size > 0 && failed === 0, title: 'Attachment content integrity', detail: `${integrity.size - failed}/${integrity.size} attached files SHA-256 verified`}, ...checks(snapshot,statuses)];
    return `PLICORA\n${snapshot.name}\n${new Date().toLocaleString('en-US')}\n\nValidation result: ${rows.every(x=>x.ok) ? 'PASS' : 'ACTION REQUIRED'}\n\n${rows.map(x => (x.ok ? '[PASS] ' : '[ACTION REQUIRED] ') + x.title + ' — ' + x.detail).join('\n')}\n\nDOCUMENTS\n${snapshot.docs.map(d => d.name + ' — ' + (d.fileMissing && integrity.has(d.id) ? integrity.get(d.id) : docStatus(snapshot,d,statuses)[0]) + ' — ' + (included.has(d) ? 'INCLUDED' : 'EXCLUDED') + (d.note ? ' — ' + d.note : '')).join('\n')}\n\nTechnical validation only; acceptance is not guaranteed.`;
}


function download(blob, name, onResult = null) {
    if (typeof globalThis.plicoraDownloads?.save === 'function') {
        return globalThis.plicoraDownloads.save(blob, name, onResult);
    }
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url; a.download = name;
    // Register before starting the native download; match only this object URL.
    if (onResult) globalThis.plicoraDownloads?.watch(url, onResult);
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
}

const enc = new TextEncoder();

const crcTable = Array.from({ length: 256 }, (_, i) => { let c = i; for (let j = 0; j < 8; j++)
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });

function crc32(a) { let c = 0xffffffff; for (const b of a)
    c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

async function crc32Blob(blob) {
    let crc = 0xffffffff;
    const reader = blob.stream().getReader();
    try {
        while (true) {
            const {done,value} = await reader.read();
            if (done) break;
            for (const b of value) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
        }
    } finally { reader.releaseLock(); }
    return (crc ^ 0xffffffff) >>> 0;
}

function validateZipEntryCount(count) {
    if (!Number.isSafeInteger(count) || count < 0 || count > 65535) throw Error("ZIP supports at most 65,535 files. Split this package.");
}

async function zip(entries) { validateZipEntryCount(entries.length); const pieces = [], central = []; let off = 0, cs = 0; let processed = 0; for (const e of entries) {
    await operationProgress('Building ZIP', ++processed, entries.length);
    const n = enc.encode(e.name), size = e.blob.size, crc = await crc32Blob(e.blob);
    const h = new Uint8Array(30 + n.length), v = new DataView(h.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 0x800, true);
    v.setUint32(14, crc, true);
    v.setUint32(18, size, true);
    v.setUint32(22, size, true);
    v.setUint16(26, n.length, true);
    h.set(n, 30);
    pieces.push(h, e.blob);
    const k = new Uint8Array(46 + n.length), w = new DataView(k.buffer);
    w.setUint32(0, 0x02014b50, true);
    w.setUint16(4, 20, true);
    w.setUint16(6, 20, true);
    w.setUint16(8, 0x800, true);
    w.setUint32(16, crc, true);
    w.setUint32(20, size, true);
    w.setUint32(24, size, true);
    w.setUint16(28, n.length, true);
    w.setUint32(42, off, true);
    k.set(n, 46);
    central.push(k);
    cs += k.length;
    off += h.length + size;
} const end = new Uint8Array(22), v = new DataView(end.buffer); v.setUint32(0, 0x06054b50, true); v.setUint16(8, entries.length, true); v.setUint16(10, entries.length, true); v.setUint32(12, cs, true); v.setUint32(16, off, true); return new Blob([...pieces, ...central, end], { type: 'application/zip' }); }

async function exportPackage(p) { try {
    const bytes = includedDocs(p).reduce((sum,d)=>sum+d.file.size,0);
    if (p.profile.format === 'zip') ensureExportSize(bytes, ZIP_LIMIT, 'ZIP export'); if (!checks(p).every(x => x.ok))
    throw Error('Submission checks no longer pass.'); const entries = []; const outputs = outputNames(p); for (const x of outputs) {
    await operationProgress('Reading attachments', entries.length+1, outputs.length);
    const blob = await getFile(x.d.file.id);
    if (!await verifyAttachment(blob, x.d.file)) {
        throw Error('File missing or inconsistent: ' + x.d.name);
    }
    entries.push({ name: x.name, blob });
} if (p.profile.format === 'zip') {
    const z = await zip(entries);
    if (z.size > p.profile.max * 1048576) {
        throw Error('ZIP exceeds the size limit.');
    }
    download(z, safeName(p.name) + '.zip');
}
else
    for (const e of entries)
        download(e.blob, e.name); log(p, 'Package export started.'); update(); toast('Export started.'); } finally { finishProgress(); } }
