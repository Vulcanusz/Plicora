const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
(async () => {
    const config = JSON.parse(read('src-tauri/tauri.conf.json'));
    assert.equal(config.app.windows[0].dragDropEnabled, false);
    assert.equal(config.identifier, 'org.plicora.experimental');
    assert.equal(config.app.windows[0].useHttpsScheme, true);
    console.log('PASS: HTML5 drop configuration and existing storage origin');
    const state = {projects: [], backupDirty: true, lastBackupConfirmedAt: '2020-01-01T00:00:00.000Z'};
    let reply, received, pendingResolve, notices = [];
    const ctx = vm.createContext({
        state, Blob, Uint8Array, TextEncoder, $() {return {};}, console: {error() {}},
        ensureExportSize() {}, backupLimits() {return [0, 1000000];},
        toast(message, duration) {notices.push([message,duration]);},
        save() {return true;}, showStorageStatus() {},
        __TAURI__: {core: {invoke: async (command, bytes, options) => {
            assert.equal(command, 'save_document');
            received = Buffer.from(bytes);
            assert.equal(options.headers['x-file-name'], 'plicora-backup.json');
            if (reply instanceof Error) throw reply;
            if (reply === 'pending') return new Promise(resolve => {pendingResolve = resolve;});
            return reply;
        }}}
    });
    for (const name of ['src/tauri-save.js','src/export.js','src/backup.js']) vm.runInContext(read(name),ctx);
    const backup = {version: 2, workspace: {projects: []}, incomplete: false, missing: []};
    const start = () => ctx.downloadBackup(backup, true, JSON.stringify(state.projects));
    reply = 'cancelled';
    assert.equal(await start(), 'cancelled');
    assert.equal(state.lastBackupConfirmedAt,'2020-01-01T00:00:00.000Z');
    assert.equal(state.backupDirty,true);
    console.log('PASS: cancelled backup leaves status unchanged');
    reply = new Error('Move file to selected destination: Access denied');
    assert.equal(await start(),'interrupted');
    assert.equal(state.backupDirty,true);
    assert.equal(state.lastBackupConfirmedAt,'2020-01-01T00:00:00.000Z');
    assert.match(notices.at(-1)[0],/Access denied/);
    assert.equal(notices.at(-1)[1],15000);
    console.log('PASS: failed backup preserves status and shows failure reason');
    reply = 'pending';
    const result = start();
    while (!pendingResolve) await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.backupDirty,true);
    assert.equal(state.lastBackupConfirmedAt,'2020-01-01T00:00:00.000Z');
    pendingResolve('completed');
    assert.equal(await result,'completed');
    assert.equal(state.backupDirty,false);
    assert.notEqual(state.lastBackupConfirmedAt,'2020-01-01T00:00:00.000Z');
    assert.deepEqual(JSON.parse(received.toString()),backup);
    console.log('PASS: confirmation waits for native completion and bytes match');
    state.backupDirty=true;
    const previous = state.lastBackupConfirmedAt;
    pendingResolve=null;
    const changed=start();
    while (!pendingResolve) await new Promise(resolve => setImmediate(resolve));
    state.projects.push({id:'changed'});
    pendingResolve('completed');
    await changed;
    assert.equal(state.backupDirty,true);
    assert.equal(state.lastBackupConfirmedAt,previous);
    console.log('PASS: changed workspace does not confirm stale backup');
})().catch(error => {console.error(error); process.exitCode=1;});
