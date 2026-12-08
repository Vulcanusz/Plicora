'use strict';
// Local workspace extensions. Reuse existing package/attachment transactions.
// Each attachment keeps its own immutable ID, including copied library versions.
function requiredProgress(p, statuses = dependencyStatuses(p)) {
    const required = p.docs.filter(d => !d.optional);
    return [required.filter(d => docStatus(p, d, statuses)[1] === 'good').length, required.length];
}
function personalLibraries(s = state) {
    return s.projects.filter(p => p.kind === 'library');
}
function personalEntries(s = state) {
    return personalLibraries(s).flatMap(p => p.docs.filter(d => d.file && !d.versionOf).map(d => ({ p, d })));
}
function newLibrary() {
    return {
        id: uid(), kind: 'library', name: 'My Documents', docs: [], deps: [], activity: [], profile: {
            format: 'zip', max: 25, prefix: '', pdfOnly: false
        }
    };
}
function openMyDocuments() {
    let p = personalLibraries()[0];
    if (!p) {
        p = newLibrary();
        state.projects.push(p);
    }
    setActive(p.id);
}
function matchingSaved(p, s = state) {
    if (!p || p.kind)
        return [];
    const entries = personalEntries(s);
    return p.docs.filter(d => !d.file).flatMap(d => {
        const matches = entries.filter(x => normalizeName(x.d.name) === normalizeName(d.name) && !x.d.fileMissing && (!x.d.expiry || x.d.expiry >= today()));
        return matches.length === 1 ? [{ target: d, source: matches[0] }] : [];
    });
}
// Match only a known previous revision by digest and an unambiguous document family.
function fileFingerprint(d) {
    return d?.file?.sha256 && !d.fileMissing ? d.file.sha256 : null;
}
function newerSavedVersion(d, s = state) {
    const hash = fileFingerprint(d);
    if (!hash)
        return null;
    const candidates = personalEntries(s).filter(({ p, d: current }) => normalizeName(current.name) === normalizeName(d.name) && fileFingerprint(current) && fileFingerprint(current) !== hash && p.docs.some(v => v.versionOf === current.id && fileFingerprint(v) === hash));
    return candidates.length === 1 ? candidates[0] : null;
}
function savedVersionNotice(p, d) {
    const source = !p.kind && newerSavedVersion(d);
    return source ? `<div class="notice">A newer saved version is available. <button id="useNewVersion">Use new version</button></div>` : '';
}
function replaceWithCurrentVersion(p, d) {
    const source = newerSavedVersion(d);
    if (!source)
        return;
    showModal('Use new version', `<p>Replace ${esc(d.file.name)} with ${esc(source.d.file.name)} in this package only? Review will be reset. Other packages stay unchanged.</p><p class="sub">Saved expiry: ${esc(source.d.expiry || 'Not specified')}. Check the expiry for this application after replacing.</p>`, async () => {
        if (project() !== p || !p.docs.includes(d) || newerSavedVersion(d)?.d !== source.d)
            throw Error('Selection changed. Try again.');
        const copy = await verifiedCopy(source.d), next = JSON.parse(JSON.stringify(state)), staged = next.projects.find(x => x.id === p.id), target = staged.docs.find(x => x.id === d.id);
        const previous = target.file.id;
        target.file = copy.file;
        target.expiry = source.d.expiry || '';
        target.reviewedFileId = null;
        target.fileMissing = false;
        target.includeExport = false;
        delete target.missingAttachments;
        log(staged, 'Saved document updated: ' + target.name);
        const warning = await commitAttachments(next, [[copy.file.id, copy.blob]], [previous]);
        lastCheck = false;
        render();
        toast(warning || 'Updated. Review before export.');
    }, 'Replace file');
}
function oldVersionPackages(current, s = state) {
    return s.projects.filter(p => !p.kind && p.docs.some(d => newerSavedVersion(d, s)?.d === current));
}
function addDocumentsMenu() {
    popularDialog('recommended');
}
async function verifiedCopy(d) {
    if (!d.file)
        throw Error('No attached file.');
    const blob = await getFile(d.file.id);
    if (!await verifyAttachment(blob, d.file, true))
        throw Error('Saved attachment is missing or inconsistent: ' + d.name);
    const file = { ...d.file, id: uid() };
    return { file, blob };
}
function savedPicker(targetId = null) {
    const p = project();
    if (!p || p.kind)
        return;
    const entries = personalEntries(), matches = matchingSaved(p);
    if (!entries.length) {
        showModal('Use saved documents', '<p>No saved documents yet. Save a file to My Documents first.</p>', () => { }, 'Close');
        return;
    }
    if (targetId) {
        const target = p.docs.find(d => d.id === targetId && !d.file);
        if (!target)
            return;
        showModal('Use saved document', `<p>Select a file for ${esc(target.name)}. Expiry is carried over; manual review is required.</p><div class="field"><select name="source" aria-label="Saved document" required><option value="">Choose a saved document</option>${entries.map((x, i) => `<option value="${i}" ${matches.find(m => m.target === target)?.source.d === x.d ? 'selected' : ''}>${esc(x.d.name)} — ${esc(x.d.file.name)}${x.d.expiry ? ' · ' + esc(x.d.expiry) : ''}</option>`).join('')}</select></div>`, async (f) => {
            const source = entries[Number(f.get('source'))];
            if (!source || f.get('source') === '')
                throw Error('Choose a document.');
            await attachSaved(p, [{ target, source }]);
        }, 'Attach');
        return;
    }
    // For each missing requirement, suggest a unique exact match but allow manual selection.
    const missing = p.docs.filter(d => !d.file);
    if (!missing.length) {
        showModal('Use saved documents', '<p>There are no missing requirements. Add a requirement first.</p>', () => { }, 'Close');
        return;
    }
    showModal('Use saved documents', `<p class="sub">Exact matches are suggested. Choose which copies to attach.</p>${missing.map((d, i) => {
        const match = matches.find(x => x.target === d);
        return `<div class="field"><label for="saved-${i}">${esc(d.name)}</label><select id="saved-${i}" name="saved-${i}"><option value="">Skip</option>${entries.map((x, j) => `<option value="${j}" ${match?.source.d === x.d ? 'selected' : ''}>${esc(x.d.name)} — ${esc(x.d.file.name)}${x.d.expiry ? ' · ' + esc(x.d.expiry) : ''}</option>`).join('')}</select></div>`;
    }).join('')}`, async (f) => {
        const plan = missing.flatMap((target, i) => {
            const v = f.get('saved-' + i);
            return v !== '' && v != null ? [{ target, source: entries[Number(v)] }] : [];
        });
        if (!plan.length)
            throw Error('Choose at least one saved document.');
        await attachSaved(p, plan);
    }, 'Attach selected');
}
async function attachSaved(p, plan) {
    const next = JSON.parse(JSON.stringify(state)), staged = next.projects.find(x => x.id === p.id);
    const entries = [];
    for (const { target, source } of plan) {
        if (!source || !source.p.docs.includes(source.d) || !p.docs.includes(target) || target.file)
            throw Error('Selection changed. Try again.');
        const copy = await verifiedCopy(source.d), d = staged.docs.find(x => x.id === target.id);
        d.file = copy.file;
        d.expiry = [source.d.expiry, d.expiry].filter(Boolean).sort()[0] || '';
        d.reviewedFileId = null;
        d.fileMissing = false;
        d.includeExport = false;
        d.waitReason = '';
        d.expected = '';
        delete d.missingAttachments;
        entries.push([copy.file.id, copy.blob]);
        log(staged, 'Saved document attached: ' + d.name);
    }
    const warning = await commitAttachments(next, entries, []);
    lastCheck = false;
    render();
    toast(warning || 'Saved documents attached. Review before export.');
}
function savePersonalDialog(p, d) {
    showModal('Save to My Documents', field('Document name', 'name', d.name, 'text', true) + field('Expiry (optional)', 'expiry', d.expiry || '', 'date') + '<p class="sub">A separate local copy is saved. Existing applications remain unchanged.</p>', async (f) => {
        const name = f.get('name').trim();
        if (!name)
            throw Error('Enter a name.');
        const next = JSON.parse(JSON.stringify(state));
        let lib = personalLibraries(next)[0];
        if (!lib) {
            lib = newLibrary();
            next.projects.push(lib);
        }
        if (lib.docs.some(x => normalizeName(x.name) === normalizeName(name)))
            throw Error('A document with this name exists. Use My Documents to add a new version.');
        const copy = await verifiedCopy(d);
        lib.docs.push({
            id: uid(), name, expiry: f.get('expiry'), note: '', file: copy.file, optional: false, reviewedFileId: null
        });
        const warning = await commitAttachments(next, [[copy.file.id, copy.blob]], []);
        render();
        toast(warning || 'Saved to My Documents.');
    }, 'Save copy');
}
function combineLibrariesDialog() {
    const snapshot = JSON.stringify(state);
    showModal('Combine libraries', '<p>Combine saved documents into one library. Identical files with identical details and version history are kept once. Different files or details are kept separately; conflicting names receive a number. Application packages are not changed.</p><p>Files are checked before any copies are removed. Keep a backup before continuing.</p>', async () => {
        const plan = await planLibraryCombination(JSON.parse(snapshot));
        if (JSON.stringify(state) !== snapshot) throw Error('Documents changed. Open this action again.');
        const warning = await commitRemoval(plan.next, plan.obsolete);
        workspaceView = 'package';
        selected = null;
        render();
        toast(warning || `Combined libraries. ${plan.duplicates} duplicate records removed; ${plan.renamed} names adjusted.`);
    }, 'Combine libraries');
}
function renderMyDocuments(p) {
    const libraries = personalLibraries(), current = p.docs.filter(d => !d.versionOf), d = p.docs.find(x => x.id === selected);
    const versions = d ? p.docs.filter(x => x.versionOf === d.id) : [];
    $('#main').innerHTML = `<div class="heading"><div><h1>My Documents</h1><div class="sub">${fmt(attachmentBytes([p]))} of ${fmt(LIBRARY_BACKUP_LIMIT)} used</div></div></div><div class="content" id="content"><div class="toolbar"><button class="primary" id="libAdd">Upload files</button>${libraries.length > 1 ? `<select id="librarySelect" aria-label="Document library">${libraries.map((l, i) => `<option value="${esc(l.id)}" ${l.id === p.id ? 'selected' : ''}>Library ${i + 1}</option>`).join('')}</select><button id="combineLibraries">Combine libraries</button>` : ''}</div><div class="${d ? 'split' : ''}"><div><div class="tablewrap"><table><thead><tr><th>Document</th><th>Expiry</th></tr></thead><tbody>${current.map(x => `<tr tabindex="0" data-libselect="${esc(x.id)}" style="cursor:pointer;${selected === x.id ? 'background:var(--soft)' : ''}"><td>${esc(x.name)}<div class="sub">${esc(x.file?.name || 'No file attached')}${x.variantGroup ? ' · ' + esc(x.variantGroup) + ' / ' + esc(x.variantKind || 'Other') : ''}</div></td><td>${esc(x.expiry || '—')}${x.expiry && x.expiry < today() ? ' · Expired' : ''}</td></tr>`).join('') || '<tr><td colspan="2">No saved documents yet.</td></tr>'}</tbody></table></div><div class="drop" id="libDrop">Drop files here or use Upload files.</div></div>${d ? `<div class="panel"><div class="row"><h3 class="grow">${esc(d.name)}</h3><button id="libClose" class="ghost" aria-label="Close details">×</button></div><div id="previewArea"></div>${!d.versionOf && oldVersionPackages(d).length ? `<div class="notice">Older version in ${oldVersionPackages(d).map(x => esc(x.name)).join(', ')}. Existing copies stay unchanged.</div>` : ''}<div class="row"><button data-libedit="${esc(d.id)}">Edit details</button>${d.file ? `<button data-libopen="${esc(d.id)}">Save file</button>` : `<button data-libattach="${esc(d.id)}">Attach file</button>`}</div><details><summary>More actions${versions.length ? ' · ' + versions.length + ' previous version(s)' : ''}</summary>${d.file && !d.versionOf ? `<button data-libversion="${esc(d.id)}">New version</button>` : ''} <button class="ghost danger" data-libremove="${esc(d.id)}">Remove</button>${versions.map(v => `<div class="kv"><span>Previous version · ${esc(v.file?.name || 'Missing')}</span><span><button data-libselect="${esc(v.id)}">View</button> <button class="ghost danger" data-libremove="${esc(v.id)}">Remove</button></span></div>`).join('')}</details></div>` : ''}</div></div>`;
    $('#libAdd').onclick = () => pickFiles();
    if ($('#librarySelect'))
        $('#librarySelect').onchange = e => setActive(e.target.value);
    if ($('#combineLibraries'))
        $('#combineLibraries').onclick = combineLibrariesDialog;
    if ($('#libClose'))
        $('#libClose').onclick = () => {
            selected = null;
            render();
        };
    const drop = $('#libDrop');
    drop.ondragover = e => {
        e.preventDefault();
        drop.classList.add('over');
    };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = e => {
        e.preventDefault();
        drop.classList.remove('over');
        addFiles([...e.dataTransfer.files], null);
    };
    const bind = (key, fn) => document.querySelectorAll(`[data-${key}]`).forEach(b => {
        b.onclick = () => fn(p.docs.find(d => d.id === b.dataset[key]));
        if (b.tagName === 'TR')
            b.onkeydown = e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    b.click();
                    $('#libClose')?.focus();
                }
            };
    });
    bind('libselect', x => {
        selected = x.id;
        recordRecent(p, x);
        update();
    });
    bind('libedit', x => libraryEdit(x));
    bind('libattach', x => pickFiles(x.id));
    bind('libremove', x => removeLibraryDoc(p, x));
    bind('libopen', x => saveVerifiedLocal(x));
    bind('libversion', x => newVersionDialog(p, x));
    if (d?.file)
        renderAttachmentPreview(d);
}
function libraryEdit(d) {
    showModal('Document details', field('Document name', 'name', d.name, 'text', true) + field('Expiry (optional)', 'expiry', d.expiry || '', 'date') + field('Related document group (optional)', 'variantGroup', d.variantGroup || '') + '<div class="field"><label for="f-variantKind">Document variant (optional)</label><select id="f-variantKind" name="variantKind">' + ['', 'Original', 'Translation', 'Certified copy', 'Other'].map(v => `<option ${v === (d.variantKind || '') ? 'selected' : ''}>${v}</option>`).join('') + '</select></div>', f => {
        const name = f.get('name').trim();
        if (!name || project().docs.some(x => x !== d && normalizeName(x.name) === normalizeName(name)))
            throw Error('Enter a unique name.');
        d.name = name;
        d.expiry = f.get('expiry');
        d.variantGroup = f.get('variantGroup').trim();
        d.variantKind = f.get('variantKind');
        update();
    });
}
async function saveVerifiedLocal(d) {
    try {
        const blob = await getFile(d.file.id);
        if (!await verifyAttachment(blob, d.file, true))
            throw Error('File missing or inconsistent.');
        download(blob, safeFilename(d.outputName || d.file.name));
    }
    catch (e) {
        toast(e.message);
    }
}
function removeLibraryDoc(p, d) {
    if (!d)
        return;
    if (p.docs.some(x => x.versionOf === d.id)) {
        toast('Remove previous versions first. Existing application copies are unaffected.');
        return;
    }
    removeDoc(d.id);
}
function newVersionDialog(p, d) {
    showModal('New document version', '<p>Choose a new file. The current saved file becomes a previous version. Copies in applications will not change.</p><div class="field"><input id="versionFile" aria-label="New document file" type="file" required></div>' + field('New expiry (optional)', 'expiry', d.expiry || '', 'date'), async (f) => {
        const file = $('#versionFile').files[0];
        if (!file)
            throw Error('Choose a file.');
        const next = JSON.parse(JSON.stringify(state)), lib = next.projects.find(x => x.id === p.id), current = lib.docs.find(x => x.id === d.id);
        if (!current?.file)
            throw Error('Document changed.');
        const old = {
            ...current, id: uid(), name: current.name + ' — previous ' + uid().slice(0, 8), versionOf: current.id
        };
        lib.docs.push(old);
        current.file = {
            id: uid(), name: file.name, type: file.type || 'application/octet-stream', size: file.size
        };
        current.expiry = f.get('expiry');
        current.reviewedFileId = null;
        current.fileMissing = false;
        delete current.missingAttachments;
        const warning = await commitAttachments(next, [[current.file.id, file]], []);
        render();
        toast(warning || 'New version saved. Previous copies retained.');
    }, 'Save version');
}
function waitingDialog(p, d) {
    showModal('Waiting for document', field('Reason (leave empty to clear)', 'reason', d.waitReason || '') + field('Expected date (optional)', 'expected', d.expected || '', 'date'), f => {
        d.waitReason = f.get('reason').trim();
        d.expected = d.waitReason ? f.get('expected') : '';
        lastCheck = false;
        update();
    });
}
function daysUntil(date, base = today()) {
    return date ? Math.round((Date.parse(date) - Date.parse(base)) / 86400000) : Infinity;
}
function queueItems(s = state, base = today()) {
    const rows = [];
    for (const p of s.projects.filter(p => !p.kind)) {
        const statuses = dependencyStatuses(p), deadline = daysUntil(p.due, base);
        let needsAction = false;
        for (const d of p.docs.filter(d => !d.optional || d.includeExport)) {
            const raw = docStatus(p, d, statuses), expiry = daysUntil(d.expiry, base), waiting = !d.file && !!d.waitReason, update = !!newerSavedVersion(d, s);
            const ready = raw[1] === 'good';
            if (!ready)
                needsAction = true;
            if (ready && expiry > 30 && !update)
                continue;
            const status = update && ready ? 'New version available' : ready ? 'Expiry approaching' : displayStatus(d, raw)[0];
            rows.push({
                p, d, status, urgent: Math.min(deadline, expiry), deadline, expiry, waiting, risk: !!(waiting && d.expected && p.due && d.expected > p.due), detail: raw[0] !== displayStatus(d, raw)[0] && !waiting && !ready ? raw[0] : '', expiryOnly: ready && !update && expiry <= 30
            });
        }
        if (deadline <= 0 && !needsAction)
            rows.push({
                p, d: null, status: deadline < 0 ? 'Deadline passed' : 'Due today', urgent: deadline, deadline, expiry: Infinity, waiting: false, risk: false
            });
    }
    // Pure expiry warnings for identical bytes and the same date are one item.
    // Missing/review/expired-blocking requirements remain independently actionable.
    for (const { p, d } of personalEntries(s)) {
        const expiry = daysUntil(d.expiry, base);
        if (expiry > 30)
            continue;
        const hash = fileFingerprint(d);
        const copies = hash ? rows.filter(x => x.expiryOnly && fileFingerprint(x.d) === hash && x.d.expiry === d.expiry) : [];
        for (const x of copies)
            rows.splice(rows.indexOf(x), 1);
        rows.push({
            p, d, status: expiry < 0 ? 'Expired' : 'Expiry approaching', urgent: Math.min(expiry, ...copies.map(x => x.urgent)), deadline: Infinity, expiry, waiting: false, risk: false, related: copies.map(x => x.p.name)
        });
    }
    const expiryGroups = new Map();
    for (const row of [...rows]) {
        if (!row.expiryOnly || !fileFingerprint(row.d))
            continue;
        const key = fileFingerprint(row.d) + '|' + row.d.expiry;
        const previous = expiryGroups.get(key);
        if (!previous) {
            expiryGroups.set(key, row);
            continue;
        }
        const primary = row.urgent < previous.urgent ? row : previous;
        const other = primary === row ? previous : row;
        primary.related = [...new Set([...(primary.related || []), other.p.name, ...(other.related || [])])];
        rows.splice(rows.indexOf(other), 1);
        expiryGroups.set(key, primary);
    }
    return rows.sort((a, b) => Number(b.risk) - Number(a.risk) || (a.urgent === b.urgent ? 0 : a.urgent < b.urgent ? -1 : 1) || Number(a.waiting) - Number(b.waiting) || (a.d?.name || a.p.name).localeCompare(b.d?.name || b.p.name));
}
function renderReviewQueue() {
    const rows = queueItems();
    $('#main').innerHTML = `<div class="heading"><div><h1>Review Queue</h1></div></div><div class="content"><div class="tablewrap"><table><thead><tr><th>Document / package</th><th>Status</th><th>Due / expiry</th><th></th></tr></thead><tbody>${rows.map((x, i) => `<tr><td>${esc(x.d?.name || x.p.name)}<div class="sub">${esc(x.d ? x.p.name : 'Package deadline')}${x.related?.length ? ' · Also in ' + esc([...new Set(x.related)].join(', ')) : ''}</div></td><td>${esc(x.status)}${x.detail ? `<div class="sub">${esc(x.detail)}</div>` : ''}${x.waiting ? `<div class="sub">${esc(x.d.waitReason)}${x.d.expected ? ' · ' + esc(x.d.expected) : ''}</div>` : ''}${x.risk ? '<div class="bad">Expected after deadline</div>' : ''}</td><td><span class="${x.urgent <= 3 ? 'bad' : ''}">${Number.isFinite(x.urgent) ? x.urgent < 0 ? `${-x.urgent} days overdue` : x.urgent === 0 ? 'Today' : `${x.urgent} days left` : 'No date'}</span><div class="sub">${esc(x.p.due || '—')} / ${esc(x.d?.expiry || '—')}</div></td><td><button data-queue="${i}">Open</button></td></tr>`).join('') || '<tr><td colspan="4">Nothing needs attention.</td></tr>'}</tbody></table></div></div>`;
    document.querySelectorAll('[data-queue]').forEach(b => b.onclick = () => {
        const x = rows[Number(b.dataset.queue)];
        setActive(x.p.id);
        selected = x.d?.id || null;
        if (!x.d)
            tab = 'Submission';
        render();
    });
}
function archiveDialog(p) {
    showModal('Archive submitted package', '<p>Move this package to the archive. The selected files are recorded as submitted; other files stay with the archive but are marked not submitted. No new copies are created.</p><label><input name="submitted" type="checkbox"> I confirm these are the files I submitted.</label>', async (f) => {
        if (!f.has('submitted'))
            throw Error('Confirm submission first.');
        if (!checks(p).every(x => x.ok))
            throw Error('Run the submission check again.');
        const outputs = outputNames(p);
        if (!outputs.length)
            throw Error('No files to archive.');
        for (const { d } of outputs) {
            const blob = await getFile(d.file.id);
            if (!await verifyAttachment(blob, d.file))
                throw Error('Attachment missing or inconsistent: ' + d.name);
        }
        if (project() !== p || !state.projects.includes(p))
            throw Error('Package changed. Try again.');
        const next = JSON.parse(JSON.stringify(state)), archive = next.projects.find(x => x.id === p.id);
        archive.kind = 'archive';
        archive.submittedAt = new Date().toISOString();
        for (const d of archive.docs) {
            const entry = outputs.find(x => x.d.id === d.id);
            d.outputName = entry?.name || '';
        }
        await commitRemoval(next, []);
        render();
        toast('Package moved to archive.');
    }, 'Archive');
}
function renderArchived(p) {
    $('#main').innerHTML = `<div class="crumb">Archived</div><div class="heading"><div><h1>${esc(p.name)}</h1><div class="sub">User-confirmed submission · ${esc(p.submittedAt || '')}</div></div><div class="row"><button id="reopenArchive">Reopen package</button><button class="ghost danger" id="deleteArchive">Delete archive</button></div></div><div class="content"><div class="tablewrap"><table><thead><tr><th>Document</th><th>File</th><th></th></tr></thead><tbody>${p.docs.map(d => `<tr><td>${esc(d.name)}</td><td>${esc(d.outputName || d.file?.name || 'Missing from backup')}${!d.outputName ? ' · Not submitted' : ''}${!d.file ? ' · No attachment' : ''}</td><td><button data-archopen="${d.id}" ${d.file ? '' : 'disabled'}>Save file</button></td></tr>`).join('')}</tbody></table></div><p class="sub">Archived package. Files marked not submitted were retained for reference. Saved documents are not changed.</p></div>`;
    $('#reopenArchive').onclick = () => reopenArchive(p);
    $('#deleteArchive').onclick = () => removeProject(p);
    document.querySelectorAll('[data-archopen]').forEach(b => b.onclick = () => saveVerifiedLocal(p.docs.find(d => d.id === b.dataset.archopen)));
}
function reopenArchive(p) {
    showModal('Reopen package', '<p>Move this package back to active applications? Files are kept, but the current submission record will be cleared. Its former submission date is retained in Activity.</p>', async () => {
        const next = JSON.parse(JSON.stringify(state)), staged = next.projects.find(x => x.id === p.id && x.kind === 'archive');
        if (!staged)
            throw Error('Archive no longer exists.');
        log(staged, 'Reopened package (previous submission: ' + (staged.submittedAt || 'unknown') + ')');
        delete staged.kind;
        delete staged.submittedAt;
        for (const d of staged.docs)
            delete d.outputName;
        await commitRemoval(next, []);
        selected = null;
        tab = 'Documents';
        lastCheck = false;
        render();
        toast('Package reopened.');
    }, 'Reopen package');
}
function recordRecent(p, d = null) {
    if (!p)
        return;
    const key = p.id + ':' + (d?.id || '');
    state.recent = [key, ...(state.recent || []).filter(k => k !== key)].slice(0, 10);
}
function quickSearch() {
    const all = state.projects.flatMap(p => [{ p, d: null }, ...p.docs.filter(d => !d.versionOf).map(d => ({ p, d }))]);
    showModal('Search all documents', '<div class="field"><input id="globalQuery" placeholder="Search packages and documents" aria-label="Search all documents"></div><div id="globalResults"></div>', () => { }, 'Close');
    function paint() {
        const q = $('#globalQuery').value.trim().toLowerCase();
        const key = x => x.p.id + ':' + (x.d?.id || '');
        const results = q ? all.filter(x => `${x.p.name} ${x.d?.name || ''} ${x.d?.file?.name || ''}`.toLowerCase().includes(q)).slice(0, 30) : (state.recent || []).map(k => all.find(x => key(x) === k)).filter(Boolean);
        $('#globalResults').innerHTML = (q ? '' : '<p class="sub">Recently opened</p>') + (results.map((x, i) => `<div class="field"><button type="button" data-global="${i}">${esc(x.d?.name || x.p.name)}${x.d ? ' · ' + esc(x.p.name) : ''}</button></div>`).join('') || '<p class="sub">No results.</p>');
        document.querySelectorAll('[data-global]').forEach(b => b.onclick = () => {
            const x = results[Number(b.dataset.global)];
            $('#modal').close();
            setActive(x.p.id);
            if (x.d && x.p.kind !== 'archive') {
                selected = x.d.id;
                recordRecent(x.p, x.d);
                update();
            }
        });
    }
    $('#globalQuery').oninput = paint;
    paint();
}
