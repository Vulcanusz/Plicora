const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/tauri-save.js'), 'utf8');
(async () => {
    let active = 0;
    let calls = [];
    let notices = [];
    let replies = ['completed', 'cancelled', new Error('disk full'), 'unknown'];
    const ctx = vm.createContext({ console: { error() {} }, Uint8Array, Blob, toast(message, duration) { notices.push([message, duration]); },
        __TAURI__: {core: {invoke: async (command, bytes, options) => {
            assert.equal(command, 'save_document');
            assert.equal(++active, 1, 'saves must be serialized');
            calls.push([Array.from(bytes), options.headers['x-file-name']]);
            await new Promise(resolve => setTimeout(resolve, 5));
            active--;
            const reply = replies.shift();
            if (reply instanceof Error) throw reply;
            return reply;
        }}} });
    vm.runInContext(source, ctx);
    let callbacks = [];
    const results = await Promise.all([0,1,2,3].map(() => ctx.plicoraDownloads.save(new Blob(['abc']), 'Türkçe.pdf', s => callbacks.push(s))));
    assert.deepEqual(results, ['completed','cancelled','interrupted','interrupted']);
    assert.deepEqual(callbacks, results);
    assert.equal(calls.length, 4);
    assert.deepEqual(notices, [
        ['File could not be saved: disk full', 15000],
        ['File could not be saved: Unexpected response from the native save command.', 15000],
    ]);
    console.log('PASS: native error details remain visible after completion callback');
    for (const [bytes, name] of calls) {
        assert.deepEqual(bytes, [97,98,99]);
        assert.equal(decodeURIComponent(name), 'Türkçe.pdf');
    }
    console.log('PASS: exact bytes and Unicode filename');
    console.log('PASS: queued native saves do not overlap');
    console.log('PASS: completed result forwarded once');
    console.log('PASS: cancellation never confirms backup');
    console.log('PASS: thrown and unknown native results fail closed');
    const plain = vm.createContext({});
    vm.runInContext(source, plain);
    assert.equal(plain.plicoraDownloads, undefined);
    console.log('PASS: adapter inactive outside Tauri');
})().catch(error => { console.error(error); process.exitCode = 1; });
