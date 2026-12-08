"use strict";

// Only the experimental build loads this bridge.
(() => {
    const invoke = globalThis.__TAURI__?.core?.invoke;
    if (typeof invoke !== 'function') return;
    let pending = Promise.resolve();
    const adapter = {
        // backup.js tests for a native completion bridge. This variant calls
        // the completion callback directly rather than watching a blob URL.
        watch() {},
        save(blob, name, onResult) {
            const task = pending.then(async () => {
                let result = 'interrupted';
                let detail = '';
                try {
                    const bytes = new Uint8Array(await blob.arrayBuffer());
                    const native = await invoke('save_document', bytes, {
                        headers: { 'x-file-name': encodeURIComponent(name) },
                    });
                    if (native === 'completed' || native === 'cancelled') result = native;
                    else detail = 'Unexpected response from the native save command.';
                } catch (error) {
                    console.error('Native save failed:', error);
                    detail = String(error?.message || error || 'Unknown native error').slice(0, 300);
                }
                if (onResult) onResult(result);
                if (result === 'interrupted') toast('File could not be saved: ' + (detail || 'Unknown error'), 15000);
                else if (!onResult && result === 'cancelled') toast('Save cancelled.');
                else if (!onResult && result === 'completed') toast('File saved.');
                return result;
            });
            pending = task.catch(() => {});
            return task;
        },
    };
    globalThis.plicoraDownloads = adapter;
})();
