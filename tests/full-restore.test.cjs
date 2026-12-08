const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const root = path.join(__dirname, '..');
(async () => {
    const blobs = new Map(), stored = new Map();
    let failWrite = false, failPersist = false, failVerify = false, failCleanup = false;
    const ctx = vm.createContext({
        Blob, Uint8Array, TextEncoder, structuredClone, crypto: webcrypto, btoa, atob, setTimeout, clearTimeout,
        document: {querySelector: () => ({})}, indexedDB: {open() {throw Error('Test uses a storage fixture');}},
        localStorage: {getItem: k => stored.get(k) ?? null, setItem(k,v) {if(failPersist) throw Error('Metadata write failed'); stored.set(k,v);}},
        render() {}, toast() {}, console,
        fixtureWrite: async entries => {if(failWrite) throw Error('Write failed'); for(const [id,b] of entries) {assert(!blobs.has(id)); blobs.set(id,b);}},
        fixtureRead: async id => failVerify ? null : blobs.get(id),
        fixtureRemove: async entries => {if(failCleanup) throw Error('Cleanup failed'); for(const [id] of entries) blobs.delete(id);}
    });
    const run = js => vm.runInContext(js,ctx);
    for(const name of ['utils','schema','storage','rules','operation','export','backup']) run(fs.readFileSync(path.join(root,'src',name+'.js'),'utf8'));
    run(`workspaceLockHeld = true; getFile = fixtureRead; readPersistentAttachment = fixtureRead; writeRestoreFiles = fixtureWrite; removeRestoreFiles = fixtureRemove; operationProgress = async()=>{}; let workspaceView, selected, query, filter, tab, lastCheck;`);
    const payload = new Blob(['%PDF-1.4\n synthetic fixture'], {type:'application/pdf'});
    const hash = await ctx.attachmentDigest(payload);
    const make = (name,i) => ({id:'p'+i,name,docs:[{id:'d'+i,name:'PDF',file:{id:'f'+i,name:'Öğrenci.pdf',size:payload.size,type:payload.type,sha256:hash},reviewedFileId:i===1?null:'f'+i,optional:i===2,includeExport:i===2}],deps:[],activity:[],profile:{format:'zip',max:10}});
    ctx.initial = {projects:['C','A','B'].map(make),active:'p1',theme:'dark'};
    for(const p of ctx.initial.projects) blobs.set(p.docs[0].file.id,payload);
    run('state = structuredClone(initial); persistWorkspace(state)');
    const value = await ctx.prepareBackup();
    const snapshot = () => JSON.parse(run('JSON.stringify(state)'));
    const ids = () => snapshot().projects.flatMap(p=>p.docs.map(d=>d.file.id));
    const restore = (v=value,mode='replace') => ctx.commitRestore(ctx.prepareRestore(v),mode);
    const pass = s => console.log('PASS: '+s);
    assert.equal(value.scope,'full'); assert.equal((await ctx.prepareBackup('p0')).scope,'package'); pass('backup records full/package scope');
    await restore();
    assert.deepEqual(snapshot().projects.map(p=>p.name),['C','A','B']);
    assert.equal(snapshot().projects.find(p=>p.id===snapshot().active).name,'A');
    assert.equal(blobs.size,3); assert(!blobs.has('f0')); pass('full restore replaces 3 packages with 3; active package retained; old blobs removed');
    let [c,a,b]=snapshot().projects.map(p=>p.docs[0]);
    assert.equal(c.reviewedFileId,c.file.id); assert.equal(a.reviewedFileId,null); assert.equal(b.reviewedFileId,b.file.id); assert.equal(b.includeExport,true);
    for(const id of ids()) assert.equal(await ctx.attachmentDigest(blobs.get(id)),hash);
    pass('review and optional export state retained, unreviewed stays unreviewed, actual SHA-256 matches');
    await restore(); assert.equal(snapshot().projects.length,3); assert.equal(blobs.size,3); pass('repeated full restore does not duplicate packages or blobs');
    const old=structuredClone(value); delete old.scope; await restore(old); assert.equal(snapshot().projects.length,3); pass('older v2 backup can explicitly replace');
    const before=snapshot(); const oldIds=ids();
    const corrupt=structuredClone(value); corrupt.workspace.projects[1].docs[0].file.sha256='0'.repeat(64);
    await assert.rejects(restore(corrupt),/SHA-256 mismatch/); assert.deepEqual(snapshot(),before); assert.equal(blobs.size,3); pass('corrupted SHA-256 rejected before changes');
    for (const flag of ['write','verify','persist']) {
        failWrite=flag==='write'; failVerify=flag==='verify'; failPersist=flag==='persist';
        await assert.rejects(restore()); assert.deepEqual(snapshot(),before); assert.equal(blobs.size,3); for(const id of oldIds) assert(blobs.has(id));
        pass(flag+' failure keeps old metadata and files');
    }
    failWrite=failVerify=failPersist=false;
    const packageBackup=await ctx.prepareBackup(before.projects[0].id);
    await assert.rejects(restore(packageBackup),/Only complete workspace/); assert.deepEqual(snapshot(),before); pass('single-package backup cannot replace workspace');
    const incomplete=structuredClone(value); const missingDoc=incomplete.workspace.projects[0].docs[0]; missingDoc.missingAttachments=['Lost.pdf']; incomplete.incomplete=true; incomplete.missing=[{package:'C',document:'PDF',filename:'Lost.pdf',packageId:incomplete.workspace.projects[0].id,documentId:missingDoc.id}]; await assert.rejects(restore(incomplete),/Only complete workspace/); assert.deepEqual(snapshot(),before); pass('incomplete backup cannot remove current documents');
    const noHash=structuredClone(value); delete noHash.workspace.projects[0].docs[0].file.sha256; await restore(noHash); assert.equal(snapshot().projects[0].docs[0].reviewedFileId,null); pass('missing original SHA-256 never restores review');
    await restore(value,'import'); assert.equal(snapshot().projects.length,6); assert(snapshot().projects.slice(3).every(p=>p.docs.every(d=>!d.reviewedFileId))); pass('explicit import still adds copies and resets approvals');
    failCleanup=true; await restore(); assert.equal(snapshot().projects.length,3); for(const id of ids()) assert(blobs.has(id)); pass('cleanup failure after successful commit retains restored files');
})().catch(e=>{console.error(e);process.exitCode=1;});
