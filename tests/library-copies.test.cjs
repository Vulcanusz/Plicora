const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const root = path.join(__dirname, '..');
(async () => {
    const blobs = new Map(), saved = new Map();
    let failPersist = false, failCleanup = false;
    const ctx = vm.createContext({
        Blob, Uint8Array, TextEncoder, structuredClone, crypto: webcrypto, btoa, atob, setTimeout, clearTimeout,
        document: {querySelector: () => ({})}, indexedDB: {open() {throw Error('Storage fixture');}},
        localStorage: {getItem: k => saved.get(k) ?? null, setItem(k,v) {if(failPersist) throw Error('Metadata write failed'); saved.set(k,v);}},
        render() {}, toast() {}, console,
        fixtureWrite: async entries => {for(const [id,b] of entries) {assert(!blobs.has(id)); blobs.set(id,b);}},
        fixtureRead: async id => blobs.get(id),
        fixtureRemove: async entries => {if(failCleanup) throw Error('Cleanup failed'); for(const [id] of entries) blobs.delete(id);}
    });
    const run = js => vm.runInContext(js,ctx);
    for (const name of ['utils','schema','storage','rules','operation','export','backup']) run(fs.readFileSync(path.join(root,'src',name+'.js'),'utf8'));
    run(`workspaceLockHeld = true; getFile = fixtureRead; readPersistentAttachment = fixtureRead; writeRestoreFiles = fixtureWrite; removeRestoreFiles = fixtureRemove; operationProgress = async()=>{}; let workspaceView, selected, query, filter, tab, lastCheck;`);
    const pass = s => console.log('PASS: '+s);
    async function doc(id,name,bytes,extra={}) {
        const blob = new Blob([bytes], {type:'application/pdf'}), fileId='f-'+id;
        blobs.set(fileId,blob);
        return {id,name,file:{id:fileId,name:name+'.pdf',type:blob.type,size:blob.size,sha256:await ctx.attachmentDigest(blob)},...extra};
    }
    const lib = (id,docs) => ({id,name:'My Documents',kind:'library',docs,deps:[],activity:[],profile:{format:'zip',max:25,prefix:'',pdfOnly:false}});
    const a = lib('lib1',[await doc('a','Passport','same',{expiry:'2030-01-01'}),await doc('v','Passport previous','old',{versionOf:'a'})]);
    const b = lib('lib2',[await doc('b','Passport','same',{expiry:'2030-01-01'}),await doc('w','Passport previous','old',{versionOf:'b'}),await doc('c','Diploma','unique')]);
    const c = lib('lib3',[await doc('d','Passport','different',{expiry:'2031-01-01'}),await doc('e','Passport previous','older',{versionOf:'d'}),await doc('g','Diploma','unique',{note:'translation note'})]);
    const app = {id:'app',name:'Application',docs:[await doc('app-doc','Passport','same')],deps:[],activity:[],profile:{format:'zip',max:25}};
    ctx.initial={projects:[a,b,c,app],active:'lib2',theme:'dark'};
    run('state=structuredClone(initial);persistWorkspace(state)');
    const snapshot=()=>JSON.parse(run('JSON.stringify(state)'));
    const before=snapshot();
    const plan=await ctx.planLibraryCombination(before);
    const result=JSON.parse(JSON.stringify(plan));
    const merged=result.next.projects.find(p=>p.kind==='library');
    assert.equal(result.next.projects.filter(p=>p.kind==='library').length,1);
    assert.equal(result.duplicates,2); assert.equal(merged.docs.length,6);
    assert.deepEqual(result.obsolete.sort(),['f-b','f-w']); assert.deepEqual(snapshot(),before);
    pass('overlapping libraries combine; only identical document family removed; planning does not mutate storage');
    assert(merged.docs.some(d=>d.name==='Passport (2)'&&d.expiry==='2031-01-01'));
    assert(merged.docs.some(d=>d.name==='Diploma (2)'&&d.note==='translation note'));
    assert(merged.docs.every(d=>!d.versionOf||merged.docs.some(parent=>parent.id===d.versionOf&&!parent.versionOf)));
    assert.equal(result.next.active,'lib1'); assert.deepEqual(result.next.projects.find(p=>p.id==='app'),app);
    pass('different files, notes, expiry and version links retained; application untouched');
    const lost=blobs.get('f-b'); blobs.delete('f-b');
    await assert.rejects(ctx.planLibraryCombination(before),/Cannot verify/); blobs.set('f-b',lost);
    const changed=new Blob(['DIFF'],{type:'application/pdf'}); blobs.set('f-b',changed);
    await assert.rejects(ctx.planLibraryCombination(before),/Cannot verify/); blobs.set('f-b',lost);
    pass('missing or corrupted duplicate bytes prevent cleanup');
    failPersist=true; await assert.rejects(ctx.commitRemoval(plan.next,plan.obsolete),/Metadata write failed/); failPersist=false;
    assert.deepEqual(snapshot(),before); assert(blobs.has('f-b')&&blobs.has('f-w'));
    pass('metadata failure leaves original libraries and files intact');
    await ctx.commitRemoval(plan.next,plan.obsolete);
    assert(!blobs.has('f-b')&&!blobs.has('f-w')); assert(blobs.has('f-app-doc'));
    assert.equal(snapshot().projects.filter(p=>p.kind==='library').length,1);
    assert.equal(await ctx.attachmentDigest(blobs.get('f-a')),a.docs[0].file.sha256);
    pass('cleanup commits metadata first and deletes only obsolete copy blobs');
    const backup=await ctx.prepareBackup();
    await ctx.commitRestore(ctx.prepareRestore(backup),'import');
    assert.equal(snapshot().projects.filter(p=>p.kind==='library').length,1);
    assert.equal(snapshot().projects.filter(p=>!p.kind).length,2);
    await ctx.commitRestore(ctx.prepareRestore(backup),'import');
    assert.equal(snapshot().projects.filter(p=>p.kind==='library').length,1);
    pass('repeated explicit imports skip identical library without changing package copy behavior');
    const changedBackup=structuredClone(backup);changedBackup.workspace.projects.find(p=>p.kind==='library').docs[0].note='distinct';
    await ctx.commitRestore(ctx.prepareRestore(changedBackup),'import');
    assert.equal(snapshot().projects.filter(p=>p.kind==='library').length,2);
    pass('import retains a genuinely different library snapshot');
    const secondPlan=await ctx.planLibraryCombination(snapshot());
    failCleanup=true;const warning=await ctx.commitRemoval(secondPlan.next,secondPlan.obsolete);failCleanup=false;
    assert.match(warning,/cleanup failed/i);assert.equal(snapshot().projects.filter(p=>p.kind==='library').length,1);
    for(const p of snapshot().projects) for(const d of p.docs) if(d.file) assert(blobs.has(d.file.id));
    pass('cleanup failure leaves merged library and all referenced files intact');
    const ui=fs.readFileSync(path.join(root,'src/ui.js'),'utf8');
    const features=fs.readFileSync(path.join(root,'src/workspace-features.js'),'utf8');
    assert(!ui.includes('class="crumb">Packages / ${esc(p.name)}'));
    for (const title of ['My Documents','Review Queue']) assert(!features.includes('class="crumb">'+title));
    assert(!features.includes('Required actions ordered by deadline and expiry.'));
    assert(features.includes('id="combineLibraries"'));
    pass('duplicate headings and generic descriptions removed; cleanup action wired');
})().catch(e=>{console.error(e);process.exitCode=1;});
