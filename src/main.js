'use strict';

// Event wiring and startup.

$('#newProject').onclick = newProject;
$('#myDocuments').onclick = openMyDocuments;
$('#reviewQueue').onclick = () => { workspaceView = 'queue'; render(); };
$('#quickSearch').onclick = quickSearch;
document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !$('#quickSearch').disabled && !$('#modal').open) {e.preventDefault();quickSearch();} });

$('#themeBtn').onclick = () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; update(); };

$('#backupBtn').onclick = backupDialog;

$('#helpBtn').onclick = () => showModal('About Plicora', '<p>Create a new package. Define requirements or upload your own files.</p><p>Attach or reuse saved documents, review them, then export in Export. Advanced options are available when needed.</p><p class="sub">This is not an encrypted vault. Metadata uses localStorage and attachments use IndexedDB when available. Browser data may be cleared. JSON backups contain readable file copies. Marking a file as reviewed records your own check, not its authenticity or legal validity. It does not guarantee acceptance by an institution. OCR and PDF merging are not included.</p>', () => { }, 'Close');

async function startWorkspace() {
    try {
        if (!await acquireWorkspaceLock()) throw Error('Another Plicora window is editing this workspace, or this browser does not support workspace locking. Close other windows and reopen Plicora.');
        loadWorkspace();
        await dbReady;
        let orphanCount = 0;
        try { orphanCount = await cleanupStartupOrphans(); } catch (error) { console.warn(error); }
        document.querySelectorAll("header button, aside button").forEach(b => b.disabled = false);
        render();
        if (!backupFits(state, state.projects)) toast('Workspace exceeds the JSON backup limit. Use package backups; for oversized packages save individual attachments before reducing them.');
        else if (orphanCount) toast(`${orphanCount} unreferenced attachments retained. See Storage & backup to clean them up.`);
        showStorageStatus();
    } catch (error) {
        // Never replace corrupt records with an empty workspace.
        document.body.classList.add('dark');
        document.querySelectorAll('header button, aside button').forEach(b => b.disabled = true);
        $('#main').innerHTML = `<div class="empty"><h2>Workspace unavailable</h2><p>${esc(error.message)}</p><p>Existing stored data has not been overwritten.</p><button id="retryWorkspace">Reload</button>${startupRaw !== null ? '<button id="recoverMetadata">Save raw metadata (unencrypted)</button>' : ''}</div>`;
        $('#retryWorkspace').onclick = () => location.reload();
        if ($('#recoverMetadata')) $('#recoverMetadata').onclick = () => download(new Blob([startupRaw], {type:'application/json'}), 'plicora-recovery-metadata.json');
        $('#footerLeft').textContent = 'Editing disabled';
    }
}
startWorkspace();
