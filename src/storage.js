'use strict';

// Browser persistence (metadata and attachment blobs).

const fresh = () => ({ projects: [], active: null, theme: 'dark' });

let state;
let metadataAvailable = true;
let attachmentStorageLimited = false;

const STORAGE_KEY = 'plicora-v06';
let lastSaved = null;
let workspaceLockHeld = false;
let startupRaw = null;
state = fresh();

function loadWorkspace() {
    startupRaw = localStorage.getItem(STORAGE_KEY);
    state = startupRaw === null ? fresh() : validateWorkspace(JSON.parse(startupRaw));
    for (const p of state.projects) for (const d of p.docs) if (d.file && !d.file.sha256) d.reviewedFileId = null;
    lastSaved = JSON.stringify(state);
}

// Hold an exclusive Web Lock for the lifetime of the editable window.
// Fail closed if the browser cannot provide reliable cross-window locking.
function acquireWorkspaceLock() {
    if (!navigator.locks?.request) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
        navigator.locks.request('plicora-workspace-writer', { ifAvailable: true, mode: 'exclusive' }, lock => {
            if (!lock) { resolve(false); return; }
            workspaceLockHeld = true;
            resolve(true);
            return new Promise(() => {});
        }).catch(reject);
    });
}

function persistWorkspace(next) {
    if (!workspaceLockHeld) throw Error('This window does not own the workspace lock.');
    validateWorkspace(next);
    const dirty = lastSaved === null ? next.projects.length > 0 : JSON.stringify(JSON.parse(lastSaved).projects) !== JSON.stringify(next.projects);
    const serialized = JSON.stringify(dirty ? {...next,backupDirty:true} : next);
    localStorage.setItem(STORAGE_KEY, serialized);
    if (dirty) next.backupDirty = true;
    lastSaved = serialized;
    metadataAvailable = true;
}

let memoryFiles = new Map(), db = null;

const dbReady = new Promise(resolve => { try {
    const request = indexedDB.open('plicora-files-v06', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => { db = request.result; resolve(); };
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
    setTimeout(resolve, 1500);
}
catch {
    resolve();
} });

// Older metadata used octet-stream for files with no browser MIME type.
function attachmentMatches(blob, metadata) {
    return !!blob && !!metadata && blob.size === metadata.size &&
        (blob.type || 'application/octet-stream') === (metadata.type || 'application/octet-stream');
}

// Web Crypto hashes bytes, not just length/MIME. Bound one-shot memory use.
const HASH_LIMIT = 256 * 1048576;
async function attachmentDigest(blob) {
    if (!blob || blob.size > HASH_LIMIT) throw Error('Attachment exceeds the 256 MiB integrity-check limit.');
    if (!globalThis.crypto?.subtle) throw Error('SHA-256 is unavailable in this runtime.');
    const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
}
async function verifyAttachment(blob, metadata, allowLegacy = false) {
    if (!attachmentMatches(blob, metadata)) return false;
    if (!metadata.sha256) return allowLegacy;
    return (await attachmentDigest(blob)) === metadata.sha256;
}
async function hashEntries(next, entries, requireExisting = false) {
    const metadata = new Map(next.projects.flatMap(p => p.docs.filter(d=>d.file).map(d=>[d.file.id,d.file])));
    for (const [id,blob] of entries) {
        const f = metadata.get(id);
        if (!attachmentMatches(blob,f)) throw Error('Attachment metadata mismatch.');
        const digest = await attachmentDigest(blob);
        if (f.sha256 && f.sha256 !== digest) throw Error('Attachment SHA-256 mismatch.');
        if (requireExisting && !f.sha256) throw Error('Attachment SHA-256 missing.');
        f.sha256 = digest;
    }
}
async function readPersistentAttachment(id) {
    return new Promise((resolve,reject) => {
        const request = db.transaction('files').objectStore('files').get(id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || Error('Read failed.'));
    });
}
async function verifyPersistedEntries(next, entries) {
    const metadata = new Map(next.projects.flatMap(p=>p.docs.filter(d=>d.file).map(d=>[d.file.id,d.file])));
    for (const [id] of entries) if (!await verifyAttachment(await readPersistentAttachment(id), metadata.get(id))) throw Error('Persistent attachment verification failed.');
}

async function getFile(id) { await dbReady; if (memoryFiles.has(id))
    return memoryFiles.get(id); if (!db)
    return null; return new Promise(resolve => { const r = db.transaction('files').objectStore('files').get(id); r.onsuccess = () => resolve(r.result || null); r.onerror = () => resolve(null); }); }

async function delFile(id) {
    await removeRestoreFiles([[id]]);
}

const project = () => state.projects.find(p => p.id === state.active);

function save() {
    try { persistWorkspace(state); return true; }
    catch (error) {
        metadataAvailable = false;
        if (lastSaved !== null) state = JSON.parse(lastSaved);
        toast('Changes were not saved: ' + error.message);
        return false;
    }
}

// Save metadata first, then delete only attachments no longer referenced.
async function commitRemoval(next, candidates) {
    persistWorkspace(next);
    state = next;
    const live = new Set(next.projects.flatMap(p => p.docs.map(d => d.file?.id).filter(Boolean)));
    const obsolete = [...new Set(candidates)].filter(id => id && !live.has(id));
    try { await removeRestoreFiles(obsolete.map(id => [id])); }
    catch (error) { return 'Changes saved; unused attachment cleanup failed. ' + error.message; }
    return '';
}

function showStorageStatus() {
    const footer = $('#footerLeft');
    if (!footer) return;
    footer.textContent = !metadataAvailable || !db || attachmentStorageLimited ? "Storage limited · Export a backup · Not encrypted" : ((location.protocol === "plicora:" || location.hostname === "tauri.localhost") ? "Local app profile · Not encrypted" : "Browser storage · Not encrypted");
    if (metadataAvailable && state.projects.some(p=>p.docs.some(d=>d.file))) {
        const age=state.lastBackupConfirmedAt?Date.now()-Date.parse(state.lastBackupConfirmedAt):Infinity;
        if (!state.lastBackupConfirmedAt || (state.backupDirty && age>=7*86400000)) footer.textContent += " · Backup recommended";
        else footer.textContent += " · Last confirmed full backup "+new Date(state.lastBackupConfirmedAt).toLocaleDateString();
    }
}

// All new attachment writes require persistent storage. All writes
// in a batch either commit together or abort together.
async function writeRestoreFiles(entries) {
    await dbReady;
    if (!db && entries.length) throw Error('Persistent attachment storage is unavailable. Nothing was restored.');
    if (!entries.length) return;
    await new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite');
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error || Error('Attachment transaction aborted.'));
        try {
            for (const [id, blob] of entries) tx.objectStore('files').add(blob, id);
        } catch (e) { tx.abort(); reject(e); }
    });
}

async function removeRestoreFiles(entries) {
    if (!entries.length) return;
    await dbReady;
    if (!db) throw Error('Attachment storage unavailable.');
    await new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite');
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error || Error('Cleanup transaction aborted.'));
        for (const [id] of entries) tx.objectStore('files').delete(id);
    });
    for (const [id] of entries) memoryFiles.delete(id);
}

// Commit new blobs before publishing metadata; retain old blobs until the
// metadata commit succeeds. A failed write never falls back to memory.
async function commitAttachments(next, entries, obsolete) {
    if (!entries.length) return;
    let committed = false;
    try {
        validateWorkspace(next);
        checkAttachmentCapacity(next, entries);
        await hashEntries(next, entries);
        await writeRestoreFiles(entries);
        committed = true;
        await verifyPersistedEntries(next, entries);
        persistWorkspace(next);
    } catch (error) {
        if (committed) {
            try { await removeRestoreFiles(entries); }
            catch (cleanup) { throw Error('Attachment failed; previous files were kept. New-file cleanup failed: ' + cleanup.message); }
        }
        throw Error('Attachment failed; previous files were kept. ' + error.message);
    }
    state = next;
    metadataAvailable = true;
    // Cleanup is not part of the metadata commit. Failure leaves an orphan,
    // never a missing active attachment.
    const live = new Set(next.projects.flatMap(p => p.docs.map(d => d.file?.id).filter(Boolean)));
    try { await removeRestoreFiles([...new Set(obsolete)].filter(id => !live.has(id)).map(id => [id])); }
    catch (error) { return 'Old attachment cleanup failed; new attachments are saved.'; }
    return '';
}

// Run only during startup, before enabling edits. Never sweep corrupt or
// absent metadata; an absent record may indicate storage was cleared.
function orphanAttachmentIds(snapshot, keys) {
    validateWorkspace(snapshot);
    const live = new Set(snapshot.projects.flatMap(p => p.docs.map(d => d.file?.id).filter(Boolean)));
    return keys.filter(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id) && !live.has(id));
}
async function cleanupStartupOrphans() {
    if (!workspaceLockHeld || !db || startupRaw === null) return 0;
    if (localStorage.getItem(STORAGE_KEY) !== startupRaw) throw Error('Workspace changed during startup.');
    const keys = await new Promise((resolve,reject) => {
        const r = db.transaction('files').objectStore('files').getAllKeys();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error || Error('Cannot enumerate attachments.'));
    });
    const obsolete = orphanAttachmentIds(JSON.parse(startupRaw), keys);
    if (localStorage.getItem(STORAGE_KEY) !== startupRaw) throw Error('Workspace changed during cleanup.');
    // Do not silently erase orphaned recovery data: retain it unless the user
    // explicitly requests cleanup. Return a count for the startup notice.
    return obsolete.length;
}
async function purgeStartupOrphans() {
    if (!workspaceLockHeld || !db) throw Error('Persistent workspace unavailable.');
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null || JSON.stringify(state) !== raw) throw Error('No verified saved workspace.');
    const keys = await new Promise((resolve,reject) => {
        const r = db.transaction('files').objectStore('files').getAllKeys();
        r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error || Error('Cannot enumerate attachments.'));
    });
    if (localStorage.getItem(STORAGE_KEY) !== raw) throw Error('Workspace changed during cleanup.');
    const obsolete = orphanAttachmentIds(JSON.parse(raw), keys);
    await removeRestoreFiles(obsolete.map(id => [id]));
    return obsolete.length;
}
