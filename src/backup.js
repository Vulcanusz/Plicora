'use strict';

// Backups are unencrypted. v2 records byte checksums and missing attachments.
function encodeBytes(arr) {
    const parts = [];
    // Multiple of three: concatenating encoded chunks preserves canonical base64.
    for (let i = 0; i < arr.length; i += 8190) parts.push(btoa(String.fromCharCode(...arr.subarray(i,i+8190))));
    return parts.join('');
}

async function prepareBackup(packageId = null) {
    const projects = packageId ? state.projects.filter(p => p.id === packageId) : state.projects;
    if (packageId && !projects.length) throw Error('The selected package no longer exists.');
    requireBackupCapacity(state, projects);
    const workspace = JSON.parse(JSON.stringify({ ...state, projects, active: packageId || state.active }));
    const missing = [];
    let processed = 0;
    const total = workspace.projects.reduce((n,p)=>n+p.docs.length,0);
    for (const p of workspace.projects) {
        for (const d of p.docs) {
            await operationProgress('Preparing backup', ++processed, total);
            // Retain unresolved names across arbitrarily many backup cycles.
            const lost = new Set(d.missingAttachments || []);
            const blob = d.file ? await getFile(d.file.id) : null;
            if (d.file && !await verifyAttachment(blob, d.file, true)) {
                lost.add(d.file.name);
                d.file = null;
                d.fileMissing = false;
                d.reviewedFileId = null;
                d.includeExport = false;
            }
            if (lost.size) {
                d.missingAttachments = [...lost];
                for (const filename of lost) missing.push({ package: p.name, document: d.name, filename, packageId: p.id, documentId: d.id });
            }
            if (!d.file) continue;
            const arr = new Uint8Array(await blob.arrayBuffer());
            d.file.data = encodeBytes(arr);
            d.file.crc32 = crc32(arr);
            d.file.sha256 = await attachmentDigest(blob);
        }
    }
    return { version: 2, scope: packageId ? "package" : "full", workspace, incomplete: missing.length > 0, missing };
}

function downloadBackup(value, full = false, snapshot = null) {
    const blob = new Blob([JSON.stringify(value)], { type: 'application/json' });
    ensureExportSize(blob.size, backupLimits(value.workspace.projects)[1], 'Serialized backup');
    const track = full && !value.incomplete && snapshot !== null;
    const confirmed = track && typeof globalThis.plicoraDownloads?.watch === 'function';
    const pendingSave = download(blob, value.incomplete ? 'plicora-INCOMPLETE-backup.json' : 'plicora-backup.json', confirmed ? result => recordBackupResult(result, snapshot) : null);
    toast(value.incomplete ? 'Incomplete backup download started.' : track && !confirmed ? 'Backup download started. This browser cannot confirm that the file was saved.' : 'Backup download started.');
    return pendingSave;
}

// A native save must finish successfully, and the snapshot must still match.
// Older versions recorded only download initiation; never treat it as confirmation.
function recordBackupResult(result, snapshot) {
    if (result !== 'completed') {
        toast('Backup was not confirmed saved. Your previous backup status is unchanged.');
        return false;
    }
    if (snapshot !== JSON.stringify(state.projects)) {
        toast('Backup saved, but the workspace changed since it was prepared. Back up again.');
        return false;
    }
    state.lastBackupConfirmedAt = new Date().toISOString();
    state.backupDirty = false;
    if (!save()) return false;
    showStorageStatus();
    toast('Full workspace backup saved.');
    return true;
}

function missingList(missing) {
    return '<ul>' + missing.map(x => `<li>${esc(x.package)} / ${esc(x.document)} — ${esc(x.filename)}</li>`).join('') + '</ul>';
}

async function backup(packageId = null) {
    const snapshot = packageId ? null : JSON.stringify(state.projects);
    let value;
    try { value = await prepareBackup(packageId); } finally { finishProgress(); }
    if (!value.incomplete) return downloadBackup(value, !packageId, snapshot);
    showModal('Incomplete backup', '<p>Some attachments could not be read. No backup has been downloaded. The following files will be absent:</p>' + missingList(value.missing) + '<label><input type="checkbox" name="acceptIncomplete"> I accept that this backup will not contain these files.</label>', f => {
        if (!f.has('acceptIncomplete')) throw Error('Confirm that you accept the missing attachments.');
        downloadBackup(value);
    }, 'Download incomplete backup');
}

function backupDialog() {
    showModal('Storage & backup','<div class="field"><button type="button" id="createBackup">Create backup</button></div><div class="field"><button type="button" id="doRestore">Restore backup</button></div><div class="field"><button type="button" id="storageMaintenance">Storage maintenance</button></div><p class="sub">Backups are not encrypted. '+(state.lastBackupConfirmedAt?'Last confirmed full backup: '+esc(new Date(state.lastBackupConfirmedAt).toLocaleString()):'No confirmed full backup. Browser previews cannot verify file saving.')+'</p>',()=>{},'Close');
    $('#createBackup').onclick=backupOptions; $('#storageMaintenance').onclick=settings;
    $('#doRestore').onclick=()=>{$('#modal').close();$('#backupPicker').click();};
}
function backupOptions() {
    showModal('Back up documents', '<div class="field"><label for="backupScope">Backup scope</label><select id="backupScope"><option value="">All documents</option>' + state.projects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('') + '</select></div><div id="backupSizeWarning">' + backupScopeNotice(state, state.projects) + '</div><p>The JSON backup contains readable metadata and base64-encoded file copies. Base64 is not encryption. Anyone with the backup can read its contents. Save it only to a trusted location.</p><label><input type="checkbox" id="backupAck"> I understand that this backup is unencrypted.</label><div class="row"><button type="button" id="doBackup">Download JSON backup</button></div>', () => {}, 'Close');
    const button = $('#doBackup');
    $('#backupScope').onchange = e => { $('#backupSizeWarning').innerHTML = backupScopeNotice(state, e.target.value ? state.projects.filter(p=>p.id===e.target.value) : state.projects); };
    button.disabled = true;
    $('#backupAck').onchange = e => button.disabled = !e.target.checked;
    button.onclick = async () => {
        button.disabled = true;
        const confirm = $('#confirmModal'), scope = $('#backupScope'); confirm.disabled = true; scope.disabled = true;
        try { await backup(scope.value || null); } catch (e) { toast(e.message); }
        finally { confirm.disabled = false; scope.disabled = false; button.disabled = !$('#backupAck')?.checked; }
    };
}

// Decode and validate the ENTIRE backup before any storage write. Reconstruct
// whitelisted fields rather than importing arbitrary object properties.
function prepareRestore(v) {
    const fail = msg => { throw Error('Invalid backup: ' + msg); };
    const str = (x, label, fallback) => {
        if (x == null && fallback !== undefined) return fallback;
        if (typeof x !== 'string') fail(label);
        return x;
    };
    const date = (x, label) => {
        const s = str(x, label, '');
        if (s && (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s)) fail(label);
        return s;
    };
    if (![1, 2].includes(v?.version) || !Array.isArray(v.workspace?.projects)) fail('unsupported format');
    if (v.scope != null && (!['full','package'].includes(v.scope) || (v.scope === 'package' && v.workspace.projects.length !== 1))) fail('backup scope');
    if (v.version === 2 && (typeof v.incomplete !== 'boolean' || !Array.isArray(v.missing) || v.incomplete !== (v.missing.length > 0))) fail('missing-file manifest');
    const missing = v.version === 2 ? v.missing.map(x => ({ package: str(x?.package, 'manifest package'), document: str(x?.document, 'manifest document'), filename: str(x?.filename, 'manifest filename'), packageId: str(x?.packageId, 'manifest package ID', ''), documentId: str(x?.documentId, 'manifest document ID', '') })) : [];
    const [restoreLimit,restoreJsonLimit]=backupLimits(v.workspace.projects.filter(Boolean));
    let decodedTotal = 0;
    const entries = [];
    const matchedManifest = new Set();
    const packageMapping = new Map();
    const projects = v.workspace.projects.map((p, pi) => {
        const label = 'package ' + (pi + 1);
        if (!p || !Array.isArray(p.docs) || !Array.isArray(p.deps) || !p.profile) fail(label + ' structure');
        if (typeof p.id !== "string" || !p.id || packageMapping.has(p.id)) fail(label + " invalid or duplicate ID");
        const restoredId = uid(); packageMapping.set(p.id, restoredId);
        const name = str(p.name, label + ' name').trim();
        if (!name) fail(label + ' empty name');
        if (!['zip','separate','single'].includes(p.profile.format) || typeof p.profile.max !== 'number' || !Number.isFinite(p.profile.max) || p.profile.max <= 0) fail(label + ' submission profile');
        const mapping = new Map();
        const docs = p.docs.map(d => {
            if (!d || typeof d.id !== 'string' || !d.id || mapping.has(d.id)) fail(label + ' duplicate or invalid document ID');
            const docName = str(d.name, label + ' document name').trim();
            if (!docName) fail(label + ' empty document name');
            const id = uid(); mapping.set(d.id, id);
            let file = null;
            if (d.file != null) {
                const context = name + ' / ' + docName;
                const filename = str(d.file.name, context + ' filename');
                const type = str(d.file.type, context + ' MIME type', 'application/octet-stream');
                const data = str(d.file.data, context + ' attachment data');
                // atob alone accepts some malformed/noncanonical base64 values.
                const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
                if (data.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(data.slice(0,data.length-pad))) fail(context + ' malformed base64');
                const decodedSize = data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
                if (!Number.isSafeInteger(d.file.size) || decodedSize !== d.file.size) fail(context + ' attachment size mismatch');
                decodedTotal += decodedSize;
                ensureExportSize(decodedTotal, restoreLimit, 'Restored attachments');
                const arr = new Uint8Array(decodedSize);
                let offset = 0;
                for (let i=0;i<data.length;i+=32768) { const chunk=atob(data.slice(i,i+32768)); for (let j=0;j<chunk.length;j++) arr[offset++]=chunk.charCodeAt(j); }
                if (encodeBytes(arr) !== data || !Number.isSafeInteger(d.file.size) || arr.length !== d.file.size) fail(context + ' attachment size or encoding mismatch');
                if (v.version === 2 && crc32(arr) !== d.file.crc32) fail(context + ' attachment checksum mismatch');
                file = { id: uid(), name: filename, type, size: arr.length };
                if (d.file.sha256 != null) { if (typeof d.file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(d.file.sha256)) fail(context + " invalid SHA-256"); file.sha256 = d.file.sha256; }
                entries.push([file.id, new Blob([arr], { type })]);
            }
            if (d.missingAttachments != null && (!Array.isArray(d.missingAttachments) || d.missingAttachments.some(x => typeof x !== 'string' || !x.trim()))) fail(label + ' invalid missing attachment history');
            const lost = new Set(d.missingAttachments || []);
            missing.forEach((m, mi) => {
                const match = m.packageId && m.documentId ? m.packageId === p.id && m.documentId === d.id : m.package === name && m.document === docName && !file;
                if (match) { lost.add(m.filename); matchedManifest.add(mi); }
            });
            const wasReviewed = v.version === 2 && file?.sha256 && d.reviewedFileId === d.file.id;
            return { id, name: docName, waitReason: str(d.waitReason, 'waiting reason', ''), expected: date(d.expected, 'expected date'), variantGroup: str(d.variantGroup, 'variant group', ''), variantKind: str(d.variantKind, 'variant type', ''), outputName: str(d.outputName, 'output filename', ''), missingAttachments: [...lost], expiry: date(d.expiry, label + ' expiry'), note: str(d.note, label + ' notes', ''), optional: d.optional === true, file, reviewedFileId: wasReviewed ? file.id : null, includeExport: !!file && d.includeExport === true };
        });
        for (let i=0;i<docs.length;i++) { const old = p.docs[i].versionOf; if (old != null && old !== '') { if (!mapping.has(old)) fail('invalid version link'); docs[i].versionOf = mapping.get(old); } }
        const deps = p.deps.map(x => {
            if (!x || !mapping.has(x.parent) || !mapping.has(x.child) || x.parent === x.child) fail(label + ' invalid dependency');
            return { parent: mapping.get(x.parent), child: mapping.get(x.child) };
        });
        
        const activity = Array.isArray(p.activity) ? p.activity.map(a => ({ at: str(a?.at, label + ' activity date'), text: str(a?.text, label + ' activity text') })) : [];
        return { id: restoredId, name, ...(p.kind ? {kind: str(p.kind, 'package kind')} : {}), ...(p.submittedAt ? {submittedAt: str(p.submittedAt, 'submission date')} : {}), due: date(p.due, label + ' due date'), note: str(p.note, label + ' notes', ''), country: str(p.country, label + ' country', ''), purposeType: str(p.purposeType, label + ' purpose type', ''), purposeText: str(p.purposeText, label + ' purpose text', ''), docs, deps, activity, profile: { format: p.profile.format, max: p.profile.max, prefix: str(p.profile.prefix, label + ' filename prefix', ''), pdfOnly: p.profile.pdfOnly === true } };
    });
    if (matchedManifest.size !== missing.length) fail('unmatched missing attachment manifest');
    // A backup may carry history in document metadata as well as the manifest.
    // Normalize the warnings from the reconstructed documents.
    const unresolved = projects.flatMap(p => p.docs.flatMap(d => d.missingAttachments.map(filename => ({ package: p.name, document: d.name, filename, packageId: p.id, documentId: d.id }))));
    validateWorkspace({ projects, active: projects[0]?.id || null, theme: 'dark' });
    ensureExportSize(entries.reduce((sum, [, blob]) => sum + blob.size, 0), restoreLimit, 'Restored attachments');
    for(const p of projects) requireBackupCapacity({projects,theme:'dark',active:p.id},[p]);
    // The picker bounds input size before parsing; the scope must also fit its own limit.
    if (backupFootprint({projects,theme:'dark',active:projects[0]?.id||null},projects)>restoreJsonLimit) fail('backup scope too large');
    return { projects, entries, missing: unresolved, legacy: v.version === 1, scope: v.scope || "unknown", active: packageMapping.get(v.workspace.active) || projects[0]?.id || null };
}

// Library copies from older imports are independent packages. Compare actual
// stored bytes and all document details before removing a redundant family.
const libraryStringFields = ['expiry','note','waitReason','expected','variantGroup','variantKind','outputName'];
function libraryCanonical(value) {
    if (Array.isArray(value)) return value.map(libraryCanonical);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, libraryCanonical(value[k])]));
    return value;
}
function libraryDocKey(d) {
    const copy = structuredClone(d);
    delete copy.id; delete copy.versionOf;
    copy.reviewedFileId = !!(d.file && d.reviewedFileId === d.file.id);
    for (const k of libraryStringFields) copy[k] = copy[k] || '';
    for (const k of ['optional','includeExport','fileMissing']) copy[k] = !!copy[k];
    copy.missingAttachments = [...new Set(copy.missingAttachments || [])].sort();
    copy.file = copy.file || null;
    if (copy.file) delete copy.file.id;
    return JSON.stringify(libraryCanonical(copy));
}
function libraryFamilies(p) {
    return p.docs.filter(d => !d.versionOf).map(d => [d, ...p.docs.filter(v => v.versionOf === d.id)]);
}
function familyKey(family) {
    // Missing/unchecked files are never considered redundant.
    if (family.some(d => !d.file?.sha256 || d.fileMissing || d.missingAttachments?.length)) return null;
    return JSON.stringify([libraryDocKey(family[0]), family.slice(1).map(libraryDocKey).sort()]);
}
function libraryPackageKey(p) {
    const copy = structuredClone(p);
    delete copy.id; delete copy.docs; delete copy.deps; delete copy.activity;
    for (const k of ['due','note','country','purposeType','purposeText','submittedAt']) copy[k] = copy[k] || '';
    copy.profile.prefix = copy.profile.prefix || '';
    copy.profile.pdfOnly = !!copy.profile.pdfOnly;
    return JSON.stringify(libraryCanonical(copy));
}
function librarySnapshotKey(p) {
    if (p.kind !== 'library' || p.deps.length) return null;
    const keys = libraryFamilies(p).map(familyKey);
    if (keys.some(k => k === null)) return null;
    return JSON.stringify([libraryPackageKey(p), keys.sort(), libraryCanonical(p.activity)]);
}
async function verifyLibraryFiles(p, read = readPersistentAttachment) {
    for (const d of p.docs) {
        if (!d.file) continue;
        const blob = await read(d.file.id);
        if (!await verifyAttachment(blob, d.file, true)) throw Error('Cannot verify saved file: ' + d.name + '. No libraries were changed.');
        d.file.sha256 = d.file.sha256 || await attachmentDigest(blob);
    }
}
// Explicit cleanup only. Keep differently named files, notes, expiry dates,
// reviews and version histories; do not touch files belonging to applications.
async function planLibraryCombination(snapshot, read = readPersistentAttachment) {
    const next = structuredClone(snapshot);
    const libs = next.projects.filter(p => p.kind === 'library');
    if (libs.length < 2) throw Error('There is only one library.');
    if (libs.some(p => p.deps.length || libraryPackageKey(p) !== libraryPackageKey(libs[0])))
        throw Error('These libraries have different settings or dependencies. Keep them separate.');
    for (const p of libs) await verifyLibraryFiles(p, read);
    const primary = libs[0], families = libs.flatMap(libraryFamilies);
    const seen = new Set(), names = new Set(), docIds = new Set(), obsolete = [];
    let duplicates = 0, renamed = 0;
    primary.docs = [];
    for (const family of families) {
        const key = familyKey(family);
        if (key !== null && seen.has(key)) {
            for (const d of family) if (d.file) obsolete.push(d.file.id);
            duplicates += family.length;
            continue;
        }
        if (key !== null) seen.add(key);
        const mapping = new Map();
        for (const d of family) {
            const previousId = d.id;
            if (docIds.has(d.id)) d.id = uid();
            docIds.add(d.id); mapping.set(previousId, d.id);
            const base = d.name;
            for (let i = 2; names.has(normalizeName(d.name)); i++) d.name = base + ' (' + i + ')';
            if (d.name !== base) renamed++;
            names.add(normalizeName(d.name));
        }
        for (const d of family) {
            if (d.versionOf) d.versionOf = mapping.get(d.versionOf);
            primary.docs.push(d);
        }
    }
    const activity = new Map(libs.flatMap(p => p.activity).map(a => [JSON.stringify(libraryCanonical(a)), a]));
    primary.activity = [...activity.values()].sort((a,b) => b.at.localeCompare(a.at));
    next.projects = next.projects.filter(p => p.kind !== 'library' || p.id === primary.id);
    if (libs.some(p => p.id === next.active)) next.active = primary.id;
    validateWorkspace(next);
    requireBackupCapacity(next, [primary]);
    return {next, obsolete, duplicates, renamed, libraryId: primary.id, count: primary.docs.length};
}

// Explicit import still adds application copies. A byte-verified, identical
// library snapshot need not be imported again. Distinct libraries stay intact.
async function skipRepeatedLibraries(projects, existing, entries) {
    const kept = [], skipped = new Set(), known = [...existing.filter(p => p.kind === 'library')];
    const existingSet = new Set(known);
    const verified = new Map();
    for (const p of projects) {
        const key = librarySnapshotKey(p);
        let duplicate = false;
        if (key !== null) for (const old of known) {
            if (librarySnapshotKey(old) !== key) continue;
            if (existingSet.has(old)) {
                if (!verified.has(old)) {
                    try { await verifyLibraryFiles(structuredClone(old)); verified.set(old,true); }
                    catch { verified.set(old,false); }
                }
                if (!verified.get(old)) continue;
            }
            duplicate = true; break;
        }
        if (duplicate) for (const d of p.docs) { if (d.file) skipped.add(d.file.id); }
        else { kept.push(p); if (p.kind === 'library') known.push(p); }
    }
    return {projects: kept, entries: entries.filter(([id]) => !skipped.has(id)), skipped: projects.length - kept.length};
}

let restoring = false;
async function commitRestore(plan, mode = 'import') {
    if (restoring) throw Error('A restore is already running.');
    if (!['replace','import'].includes(mode)) throw Error('Choose how to restore the backup.');
    const replace = mode === 'replace';
    if (replace && (plan.scope === 'package' || plan.legacy || plan.missing.length)) throw Error('Only complete workspace backups can replace existing documents. Import this backup instead.');
    restoring = true;
    let filesCommitted = false;
    let oldIds = [], entries = plan.entries, skippedLibraries = 0;
    try {
        let projects = structuredClone(plan.projects);
        // Imports are new copies, not a trusted continuation of the old review.
        if (!replace) for (const p of projects) for (const d of p.docs) {
            d.reviewedFileId = null;
            d.includeExport = false;
        }
        if (replace) oldIds = state.projects.flatMap(p => p.docs.map(d => d.file?.id).filter(Boolean));
        let next = { ...state, projects: replace ? projects : [...state.projects, ...projects], active: replace ? plan.active : (projects[0]?.id || state.active) };
        validateWorkspace(next);
        for (const p of projects) requireBackupCapacity(next, [p]);
        // Every declared SHA-256 must match before any existing data changes.
        await hashEntries(next, entries);
        if (!replace) {
            const dedup = await skipRepeatedLibraries(projects, state.projects, entries);
            projects = dedup.projects; entries = dedup.entries; skippedLibraries = dedup.skipped;
            next = { ...state, projects: [...state.projects, ...projects], active: projects[0]?.id || state.active };
            validateWorkspace(next);
        }
        await writeRestoreFiles(entries);
        filesCommitted = true;
        await verifyPersistedEntries(next, entries);
        persistWorkspace(next);
        state = next;
        metadataAvailable = true;
    } catch (e) {
        if (filesCommitted) {
            try { await removeRestoreFiles(entries); }
            catch (cleanup) { throw Error('Restore failed; previous documents were kept. New-file cleanup failed: ' + cleanup.message); }
        }
        throw Error('Restore failed; previous documents were kept. ' + e.message);
    } finally { restoring = false; }
    // Never delete previous attachments before the new metadata is committed.
    let cleanupWarning = false;
    if (replace) {
        const live = new Set(state.projects.flatMap(p => p.docs.map(d => d.file?.id).filter(Boolean)));
        try { await removeRestoreFiles([...new Set(oldIds)].filter(id => !live.has(id)).map(id => [id])); }
        catch (e) { cleanupWarning = true; }
    }
    workspaceView = 'package'; selected = null; query = ''; filter = 'all'; tab = 'Documents'; lastCheck = false;
    render();
    toast(cleanupWarning ? 'Backup restored. Old unused attachment cleanup failed.' : replace ? 'Backup restored. Verified review approvals retained.' : (skippedLibraries ? `${skippedLibraries} identical saved ${skippedLibraries === 1 ? 'library skipped' : 'libraries skipped'}. ` : '') + 'Backup imported. Review new attachments before exporting.');
}

$('#backupPicker').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
        if (f.size > LIBRARY_JSON_LIMIT) throw Error('Backup exceeds the 360 MiB import limit.');
        const value=JSON.parse(await f.text());
        if (Array.isArray(value?.workspace?.projects) && f.size>backupLimits(value.workspace.projects.filter(Boolean))[1]) throw Error('Backup exceeds its scope limit.');
        const plan = prepareRestore(value);
        const canReplace = plan.scope !== 'package' && !plan.legacy && !plan.missing.length;
        const warnings = (plan.legacy ? '<p>Legacy v1 backups have no checksum or missing-file manifest. Completeness cannot be verified.</p>' : '') + (plan.missing.length ? '<p>This backup is incomplete. These attachments are absent:</p>' + missingList(plan.missing) + '<label><input type="checkbox" name="acceptIncomplete"> I accept the missing attachments.</label>' : '');
        const options = canReplace ? `<div class="field"><label for="restoreMode">Restore mode</label><select id="restoreMode" name="restoreMode" required>${plan.scope === 'unknown' ? '<option value="">Choose (older backup has no scope)</option>' : ''}<option value="replace">Replace all current documents</option><option value="import">Import as new copies</option></select></div><p>Replace restores the saved packages and verified reviews. Import adds package copies, skips identical saved libraries and resets new reviews.</p><label id="replaceAckRow"><input type="checkbox" name="acceptReplace"> I understand that replacing removes all current packages and files not in this backup. I have kept any newer files I need.</label>` : '<p>This backup can only be imported as new copies. Existing documents will be kept. Identical saved libraries are skipped; new review approvals are reset.</p>';
        showModal('Restore backup', `<p>${plan.projects.length} packages and ${plan.entries.length} attachments in this backup.</p>${options}${warnings}`, async form => {
            if (plan.missing.length && !form.has('acceptIncomplete')) throw Error('Confirm that you accept the missing attachments.');
            const mode = canReplace ? form.get('restoreMode') : 'import';
            if (mode === 'replace' && !form.has('acceptReplace')) throw Error('Confirm that the current documents may be replaced.');
            await commitRestore(plan, mode);
        }, 'Restore');
        if (canReplace) {
            const mode = $('#restoreMode'), row = $('#replaceAckRow');
            const refresh = () => { row.hidden = mode.value !== 'replace'; row.querySelector('input').checked = false; };
            mode.onchange = refresh; refresh();
        }
    } catch (err) { showModal('Restore rejected', `<p>${esc(err.message)}</p><p>No packages or attachments were changed.</p>`, () => {}, 'Close'); }
};
