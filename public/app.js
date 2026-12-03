'use strict';

const icon = (name, n=16) => {
 const icons={
  book:'<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18"/>',
  code:'<path d="m8 8-4 4 4 4M16 8l4 4-4 4m-3-12-2 24"/>',
  sparkle:'<path d="m12 3 1.8 6.2L20 11l-6.2 1.8L12 19l-1.8-6.2L4 11l6.2-1.8zM19 19l1 2 2 1-2 1-1 2-1-2-2-1 2-1z"/>',
  chev:'<path d="m9 18 6-6-6-6"/>',
  search:'<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  ext:'<path d="M14 3h7v7M10 14 21 3M21 14v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h6"/>',
  download:'<path d="M12 3v12m-4-4 4 4 4-4M4 17v4h16v-4"/>',
  check:'<path d="m4 12 5 5L20 6"/>',
  left:'<path d="m15 18-6-6 6-6"/>',
  bars:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  x:'<path d="M5 5l14 14M19 5 5 19"/>',
  send:'<path d="m22 2-7 20-4-9-9-4 20-7Z"/>',
  target:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  save:'<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 4v6h8V4M8 20v-7h8v7"/>'
 };
 return `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.book}</svg>`;
};

const KEY = 'textbook-workspace-v1';
const textbookUrl = '/textbook.pdf';
const notesPrefix = 'notes:';
let textbookViewer;
let pdfTarget;
let pdfExercise;
let visiblePdfPage;
let pdfRequest = 0;
let githubInfo={connected:false,configured:false,repo:null,autosave:false,login:null,connectUrl:null,setupUrl:null};
let sessionInfo={signedIn:false,userId:null,signInUrl:null,githubConfigured:false};
let profileKey=KEY;
let activeProofScope='local';
let pendingAnonymousImport=false;
const githubChecked=new Map();
const githubTimers=new Map();
const githubBusy=new Map();
let githubScopeEpoch=0;
let githubStatusRequest=0;
const githubErrors=new Map();
const githubWrites=new Map();
const githubSyncState=new Map();
const safe = s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
let collection=null;
let byId = {};
function freshState() {
  return {
    selected: null, notesChapter: null, proof: {}, status: {}, finished: {},
    chapterNotes: {}, github: { baselines: {}, conflicts: {} }, tab: 'source',
    filter: 'all', query: '', collapsed: {}, mobileTab: 'workspace', navOpen: false,
  };
}
let state=freshState();
const root = document.getElementById('app');
function readState(key = KEY) {
  state = freshState();
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved) state = { ...state, ...saved, navOpen: false };
  } catch {}
  if (!state.chapterNotes || typeof state.chapterNotes !== 'object' || Array.isArray(state.chapterNotes)) {
    state.chapterNotes = {};
  }
  state.github ??= {};
  state.github.baselines ??= {};
  state.github.conflicts ??= {};
}
function persist() {
  try {
    localStorage.setItem(profileKey, JSON.stringify({ ...state, navOpen: false }));
    return true;
  } catch {
    toast('Storage unavailable; export your work regularly.');
    return false;
  }
}
function current() {
  return Object.hasOwn(byId, state.selected) ? byId[state.selected] : collection?.exercises[0];
}
function chapterFor(number) {
  return collection.chapters.find(chapter => chapter.id === number);
}
function proofStarter(id){return `% Write your proof for Exercise ${id} here.\n\\begin{proof}\n\n\\end{proof}`};
function getProof() {
  const id = current()?.id;
  if (!id) return '';
  return Object.hasOwn(state.proof, id) ? state.proof[id] : proofStarter(id);
}
function activeDraftId() {
  return state.notesChapter === null ? current()?.id ?? null : notesPrefix + state.notesChapter;
}
function activeDraftText() {
  return state.notesChapter === null ? getProof() : state.chapterNotes[state.notesChapter] ?? '';
}
function setDraft(value) {
  const id = activeDraftId();
  if (!id) return;
  if (state.notesChapter === null) {
    state.proof[id] = value;
    if (value.trim().length > 50 && state.finished[id] !== true) state.status[id] = 'draft';
  } else {
    state.chapterNotes[state.notesChapter] = value;
  }
  const saved = persist();
  updateGutter();
  updateEditorFoot();
  scheduleGithubSync(id);
  if (!saved && (!githubInfo.connected || !githubInfo.autosave)) {
    root.querySelector('#save-status').textContent = 'Could not save on this device';
  }
}
function finished() { return collection.exercises.filter(exercise => state.finished[exercise.id] === true).length; }
function allStatus(id) {
  return state.finished[id] === true ? 'completed' : state.status[id] === 'draft' ? 'draft' : 'new';
}
function toast(message){let el=document.querySelector('.toast'); if(!el){el=document.createElement('div');el.className='toast';document.body.appendChild(el);}el.classList.remove('hidden');el.textContent=message;clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.add('hidden'),3000)}
async function start() {
  readState();
  try {
    const [data, sessionResponse] = await Promise.all([
      fetch('/exercises.json').then(response => {
        if (!response.ok) throw new Error(`Exercise list request failed (${response.status})`);
        return response.json();
      }),
      fetch('/api/session').catch(() => null),
    ]);
    collection = data;
    collection.title ||= 'Textbook Workspace';
    document.title = collection.title;
    byId = Object.fromEntries(data.exercises.map(exercise => [exercise.id, exercise]));
    if (sessionResponse?.ok) {
      try { sessionInfo = await sessionResponse.json(); } catch {}
    }
    activateProfile();
    if (!Object.hasOwn(byId, state.selected)) state.selected = data.exercises[0]?.id ?? null;
    state.notesChapter = chapterFor(Number(state.notesChapter))?.id ?? (state.selected ? null : data.chapters[0]?.id ?? null);
    renderShell();
    showEditorTab(state.tab);
    loadActiveWorkspace();
    await initGithubSync();
    showAnonymousImportPrompt();
  } catch (error) {
    root.innerHTML = `<div class="fatal"><h2>Unable to load exercises</h2><p>${safe(error.message)}</p></div>`;
  }
}
function activateProfile() {
  if (sessionInfo.signedIn && sessionInfo.userId) {
    const anonymous = state;
    profileKey = `${KEY}:profile:${encodeURIComponent(sessionInfo.userId)}`;
    let cached = null;
    try { cached = localStorage.getItem(profileKey); } catch {}
    if (cached) {
      readState(profileKey);
    } else {
      state = freshState();
      state.selected = anonymous.selected;
      state.notesChapter = anonymous.notesChapter ?? null;
      pendingAnonymousImport = Object.keys(anonymous.proof || {}).length > 0 || Object.keys(anonymous.chapterNotes).length > 0;
      persist();
    }
  }
  activeProofScope = state.github.activeRepo ? `repo:${state.github.activeRepo}` : 'local';
}
function proofScopeStorageKey(scope) {
  return `${profileKey}:proof-scope:${encodeURIComponent(scope)}`;
}
function switchProofScope(scope) {
  if (scope === activeProofScope) return;
  githubScopeEpoch++;
  for (const timer of githubTimers.values()) clearTimeout(timer);
  githubTimers.clear();
  githubChecked.clear();
  githubBusy.clear();
  githubSyncState.clear();
  githubErrors.clear();
  const localNotes = activeProofScope === 'local' ? state.chapterNotes : {};
  try {
    localStorage.setItem(proofScopeStorageKey(activeProofScope), JSON.stringify({
      proof: state.proof, status: state.status, finished: state.finished,
      github: state.github, chapterNotes: state.chapterNotes,
    }));
  } catch {}
  activeProofScope = scope;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(proofScopeStorageKey(scope))); } catch {}
  state.proof = saved?.proof || {};
  state.status = saved?.status || {};
  state.finished = saved?.finished || {};
  state.chapterNotes = saved?.chapterNotes ?? localNotes;
  state.github = saved?.github || { baselines: {}, conflicts: {} };
  state.github.baselines ??= {};
  state.github.conflicts ??= {};
  state.github.activeRepo = scope.startsWith('repo:') ? scope.slice(5) : null;
  persist();
}
function showAnonymousImportPrompt() {
  if (!pendingAnonymousImport) return;
  pendingAnonymousImport = false;
  if (!window.confirm('Copy the drafts and chapter notes saved before signing in into this profile?')) return;
  try {
    const anonymous = JSON.parse(localStorage.getItem(KEY));
    if (!anonymous) return;
    state.proof = { ...anonymous.proof, ...state.proof };
    state.status = { ...anonymous.status, ...state.status };
    state.finished = { ...anonymous.finished, ...state.finished };
    state.chapterNotes = { ...anonymous.chapterNotes, ...state.chapterNotes };
    persist();
    loadActiveWorkspace();
    void loadLocalGithubNotes();
    toast('Copied local work into this profile.');
  } catch {
    toast('Could not import the local work.');
  }
}
function renderShell(){
 root.innerHTML=`
 <header class="topbar">
   <button class="top-btn mobile-nav hide" id="nav-toggle" aria-label="Browse exercises">${icon('bars')}</button>
   <div class="brand-lockup"><span class="brand-title" title="${safe(collection.title)}">${safe(collection.title)}</span></div>
   <div class="top-divider"></div><div class="top-filename"><span id="top-ex-id"></span></div>
   <div class="top-grow"></div>
   <div class="top-meta"><div class="progress-text" id="top-progress"></div><div class="progress-track"><i id="top-progress-bar" style="width:0%"></i></div><button class="top-btn cloud-button" id="github-button" aria-label="GitHub notebook settings" title="Your notebook">${icon('save',13)} <span class="cloud-text" id="cloud-status">Local only</span></button><button class="top-btn" id="backup-btn" title="Download progress backup">${icon('download',14)} Backup</button></div>
 </header>
 <div class="mobile-panel-tabs"><button id="mobile-tab-pdf">Textbook</button><button id="mobile-tab-workspace" class="active">Proof editor</button></div>
 <main class="workgrid">
  <aside class="sidebar" id="sidebar">
   <div class="sidebar-head"><div class="sidebar-title">Exercises</div><div class="searchbox">${icon('search',15)}<input id="search" type="search" aria-label="Search exercises" placeholder="Search exercises…" autocomplete="off" /></div><div class="nav-filter"><button class="filter-chip active" data-filter="all">All</button><button class="filter-chip" data-filter="draft">Drafts</button><button class="filter-chip" data-filter="completed">Done</button></div></div>
   <div class="chapters" id="chapter-nav"></div>
  </aside>
  <section class="pane pdfpane" id="pdf-pane">
   <div class="pane-head pdf-toolbar">
    <div class="pane-name">${icon('book')}<strong>Textbook</strong></div>
    <div class="pane-controls" role="group" aria-label="PDF pages">
     <button type="button" class="tiny-button" id="pdf-prev" aria-label="Previous page" title="Previous page">${icon('left',14)}</button>
     <span class="page-chip" id="pdf-page">PDF p. 1</span>
     <button type="button" class="tiny-button" id="pdf-next" aria-label="Next page" title="Next page">${icon('chev',14)}</button>
    </div>
    <div class="pane-controls pdf-zoom-controls" role="group" aria-label="PDF zoom">
     <button type="button" class="tiny-button" id="pdf-zoom-out" aria-label="Zoom out" title="Zoom out" disabled>−</button>
     <button type="button" class="tiny-button" id="pdf-zoom-fit" aria-label="Fit PDF to pane width" title="Fit width" disabled>100%</button>
     <button type="button" class="tiny-button" id="pdf-zoom-in" aria-label="Zoom in" title="Zoom in" disabled>+</button>
    </div>
    <div class="pane-controls pdf-source-controls" role="group" aria-label="PDF source">
     <a class="tiny-button" id="pdf-full" href="${textbookUrl}" target="_blank" rel="noopener" aria-label="Open PDF in new tab">${icon('ext',13)}</a>
    </div>
   </div>
   <div class="pdf-canvas">
    <div id="pdf-scroll" class="pdf-scroll" tabindex="0" aria-label="Textbook pages">
     <div id="pdf-paper" class="pdf-paper" hidden></div>
    </div>
    <iframe id="pdf-viewer" title="The Elements of Statistical Learning PDF" hidden></iframe>
   </div>
   <div class="pdf-foot">
    <span id="pdf-caption"></span><span id="pdf-status" role="status"></span>
    <span id="pdf-device-status" role="status" hidden></span>
    <a id="pdf-fallback-controls" href="${textbookUrl}" target="_blank" rel="noopener" hidden>Open PDF in new tab</a>
   </div>
  </section>
  <section class="pane workspace mobile-active" id="workspace-pane">
   <div class="workspace-top">
    <div class="chapter-strip">
     <div class="crumb">CHAPTER <span id="ch-num"></span><span class="sep">/</span><span id="ch-name"></span></div>
     <button type="button" class="action" id="chapter-notes-button">Chapter notes</button>
    </div>
    <h1 class="exercise-title" id="exercise-title" tabindex="-1"></h1>
    <p class="exercise-topic" id="exercise-topic"></p>
    <div class="exercise-sub" data-notes-only>
     <button type="button" id="chapter-location" class="book-location" title="Show the start of the chapter"></button>
    </div>
    <div data-exercise-only>
     <div class="exercise-sub">
      <button type="button" id="ex-location" class="book-location" title="Show exercise in the textbook"></button>
      <span>·</span><span class="pill idle" id="exercise-status">Not started</span>
     </div>
     <div class="reading-label">Relevant reading</div>
     <div id="reading-list" class="reading-list" role="group" aria-label="Relevant textbook reading"></div>
    </div>
   </div>
   <div class="statement" data-exercise-only><div class="section-eyebrow">PROBLEM STATEMENT</div><div class="statement-body" id="statement-body"></div></div>
   <div class="proofarea"><div class="proof-head"><div class="tabs"><button class="tab active" data-tab="source">LaTeX</button><button class="tab" data-tab="preview">Preview</button></div><span class="source-state"><i class="dot"></i><span id="save-status" role="status">Saved on this device</span></span></div>
    <div class="editor" id="editor-panel"><div class="line-gutter" id="gutter">1</div><textarea class="codefield" id="proof-text" spellcheck="false" aria-label="Editable LaTeX proof" autocapitalize="off" autocomplete="off" autocorrect="off"></textarea></div>
    <div class="renderpane hide" id="render-panel"></div>
    <div class="proof-foot"><span class="charcount" id="charcount">0 words</span><div class="proof-actions"><button class="action" id="export-draft">${icon('download',12)} <span id="export-draft-format">.tex</span></button><button class="action" id="completed-btn" data-exercise-only>Mark complete</button></div></div>
   </div>
  </section>
 </main>`;
 document.getElementById('search').value=state.query;
 document.getElementById('search').addEventListener('input',e=>{state.query=e.target.value;renderNavigation()});
 root.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{state.filter=b.dataset.filter;root.querySelectorAll('[data-filter]').forEach(el=>el.classList.toggle('active',el===b));renderNavigation()});
 root.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>showEditorTab(b.dataset.tab));
 root.querySelector('#proof-text').addEventListener('input', event => setDraft(event.target.value));
 root.querySelector('#proof-text').addEventListener('scroll',e=>{root.querySelector('#gutter').scrollTop=e.target.scrollTop});
 root.querySelector('#proof-text').addEventListener('keydown', event => {
   if (event.key === 'Tab' && state.notesChapter === null) {
     event.preventDefault();
     const editor = event.target;
     const { selectionStart, selectionEnd } = editor;
     editor.setRangeText('  ', selectionStart, selectionEnd, 'end');
     setDraft(editor.value);
   }
   if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
     event.preventDefault();
     const saved = persist();
     if (githubInfo.connected && githubInfo.autosave) syncGithubDraft(activeDraftId());
     else if (saved) toast('Draft saved on this device.');
   }
 });
 root.querySelector('#pdf-prev').onclick=()=>navigatePdf(-1);
 root.querySelector('#pdf-next').onclick=()=>navigatePdf(1);
 root.querySelector('#ex-location').onclick=()=>{
   showMobileTab('pdf');
   const exercise = current();
   if (exercise) jumpPdf(exerciseTarget(exercise));
 };
 root.querySelector('#chapter-location').onclick = () => {
   showMobileTab('pdf');
   const chapter = chapterFor(state.notesChapter);
   if (chapter) jumpPdf({ pdfPage: chapter.pdfPage, page: chapter.page });
 };
 root.querySelector('#completed-btn').onclick = () => {
   const exercise = current();
   if (!exercise || state.notesChapter !== null) return;
   if (state.finished[exercise.id] === true) {
     delete state.finished[exercise.id];
     state.status[exercise.id] = 'draft';
   } else {
     state.finished[exercise.id] = true;
   }
   persist();
   updateProgress();
   loadStatus();
   renderNavigation();
 };
 root.querySelector('#export-draft').onclick = exportDraft;
 root.querySelector('#chapter-notes-button').onclick = () => {
   if (state.notesChapter === null && current()) openChapterNotes(current().chapter);
   else openExercise(state.selected);
 };
 root.querySelector('#backup-btn').onclick=backupData;root.querySelector('#github-button').onclick=showGithubSettings;
 root.querySelector('#nav-toggle').onclick=()=>{state.navOpen=!state.navOpen;root.querySelector('#sidebar').classList.toggle('open',state.navOpen)};
 root.querySelector('#mobile-tab-pdf').onclick=()=>showMobileTab('pdf');root.querySelector('#mobile-tab-workspace').onclick=()=>showMobileTab('workspace');
 showMobileTab(state.mobileTab);renderNavigation();updateProgress();
}
function showMobileTab(which){state.mobileTab=which;root.querySelector('#mobile-tab-pdf').classList.toggle('active',which==='pdf');root.querySelector('#mobile-tab-workspace').classList.toggle('active',which==='workspace');root.querySelector('#pdf-pane').classList.toggle('mobile-active',which==='pdf');root.querySelector('#workspace-pane').classList.toggle('mobile-active',which==='workspace');}
function openExercise(id) {
  if (!Object.hasOwn(byId, id)) return;
  const fromNotes = state.notesChapter !== null;
  state.selected = id;
  state.notesChapter = null;
  finishNavigation();
  if (fromNotes) root.querySelector('#exercise-title').focus();
}

function openChapterNotes(chapter) {
  state.notesChapter = chapter;
  showMobileTab('workspace');
  showEditorTab('source');
  finishNavigation();
  root.querySelector('#exercise-title').focus();
}

function finishNavigation() {
  state.navOpen = false;
  root.querySelector('#sidebar').classList.remove('open');
  persist();
  loadActiveWorkspace();
  renderNavigation();
}

function renderNavigation() {
  const query = state.query.trim().toLowerCase();
  const nav = root.querySelector('#chapter-nav');
  const rendered = [];
  for (const chapter of collection.chapters) {
    const matches = collection.exercises.filter(exercise => {
      if (exercise.chapter !== chapter.id) return false;
      const searchText = [exercise.id, exercise.title, exercise.label, chapter.title, exercise.latex].join(' ').toLowerCase();
      if (query && !searchText.includes(query)) return false;
      const status = allStatus(exercise.id);
      return state.filter === 'all' || state.filter === status;
    });
    const notesSearch = `Chapter ${chapter.id} ${chapter.title} Chapter notes`.toLowerCase();
    const showNotes = state.filter === 'all' && notesSearch.includes(query);
    if (!matches.length && !showNotes) continue;
    const collapsed = !!state.collapsed[chapter.id] && !query;
    const notesActive = state.notesChapter === chapter.id;
    const notesRow = showNotes ? `<button type="button" class="ex-row chapter-notes-row ${notesActive ? 'active' : ''}"
      data-notes-chapter="${chapter.id}" aria-label="Chapter ${chapter.id} notes" ${notesActive ? 'aria-current="true"' : ''}>
      <span class="ex-id">${icon('code', 13)}</span><span class="ex-name">Chapter notes</span>
    </button>` : '';
    const rows = matches.map(exercise => {
      const id = safe(exercise.id);
      const active = state.notesChapter === null && exercise.id === state.selected;
      const status = allStatus(exercise.id);
      const mark = status === 'completed' ? `<span class="ex-mark">${icon('check',12)}</span>`
        : status === 'draft' ? '<span class="ex-mark" style="color:#f3be69">•</span>' : '';
      return `<button type="button" class="ex-row ${active ? 'active' : ''}" data-ex="${id}"
        ${active ? 'aria-current="true"' : ''} title="${safe(exercise.title)} · ${safe(pageSummary(exercise))}">
        <span class="ex-id">${id}</span>
        <span class="ex-name">${safe(exercise.label || pageSummary(exercise))}</span>${mark}
      </button>`;
    }).join('');
    rendered.push(`<div class="chapter">
      <button type="button" class="chapter-head" data-ch="${chapter.id}" aria-expanded="${!collapsed}">
        <span class="chapter-num">${String(chapter.id).padStart(2,'0')}</span>
        <span class="chapter-name">${safe(chapter.title)}</span>
        <span class="chevron" aria-hidden="true">${collapsed ? '▸' : '▾'}</span>
      </button>
      <div class="ex-links ${collapsed ? 'hide' : ''}">${notesRow}${rows}</div>
    </div>`);
  }
  nav.innerHTML = rendered.join('') || '<div style="padding:18px;color:#9caac3;font-size:12px">No exercises match this filter.</div>';
  nav.querySelectorAll('[data-ex]').forEach(button => {
    button.onclick = () => openExercise(button.dataset.ex);
  });
  nav.querySelectorAll('[data-notes-chapter]').forEach(button => {
    button.onclick = () => openChapterNotes(Number(button.dataset.notesChapter));
  });
  nav.querySelectorAll('[data-ch]').forEach(button => {
    button.onclick = () => {
      const id = button.dataset.ch;
      state.collapsed[id] = !state.collapsed[id];
      persist();
      renderNavigation();
    };
  });
}
function typeset(){if(window.MathJax?.typesetPromise){const elements=[root.querySelector('#statement-body'),root.querySelector('#render-panel')].filter(Boolean);if(window.MathJax.typesetClear){try{window.MathJax.typesetClear(elements)}catch{}}window.MathJax.typesetPromise(elements).catch(err=>console.warn('MathJax',err))}}
function formatProse(text){
 let s=safe(text);
 s=s.replace(/\\par\\smallskip\\noindent\\textbf\{\(([a-z])\)\}/g,'\n\n<span class="part-label">($1)</span> ');
 s=s.replace(/\\textbf\{([^{}]*)\}/g,'<strong>$1</strong>');
 s=s.replace(/\\emph\{([^{}]*)\}/g,'<em>$1</em>');
 s=s.replace(/\\url\{(https?:\/\/[^}]+)\}/g,(_,url)=>`<a style="color:#3d5bcc" target="_blank" rel="noopener" href="${url}">${url}</a>`);
 s=s.replace(/\\begin\{itemize\}|\\end\{itemize\}/g,'');
 s=s.replace(/\\item\s*/g,'\n• ');
 return s.replace(/\n(?!\n)/g,' ');
}
function latexHtml(latex){
 // Keep inline math in the same paragraph as its surrounding prose.
 const parts=latex.split(/(\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$|\$(?:\\.|[^$])*\$)/g);
 const joined=parts.map((part,i)=>{
   if(i%2===0)return formatProse(part);
   if(part.startsWith('\\[')||part.startsWith('$$'))return `</p><div class="math-display">${safe(part)}</div><p>`;
   return safe(part);
 }).join('');
 // Remove empty paragraphs caused by adjacent displayed equations.
 return '<p>'+joined.replace(/\n\s*\n/g,'</p><p>')+'</p>';
}
function loadActiveWorkspace() {
  const notes = state.notesChapter !== null;
  const exercise = current();
  const pane = root.querySelector('#workspace-pane');
  pane.classList.toggle('notes-workspace', notes);
  pane.classList.toggle('empty-workspace', !notes && !exercise);
  const notesButton = root.querySelector('#chapter-notes-button');
  notesButton.hidden = !exercise;
  notesButton.textContent = notes ? 'Back to exercise' : 'Chapter notes';
  root.querySelector('#mobile-tab-workspace').textContent = notes ? 'Chapter notes' : 'Proof editor';
  root.querySelector('[data-tab="source"]').textContent = notes ? 'Notes' : 'LaTeX';
  root.querySelector('#export-draft-format').textContent = notes ? '.md' : '.tex';
  root.querySelector('#proof-text').setAttribute('aria-label', notes ? 'Editable chapter notes' : 'Editable LaTeX proof');

  if (notes) {
    const chapter = chapterFor(state.notesChapter);
    const title = `Chapter ${chapter.id} notes`;
    root.querySelector('#top-ex-id').textContent = title;
    root.querySelector('#exercise-title').textContent = title;
    root.querySelector('#ch-num').textContent = String(chapter.id).padStart(2, '0');
    root.querySelector('#ch-name').textContent = chapter.title;
    root.querySelector('#exercise-topic').textContent = '';
    root.querySelector('#chapter-location').textContent = pageSummary(chapter);
    if (!pdfTarget) jumpPdf({ pdfPage: chapter.pdfPage, page: chapter.page });
  } else if (exercise) {
    loadExercise(exercise);
  } else {
    root.querySelector('#exercise-title').textContent = 'No exercises yet';
    if (!pdfTarget) jumpPdf({ pdfPage: 1 });
  }

  const id = activeDraftId();
  refreshDraftEditor(id);
  if (githubInfo.connected && githubInfo.autosave) loadGithubDraft(id);
  updateCloudStatus();
}

function pageSummary(target) {
  return target.page == null ? `PDF p. ${target.pdfPage}` : `Book p. ${target.page} · PDF p. ${target.pdfPage}`;
}

function exerciseTarget(exercise) {
  return { kind: 'exercise', id: exercise.id, title: exercise.title, pdfPage: exercise.pdfPage, page: exercise.page };
}

function loadExercise(exercise = current()) {
  if (!exercise) return;
  root.querySelector('#top-ex-id').textContent = exercise.title;
  root.querySelector('#ch-num').textContent = String(exercise.chapter).padStart(2,'0');
  root.querySelector('#ch-name').textContent = chapterFor(exercise.chapter)?.title || '';
  root.querySelector('#exercise-title').textContent = exercise.title;
  root.querySelector('#exercise-topic').textContent = exercise.label || '';
  root.querySelector('#ex-location').textContent = pageSummary(exercise);

  const figures = (exercise.figures || []).map(figure => {
    const file = String(typeof figure === 'string' ? figure : figure?.file ?? '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|webp|jpe?g)$/i.test(file)) return '';
    const caption = safe(figure.caption || '');
    const alt = safe(figure.alt || figure.caption || 'Exercise figure');
    return `<figure class="figure-card"><img src="/figures/${encodeURIComponent(file)}" alt="${alt}" loading="lazy">
      ${caption ? `<figcaption>${caption}</figcaption>` : ''}</figure>`;
  }).join('');
  const statement = root.querySelector('#statement-body');
  statement.innerHTML = latexHtml(exercise.latex) + figures;
  statement.closest('.statement').scrollTop = 0;
  loadStatus();

  if (pdfExercise !== exercise.id) {
    pdfExercise = exercise.id;
    renderReadings(exercise);
    jumpPdf(exercise.references?.[0] || exerciseTarget(exercise));
  }
  setTimeout(typeset, 80);
}
function loadStatus(){const status=allStatus(state.selected);const pill=root.querySelector('#exercise-status');pill.className='pill '+(status==='new'?'idle':status==='draft'?'inwork':'');pill.textContent=status==='new'?'Not started':status==='draft'?'In progress':'Completed';root.querySelector('#completed-btn').textContent=status==='completed'?'Mark unfinished':'Mark complete'}
function updateProgress() {
  const total = collection.exercises.length;
  const complete = finished();
  root.querySelector('#top-progress').textContent = total ? `${complete} of ${total} completed` : '';
  root.querySelector('#top-progress-bar').style.width = `${total ? 100 * complete / total : 0}%`;
}
function updateGutter(){const ta=root.querySelector('#proof-text');const lines=ta.value.split('\n').length;root.querySelector('#gutter').textContent=Array.from({length:Math.max(lines,15)},(_,i)=>i+1).join('\n');}
function updateEditorFoot() {
  const words = activeDraftText().trim().split(/\s+/).filter(Boolean).length;
  root.querySelector('#charcount').textContent = `${words} ${words === 1 ? 'word' : 'words'}`;
}
function refreshDraftEditor(id) {
  if (id !== activeDraftId()) return;
  const editor = root.querySelector('#proof-text');
  if (!editor) return;
  const text = activeDraftText();
  if (editor.value !== text) editor.value = text;
  updateGutter();
  updateEditorFoot();
  if (state.tab === 'preview') renderDraftPreview();
}
function renderDraftPreview() {
  const notes = state.notesChapter !== null;
  const text = activeDraftText();
  const tex = (notes ? text : text.replace(/%[^\n]*/g, '').replace(/\\(?:begin|end)\{proof\}/g, '')).trim();
  const prompt = notes ? 'Start writing in the Notes tab.' : 'Start writing a proof in the LaTeX source tab.';
  root.querySelector('#render-panel').innerHTML = tex ? latexHtml(tex) : `<div class="empty-render">${prompt}</div>`;
  if (tex) setTimeout(typeset, 35);
}
function showEditorTab(tab) {
  state.tab = tab;
  root.querySelectorAll('[data-tab]').forEach(button => button.classList.toggle('active', button.dataset.tab === tab));
  root.querySelector('#editor-panel').classList.toggle('hide', tab !== 'source');
  root.querySelector('#render-panel').classList.toggle('hide', tab !== 'preview');
  if (tab === 'preview') renderDraftPreview();
  persist();
}
function referenceLabel(reference) {
  if (reference.kind === 'section') return reference.title ? '§' + reference.id + ' ' + reference.title : 'Section ' + reference.id;
  if (reference.kind === 'passage') {
    return reference.title || 'Relevant passage';
  }
  if (reference.kind === 'equation') return 'Equation (' + reference.id + ')';
  if (reference.kind === 'figure') return 'Figure ' + reference.id;
  if (reference.kind === 'table') return 'Table ' + reference.id;
  if (reference.kind === 'algorithm') return 'Algorithm ' + reference.id;
  return reference.title || 'Exercise ' + reference.id;
}

function readingLinks(exercise) {
  return [...(exercise?.references || []), ...(exercise?.laterCitations || [])];
}

function renderReadings(exercise) {
  const list = root.querySelector('#reading-list');
  list.replaceChildren();
  for (const reference of readingLinks(exercise)) {
    const button = document.createElement('button');
    button.className = 'reading-link';
    button.type = 'button';
    const citedLater = exercise.laterCitations?.includes(reference);
    button.textContent = referenceLabel(reference) + (citedLater ? ' · Cited later' : '');
    button.title = pageSummary(reference);
    button.onclick = () => {
      showMobileTab('pdf');
      jumpPdf(reference);
    };
    list.append(button);
  }
}

function pdfPageLink(number) {
  return (window.textbookPdfBook?.customUrl || textbookUrl) + '#page=' + number;
}

function updatePdfPage({ number, total, label, atTarget }) {
  visiblePdfPage = { number, total };
  const pane = root.querySelector('#pdf-pane');
  if (!pane) return;
  const position = label ? 'Book p. ' + label : 'PDF p. ' + number;
  const prefix = atTarget && pdfTarget?.kind ? referenceLabel(pdfTarget) + ' · ' : '';
  pane.querySelector('#pdf-page').textContent = 'PDF p. ' + number;
  pane.querySelector('#pdf-caption').textContent = prefix + position;
  pane.querySelector('#pdf-full').href = pdfPageLink(number);
  pane.querySelector('#pdf-prev').disabled = number <= 1;
  pane.querySelector('#pdf-next').disabled = number >= total;
}

async function jumpPdf(target) {
  if (!target) return;
  pdfTarget = target;
  const request = ++pdfRequest;
  const pane = root.querySelector('#pdf-pane');
  if (!pane) return;
  const total = visiblePdfPage?.total ?? collection.book?.pageCount ?? target.pdfPage ?? 1;
  const number = clamp(target.pdfPage ?? 1, 1, total);
  let fallback = pdfPageLink(number) + '&view=FitH';
  updatePdfPage({ number, total, label: target.page == null ? '' : String(target.page), atTarget: true });
  const links = readingLinks(current());
  root.querySelector('#reading-list').querySelectorAll('button').forEach((button, index) => {
    button.setAttribute('aria-pressed', String(links[index] === target));
  });
  try {
    if (!textbookViewer) pane.querySelector('#pdf-status').textContent = 'Loading textbook…';
    const storage = window.textbookPdfBook;
    await storage?.prepare();
    if (request !== pdfRequest) return;
    const custom = storage?.customUrl;
    const url = pdfPageLink(number);
    pane.querySelector('#pdf-full').href = url;
    pane.querySelector('#pdf-fallback-controls').href = url;
    fallback = url + '&view=FitH';
    if (!textbookViewer) {
      const { TextbookViewer } = await import('/pdf-sync.js');
      if (request !== pdfRequest) return;
      textbookViewer = new TextbookViewer(pane, updatePdfPage);
    }
    if (request !== pdfRequest) return;
    textbookViewer.show({ source: custom || textbookUrl, fallback, target });
  } catch {
    if (request !== pdfRequest) return;
    const frame = pane.querySelector('#pdf-viewer');
    frame.hidden = false;
    frame.src = fallback;
    pane.querySelector('#pdf-scroll').hidden = true;
    pane.querySelector('#pdf-fallback-controls').hidden = false;
    pane.querySelector('#pdf-status').textContent = 'Using the browser’s PDF viewer.';
  }
}

function navigatePdf(delta) {
  const currentNumber = visiblePdfPage?.number ?? current()?.pdfPage ?? 1;
  const number = clamp(currentNumber + delta, 1, visiblePdfPage?.total ?? collection.book?.pageCount ?? currentNumber);
  if (number !== currentNumber) jumpPdf({ pdfPage: number });
}
function generateTex(e,proof){return `\\documentclass[11pt]{article}\n\\usepackage[margin=1in]{geometry}\n\\usepackage{amsmath,amssymb,mathtools,amsthm,hyperref}\n\\newtheorem*{problem}{Exercise ${e.id}}\n\\title{Exercise ${e.id} — My Proof}\n\\date{}\n\\begin{document}\n\\maketitle\n\\begin{problem}\n${e.latex}\n\\end{problem}\n\\bigskip\n${proof}\n\\end{document}\n`}
function downloadBlob(filename,contents,mime='text/plain'){const blob=new Blob([contents],{type:mime});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
function exportDraft() {
  if (state.notesChapter !== null) {
    const chapter = String(state.notesChapter).padStart(2, '0');
    downloadBlob(`chapter-${chapter}-notes.md`, activeDraftText(), 'text/markdown');
    toast('Chapter notes exported as .md');
    return;
  }
  const exercise = current();
  if (!exercise) return;
  downloadBlob(`exercise-${exercise.id}-proof.tex`, generateTex(exercise, getProof()), 'text/x-tex');
  toast('Proof exported as .tex');
}
function backupData() {
  const created = new Date().toISOString();
  const data = {
    version: 1,
    created,
    selected: state.selected,
    notesChapter: state.notesChapter,
    proofs: state.proof,
    completed: state.finished,
    chapterNotes: state.chapterNotes,
  };
  downloadBlob(`textbook-workspace-backup-${created.slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
  toast('Your backup is downloaded.');
}
function apiError(data,status){const message=data?.error||data?.message||`Request failed (${status})`;const err=new Error(message);err.status=status;err.data=data;return err}
async function apiJson(url,options={}){const response=await fetch(url,{...options,headers:{'Content-Type':'application/json',...(options.headers||{})}});let data={};try{data=await response.json()}catch{}if(!response.ok)throw apiError(data,response.status);return data}
function draftDetails(id) {
  if (id?.startsWith(notesPrefix)) {
    const chapter = id.slice(notesPrefix.length);
    return { field: 'notes', drafts: state.chapterNotes, key: chapter, route: `notes/${chapter}` };
  }
  return { field: 'proof', drafts: state.proof, key: id, route: `proof/${encodeURIComponent(id)}` };
}
function draftText(id) {
  const { drafts, key } = draftDetails(id);
  return Object.hasOwn(drafts, key) ? drafts[key] : null;
}
function acceptRemoteDraft(id, text) {
  const { field, drafts, key } = draftDetails(id);
  if (text === null) delete drafts[key];
  else drafts[key] = text;
  if (text !== null && field === 'proof' && state.finished[key] !== true) state.status[key] = 'draft';
  refreshDraftEditor(id);
}
function githubAutosave() {
  return githubInfo.connected && githubInfo.autosave && githubInfo.repo;
}
function githubDraftContext(id) {
  const repo = githubInfo.repo;
  const epoch = githubScopeEpoch;
  const { field, route } = draftDetails(id);
  return {
    repo, field, key: `${repo}::${id}`, url: `/api/github/${route}?repo=${encodeURIComponent(repo)}`,
    current: () => githubAutosave() && githubInfo.repo === repo && githubScopeEpoch === epoch,
  };
}
function remoteDraft(data, field) {
  if (typeof data.found !== 'boolean' || (data.found && (typeof data[field] !== 'string' || !data.sha))) {
    throw new Error('GitHub returned an incomplete draft.');
  }
  return { [field]: data.found ? String(data[field] ?? '') : null, sha: data.found ? data.sha : null };
}
function updateCloudStatus() {
  const label = root.querySelector('#cloud-status');
  if (label) label.textContent = githubInfo.connected ? `${githubInfo.repo || 'GitHub'}${githubInfo.autosave ? ' · autosave on' : ''}` : githubInfo.configured ? 'Connect GitHub' : 'Local only';
  const status = root.querySelector('#save-status');
  if (!status) return;
  const id = activeDraftId();
  const { key, field } = githubDraftContext(id);
  const baseline = state.github.baselines[key];
  const sync = githubSyncState.get(key);
  let message = 'Saved on this device';
  if (githubAutosave()) {
    if (state.github.conflicts[key]) message = 'Conflict needs your choice in GitHub settings';
    else if (sync === 'pending' || githubBusy.has(key)) message = 'Waiting to sync…';
    else if (sync === 'error') message = githubErrors.get(key) || 'GitHub save failed';
    else if (baseline?.sha && baseline[field] === draftText(id)) message = 'Saved to GitHub';
  }
  status.textContent = message;
}
function scheduleGithubSync(id = activeDraftId()) {
  if (id && githubAutosave()) {
    const { key, current } = githubDraftContext(id);
    if (!state.github.conflicts[key]) {
      githubSyncState.set(key, 'pending');
      clearTimeout(githubTimers.get(key));
      githubTimers.set(key, setTimeout(() => {
        githubTimers.delete(key);
        if (current()) void syncGithubDraft(id);
      }, 6000));
    }
  }
  updateCloudStatus();
}
async function loadLocalGithubNotes() {
  if (!githubAutosave()) return;
  const { current } = githubDraftContext(activeDraftId());
  for (const chapter of Object.keys(state.chapterNotes)) {
    if (!current()) return;
    if (activeDraftId() !== notesPrefix + chapter) await loadGithubDraft(notesPrefix + chapter);
  }
}
async function initGithubSync() {
  const request = ++githubStatusRequest;
  try {
    const status = await apiJson('/api/github/status');
    if (request !== githubStatusRequest) return;
    githubInfo = { ...githubInfo, ...status };
    if (githubInfo.connected && githubInfo.repo) {
      const scope = `repo:${githubInfo.repo}`;
      if (scope !== activeProofScope) {
        switchProofScope(scope);
        loadActiveWorkspace();
      } else if (githubAutosave()) {
        void loadGithubDraft(activeDraftId());
      }
      void loadLocalGithubNotes();
    }
  } catch (err) {
    if (request !== githubStatusRequest) return;
    githubInfo.configured ||= !!sessionInfo.githubConfigured;
    githubErrors.set('status', err.message);
  }
  updateCloudStatus();
}
async function loadGithubRepos(){const box=document.querySelector('#cloud-modal'),out=box?.querySelector('#github-repos');if(!out)return;out.textContent='Loading repositories…';try{const data=await apiJson('/api/github/repos');const repos=Array.isArray(data.repos)?data.repos:[];if(!repos.length){const setup=githubInfo.installUrl||githubInfo.setupUrl||'/setup/github';out.innerHTML=`<p>No private repositories are available yet. Install or update the GitHub app, then refresh. You can create a private repository on GitHub first.</p><div class="modal-actions"><a class="action primary" href="${safe(setup)}" target="_blank" rel="noopener">Install or update GitHub app ↗</a><a class="action" href="https://github.com/new?visibility=private" target="_blank" rel="noopener">Create a private repository ↗</a></div>`;return}out.innerHTML=`<label class="sync-label" for="github-repo-select">Private repository</label><select id="github-repo-select"><option value="">Choose a repository…</option>${repos.map(r=>`<option value="${safe(r.full_name)}" ${r.private?'':'disabled'}>${safe(r.full_name)}${r.private?'':' (public — not allowed)'}</option>`).join('')}</select><p class="sync-help">Enable autosave for your proofs and chapter notes in this private repository.</p><button id="github-enable" class="action primary">Connect repository and enable autosave</button><p id="github-repo-message" role="status"></p>`;const existing=box.querySelector('#github-repo-select');if(githubInfo.repo)existing.value=githubInfo.repo;box.querySelector('#github-enable').onclick=selectGithubRepo;}catch(err){const setup=githubInfo.installUrl||githubInfo.setupUrl||'/setup/github';out.innerHTML=`<p class="sync-warning">${safe(err.message)}</p><div class="modal-actions"><a class="action" href="${safe(setup)}" target="_blank" rel="noopener">Install or update GitHub app ↗</a>${githubInfo.connectUrl?'<button id="github-connect" class="action">Connect GitHub</button>':''}<a class="action" href="https://github.com/new?visibility=private" target="_blank" rel="noopener">Create a private repository ↗</a></div>`;box.querySelector('#github-connect')?.addEventListener('click',connectGithub)}}
function connectGithub(){if(!sessionInfo.signedIn){const returnTo=encodeURIComponent(location.href);location.assign(sessionInfo.signInUrl||`/signin-with-chatgpt?return_to=${returnTo}`);return}if(githubInfo.connectUrl)location.assign(githubInfo.connectUrl);else if(githubInfo.setupUrl)location.assign(githubInfo.setupUrl);else toast('GitHub connection is not available yet. Refresh the Site after setup.')}
async function selectGithubRepo() {
  const box = document.querySelector('#cloud-modal');
  const repo = box.querySelector('#github-repo-select')?.value;
  const message = box.querySelector('#github-repo-message');
  if (!repo) {
    message.textContent = 'Choose a private repository first.';
    return;
  }
  const button = box.querySelector('#github-enable');
  button.disabled = true;
  message.textContent = 'Checking private ownership…';
  try {
    const result = await apiJson('/api/github/select', { method: 'POST', body: JSON.stringify({ repo, autosave: true }) });
    githubStatusRequest++;
    githubInfo = { ...githubInfo, ...result, connected: true, repo, autosave: true };
    switchProofScope(`repo:${repo}`);
    message.textContent = 'Private repository connected. Proofs and chapter notes will sync as you edit.';
    loadActiveWorkspace();
    void loadLocalGithubNotes();
    for (const id of Object.keys(state.proof)) void loadGithubDraft(id);
    renderGithubModal();
  } catch (err) {
    message.textContent = err.message;
  } finally {
    button.disabled = false;
  }
}
function loadGithubDraft(id, operation) {
  if (!id || !githubAutosave()) return;
  const { field, key, url, current } = githubDraftContext(id);
  if (githubChecked.has(key)) return githubChecked.get(key);
  if (githubBusy.has(key) && githubBusy.get(key) !== operation) return;
  const request = (async () => {
    try {
      const remote = remoteDraft(await apiJson(url), field);
      if (!current()) return false;
      const prior = state.github.baselines[key];
      const local = draftText(id);
      const conflict = state.github.conflicts[key];
      if (local === remote[field] || (!conflict && (local === null || (prior && local === prior[field])))) {
        if (local !== remote[field]) acceptRemoteDraft(id, remote[field]);
        delete state.github.conflicts[key];
        state.github.baselines[key] = remote;
        githubSyncState.set(key, remote.sha ? 'saved' : 'local');
      } else if (!conflict && (prior?.sha ?? null) === remote.sha) {
        state.github.baselines[key] = remote;
        const untouchedProof = field === 'proof' && !remote.sha && local === proofStarter(id);
        if (!githubBusy.has(key) && !githubTimers.has(key) && (remote.sha || local) && !untouchedProof) {
          scheduleGithubSync(id);
        }
      } else {
        state.github.conflicts[key] = remote;
        githubSyncState.set(key, 'conflict');
      }
      githubErrors.delete(key);
      if (githubSyncState.get(key) === 'error') githubSyncState.delete(key);
      persist();
      return true;
    } catch (err) {
      if (current()) {
        githubErrors.set(key, err.message);
        githubSyncState.set(key, 'error');
      }
      return false;
    } finally {
      if (githubChecked.get(key) === request) githubChecked.delete(key);
      if (current()) {
        updateCloudStatus();
        renderGithubModal();
      }
    }
  })();
  githubChecked.set(key, request);
  return request;
}
async function syncGithubDraft(id = activeDraftId()) {
  if (!id || !githubAutosave()) return;
  const { repo, field, key, url, current } = githubDraftContext(id);
  if (state.github.conflicts[key] || githubBusy.has(key)) return;
  clearTimeout(githubTimers.get(key));
  githubTimers.delete(key);
  const operation = Symbol(id);
  githubBusy.set(key, operation);
  updateCloudStatus();
  const write = (githubWrites.get(repo) || Promise.resolve()).then(async () => {
    if (!current() || !await loadGithubDraft(id, operation) || !current() || state.github.conflicts[key]) return;
    const text = draftText(id);
    const baseline = state.github.baselines[key];
    if (text === baseline?.[field] || (!baseline?.sha && !text && field === 'notes')) {
      githubSyncState.set(key, baseline?.sha ? 'saved' : 'local');
      return;
    }
    try {
      const value = text ?? proofStarter(id);
      const data = await apiJson(url, { method: 'PUT', body: JSON.stringify({ repo, [field]: value, expectedSha: baseline?.sha ?? null }) });
      if (!current()) return;
      state.github.baselines[key] = { [field]: value, sha: data.sha };
      githubErrors.delete(key);
      if (draftText(id) === text) githubSyncState.set(key, 'saved');
      else scheduleGithubSync(id);
      persist();
    } catch (err) {
      if (!current()) return;
      if (err.data?.error === `${field}_conflict`) await loadGithubDraft(id, operation);
      else {
        githubErrors.set(key, err.message);
        githubSyncState.set(key, 'error');
      }
    }
  });
  githubWrites.set(repo, write);
  try {
    await write;
  } finally {
    if (githubWrites.get(repo) === write) githubWrites.delete(repo);
    if (githubBusy.get(key) === operation) githubBusy.delete(key);
    if (current()) {
      updateCloudStatus();
      renderGithubModal();
    }
  }
}
function resolveGithubConflict(choice, id) {
  const { key, field } = githubDraftContext(id);
  const conflict = state.github.conflicts[key];
  if (!conflict) return;
  state.github.baselines[key] = conflict;
  delete state.github.conflicts[key];
  if (choice === 'remote') {
    acceptRemoteDraft(id, conflict[field]);
    githubSyncState.set(key, conflict.sha ? 'saved' : 'local');
  }
  persist();
  updateCloudStatus();
  renderGithubModal();
  if (choice === 'overwrite') void syncGithubDraft(id);
}
function renderGithubModal() {
  const box = document.querySelector('#cloud-modal');
  if (!box) return;
  const id = activeDraftId();
  const { key, field } = githubDraftContext(id);
  const conflict = state.github.conflicts[key];
  const name = field === 'notes' ? 'chapter notes' : 'proof';
  const conflictEl = box.querySelector('#github-conflict');
  if (conflictEl) {
    conflictEl.innerHTML = conflict ? `<div class="sync-warning"><b>The GitHub copy of your ${name} changed.</b> Choose which version to keep.<div class="modal-actions"><button id="github-use-remote">Use GitHub version</button><button id="github-overwrite">Keep my local version</button></div></div>` : '';
    conflictEl.querySelector('#github-use-remote')?.addEventListener('click', () => resolveGithubConflict('remote', id));
    conflictEl.querySelector('#github-overwrite')?.addEventListener('click', () => resolveGithubConflict('overwrite', id));
  }
  const status = box.querySelector('#github-status-copy');
  if (status) status.textContent = githubInfo.connected ? `Connected as ${githubInfo.login || 'your GitHub account'}${githubInfo.repo ? ` · ${githubInfo.repo}` : ''}. Autosave is ${githubInfo.autosave ? 'on' : 'off'}.` : githubInfo.configured ? 'Connect GitHub to choose a private repository.' : 'GitHub autosave is not configured for this Site yet.';
}
function refreshGithubSettings(){return showGithubSettings()}
async function showGithubSettings(){await initGithubSync();document.querySelector('#cloud-modal')?.remove();const previous=document.activeElement;const box=document.createElement('div');box.className='modal-overlay';box.id='cloud-modal';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-labelledby','notebook-title');const installUrl=githubInfo.installUrl||githubInfo.setupUrl||'/setup/github';box.innerHTML=`<div class="modal sync-modal"><div class="modal-head"><h2 id="notebook-title">Private GitHub autosave</h2><button id="cloud-close" aria-label="Close">×</button></div><p id="github-status-copy">Checking GitHub connection…</p><div class="modal-actions">${!sessionInfo.signedIn && sessionInfo.signInUrl?'<button id="github-connect" class="action primary">Sign in to ChatGPT</button>':(sessionInfo.signedIn && githubInfo.connectUrl?'<button id="github-connect" class="action primary">Connect GitHub</button>':'')}${!githubInfo.connected && (githubInfo.installUrl || githubInfo.setupUrl)?`<a class="action" href="${safe(installUrl)}" target="_blank" rel="noopener">Install or update GitHub app ↗</a>`:''}<button id="github-refresh" class="action">Refresh connection</button>${githubInfo.connected&&githubInfo.autosave?'<button id="github-retry" class="action">Sync this draft now</button>':''}</div><div id="github-repos" class="sync-section">${githubInfo.connected?'Loading repositories…':'Connect a private GitHub account to continue.'}</div><div id="github-conflict" class="sync-section"></div><div class="sync-section"><b>What gets saved</b><p>Your proofs and chapter notes are saved to this private repository. Your browser keeps saving edits when GitHub is unavailable.</p></div><details class="sync-section"><summary>Overleaf</summary><p>Import the private repository into Overleaf. GitHub synchronization in Overleaf is manual; sync there before editing the same proof in both places.</p></details><div class="modal-bottom">Your drafts are stored separately for each signed-in Site profile on this browser. A GitHub conflict never overwrites either version without your choice.</div></div>`;document.body.appendChild(box);const close=()=>{box.remove();previous?.focus()};box.querySelector('#cloud-close').onclick=close;box.addEventListener('click',e=>{if(e.target===box)close()});box.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();close()}});box.querySelector('#github-connect')?.addEventListener('click',connectGithub);box.querySelector('#github-refresh').onclick=refreshGithubSettings;box.querySelector('#github-retry')?.addEventListener('click',()=>syncGithubDraft());renderGithubModal();if(githubInfo.connected)loadGithubRepos();box.querySelector('#cloud-close').focus()}
window.addEventListener('textbook-pdf-change', () => {
  visiblePdfPage = undefined;
  if (pdfTarget) jumpPdf(pdfTarget);
});
window.addEventListener('beforeunload',persist);
start();
