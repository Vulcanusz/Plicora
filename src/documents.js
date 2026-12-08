'use strict';

// Package editing, attachment mapping and dependencies.

function newProject() { showModal('New document package', field('Package name', 'name', '', 'text', true) + field('Due date (optional)', 'due', '', 'date') + `<div class="field"><label for="f-country">Destination country (optional)</label><select id="f-country" name="country">${countryOptions()}</select><p class="sub">For reference only. Does not change the document list.</p></div><div class="field"><label for="f-note">Notes</label><textarea id="f-note" name="note" rows="3" placeholder="What is this package for?"></textarea></div><label><input type="checkbox" name="recommend" checked> Choose requirements after creation</label>`, f => { const p = { id: uid(), name: f.get('name').trim(), due: f.get('due'), note: f.get('note'), country: f.get('country'), docs: [], deps: [], profile: { format: 'zip', max: 25, prefix: '', pdfOnly: false }, activity: [] }; if (!p.name)
    throw Error('Enter a package name.'); state.projects.push(p); log(p, 'Package created.'); setActive(p.id); if (f.has('recommend'))
    setTimeout(() => popularDialog('recommended'), 0); }, 'Create package'); }

function editProject() { const p = project(); showModal('Package details', field('Package name', 'name', p.name, 'text', true) + field('Due date', 'due', p.due, 'date') + `<div class="field"><label for="f-country">Destination country (optional)</label><select id="f-country" name="country">${countryOptions(p.country)}</select><p class="sub">For reference only. Does not change the document list.</p></div><div class="field"><label for="f-note">Notes</label><textarea id="f-note" name="note" rows="3">${esc(p.note)}</textarea></div>`, f => { p.name = f.get('name').trim(); p.due = f.get('due'); p.country = f.get('country'); p.note = f.get('note'); update(); }); }

function log(p, s) { p.activity.unshift({ at: new Date().toISOString(), text: s }); }

function newRequirement() { const p = project(); showModal('Add document requirement', field('Document name', 'name', '', 'text', true) + field('Expiry date (optional)', 'expiry', '', 'date') + '<div class="field"><label for="f-note">Notes / requirements</label><textarea id="f-note" name="note" rows="3" placeholder="Conditions for this document"></textarea></div><label><input type="checkbox" name="optional"> Optional document</label>', f => { const name = f.get('name').trim(); if (!name)
    return false; if (p.docs.some(d => normalizeName(d.name) === normalizeName(name)))
    throw Error('A matching requirement already exists.'); const d = { id: uid(), name, expiry: f.get('expiry'), note: f.get('note'), optional: f.has('optional'), file: null }; p.docs.push(d); selected = d.id; log(p, 'Requirement added: ' + name); update(); }, 'Add document'); }

function editDoc(id) { const p = project(), d = p.docs.find(x => x.id === id); if (!d)
    return; showModal('Document details', field('Document name', 'name', d.name, 'text', true) + field('Expiry date', 'expiry', d.expiry, 'date') + `<div class="field"><label for="f-note">Notes</label><textarea id="f-note" name="note" rows="3">${esc(d.note)}</textarea></div><label><input type="checkbox" name="optional" ${d.optional ? 'checked' : ''}> Optional document</label>`, f => { const name = f.get('name').trim(); if (!name)
    throw Error('Enter a document name.'); if (p.docs.some(x => x.id !== d.id && normalizeName(x.name) === normalizeName(name)))
    throw Error('A matching requirement already exists.'); if (name !== d.name || d.expiry !== f.get('expiry') || d.note !== f.get('note'))
    d.reviewedFileId = null; d.name = name; d.expiry = f.get('expiry'); d.note = f.get('note'); if (d.optional !== f.has('optional'))
    d.includeExport = false; d.optional = f.has('optional'); lastCheck = false; update(); }); }

let attachTarget = null;

function pickFiles(id = null) { attachTarget = id; $('#filePicker').multiple = !id; $('#filePicker').click(); }

async function addFiles(files, target) {
    const p = project();
    if (!p || !files.length)
        return;
    const opts = (file, i) => { const eligible=p.docs.filter(d=>!d.versionOf&&(p.kind!=='library'||!d.file)); const suggestion=target||suggestedTarget(p,file); const selectedId=eligible.some(d=>d.id===suggestion)?suggestion:(p.kind==='library'&&!p.docs.some(d=>normalizeName(d.name)===normalizeName(filenameStem(file.name)))?'new':''); return `<div class="field"><label for="map-${i}">${esc(file.name)} · ${fmt(file.size)}</label><select id="map-${i}" name="map-${i}"><option value="" ${!selectedId ? 'selected' : ''}>Choose a requirement…</option>${eligible.map(d => `<option value="${esc(d.id)}" ${selectedId === d.id ? 'selected' : ''}>${esc(d.name)}${d.file ? ' (replace attached file)' : ' (missing)'}</option>`).join('')}<option value="new" ${selectedId === 'new' ? 'selected' : ''}>${p.kind==='library'?'Save as new document':'Create new requirement'}</option><option value="skip">Skip this file</option></select></div>`; };
    showModal(p.kind==='library'?'Save documents':'Match files to requirements', `<p class="sub">${p.kind==='library'?'Choose names for reusable documents. To update a saved document, use New version.':'Choose a requirement or create a new one. Replacing a file resets its review. You can save reusable copies to My Documents later.'} Original files are unchanged.</p>${files.map(opts).join('')}${p.kind==='library'?'':'<label><input name="replace" type="checkbox"> Allow replacement of existing attachments if selected</label>'}`, async (form) => {
        const plans = files.map((file, i) => ({ file, dest: form.get('map-' + i) }));
        const seen = new Set();
        const names = new Set(p.docs.map(d => normalizeName(d.name)));
        for (const { file, dest } of plans) {
            if (!dest)
                throw Error('Choose a destination or Skip for every file.');
            if (dest === 'skip')
                continue;
            if (dest === 'new') {
                const key = normalizeName(filenameStem(file.name));
                if (names.has(key))
                    throw Error('A matching requirement already exists for ' + file.name + '. Select it instead.');
                names.add(key);
                continue;
            }
            if (seen.has(dest))
                throw Error('Choose only one file per requirement.');
            seen.add(dest);
            const d = p.docs.find(x => x.id === dest);
            if (!d)
                throw Error('Requirement no longer exists.');
            if (d.versionOf) throw Error('Previous versions cannot be replaced.');
            if (d.file && p.kind==='library') throw Error('Use New version to update a saved document.');
            if (d.file && !form.has('replace'))
                throw Error('Confirm replacement of existing attachments.');
        }
        // Stage the entire selection without mutating live metadata.
        const next = JSON.parse(JSON.stringify(state));
        const staged = next.projects.find(x => x.id === p.id);
        const entries = [], obsolete = [];
        let lastSelected = selected;
        for (const { file, dest } of plans) {
            if (dest === 'skip') continue;
            let d = staged.docs.find(x => x.id === dest);
            const id = uid();
            entries.push([id, file]);
            if (!d) {
                d = { id: uid(), name: filenameStem(file.name), expiry: '', note: '', optional: false, file: null };
                staged.docs.push(d);
            }
            if (d.file?.id) obsolete.push(d.file.id);
            d.file = { id, name: file.name, size: file.size, type: file.type || 'application/octet-stream' };
            d.reviewedFileId = null;
            d.fileMissing = false;
            d.includeExport = false;
            d.waitReason = ''; d.expected = '';
            // A successfully stored replacement resolves the missing attachment.
            delete d.missingAttachments;
            lastSelected = d.id;
            log(staged, 'File attached: ' + file.name + ' → ' + d.name);
        }
        if (!entries.length) return;
        const warning = await commitAttachments(next, entries, obsolete);
        selected = lastSelected;
        lastCheck = false;
        render();
        toast(warning || entries.length + (p.kind==='library'?' files saved.':' files attached. Review them before export.') + (!backupFits(state, state.projects) ? ' Back up each package separately.' : ''));
    }, 'Attach selected files');
}

$('#filePicker').onchange = async (e) => { await addFiles([...e.target.files], attachTarget); e.target.value = ''; attachTarget = null; };

async function removeDoc(id) {
    const p = project(), d = p.docs.find(x => x.id === id);
    if (!d) return;
    showModal('Remove document', `<p>“${esc(d.name)}” and its dependencies will be removed from this package. Your original file will not change.</p>`, async () => {
        const next = JSON.parse(JSON.stringify(state));
        const staged = next.projects.find(x => x.id === p.id);
        staged.docs = staged.docs.filter(x => x.id !== id);
        for (const x of staged.docs) if (x.versionOf === id) delete x.versionOf;
        staged.deps = staged.deps.filter(x => x.parent !== id && x.child !== id);
        log(staged, 'Document removed: ' + d.name);
        const warning = await commitRemoval(next, [d.file?.id]);
        selected = null; lastCheck = false; render();
        if (warning) toast(warning);
    }, 'Remove');
}

function removeProject(p) {
    showModal('Delete package', `<p>“${esc(p.name)}” and its local copies will be removed. This cannot be undone.</p>`, async () => {
        const next = JSON.parse(JSON.stringify(state));
        next.projects = next.projects.filter(x => x.id !== p.id);
        next.active = next.projects[0]?.id || null;
        const warning = await commitRemoval(next, p.docs.map(d => d.file?.id));
        selected = null; query = ''; filter = 'all'; tab = 'Documents'; lastCheck = false;
        render(); if (warning) toast(warning);
    }, 'Delete package');
}

function addDependency() { const p = project(); if (p.docs.length < 2) {
    toast('Create at least two requirements first.');
    return;
} const opts = p.docs.filter(d=>!d.versionOf).map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join(''); showModal('Create dependency', `<div class="field"><label for="f-parent">Document to prepare</label><select id="f-parent" name="parent">${opts}</select></div><div class="field"><label for="f-child">Required dependency</label><select id="f-child" name="child">${opts}</select></div><p class="sub">The first document requires the second to be reviewed and current.</p>`, f => { const parent = f.get('parent'), child = f.get('child'); if (parent === child || p.deps.some(d => d.parent === parent && d.child === child)) {
    toast('Choose a different, new dependency.');
    return false;
} if (dependencyReaches(p.deps, child, parent)) {
    toast('This dependency creates a cycle.');
    return false;
} p.deps.push({ parent, child }); update(); }, 'Add dependency'); }
