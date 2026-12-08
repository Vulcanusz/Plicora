'use strict';
// Workspace state, rendering and dialogs.
let workspaceView = 'package';
let tab = 'Documents', selected = null, filter = 'all', query = '', lastCheck = false, toastTimer, previewURL = null, activePdfPreview = null;
function toast(s, duration = 3600) {
    $('#toast').textContent = s;
    $('#toast').classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('#toast').classList.add('hidden'), duration);
}
function update() {
    const ok = save();
    render();
    if (!ok && $("#modal")?.open)
        throw Error("Changes could not be saved; previous metadata was restored.");
    return ok;
}
function setTab(t) {
    tab = t;
    lastCheck = false;
    render();
}
function setActive(id) {
    workspaceView = 'package';
    state.active = id;
    recordRecent(project());
    selected = null;
    query = '';
    filter = 'all';
    tab = 'Documents';
    lastCheck = false;
    update();
}
function showModal(title, body, action, label = 'Save') {
    const m = $('#modal');
    if (m.open)
        try {
            m.close();
        }
        catch {
            m.removeAttribute('open');
        }
    m.innerHTML = `<div id="modalForm"><div class="dialoghead"><h2>${esc(title)}</h2><button type="button" class="ghost" id="closeModal" aria-label="Close">×</button></div><div class="dialogbody">${body}</div><div id="modalProgress" role="status" aria-live="polite" class="sub" hidden></div><div id="modalError" class="modal-error" hidden></div><div class="dialogfoot"><button type="button" id="cancelModal">Cancel</button><button class="primary" type="button" id="confirmModal">${esc(label)}</button></div></div>`;
    const close = () => {
        try {
            m.close();
        }
        catch { }
        m.removeAttribute('open');
        m.classList.remove('fallback');
    };
    m.oncancel = e => {
        if ($('#confirmModal')?.disabled)
            e.preventDefault();
    };
    $('#closeModal').onclick = $('#cancelModal').onclick = () => {
        if (!$('#confirmModal')?.disabled)
            close();
    };
    const run = async () => {
        const btn = $('#confirmModal'), err = $('#modalError');
        if (btn.disabled)
            return;
        err.hidden = true;
        const f = new FormData();
        for (const el of m.querySelectorAll('input[name],textarea[name],select[name]')) {
            if (el.disabled)
                continue;
            if (el.required && !el.value.trim()) {
                err.textContent = 'Fill in all required fields.';
                err.hidden = false;
                el.focus();
                return;
            }
            if (el.type === 'checkbox' || el.type === 'radio') {
                if (el.checked)
                    f.append(el.name, el.value);
            }
            else
                f.append(el.name, el.value);
        }
        btn.disabled = true;
        try {
            if (await action(f) !== false && $('#confirmModal') === btn)
                close();
        }
        catch (e) {
            err.textContent = e.message || 'Operation failed.';
            err.hidden = false;
        }
        finally {
            btn.disabled = false;
        }
    };
    if (label === 'Close') {
        $('#closeModal').hidden = true;
        $('#cancelModal').hidden = true;
    }
    $('#confirmModal').onclick = run;
    $('#modalForm').onkeydown = e => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') {
            e.preventDefault();
            run();
        }
    };
    try {
        m.showModal();
    }
    catch {
        m.classList.add('fallback');
        m.setAttribute('open', '');
    }
    m.querySelector('input,textarea,select')?.focus();
}
function field(label, name, value = '', type = 'text', required = false) {
    return `<div class="field"><label for="f-${name}">${esc(label)}</label><input id="f-${name}" name="${name}" type="${type}" value="${esc(value)}" ${required ? 'required' : ''}></div>`;
}
let renderStatuses = new WeakMap();
function uiStatuses(p) {
    if (!renderStatuses.has(p))
        renderStatuses.set(p, dependencyStatuses(p));
    return renderStatuses.get(p);
}
function displayStatus(d, status) {
    const [name, color] = status;
    if (!d.file && d.waitReason)
        return ['Waiting', color];
    if (name === 'Reviewed')
        return ['Ready', color];
    if (name === 'Attachment missing from storage')
        return ['Missing', color];
    if (name === 'Dependency incomplete' || name === 'Circular or incomplete dependency')
        return ['Attached', color];
    return status;
}
function uiStatus(p, d) {
    return displayStatus(d, docStatus(p, d, uiStatuses(p)));
}
function render() {
    activePdfPreview?.destroy();
    activePdfPreview = null;
    renderStatuses = new WeakMap();
    showStorageStatus();
    document.body.classList.toggle('dark', state.theme === 'dark');
    $('#themeBtn').textContent = state.theme === 'dark' ? 'Light theme' : 'Dark theme';
    const activePackages = state.projects.filter(p => !p.kind);
    const archived = state.projects.filter(p => p.kind === 'archive');
    const navRow = p => `<button class="project ${workspaceView === 'package' && state.active === p.id ? 'active' : ''}" data-p="${esc(p.id)}"><span>${esc(p.name)}</span><small>${p.kind === 'archive' ? 'Submitted' : requiredProgress(p, uiStatuses(p)).join('/')}</small></button>`;
    $('#projectList').innerHTML = (activePackages.length ? activePackages.map(navRow).join('') : '<div class="sub" style="padding:8px 5px">No packages yet.</div>') + (archived.length ? '<div class="section-label" style="padding:12px 5px 4px">Archived</div>' + archived.map(navRow).join('') : '');
    document.querySelectorAll('[data-p]').forEach(b => b.onclick = () => setActive(b.dataset.p));
    $('#myDocuments').classList.toggle('primary', workspaceView === 'package' && project()?.kind === 'library');
    $('#reviewQueue').classList.toggle('primary', workspaceView === 'queue');
    const p = project();
    $('#footerRight').textContent = state.projects.filter(p => !p.kind).length + ' packages';
    if (previewURL) {
        URL.revokeObjectURL(previewURL);
        previewURL = null;
    }
    if (workspaceView === 'queue') {
        renderReviewQueue();
        return;
    }
    if (p?.kind === 'library') {
        renderMyDocuments(p);
        return;
    }
    if (p?.kind === 'archive') {
        renderArchived(p);
        return;
    }
    if (!p) {
        $('#main').innerHTML = `<div class="empty"><svg class="bigicon" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M5 11h15l5 5h18v24H5zM5 16h38M18 26h12M24 20v12"/></svg><h2>Create your first package.</h2><button class="primary" id="firstProject">+ New package</button> <button id="sampleProject">Try a sample</button></div>`;
        $('#firstProject').onclick = newProject;
        $('#sampleProject').onclick = createSamplePackage;
        return;
    }
    const req = p.docs.filter(d => !d.optional), done = req.filter(d => uiStatus(p, d)[1] === 'good').length;
    $('#main').innerHTML = `<div class="heading"><div><h1>${esc(p.name)}</h1><div class="sub">${req.length ? `${done} / ${req.length} required documents ready <span class="progress"><i style="width:${done / req.length * 100}%"></i></span>` : 'No requirements yet'}${p.due ? ' · Due: ' + esc(p.due) : ''}${p.country ? ' · ' + esc(countryNames.find(x => x[0] === p.country)?.[1] || p.country) : ''}</div></div><div class="row"><button id="editProject">Package details</button><button id="packageMore" aria-label="More package options">More</button></div></div><div class="tabs">${['Documents', 'Submission', ...(tab === 'Dependencies' ? ['Dependencies'] : []), ...(tab === 'Activity' ? ['Activity'] : [])].map(t => `<button data-tab="${t}" class="${tab === t ? 'active' : ''}">${t === 'Submission' ? 'Export' : t}</button>`).join('')}</div><div class="content" id="content"></div>`;
    document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => setTab(b.dataset.tab));
    $('#editProject').onclick = editProject;
    $('#packageMore').onclick = () => showPackageOptions(p);
    if (tab === 'Documents')
        renderDocs(p);
    else if (tab === 'Dependencies')
        renderDeps(p);
    else if (tab === 'Submission')
        renderDelivery(p);
    else
        renderHistory(p);
}
function showPackageOptions(p) {
    showModal('Package options', '<div class="field"><button id="manageDeps" type="button">Document dependencies</button></div><div class="field"><button id="packageActivity" type="button">Activity history</button></div><div class="field"><button id="deleteProject" type="button" class="ghost danger">Delete package</button></div>', () => { }, 'Close');
    $('#manageDeps').onclick = () => {
        $('#modal').close();
        setTab('Dependencies');
    };
    $('#packageActivity').onclick = () => {
        $('#modal').close();
        setTab('Activity');
    };
    $('#deleteProject').onclick = () => removeProject(p);
}
function documentRowsMarkup(p, rows) {
    return rows.map(x => {
        const [s, col] = uiStatus(p, x);
        return `<tr data-doc="${x.id}" tabindex="0" aria-label="${esc(x.name)}" style="cursor:pointer;${selected === x.id ? 'background:var(--soft)' : ''}"><td><strong style="font-weight:500">${esc(x.name)}</strong>${x.optional ? ' <small class="sub">(optional)</small>' : ''}<div class="sub">${esc(x.file?.name || (x.missingAttachments?.length ? 'Missing from previous backup: ' + x.missingAttachments.join(', ') : 'No file attached'))}</div></td><td><span class="status ${col}"><i class="dot"></i>${!x.file && x.waitReason ? 'Waiting' : s}</span></td><td>${esc(x.expiry || '—')}</td><td>${x.file ? fmt(x.file.size) : '—'}</td></tr>`;
    }).join('') || '<tr><td colspan="4" style="padding:34px 15px;color:var(--sub);text-align:center">' + (p.docs.length ? 'No documents match the filter.' : 'No documents yet. Add requirements or upload files.') + '</td></tr>';
}
function documentDetailMarkup(p, d) {
    return d ? `<div class="panel"><div class="row"><h3 class="grow" style="margin:0">Document details</h3><button class="ghost" id="closeDetail" aria-label="Close details">×</button></div><p><strong>${esc(d.name)}</strong></p><div class="kv"><span>Status</span><span class="${uiStatus(p, d)[1]}">${uiStatus(p, d)[0]}</span></div>${docStatus(p, d, uiStatuses(p))[0] !== uiStatus(p, d)[0] && !['Reviewed', 'Missing'].includes(docStatus(p, d, uiStatuses(p))[0]) ? `<p class="sub">${esc(docStatus(p, d, uiStatuses(p))[0])}</p>` : ''}${savedVersionNotice(p, d)}<div class="kv"><span>File</span><span style="overflow-wrap:anywhere">${esc(d.file?.name || '—')}</span></div><div class="kv"><span>Expiry</span><span>${esc(d.expiry || 'Not specified')}</span></div><div class="kv"><span>Requirement</span><span>${d.optional ? 'Optional' : 'Required'}</span></div>${d.missingAttachments?.length ? `<div class="notice">Missing from previous backup: ${esc(d.missingAttachments.join(', '))}</div>` : ''}${d.waitReason ? `<p class="sub">Waiting: ${esc(d.waitReason)}${d.expected ? ' · Expected ' + esc(d.expected) : ''}</p>` : ''}${d.note ? `<p class="sub" style="white-space:pre-wrap">${esc(d.note)}</p>` : ''}<div id="previewArea" style="margin:13px 0"></div>${d.file ? `<p class="sub">${!d.file.sha256 ? 'Legacy attachment: review again to establish a SHA-256 baseline.' : reviewed(d) ? 'Reviewed by you. Acceptance is not guaranteed.' : 'Check the file before marking it as reviewed.'}</p><button id="reviewDoc" style="margin-bottom:10px" ${reviewed(d) ? '' : 'class="primary"'}>${reviewed(d) && d.file.sha256 ? 'Undo review' : 'Mark as reviewed'}</button>` : ''}<div class="row"><button id="attach">${d.file ? 'Replace file' : 'Attach file'}</button><button id="editDoc">Edit details</button>${!d.file ? '<button id="useSaved">Use saved document</button><button id="waitingDoc">Waiting…</button>' : ''}${d.file ? '<button id="downloadDoc">Save file</button>' : ''}<details style="margin:8px 0"><summary>More actions</summary>${d.file ? '<button id="savePersonal">Save to My Documents</button>' : ''} <button id="removeDoc" class="ghost danger">Remove</button></details></div></div>` : '';
}
function renderDocs(p) {
    const c = $('#content');
    const rows = p.docs.filter(d => (!query || `${d.name} ${d.file?.name || ''} ${d.note}`.toLowerCase().includes(query.toLowerCase())) && (filter === 'all' || (filter === 'missing' ? uiStatus(p, d)[1] !== 'good' : uiStatus(p, d)[1] === 'good')));
    if (selected && !rows.some(x => x.id === selected))
        selected = null;
    const d = p.docs.find(x => x.id === selected);
    c.innerHTML = `<div class="toolbar"><button class="primary" id="addReq">+ Add requirements</button><button id="addFile">Upload files</button><input class="grow" id="search" placeholder="Filter this package" value="${esc(query)}" aria-label="Filter this package"><select id="filter" aria-label="Status filter"><option value="all">All</option><option value="missing">Needs attention</option><option value="ready">Ready</option></select></div><div class="${d ? 'split' : ''}"><div><div class="tablewrap"><table><thead><tr><th>Document</th><th>Status</th><th>Expiry</th><th>Size</th></tr></thead><tbody>${documentRowsMarkup(p, rows)}</tbody></table></div><div class="drop" id="drop">Drop files here or use Upload files.</div></div>${documentDetailMarkup(p, d)}</div>`;
    $('#addReq').onclick = addDocumentsMenu;
    const matches = matchingSaved(p);
    if (matches.length) {
        const div = document.createElement('div');
        div.className = 'notice';
        div.innerHTML = `${matches.length} matching saved document(s) <button id="useMatches" type="button">Choose saved documents</button>`;
        c.prepend(div);
        $('#useMatches').onclick = () => savedPicker();
    }
    $('#addFile').onclick = () => pickFiles();
    $('#filter').value = filter;
    // Keep the open preview only while its selected row is in the filtered list.
    const bindRows = () => c.querySelectorAll('[data-doc]').forEach(r => {
        r.onclick = () => {
            if (selected === r.dataset.doc)
                return;
            selected = r.dataset.doc;
            recordRecent(p, p.docs.find(d => d.id === selected));
            update();
        };
        r.onkeydown = e => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                r.click();
                $('#closeDetail')?.focus();
            }
        };
    });
    const refreshRows = () => {
        const rows = p.docs.filter(d => (!query || `${d.name} ${d.file?.name || ''} ${d.note || ''}`.toLowerCase().includes(query.toLowerCase())) && (filter === 'all' || (filter === 'missing' ? uiStatus(p, d)[1] !== 'good' : uiStatus(p, d)[1] === 'good')));
        if (selected && !rows.some(x => x.id === selected)) {
            selected = null;
            activePdfPreview?.destroy();
            activePdfPreview = null;
            if (previewURL) {
                URL.revokeObjectURL(previewURL);
                previewURL = null;
            }
            c.querySelector('#closeDetail')?.closest('.panel')?.remove();
            c.querySelector('.split')?.classList.remove('split');
        }
        c.querySelector('tbody').innerHTML = documentRowsMarkup(p, rows);
        bindRows();
    };
    $('#filter').onchange = e => {
        filter = e.target.value;
        refreshRows();
    };
    $('#search').oninput = e => {
        query = e.target.value;
        refreshRows();
    };
    bindRows();
    const drop = $('#drop');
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
    if (d) {
        $('#closeDetail').onclick = () => {
            selected = null;
            render();
        };
        $('#attach').onclick = () => pickFiles(d.id);
        $('#editDoc').onclick = () => editDoc(d.id);
        if ($('#useSaved'))
            $('#useSaved').onclick = () => savedPicker(d.id);
        if ($('#waitingDoc'))
            $('#waitingDoc').onclick = () => waitingDialog(p, d);
        if ($('#savePersonal'))
            $('#savePersonal').onclick = () => savePersonalDialog(p, d);
        if ($('#useNewVersion'))
            $('#useNewVersion').onclick = () => replaceWithCurrentVersion(p, d);
        $('#removeDoc').onclick = () => removeDoc(d.id);
        if (d.file) {
            $('#reviewDoc').onclick = async () => {
                try {
                    if (reviewed(d) && d.file.sha256) {
                        d.reviewedFileId = null;
                        lastCheck = false;
                        update();
                        return;
                    }
                    const file = d.file;
                    const blob = await getFile(file.id);
                    if (!await verifyAttachment(blob, file, true)) {
                        toast('File missing or inconsistent in local storage. Attach it again.');
                        return;
                    }
                    if (project() !== p || !p.docs.includes(d) || d.file !== file)
                        return;
                    const digest = await attachmentDigest(blob);
                    if (project() !== p || !p.docs.includes(d) || d.file !== file)
                        return;
                    d.file.sha256 = digest;
                    d.fileMissing = false;
                    d.reviewedFileId = d.file.id;
                    lastCheck = false;
                    log(p, 'Manually reviewed: ' + d.name);
                    update();
                }
                catch (error) {
                    toast(error.message);
                }
            };
            $('#downloadDoc').onclick = async () => {
                try {
                    const file = d.file, f = await getFile(file.id);
                    if (!f) {
                        toast('File missing from local storage. Attach it again.');
                        return;
                    }
                    if (await verifyAttachment(f, file).catch(() => false)) {
                        download(f, safeFilename(file.name));
                        return;
                    }
                    // Allow an explicit raw recovery copy, never a validated submission.
                    showModal('Recover unverified attachment', `<p>The stored bytes of ${esc(file.name)} could not be verified. This may be a legacy, oversized or damaged file. Save a recovery copy and inspect it independently. Do not discard your originals.</p><label><input type="checkbox" name="recover"> I understand this copy is unverified.</label>`, form => {
                        if (!form.has('recover'))
                            throw Error('Confirm that you accept an unverified recovery copy.');
                        download(f, 'UNVERIFIED-' + safeFilename(file.name));
                    }, 'Save recovery copy');
                }
                catch (error) {
                    toast(error.message);
                }
            };
            renderAttachmentPreview(d);
        }
    }
}
function renderAttachmentPreview(d) {
    const previewArea = $('#previewArea');
    const file = d.file;
    const isCurrent = () => previewArea === $('#previewArea') && d.file === file;
    previewArea.textContent = 'Checking attachment…';
    getFile(file.id).then(async (f) => {
        if (!isCurrent())
            return;
        if (!await verifyAttachment(f, file, true)) {
            if (isCurrent())
                previewArea.textContent = 'Attachment missing or inconsistent.';
            return;
        }
        if (!isCurrent())
            return;
        previewArea.replaceChildren();
        if (file.type === 'application/pdf' || (/\.pdf$/i.test(file.name) && file.type === 'application/octet-stream')) {
            activePdfPreview = mountPdfPreview(previewArea, f);
        }
        else if (file.type.startsWith('image/')) {
            previewURL = URL.createObjectURL(f);
            const el = document.createElement('img');
            el.className = 'preview';
            el.src = previewURL;
            el.title = d.name;
            el.onerror = () => {
                if (isCurrent())
                    previewArea.textContent = 'Image preview unavailable.';
            };
            previewArea.append(el);
        }
        else if (file.type.startsWith('text/') && f.size < 200000) {
            const text = await f.text();
            if (isCurrent())
                previewArea.textContent = text.slice(0, 1500);
        }
        else
            previewArea.textContent = 'Preview unavailable for this file type.';
    }).catch(() => {
        if (isCurrent())
            previewArea.textContent = 'Preview unavailable. Use Save file.';
    });
}
function renderDeps(p) {
    const byId = new Map(p.docs.map(d => [d.id, d]));
    $('#content').innerHTML = `<div class="toolbar"><button class="primary" id="addDep">+ Add dependency</button><span class="sub">Define a document that requires another document.</span></div><div class="panel"><h3>Dependencies</h3>${p.deps.length ? p.deps.map((x, i) => {
        const a = byId.get(x.parent), b = byId.get(x.child);
        return `<div class="dep"><div class="node">${esc(a?.name)}</div><span class="arrow">requires →</span><div class="node">${esc(b?.name)}</div><span class="status ${b ? uiStatus(p, b)[1] : 'bad'}"><i class="dot"></i>${b ? uiStatus(p, b)[0] : 'Missing'}</span><span style="flex:1"></span><button class="ghost danger" data-deldep="${i}">Remove</button></div>`;
    }).join('') : '<p class="sub">No dependencies yet. Set a document to require another document before its review is complete.</p>'}</div><div class="notice">Circular dependencies are blocked. Statuses update automatically.</div>`;
    $('#addDep').onclick = addDependency;
    document.querySelectorAll('[data-deldep]').forEach(b => b.onclick = () => {
        p.deps.splice(+b.dataset.deldep, 1);
        update();
    });
}
function submissionProfileMarkup(p) {
    return `<div class="panel"><h3>Export settings</h3><div class="field"><label for="format">Output format</label><select id="format"><option value="zip">ZIP archive</option><option value="separate">Separate files</option><option value="single">Single PDF (existing file)</option></select></div><div class="field"><label for="max">File size limit (MB)</label><input id="max" type="number" min="0.01" step="0.01" value="${esc(p.profile.max)}"></div><div class="field"><label for="prefix">Filename prefix (optional)</label><input id="prefix" value="${esc(p.profile.prefix)}" placeholder="Your prefix"></div><label><input id="pdfOnly" type="checkbox" ${p.profile.pdfOnly ? 'checked' : ''}> Accept PDF only</label><div class="line"></div><button class="primary" id="runCheck">Check files</button></div>`;
}
function exportSelectionMarkup(p) {
    const names = new Map(outputNames(p).map(x => [x.d.id, x.name]));
    return p.docs.map(d => `<div class="checkline"><input type="checkbox" aria-label="Export ${esc(d.name)}" data-export="${esc(d.id)}" ${d.file && (!d.optional || d.includeExport === true) ? 'checked' : ''} ${!d.file || !d.optional ? 'disabled' : ''}><div style="flex:1"><div>${esc(d.name)} ${d.optional ? '(optional)' : '(required)'}</div><div class="sub">${esc(uiStatus(p, d)[0])}${names.has(d.id) ? ' · ' + esc(names.get(d.id)) + ' · ' + fmt(d.file.size) : ''}${d.optional && d.file && !d.includeExport ? ' · Excluded from export' : ''}</div>${d.file && uiStatus(p, d)[1] !== 'good' ? '<div class="bad">Review, expiry or dependency needs attention.</div>' : ''}</div></div>`).join('') || '<p class="sub">No requirements yet.</p>';
}
function renderDelivery(p) {
    const rows = checks(p, uiStatuses(p));
    const out = outputNames(p);
    const total = out.reduce((a, x) => a + x.d.file.size, 0);
    $('#content').innerHTML = `<div class="split"><div>${submissionProfileMarkup(p)}<div class="panel" style="margin-top:14px"><h3>Files to include</h3><p class="sub">Required files are included automatically. Optional attachments are excluded unless you select them.</p>${exportSelectionMarkup(p)}<div class="kv"><span>Total file size</span><strong>${fmt(total)}</strong></div><p class="sub">Output filenames are normalized. Original files are unchanged.</p></div></div><div class="panel"><h3>Check & export</h3>${lastCheck ? rows.map(x => `<div class="checkline"><i class="dot ${x.ok ? 'good' : 'bad'}"></i><div><div>${esc(x.title)}</div><div class="sub">${esc(x.detail)}</div></div></div>`).join('') : '<p class="sub">Choose your export settings, then check the files.</p>'}<div class="line"></div><button class="primary" id="exportFiles" ${!lastCheck || !rows.every(x => x.ok) ? 'disabled' : ''}>${p.profile.format === 'zip' ? 'Download ZIP' : p.profile.format === 'single' ? 'Download PDF' : 'Download files'}</button> <button id="exportReport">Check report</button> <button id="archiveSubmission" ${!lastCheck || !rows.every(x => x.ok) ? 'disabled' : ''}>Archive submitted package</button><div class="notice">File checks do not guarantee acceptance. ZIP size may differ from the source total.</div></div></div>`;
    document.querySelectorAll('[data-export]').forEach(el => el.onchange = () => {
        const d = p.docs.find(x => x.id === el.dataset.export);
        if (d?.optional) {
            d.includeExport = el.checked;
            lastCheck = false;
            update();
        }
    });
    $('#format').value = p.profile.format;
    $('#format').onchange = e => {
        p.profile.format = e.target.value;
        lastCheck = false;
        update();
    };
    $('#max').onchange = e => {
        p.profile.max = Number(e.target.value);
        lastCheck = false;
        update();
    };
    $('#prefix').onchange = e => {
        p.profile.prefix = e.target.value;
        lastCheck = false;
        update();
    };
    $('#pdfOnly').onchange = e => {
        p.profile.pdfOnly = e.target.checked;
        lastCheck = false;
        update();
    };
    $('#runCheck').onclick = async () => {
        const button = $('#runCheck');
        button.disabled = true;
        const targets = p.docs.filter(d => d.file).map(d => ({ d, file: d.file }));
        const results = [];
        try {
            for (const { d, file } of targets)
                results.push({ d, file, valid: await verifyAttachment(await getFile(file.id), file) });
            // Do not apply stale results if a package, file or view changed during hashing.
            if (button !== $('#runCheck') || project() !== p || targets.some(({ d, file }) => !p.docs.includes(d) || d.file !== file))
                return;
            let absent = 0;
            for (const { d, file, valid } of results) {
                d.fileMissing = !valid;
                if (!valid || !file.sha256)
                    d.reviewedFileId = null;
                if (!valid)
                    absent++;
            }
            lastCheck = true;
            log(p, 'Submission check completed.');
            update();
            if (absent)
                toast(absent + ' files missing or inconsistent. Attach them again.');
        }
        catch (error) {
            toast(error.message);
        }
        finally {
            button.disabled = false;
        }
    };
    $('#exportFiles').onclick = () => showModal('Confirm export', `<p>Review exactly what will be exported. Original files stay unchanged.</p>${outputNames(p).map(x => `<div class="kv"><span>${esc(x.name)}</span><span>${fmt(x.d.file.size)}</span></div>`).join('')}${exportSizeWarning(includedDocs(p).reduce((sum, d) => sum + d.file.size, 0))}<p class="sub">${p.docs.filter(d => d.optional && !includedDocs(p).includes(d)).length} optional requirements excluded. Review is manual, not proof of authenticity or acceptance.</p>`, () => exportPackage(p), 'Export selected files');
    $('#archiveSubmission').onclick = () => archiveDialog(p);
    $('#exportReport').onclick = async () => {
        const button = $('#exportReport');
        button.disabled = true;
        try {
            const text = await report(p);
            download(new Blob([text], { type: 'text/plain;charset=utf-8' }), safeName(p.name) + '_validation.txt');
        }
        catch (error) {
            toast('Report not generated: ' + error.message);
        }
        finally {
            button.disabled = false;
        }
    };
}
function renderHistory(p) {
    $('#content').innerHTML = `<div class="panel"><h3>Activity history</h3>${p.activity.length ? p.activity.map(a => `<div class="kv"><span>${esc(a.text)}</span><span>${esc(new Date(a.at).toLocaleString('en-US'))}</span></div>`).join('') : '<p class="sub">No activity yet.</p>'}</div>`;
}
function settings() {
    showModal('Storage maintenance', '<h3>Storage maintenance</h3><p class="sub">Remove unreferenced local attachment copies only.</p><button type="button" id="cleanupOrphans">Clean unused attachments</button><div class="notice">Local storage is not encrypted. Keep independent backups.</div>', () => { }, 'Close');
    $('#cleanupOrphans').onclick = () => showModal('Clean unused attachments', '<p>Delete unreferenced attachment copies? Existing package attachments are not removed.</p>', async () => {
        const count = await purgeStartupOrphans();
        toast(count + ' unused attachments removed.');
    }, 'Clean');
}
// Optional, explicitly synthetic example; no documents are seeded on startup.
function createSamplePackage() {
    showModal('Try a sample', '<p>Create a fictional sample package with one synthetic text attachment and one missing requirement. No personal information is included.</p>', async () => {
        const blob = new Blob(['PLICORA SAMPLE — NOT A REAL DOCUMENT\nExample attachment for testing only.'], { type: 'text/plain' });
        const fileId = uid(), docId = uid(), id = uid();
        const p = {
            id, name: 'Sample — fictional application', docs: [{
                    id: docId, name: 'Example cover note', file: {
                        id: fileId, name: 'sample-note.txt', type: blob.type, size: blob.size
                    }, reviewedFileId: null, optional: false, expiry: '', note: 'Synthetic example only'
                }, {
                    id: uid(), name: 'Supporting document', file: null, optional: false, expiry: '', note: ''
                }], deps: [], activity: [], profile: {
                format: 'zip', max: 25, prefix: '', pdfOnly: false
            }
        };
        const next = { ...state, projects: [...state.projects, p], active: id };
        const warning = await commitAttachments(next, [[fileId, blob]], []);
        selected = null;
        tab = 'Documents';
        query = '';
        filter = 'all';
        lastCheck = false;
        render();
        toast(warning || 'Sample package created.');
    }, 'Create sample');
}
