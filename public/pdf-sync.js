const pdfjsBase = new URL('./vendor/pdfjs/', import.meta.url).href;
const pdfTimeout = 20000;
let library;

function pdfjs() {
  library ??= import(pdfjsBase + 'build/pdf.min.mjs').then(pdf => {
    pdf.GlobalWorkerOptions.workerSrc = pdfjsBase + 'build/pdf.worker.min.mjs';
    return pdf;
  }).catch(error => {
    library = undefined;
    throw error;
  });
  return library;
}

// PDF.js can split a heading, caption, or equation number across text items.
function textRows(items, viewport, transform) {
  const rows = [];
  for (const item of items) {
    if (!item.str?.trim()) continue;
    const [, , c, d, left, baseline] = transform(viewport.transform, item.transform);
    const height = Math.hypot(c, d);
    const right = left + item.width * viewport.scale;
    const box = { left, right, baseline, height, text: item.str };
    const row = rows.find(existing => Math.abs(existing.baseline - baseline) <= 2);
    if (row) row.boxes.push(box);
    else rows.push({ baseline, boxes: [box] });
  }
  return rows.sort((a, b) => a.baseline - b.baseline).map(row => {
    const boxes = row.boxes.sort((a, b) => a.left - b.left);
    return {
      text: boxes.map(box => box.text).join(' ').normalize('NFKC').replace(/\s+/g, ' ').trim(),
      compact: boxes.map(box => box.text).join('').replace(/\s+/g, ''),
      right: Math.max(...boxes.map(box => box.right)),
      height: Math.max(...boxes.map(box => box.height)),
      baseline: row.baseline,
    };
  });
}

function compactText(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

export function findPassageTop(items, viewport, transform, target) {
  const anchor = compactText(target.anchor);
  if (target.id == null && !anchor) return null;
  const rows = textRows(items, viewport, transform);
  const bodyRows = rows.filter(row => row.baseline > viewport.height * .115);
  const id = String(target.id ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const endId = '(?![A-Za-z0-9]|[.-][A-Za-z0-9])';
  const patterns = {
    section: new RegExp('^' + id + '(?=\\s|$)'),
    exercise: new RegExp('^Ex(?:ercise)?\\.?' + id + endId, 'i'),
    figure: new RegExp('^FIGURE' + id + endId, 'i'),
    algorithm: new RegExp('^ALGORITHM' + id + endId, 'i'),
    equation: new RegExp('\\(' + id + '\\)$'),
    table: new RegExp('^TABLE' + id + endId, 'i'),
  };
  const match = patterns[target.kind];
  let candidates = anchor ? bodyRows.filter(row => compactText(row.compact).includes(anchor)) : [];
  if (!candidates.length && match && id) {
    candidates = bodyRows.filter(row => {
      if (target.kind === 'section') {
        return row.height >= 10 && (target.heading
          ? compactText(row.compact) === compactText(target.heading)
          : match.test(row.text));
      }
      if (target.kind === 'equation') return row.right > viewport.width * .7 && match.test(row.compact);
      return match.test(row.compact);
    });
  }
  if (!candidates.length && anchor) candidates = rows.filter(row => compactText(row.compact).includes(anchor));
  if (target.kind === 'section') candidates.sort((a, b) => b.height - a.height);
  if (target.kind === 'equation') candidates.sort((a, b) => b.right - a.right);
  if (!candidates.length) return null;
  const { baseline, height } = candidates[0];
  return Math.max(0, baseline - height - 4) / viewport.height;
}

const pageGap = 12;
const pageInset = 8;
const maxPageWidth = 850;
const minZoom = .5;
const maxZoom = 2.5;
const zoomStep = .25;
const maxCanvasPixels = 6_000_000;

export function pageAtOffset(offset, stride, total) {
  return Math.max(1, Math.min(total, Math.floor(offset / stride) + 1));
}

export class TextbookViewer {
  constructor(pane, onPageChange) {
    this.scroll = pane.querySelector('#pdf-scroll');
    this.paper = pane.querySelector('#pdf-paper');
    this.frame = pane.querySelector('#pdf-viewer');
    this.status = pane.querySelector('#pdf-status');
    this.fallbackControls = pane.querySelector('#pdf-fallback-controls');
    this.zoomOut = pane.querySelector('#pdf-zoom-out');
    this.zoomFit = pane.querySelector('#pdf-zoom-fit');
    this.zoomIn = pane.querySelector('#pdf-zoom-in');
    this.zoom = 1;
    this.zoomOut.addEventListener('click', () => this.setZoom(this.zoom - zoomStep));
    this.zoomFit.addEventListener('click', () => this.setZoom(1));
    this.zoomIn.addEventListener('click', () => this.setZoom(this.zoom + zoomStep));
    this.onPageChange = onPageChange;
    this.sequence = 0;
    this.slots = [];
    this.renders = new Map();
    this.scroll.addEventListener('scroll', () => this.queueVisiblePages(), { passive: true });
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.scroll);
  }

  clearBook() {
    this.sequence++;
    this.target = null;
    this.waitingForWidth = false;
    this.resetBook(null);
    this.scroll.hidden = true;
    this.frame.removeAttribute('src');
  }

  show({ source, fallback, target }) {
    this.sequence++;
    this.target = target;
    this.fallbackUrl = fallback;
    if (this.source !== source) this.resetBook(source);
    if (this.fallback) {
      this.showFallback();
      return;
    }
    this.scroll.hidden = false;
    this.jump();
  }

  resetBook(source) {
    this.source = source;
    this.documentVersion = (this.documentVersion ?? 0) + 1;
    this.releasePages();
    this.documentTask?.destroy().catch(() => {});
    this.documentTask = null;
    this.read = null;
    this.document = null;
    this.slots = [];
    this.reported = null;
    this.targetNumber = null;
    this.fallback = false;
    this.paper.hidden = true;
    this.paper.replaceChildren();
    this.frame.hidden = true;
    this.fallbackControls.hidden = true;
    this.updateZoomControls();
  }

  async load(source) {
    const version = this.documentVersion;
    const pdf = await pdfjs();
    if (version !== this.documentVersion) throw new Error('PDF changed');
    const task = pdf.getDocument({
      url: source,
      withCredentials: source.startsWith('/'),
      isEvalSupported: false,
      standardFontDataUrl: pdfjsBase + 'standard_fonts/',
      wasmUrl: pdfjsBase + 'wasm/',
    });
    this.documentTask = task;
    let timeout;
    try {
      const book = await Promise.race([
        task.promise,
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('PDF timed out')), pdfTimeout); }),
      ]);
      const pageLabels = await book.getPageLabels().catch(() => null);
      return { book, pageLabels, pdf };
    } catch (error) {
      task.destroy().catch(() => {});
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  showFallback() {
    this.fallback = true;
    this.releasePages();
    this.scroll.hidden = true;
    this.paper.hidden = true;
    this.frame.hidden = false;
    this.frame.src = this.fallbackUrl;
    this.status.textContent = 'Using the browser’s PDF viewer.';
    this.fallbackControls.hidden = false;
    this.updateZoomControls();
  }

  setZoom(zoom) {
    if (!this.document || this.fallback || this.scroll.clientWidth <= 2 * pageInset) return;
    const next = Math.max(minZoom, Math.min(maxZoom, zoom));
    if (next === this.zoom) return;
    this.zoom = next;
    this.layoutPages(this.scroll.clientWidth);
    this.updateZoomControls();
  }

  updateZoomControls() {
    const available = !!this.document && !this.fallback;
    this.zoomOut.disabled = !available || this.zoom <= minZoom;
    this.zoomFit.disabled = !available;
    this.zoomIn.disabled = !available || this.zoom >= maxZoom;
    const percent = Math.round(this.zoom * 100) + '%';
    this.zoomFit.textContent = percent;
    this.zoomFit.setAttribute('aria-label', 'Fit width. Current PDF zoom ' + percent);
  }

  resize() {
    const width = this.scroll.clientWidth;
    if (width <= 16 || this.fallback || !this.target) return;
    if (this.waitingForWidth) this.jump();
    if (this.document) this.layoutPages(width);
  }

  layoutPages(width) {
    const fitWidth = Math.min(width - 2 * pageInset, maxPageWidth);
    const pageWidth = Math.round(fitWidth * this.zoom);
    let position;
    let horizontalCenter;
    if (pageWidth !== this.pageWidth) {
      position = this.stride ? this.scroll.scrollTop / this.stride : 0;
      if (this.pageWidth) {
        const oldInset = Math.max(pageInset, (width - this.pageWidth) / 2);
        horizontalCenter = (this.scroll.scrollLeft + width / 2 - oldInset) / this.pageWidth;
      }
      this.releasePages();
      this.pageWidth = pageWidth;
      this.pageHeight = Math.ceil(pageWidth * this.pageRatio);
      this.stride = this.pageHeight + pageGap;
      this.paper.style.setProperty('--pdf-page-width', pageWidth + 'px');
      this.paper.style.setProperty('--pdf-page-height', this.pageHeight + 'px');
      this.paper.style.setProperty('--pdf-page-gap', pageGap + 'px');
    }
    this.paper.style.paddingBottom = Math.max(0, this.scroll.clientHeight - this.pageHeight - pageInset) + 'px';
    if (position) this.scroll.scrollTop = position * this.stride;
    if (horizontalCenter !== undefined) {
      const newInset = Math.max(pageInset, (width - pageWidth) / 2);
      this.scroll.scrollLeft = newInset + horizontalCenter * pageWidth - width / 2;
    }
    this.queueVisiblePages();
  }

  preparePages(pdfDocument, sampleViewport) {
    this.document = pdfDocument;
    this.pageRatio = sampleViewport.height / sampleViewport.width;
    this.pageWidth = null;
    this.stride = null;
    this.slots = Array.from({ length: pdfDocument.book.numPages }, () => {
      const slot = document.createElement('div');
      slot.className = 'pdf-page';
      return slot;
    });
    this.paper.replaceChildren(...this.slots);
    this.layoutPages(this.scroll.clientWidth);
    this.paper.hidden = false;
    this.updateZoomControls();
  }

  async jump() {
    if (this.scroll.clientWidth <= 16) {
      this.waitingForWidth = true;
      return;
    }
    this.waitingForWidth = false;
    const sequence = ++this.sequence;
    const { target, source } = this;
    const alreadyOpen = !!this.document;
    const startPosition = alreadyOpen ? this.scroll.scrollTop / this.stride : 0;
    this.status.textContent = this.read ? 'Finding passage…' : 'Loading textbook…';
    try {
      this.read ??= this.load(source);
      const pdfDocument = await this.read;
      if (sequence !== this.sequence) return;
      const { book, pdf } = pdfDocument;
      const number = Math.max(1, Math.min(book.numPages, target.pdfPage ?? 1));
      const page = await book.getPage(number);
      if (sequence !== this.sequence) return;
      const unitViewport = page.getViewport({ scale: 1 });
      const hasPassage = target.id != null || !!target.anchor;
      const content = hasPassage ? await page.getTextContent().catch(() => null) : null;
      if (sequence !== this.sequence) return;
      // The reader can keep scrolling while text for a new jump is loading.
      if (alreadyOpen && Math.abs(this.scroll.scrollTop - startPosition * this.stride) > 2) {
        this.status.textContent = '';
        return;
      }
      if (this.scroll.clientWidth <= 16) {
        this.waitingForWidth = true;
        return;
      }
      if (!this.document) this.preparePages(pdfDocument, unitViewport);
      this.targetNumber = number;
      this.reported = null;
      const passageTop = content ? findPassageTop(content.items, unitViewport, pdf.Util.transform, target) : null;
      const viewport = this.pageViewport(unitViewport, page);
      const passageOffset = passageTop === null ? 0 : Math.max(0, passageTop * viewport.height - 55);
      this.scroll.scrollTop = (number - 1) * this.stride + passageOffset;
      if (target.id) this.scroll.scrollLeft = Math.max(0,
        (this.pageWidth + 2 * pageInset - this.scroll.clientWidth) / 2);
      this.updateVisiblePages();
      this.status.textContent = hasPassage && passageTop === null
        ? 'Page opened. The passage could not be matched in this PDF.'
        : '';
    } catch {
      if (sequence === this.sequence) this.showFallback();
    }
  }

  queueVisiblePages() {
    if (this.scrollFrame != null) return;
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = null;
      this.updateVisiblePages();
    });
  }

  updateVisiblePages() {
    if (!this.document || this.fallback || this.scroll.hidden || !this.scroll.clientHeight) return;
    const { book, pageLabels } = this.document;
    const total = book.numPages;
    const offset = this.scroll.scrollTop;
    const first = pageAtOffset(offset, this.stride, total);
    const last = pageAtOffset(offset + this.scroll.clientHeight, this.stride, total);
    const atTarget = first === this.targetNumber;
    if (first !== this.reported?.number || atTarget !== this.reported.atTarget) {
      const label = pageLabels?.[first - 1] ?? (atTarget && this.target?.page != null ? String(this.target.page) : '');
      this.reported = { number: first, total, label, atTarget };
      this.onPageChange?.(this.reported);
    }

    const start = Math.max(1, first - 1);
    const end = Math.min(total, last + 1);
    this.releasePages(number => number < start || number > end);
    for (let number = start; number <= end; number++) {
      if (!this.renders.has(number)) this.renderPage(number);
    }
  }

  releasePages(shouldRelease = () => true) {
    for (const [number, render] of this.renders) {
      if (!shouldRelease(number)) continue;
      this.renders.delete(number);
      render.task?.cancel();
      this.slots[number - 1]?.replaceChildren();
    }
  }

  pageViewport(unitViewport, page) {
    const scale = Math.min(this.pageWidth / unitViewport.width, this.pageHeight / unitViewport.height);
    return page.getViewport({ scale });
  }

  async renderPage(number) {
    const render = {};
    this.renders.set(number, render);
    const slot = this.slots[number - 1];
    try {
      const page = await this.document.book.getPage(number);
      if (this.renders.get(number) !== render) return;
      const viewport = this.pageViewport(page.getViewport({ scale: 1 }), page);
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2,
        Math.sqrt(maxCanvasPixels / (viewport.width * viewport.height)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width * pixelRatio);
      canvas.height = Math.round(viewport.height * pixelRatio);
      canvas.style.width = viewport.width + 'px';
      canvas.style.height = viewport.height + 'px';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', 'Textbook PDF, page ' + number);
      render.task = page.render({
        canvas,
        canvasContext: canvas.getContext('2d'),
        viewport,
        transform: pixelRatio === 1 ? undefined : [pixelRatio, 0, 0, pixelRatio, 0, 0],
      });
      await render.task.promise;
      if (this.renders.get(number) === render) slot.replaceChildren(canvas);
    } catch {
      if (this.renders.get(number) === render) slot.textContent = 'Could not render page ' + number + '.';
    }
  }
}
