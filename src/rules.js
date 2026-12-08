'use strict';

// Pure document and submission checks. No content authentication.

function today() { const d = new Date(); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); }

function reviewed(d) { return !!d.file && d.reviewedFileId === d.file.id; }

// Evaluate leaves first, then propagate their status to dependants in O(V+E).
function dependencyStatuses(p) {
    const docs = new Map(p.docs.map(d => [d.id, d]));
    const pending = new Map(), parents = new Map(), blocked = new Set(), results = new Map();
    const date = today();
    for (const id of docs.keys()) { pending.set(id, 0); parents.set(id, []); }
    for (const {parent, child} of p.deps) {
        if (!docs.has(parent)) continue;
        if (!docs.has(child)) { blocked.add(parent); continue; }
        pending.set(parent, pending.get(parent) + 1);
        parents.get(child).push(parent);
    }
    const intrinsic = d => !d.file ? ['Missing','bad'] : d.fileMissing ? ['Attachment missing from storage','bad'] : d.expiry && d.expiry < date ? ['Expired','bad'] : !reviewed(d) ? ['Attached',''] : null;
    const queue = [...docs.keys()].filter(id => pending.get(id) === 0);
    for (let i = 0; i < queue.length; i++) {
        const id = queue[i];
        const status = intrinsic(docs.get(id)) || (blocked.has(id) ? ['Dependency incomplete','bad'] : ['Reviewed','good']);
        results.set(id, status);
        for (const parent of parents.get(id)) {
            if (status[1] !== 'good') blocked.add(parent);
            pending.set(parent, pending.get(parent)-1);
            if (pending.get(parent) === 0) queue.push(parent);
        }
    }
    // Cyclic or cycle-dependent nodes never pass, even if invalid data bypasses schema validation.
    for (const [id,d] of docs) if (!results.has(id)) results.set(id, intrinsic(d) || ['Circular or incomplete dependency','bad']);
    return results;
}
function docStatus(p, d, statuses = dependencyStatuses(p)) { return statuses.get(d?.id) || ['Missing','bad']; }
function numReady(p, statuses = dependencyStatuses(p)) { return p.docs.filter(d => docStatus(p,d,statuses)[1] === 'good').length; }
function dependencyReaches(deps, start, target) {
    const edges = new Map();
    for (const {parent,child} of deps) { if (!edges.has(parent)) edges.set(parent,[]); edges.get(parent).push(child); }
    const stack = [start], visited = new Set();
    while (stack.length) {
        const id = stack.pop();
        if (id === target) return true;
        if (visited.has(id)) continue;
        visited.add(id);
        for (const child of edges.get(id) || []) if (!visited.has(child)) stack.push(child);
    }
    return false;
}

function includedDocs(p) { return p.docs.filter(d => d.file && (!d.optional || d.includeExport === true)); }

// Document titles are not filenames. Preserve Unicode, punctuation and marks.
function normalizeName(n) { return String(n).normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase().normalize('NFC'); }

function filenameStem(n) { return String(n).replace(/\.[^.]+$/u, '') || String(n); }

function suggestedTarget(p, file) {
    const matches = p.docs.filter(d => !d.file && normalizeName(d.name) === normalizeName(filenameStem(file.name)));
    return matches.length === 1 ? matches[0].id : '';
}

function checks(p, statuses = dependencyStatuses(p)) {
    const byId = new Map(p.docs.map(d => [d.id,d]));
    const status = d => docStatus(p,d,statuses);
    const req = p.docs.filter(d => !d.optional), included = includedDocs(p);
    const ids = new Set(included.map(d => d.id));
    const total = included.reduce((a, d) => a + d.file.size, 0);
    const pdf = d => /\.pdf$/i.test(d.file?.name || '') && (!d.file.type || ['application/pdf', 'application/octet-stream'].includes(d.file.type));
    return [
        { ok: req.length > 0 && req.every(d => status(d)[1] === 'good'), title: 'Required documents reviewed', detail: req.length ? `${req.filter(d => status(d)[1] === 'good').length}/${req.length} manually reviewed and current` : 'Define at least one required document.' },
        { ok: included.length > 0, title: 'Files selected for export', detail: included.length + ' files' },
        { ok: included.every(d => status(d)[1] === 'good'), title: 'Included files reviewed and current', detail: included.filter(d => status(d)[1] !== 'good').map(d => d.name + ': ' + status(d)[0]).join('; ') || 'No incomplete included attachments' },
        { ok: p.deps.every(x => !ids.has(x.parent) || ids.has(x.child) && status(byId.get(x.child))[1] === 'good'), title: 'Dependencies included', detail: 'Dependencies of included files must also be selected and reviewed.' },
        { ok: total <= p.profile.max * 1048576 && p.profile.max > 0, title: 'Source files within size limit', detail: fmt(total) + ' / ' + p.profile.max + ' MB' },
        { ok: (!p.profile.pdfOnly && p.profile.format !== 'single') || included.every(pdf), title: 'File type rules', detail: p.profile.pdfOnly || p.profile.format === 'single' ? 'PDF filename / MIME check only' : 'All formats accepted' },
        { ok: true, title: 'Due date', detail: p.due ? (p.due < today() ? 'Warning: deadline passed — ' : '') + p.due : 'No date specified' },
        ...(p.profile.format === 'single' ? [{ ok: included.length === 1 && included.every(pdf), title: 'Single PDF export', detail: 'One existing PDF only; merging is not supported.' }] : [])
    ];
}
