"use strict";

// Local metadata validator: preserve existing IDs and reject corrupt records.
function validateWorkspace(value) {
    const fail = message => { throw Error('Invalid local workspace: ' + message); };
    const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
    const string = x => typeof x === 'string';
    const optionalString = x => x == null || string(x);
    const optionalBool = x => x == null || typeof x === 'boolean';
    const id = x => string(x) && /^[A-Za-z0-9_-]{1,128}$/.test(x);
    const date = x => x == null || x === '' || (string(x) && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10) === x);
    if (!object(value) || !Array.isArray(value.projects) || !['dark','light'].includes(value.theme)) fail('workspace structure');
    if (!optionalString(value.lastBackupAt) || !optionalString(value.lastBackupConfirmedAt) || (value.lastBackupConfirmedAt != null && !Number.isFinite(Date.parse(value.lastBackupConfirmedAt))) || !optionalBool(value.backupDirty) || (value.recent != null && (!Array.isArray(value.recent) || value.recent.length > 10 || value.recent.some(x=>!string(x) || x.length>260)))) fail('workspace preferences');
    const packages = new Set(), files = new Set();
    for (const p of value.projects) {
        if (!object(p) || !id(p.id) || packages.has(p.id) || !string(p.name) || !p.name.trim() || !Array.isArray(p.docs) || !Array.isArray(p.deps) || !Array.isArray(p.activity)) fail('package structure');
        packages.add(p.id);
        if (p.kind != null && !['library','archive'].includes(p.kind)) fail('package kind');
        if (!optionalString(p.submittedAt)) fail('submission date');
        if (!date(p.due) || !['note','country','purposeType','purposeText'].every(k => optionalString(p[k]))) fail('package fields');
        if (!object(p.profile) || !['zip','separate','single'].includes(p.profile.format) || typeof p.profile.max !== 'number' || !Number.isFinite(p.profile.max) || p.profile.max <= 0 || !optionalString(p.profile.prefix) || !optionalBool(p.profile.pdfOnly)) fail('submission profile');
        const docs = new Set(), names = new Set();
        for (const d of p.docs) {
            if (!object(d) || !id(d.id) || docs.has(d.id) || !string(d.name) || !d.name.trim() || !date(d.expiry) || !optionalString(d.note) || !optionalBool(d.optional) || !optionalBool(d.includeExport) || !optionalBool(d.fileMissing) || !optionalString(d.waitReason) || !date(d.expected) || !optionalString(d.variantGroup) || !optionalString(d.variantKind) || !optionalString(d.versionOf) || !optionalString(d.outputName)) fail('document fields');
            docs.add(d.id);
            const name = d.name.normalize('NFC').trim().replace(/\s+/gu,' ').toLowerCase().normalize('NFC');
            if (names.has(name)) fail('duplicate document name');
            names.add(name);
            if (d.missingAttachments != null && (!Array.isArray(d.missingAttachments) || d.missingAttachments.some(x => !string(x) || !x.trim()))) fail('missing attachment history');
            if (d.file != null) {
                const f = d.file;
                if (!object(f) || !id(f.id) || files.has(f.id) || !string(f.name) || !f.name.trim() || !string(f.type) || !Number.isSafeInteger(f.size) || f.size < 0) fail('attachment metadata');
                if (f.sha256 != null && (typeof f.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(f.sha256))) fail("attachment SHA-256");
                files.add(f.id);
            }
            if (d.reviewedFileId != null && (!id(d.reviewedFileId) || d.reviewedFileId !== d.file?.id)) fail('review metadata');
        }
        for (const d of p.docs) if (d.versionOf) {
            const parent = p.docs.find(x=>x.id===d.versionOf);
            if (p.kind !== 'library' || !parent || parent===d || parent.versionOf) fail('invalid version link');
        }
        const edges = new Map([...docs].map(k => [k, []]));
        for (const e of p.deps) {
            if (!object(e) || !docs.has(e.parent) || !docs.has(e.child) || e.parent === e.child || edges.get(e.parent).includes(e.child)) fail('dependency');
            edges.get(e.parent).push(e.child);
        }
        // Iterative topological validation avoids recursion on imported graphs.
        const incoming = new Map([...docs].map(k => [k, 0]));
        for (const children of edges.values()) for (const child of children) incoming.set(child, incoming.get(child) + 1);
        const queue = [...docs].filter(k => incoming.get(k) === 0);
        for (let i = 0; i < queue.length; i++) for (const child of edges.get(queue[i])) {
            incoming.set(child, incoming.get(child) - 1);
            if (incoming.get(child) === 0) queue.push(child);
        }
        if (queue.length !== docs.size) fail('circular dependency');
        for (const a of p.activity) if (!object(a) || !string(a.at) || !string(a.text)) fail('activity');
    }
    if (value.active != null && !packages.has(value.active)) fail('active package');
    return value;
}
