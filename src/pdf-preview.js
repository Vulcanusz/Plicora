'use strict';

// Only local PDF.js assets; never hand a PDF URL, scripting manager, link
// service, annotation layer, or executable document action to the viewer.
const PDF_PREVIEW_TIMEOUT = 30000;
const PDF_PREVIEW_PIXELS = 8_000_000;
function pdfPreviewAssetRoot() {
    return new URL('vendor/pdfjs/', document.baseURI);
}
function pdfPreviewDeadline(promise, message, ms = PDF_PREVIEW_TIMEOUT) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(message)), ms);
    })]).finally(() => clearTimeout(timer));
}
function pdfPreviewError(error) {
    if (error?.name === 'PasswordException') return 'Password-protected PDF. Use Save file to unlock it in a trusted PDF reader.';
    if (error?.name === 'InvalidPDFException' || error?.name === 'FormatError') return 'This PDF is damaged or invalid. The original attachment is unchanged.';
    if (/timed out/i.test(error?.message || '')) return 'PDF preview timed out. Use Save file to inspect the original.';
    return 'PDF preview unavailable. ' + (error?.name === 'TypeError' ? 'The local PDF viewer may be missing or unable to start.' : 'The PDF could not be rendered.') + ' Use Save file to inspect the original.';
}
function pdfPreviewDimensions(page, zoom) {
    const base = page.getViewport({scale: zoom});
    if (!Number.isFinite(base.width) || !Number.isFinite(base.height) || base.width <= 0 || base.height <= 0 || Math.max(base.width, base.height) > 32768) throw Error('Invalid PDF page dimensions.');
    const ratio = Math.min(Math.max(1, globalThis.devicePixelRatio || 1), 2,
        Math.sqrt(PDF_PREVIEW_PIXELS / (base.width * base.height)), 4096 / Math.max(base.width, base.height));
    const viewport = page.getViewport({scale: zoom * ratio});
    return {viewport, width: Math.max(1, Math.floor(viewport.width)), height: Math.max(1, Math.floor(viewport.height)), cssWidth: Math.max(1, Math.round(base.width)), cssHeight: Math.max(1, Math.round(base.height))};
}
function mountPdfPreview(area, blob) {
    let disposed = false, task = null, worker = null, port = null, renderTask = null, currentCanvas = null, pdf = null;
    let pageNumber = 1, zoom = 1, busy = true, annotationMode;
    const status = document.createElement('div');
    status.className = 'sub pdf-preview-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const toolbar = document.createElement('div'); toolbar.className = 'pdf-preview-toolbar';
    const scroller = document.createElement('div'); scroller.className = 'pdf-preview-scroll';
    const pageLabel = document.createElement('span'); pageLabel.className = 'sub'; pageLabel.setAttribute('aria-live', 'polite');
    const zoomLabel = document.createElement('span'); zoomLabel.className = 'sub';
    function button(label, action, name) {
        const el = document.createElement('button'); el.type = 'button'; el.textContent = label; el.setAttribute('aria-label', name); el.onclick = action; return el;
    }
    const prev = button('‹', () => navigate(-1), 'Previous PDF page');
    const next = button('›', () => navigate(1), 'Next PDF page');
    const minus = button('−', () => changeZoom(-0.25), 'Zoom out PDF');
    const plus = button('+', () => changeZoom(0.25), 'Zoom in PDF');
    toolbar.append(prev, pageLabel, next, minus, zoomLabel, plus);
    area.replaceChildren(status, toolbar, scroller);
    const alive = () => !disposed && area.isConnected;
    function setStatus(text, failed = false) {
        if (!alive()) return;
        status.textContent = text; status.classList.toggle('bad', failed);
    }
    function syncControls() {
        prev.disabled = busy || !pdf || pageNumber <= 1;
        next.disabled = busy || !pdf || pageNumber >= pdf.numPages;
        minus.disabled = busy || !pdf || zoom <= 0.25;
        plus.disabled = busy || !pdf || zoom >= 3;
        pageLabel.textContent = pdf ? `${pageNumber} / ${pdf.numPages}` : '— / —';
        zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    }
    function clearCanvas(canvas) {
        if (!canvas) return;
        canvas.remove(); canvas.width = 0; canvas.height = 0;
    }
    function release() {
        // Cancel immediately; release the native worker even if PDF.js teardown
        // fails or waits on an unresponsive parser. No global worker state.
        const rendering = renderTask, loading = task, oldWorker = worker, oldPort = port, canvas = currentCanvas;
        renderTask = task = worker = port = currentCanvas = pdf = null;
        try { rendering?.cancel(); } catch { /* Already finished. */ }
        const teardown = Promise.resolve().then(() => loading?.destroy());
        pdfPreviewDeadline(teardown, 'PDF cleanup timeout.', 1000).catch(() => {}).finally(() => {
            try { oldWorker?.destroy(); } catch { /* Already destroyed. */ }
            try { oldPort?.terminate(); } catch { /* Already stopped. */ }
            clearCanvas(canvas);
        });
        // Remove the visible bitmap at once. Zero the backing buffer after the
        // cancelled render has settled or its worker is stopped.
        canvas?.remove();
    }
    function destroy() {
        if (disposed) return;
        disposed = true; release(); area.replaceChildren();
    }
    function fail(error) {
        if (!alive()) return;
        const message = pdfPreviewError(error);
        release(); busy = false; syncControls(); setStatus(message, true);
    }
    async function draw() {
        if (!alive() || !pdf) return;
        busy = true; syncControls(); setStatus(`Rendering page ${pageNumber}…`);
        let page;
        try {
            page = await pdfPreviewDeadline(pdf.getPage(pageNumber), 'PDF page load timed out.');
            if (!alive() || !pdf) return;
            const {viewport, width, height, cssWidth, cssHeight} = pdfPreviewDimensions(page, zoom);
            const canvas = document.createElement('canvas'); canvas.className = 'pdf-preview-page';
            canvas.width = width; canvas.height = height; canvas.style.width = `${cssWidth}px`; canvas.style.height = `${cssHeight}px`;
            canvas.setAttribute('aria-label', `PDF page ${pageNumber}`);
            const previous = currentCanvas; currentCanvas = canvas; clearCanvas(previous);
            scroller.replaceChildren(canvas);
            const context = canvas.getContext('2d', {alpha: false});
            if (!context) throw Error('Canvas unavailable.');
            renderTask = page.render({canvas, canvasContext: context, viewport, annotationMode, background: 'rgb(255,255,255)'});
            await pdfPreviewDeadline(renderTask.promise, 'PDF rendering timed out.');
            if (!alive() || !pdf) return;
            renderTask = null; canvas.dataset.rendered = 'true';
            setStatus(`Page ${pageNumber} of ${pdf.numPages}`);
            scroller.scrollTop = scroller.scrollLeft = 0;
        } catch (error) {
            if (alive()) fail(error);
        } finally {
            if (page) { try { page.cleanup(); } catch { /* Loading task owns remaining resources. */ } }
            if (alive()) { busy = false; syncControls(); }
        }
    }
    function navigate(delta) {
        if (busy || !pdf || !alive()) return;
        pageNumber = Math.max(1, Math.min(pdf.numPages, pageNumber + delta)); void draw();
    }
    function changeZoom(delta) {
        if (busy || !pdf || !alive()) return;
        zoom = Math.max(0.25, Math.min(3, zoom + delta)); void draw();
    }
    async function load() {
        try {
            const base = pdfPreviewAssetRoot();
            const lib = await pdfPreviewDeadline(import(new URL('build/pdf.mjs', base).href), 'Local PDF viewer load timed out.');
            if (!alive()) return;
            // Draw static annotation appearances (including saved form values)
            // only as pixels. No interactive HTML annotations or actions.
            annotationMode = lib.AnnotationMode.ENABLE;
            const data = new Uint8Array(await blob.arrayBuffer());
            if (!alive()) return;
            const workerURL = new URL('build/pdf.worker.mjs', base).href;
            // An explicit same-origin module worker avoids PDF.js creating a
            // cross-origin Blob wrapper for the custom Electron scheme.
            port = new Worker(workerURL, {type: 'module'});
            worker = lib.PDFWorker.create({port});
            const workerFailure = new Promise((_, reject) => {
                port.addEventListener('error', () => reject(Error('PDF worker failed to start.')), {once: true});
            });
            workerFailure.catch(() => {});
            // Race load failures immediately. A later worker crash is handled
            // by the per-page deadline; the rejection is already observed.
            task = lib.getDocument({data, worker, enableXfa: false,
                useWasm: false, disableWorkerRendering: true, disableFontFace: true,
                useWorkerFetch: false, useSystemFonts: true, stopAtErrors: true,
                disableRange: true, disableStream: true, disableAutoFetch: true,
                maxImageSize: 32_000_000, canvasMaxAreaInBytes: 32_000_000,
                cMapUrl: new URL('cmaps/', base).href, cMapPacked: true,
                standardFontDataUrl: new URL('standard_fonts/', base).href,
                wasmUrl: new URL('wasm/', base).href, iccUrl: new URL('iccs/', base).href});
            // Never prompt for or retain passwords in Plicora. Explicit error
            // state with the original-file recovery route instead.
            pdf = await pdfPreviewDeadline(Promise.race([task.promise, workerFailure]), 'PDF load timed out.');
            if (!alive()) { pdf = null; return; }
            // First page fits the inspector. Zoom controls then adjust relative
            // to the PDF's natural size in explicit 25% increments.
            const first = await pdfPreviewDeadline(pdf.getPage(1), 'PDF page load timed out.');
            if (!alive() || !pdf) return;
            const natural = first.getViewport({scale: 1});
            if (!Number.isFinite(natural.width) || natural.width <= 0) throw Error('Invalid PDF page dimensions.');
            zoom = Math.max(0.25, Math.min(1, (Math.max(80, area.clientWidth - 16)) / natural.width));
            first.cleanup();
            await draw();
        } catch (error) { if (alive()) fail(error); }
    }
    setStatus('Loading PDF…'); syncControls(); void load();
    return {destroy};
}
