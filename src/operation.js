"use strict";
const MIB = 1048576;
const BACKUP_LIMIT = 128 * MIB;
const BACKUP_JSON_LIMIT = 180 * MIB;
const LIBRARY_BACKUP_LIMIT = 256 * MIB;
const LIBRARY_JSON_LIMIT = 360 * MIB;
function backupLimits(projects) { return projects.some(p=>p.kind==='library') ? [LIBRARY_BACKUP_LIMIT,LIBRARY_JSON_LIMIT] : [BACKUP_LIMIT,BACKUP_JSON_LIMIT]; }
const ZIP_LIMIT = 256 * MIB;
const LARGE_WARNING = 32 * MIB;
function attachmentBytes(projects) { return projects.reduce((sum,p) => sum + p.docs.reduce((n,d) => n + (d.file?.size || 0),0),0); }
function ensureExportSize(bytes, limit, kind) {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > limit) throw Error(kind + ' exceeds this version’s ' + fmt(limit) + ' memory-safety limit. Choose a smaller package or use separate-file export.');
}
function exportSizeWarning(bytes) {
    return bytes >= LARGE_WARNING ? `<p class="notice">Large export (${fmt(bytes)} of source data). Processing may temporarily slow the app. JSON backups add about 33% in base64 overhead.</p>` : '';
}
async function operationProgress(label, done, total) {
    for (const bar of [$('#operationProgress'),$('#modalProgress')]) if (bar) {
        bar.hidden = false;
        bar.textContent = `${label} — ${done}/${total}`;
    }
    await new Promise(resolve => setTimeout(resolve, 0));
}
function finishProgress() { for (const bar of [$('#operationProgress'),$('#modalProgress')]) if (bar) bar.hidden = true; }

// Estimate the serialized complete backup without allocating base64 payloads.
// SHA-256 and CRC32 fields are padded to their maximum serialized lengths.
function backupFootprint(workspace, projects = workspace.projects) {
    const snapshot = JSON.parse(JSON.stringify({...workspace, projects, active: projects.some(p => p.id === workspace.active) ? workspace.active : projects[0]?.id || null}));
    let encoded = 0;
    const missing = [];
    for (const p of snapshot.projects) for (const d of p.docs) {
        for (const filename of d.missingAttachments || []) missing.push({package:p.name,document:d.name,filename,packageId:p.id,documentId:d.id});
        if (!d.file) continue;
        encoded += 4 * Math.ceil(d.file.size / 3);
        d.file.data = '';
        d.file.crc32 = 4294967295;
        d.file.sha256 = '0'.repeat(64);
    }
    return new TextEncoder().encode(JSON.stringify({version:2,scope:"package",workspace:snapshot,incomplete:missing.length>0,missing})).length + encoded;
}
function backupFits(workspace, projects) {
    const [bytes,json]=backupLimits(projects);
    return attachmentBytes(projects) <= bytes && backupFootprint(workspace, projects) <= json;
}
function requireBackupCapacity(workspace, projects) {
    if (!backupFits(workspace, projects)) { const [bytes,json]=backupLimits(projects); throw Error(`Backup limit exceeded (${bytes/MIB} MiB attachments / ${json/MIB} MiB JSON). Use a smaller backup scope. For existing oversized packages, save each attachment using Save file, keep independent copies, then reduce or split the package.`); }
}
function checkAttachmentCapacity(next, entries) {
    const ids = new Set(entries.map(([id]) => id));
    for (const p of next.projects) if (p.docs.some(d => ids.has(d.file?.id))) requireBackupCapacity(next, [p]);
}
function backupScopeNotice(workspace, projects) {
    const warning = exportSizeWarning(attachmentBytes(projects));
    if (backupFits(workspace, projects)) return warning;
    return warning + '<p class="notice">This scope exceeds the backup limit. Select one package at a time. For an oversized package, save each attachment via Save file and keep independent copies before reducing or splitting the package.</p>';
}
