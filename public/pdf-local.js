'use strict';

(() => {
  let ready;
  let customFile = null;
  let customUrl = null;
  let customSaved = false;
  let customWrite = Promise.resolve();
  let selection = 0;

  function openDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('textbook-workspace-pdf', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('book');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('PDF storage is blocked'));
    });
  }

  async function withBookStore(mode, work) {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction('book', mode);
        const result = work(transaction.objectStore('book'));
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }

  function updateControls() {
    const chooser = document.getElementById('local-pdf-button');
    if (chooser) {
      chooser.textContent = customFile ? 'Change PDF' : 'Open PDF';
      chooser.title = customFile?.name || 'Open a textbook PDF from this device';
    }
    const reset = document.getElementById('online-pdf-button');
    if (reset) reset.hidden = !customFile;
    const status = document.getElementById('pdf-device-status');
    if (!status) return;
    let message = '';
    if (customFile) {
      message = customSaved ? 'Using your saved PDF' : 'Using your PDF for this visit';
    }
    status.hidden = !message;
    if (status.textContent !== message) status.textContent = message;
  }

  function selectCustom(file, saved) {
    if (customUrl) URL.revokeObjectURL(customUrl);
    customFile = file;
    customUrl = file ? URL.createObjectURL(file) : null;
    customSaved = saved;
    updateControls();
  }

  function prepare() {
    if (ready) return ready;
    ready = withBookStore('readonly', store => store.get('pdf'))
      .then(custom => {
        if (custom.result instanceof Blob && custom.result.size) selectCustom(custom.result, true);
        else updateControls();
      })
      .catch(() => {});
    return ready;
  }

  function applyCustom(file) {
    selectCustom(file, false);
    window.dispatchEvent(new Event('textbook-pdf-change'));
    customWrite = customWrite.then(async () => {
      await withBookStore('readwrite', store => file ? store.put(file, 'pdf') : store.delete('pdf'));
      if (file === customFile) {
        customSaved = !!file;
        updateControls();
      }
    }).catch(() => {});
  }

  window.textbookPdfBook = {
    prepare,
    get customUrl() { return customUrl; },
  };

  const observer = new MutationObserver(mount);
  observer.observe(document.documentElement, { childList: true, subtree: true });

  function mount() {
    const link = document.getElementById('pdf-full');
    if (!link || document.getElementById('local-pdf-button')) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/pdf,.pdf';
    input.hidden = true;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'local-pdf-button';
    button.className = 'tiny-button';
    button.onclick = () => input.click();
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.id = 'online-pdf-button';
    reset.className = 'tiny-button';
    reset.textContent = 'Default PDF';
    reset.onclick = () => {
      selection++;
      applyCustom(null);
    };
    input.onchange = async () => {
      await ready;
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      const request = ++selection;
      if (file.size > 50 * 1024 * 1024) {
        alert('Choose a PDF smaller than 50 MB.');
        return;
      }
      const signature = new TextDecoder().decode(await file.slice(0, 5).arrayBuffer());
      if (request !== selection) return;
      if (signature !== '%PDF-') {
        alert('Choose a valid PDF file.');
        return;
      }
      applyCustom(file);
    };
    link.before(button, reset, input);
    updateControls();
    observer.disconnect();
  }

  mount();
})();
