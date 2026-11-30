import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, connectAuthEmulator, onAuthStateChanged, signInAnonymously, signInWithPopup, signInWithCredential,
         signOut, GoogleAuthProvider } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore, connectFirestoreEmulator, doc, collection, query, orderBy, limit, getDoc, getDocs, setDoc, addDoc,
         deleteDoc, writeBatch, onSnapshot, serverTimestamp, Timestamp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

/* =====================================================================
   CONFIG — everything you might want to tweak lives here
   ===================================================================== */
const ADMIN_EMAIL = 'nickydollars@gmail.com';   // also enforced in firestore.rules — change both together
const DEFAULT_DEADLINE = '2026-12-18T20:00:00-05:00'; // first kickoff (Fri Dec 18, 8pm ET)
const PTS = { R1:1, QF:2, SF:4, F:8 };         // points per correct game, by round
const MAX_BRACKETS = 5;                        // brackets one Venmo account may enter (rules allow slot 1-5)
const ENTRY_FEE = 10;                          // $ per bracket — only shown in the Admin payments table
const CHAT_LIMIT = 50, CHAT_MAX_LEN = 280, CHAT_GAP_MS = 3000;

/* Firebase web config — public by design; security comes from firestore.rules. */
const firebaseConfig = {
  apiKey: "AIzaSyAEyer8CzghckEjSqzzjRPhgGwXdCVTgLk",
  authDomain: "our-lacing-484721-n8.firebaseapp.com",
  projectId: "our-lacing-484721-n8",
  storageBucket: "our-lacing-484721-n8.firebasestorage.app",
  messagingSenderId: "841366999237",
  appId: "1:841366999237:web:bc85c83a2c54908f2a20ac"
};
/* Local testing only: http://localhost:PORT/?emulator talks to the Firebase emulators under a demo project,
   never to production. Ignored on any other hostname. */
const USE_EMULATOR = ['localhost','127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('emulator');
const app = initializeApp(USE_EMULATOR ? {...firebaseConfig, projectId:'demo-cfppool'} : firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
if(USE_EMULATOR){
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', {disableWarnings:true});
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}
window.__cfpBooted = true;

const ROUND_META = {
  R1:{ label:'First Round',     sub:'Dec 18–19 · on campus' },
  QF:{ label:'Quarterfinals',   sub:'Dec 30 – Jan 1' },
  SF:{ label:'Semifinals',      sub:'Jan 14–15' },
  F: { label:'National Championship', sub:'Jan 25 · Las Vegas' },
};

/* =====================================================================
   THE BRACKET — defined once as a tree. Layout order is DERIVED from this
   tree (see ORDER below), so what you see can never disagree with the
   actual matchups/scoring. (Fixes the World Cup layout bug by design.)
   slot = {seed:n}  -> team seeded n    |   {from:id} -> winner of that game
   ===================================================================== */
const MATCHES = [
  {id:'r89',  round:'R1', slots:[{seed:8},{seed:9}]},
  {id:'r710', round:'R1', slots:[{seed:7},{seed:10}]},
  {id:'r611', round:'R1', slots:[{seed:6},{seed:11}]},
  {id:'r512', round:'R1', slots:[{seed:5},{seed:12}]},

  {id:'q1', round:'QF', slots:[{seed:1},{from:'r89'}]},
  {id:'q2', round:'QF', slots:[{seed:2},{from:'r710'}]},
  {id:'q3', round:'QF', slots:[{seed:3},{from:'r611'}]},
  {id:'q4', round:'QF', slots:[{seed:4},{from:'r512'}]},

  {id:'s1', round:'SF', slots:[{from:'q1'},{from:'q4'}]},   // 1-side vs 4-side
  {id:'s2', round:'SF', slots:[{from:'q2'},{from:'q3'}]},   // 2-side vs 3-side

  {id:'final', round:'F', slots:[{from:'s1'},{from:'s2'}]},
];
MATCHES.forEach(m => m.pts = PTS[m.round]);
const MBY = Object.fromEntries(MATCHES.map(m => [m.id, m]));
const TOTAL_MATCHES = MATCHES.length;

const kids = id => MBY[id].slots.filter(s => s.from).map(s => s.from);
const ORDER = {};
ORDER.F  = ['final'];
ORDER.SF = ORDER.F.flatMap(kids);
ORDER.QF = ORDER.SF.flatMap(kids);
ORDER.R1 = ORDER.QF.flatMap(kids);
const ROUNDS = [
  {key:'R1', rowSpan:1}, {key:'QF', rowSpan:1}, {key:'SF', rowSpan:2}, {key:'F', rowSpan:4},
];

/* =====================================================================
   FIELD (12 teams) — loaded from config/main, set in the Admin section
   ===================================================================== */
function defaultTeams(){
  return Array.from({length:12}, (_,i) => ({seed:i+1, name:'Seed '+(i+1), color:'#9aa3b2'}));
}
let TEAMS = defaultTeams();
let fieldSet = false;
let configState = 'loading';          // 'loading' | 'ok' | 'error'
let deadlineMs = Date.parse(DEFAULT_DEADLINE);
function teamOf(seed){ return TEAMS.find(t => t.seed === seed) || {seed:seed, name:'Seed '+seed, color:'#9aa3b2'}; }
function entriesOpen(){ return fieldSet && Date.now() < deadlineMs; }
function entriesLocked(){ return fieldSet && Date.now() >= deadlineMs; }

/* =====================================================================
   Helpers
   ===================================================================== */
const $ = id => document.getElementById(id);
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function slug(s){ return (s||'').toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/(^-|-$)/g,''); }
function tsMs(v){ if(v == null) return null; if(typeof v.toMillis === 'function') return v.toMillis(); if(v instanceof Date) return v.getTime(); return Number(v); }
function fmtET(ts){ return new Date(tsMs(ts)).toLocaleString('en-US', {timeZone:'America/New_York', dateStyle:'short', timeStyle:'short'}) + ' ET'; }
function isoET(ms){   // 2026-12-18T20:00:00-05:00 style, in Eastern time, for the Admin deadline box
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', hourCycle:'h23', year:'numeric', month:'2-digit',
    day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit'}).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  const off = Math.round((Date.UTC(+p.year, +p.month-1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms/1000)*1000) / 60000);
  const a = Math.abs(off), pad = n => String(n).padStart(2,'0');
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second + (off < 0 ? '-' : '+') + pad(Math.floor(a/60)) + ':' + pad(a%60);
}
function relTime(ms){
  if(ms == null) return '';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if(s < 45) return 'just now';
  if(s < 3600) return Math.round(s/60) + 'm ago';
  if(s < 86400) return Math.round(s/3600) + 'h ago';
  if(s < 7*86400) return Math.round(s/86400) + 'd ago';
  return new Date(ms).toLocaleDateString('en-US', {month:'short', day:'numeric'});
}
function errText(e){
  if(!e) return 'unknown error';
  if(e.code === 'permission-denied') return 'the database refused it (entries may be closed, or the field is not set yet)';
  if(e.code === 'unavailable') return 'could not reach the database — check your connection';
  return e.message || String(e);
}
function lsGet(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } }
function lsSet(k, v){ try{ localStorage.setItem(k, v); }catch(e){} }

/* =====================================================================
   Auth — anonymous for players (lazily, on first write), Google for the admin
   ===================================================================== */
let isAdmin = false;
let resolveAuthReady; const authReady = new Promise(r => resolveAuthReady = r);
function userIsAdmin(u){ return !!(u && !u.isAnonymous && u.emailVerified && u.email === ADMIN_EMAIL); }
async function ensureSignedIn(){
  await authReady;
  if(auth.currentUser) return auth.currentUser;
  return (await signInAnonymously(auth)).user;
}

function getTeams(match, picks){
  return match.slots.map(s => s.seed ? s.seed : (picks[s.from] || null));
}
function cleanPicks(picks){
  // Process in dependency order (R1 -> F) so a changed early pick clears every downstream pick that depended on it
  ['R1','QF','SF','F'].forEach(r => MATCHES.filter(m => m.round === r).forEach(m => {
    if(!picks[m.id]) return;
    const [a,b] = getTeams(m, picks);
    if(picks[m.id] !== a && picks[m.id] !== b) delete picks[m.id];
  }));
}

function teamBtnHTML(matchId, seed, slot, picked, editable, state){
  if(!seed) return '<button class="teambtn tbd" disabled>TBD</button>';
  const t = teamOf(seed);
  const cls = 'teambtn' + (picked?' picked':'') + (editable?'':' ro') + (state?(' '+state):'');
  const bye = (slot && slot.seed && slot.seed <= 4) ? '<span class="bye">BYE</span>' : '';
  return '<button class="' + cls + '" ' + (editable?'':'disabled ') + 'data-match="' + matchId + '" data-team="' + seed + '">' +
    '<span class="seed">' + seed + '</span><span class="dot" style="background:' + esc(t.color) + '"></span>' +
    '<span class="nm">' + esc(t.name) + '</span>' + bye + '</button>';
}

function renderBracket(container, picks, opts){
  opts = opts || {};
  const editable = !!opts.editable, official = opts.official || null;
  let html = '';
  ROUNDS.forEach(rd => {
    const meta = ROUND_META[rd.key];
    html += '<div><div class="col-head">' + meta.label + ' — ' + PTS[rd.key] + (PTS[rd.key]===1?'pt':'pts') + '<small>' + meta.sub + '</small></div><div class="round">';
    ORDER[rd.key].forEach((id, i) => {
      const m = MBY[id];
      const [a,b] = getTeams(m, picks);
      const start = i*rd.rowSpan + 1, end = start + rd.rowSpan;
      const stateFor = seed => {
        if(!official || !seed || picks[id] !== seed || !official[id]) return '';
        return official[id] === seed ? 'correct' : 'wrong';
      };
      html += '<div class="match" style="grid-row:' + start + '/' + end + '">' +
        teamBtnHTML(id, a, m.slots[0], picks[id] === a && !!a, editable, stateFor(a)) +
        teamBtnHTML(id, b, m.slots[1], picks[id] === b && !!b, editable, stateFor(b)) + '</div>';
    });
    html += '</div></div>';
  });
  const champ = picks.final ? teamOf(picks.final) : null;
  html += '<div class="champion-col"><div style="width:100%;"><div class="col-head">Champion</div><div class="trophy-card">' +
    '<div class="cup">🏆</div><div class="label">2026-27 National Champion</div>' +
    '<div class="blank">' + (champ ? esc(champ.name) : '—') + '</div></div></div></div>';
  container.innerHTML = html;

  container.onclick = null;
  if(editable){
    container.onclick = function(e){
      const btn = e.target.closest('.teambtn');
      if(!btn || btn.disabled) return;
      picks[btn.dataset.match] = parseInt(btn.dataset.team, 10);
      cleanPicks(picks);
      renderBracket(container, picks, opts);
      if(container._onChange) container._onChange();
    };
  }
}

/* =====================================================================
   Storage — Firestore. Document ids for brackets/payments are a hash of
   (venmo slug + slot), so handles never appear in public ids.
   ===================================================================== */
async function bracketId(venmoS, slot){
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(venmoS + ':' + slot));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2,'0')).join('').slice(0, 32);
}
/* Display label for a bracket: its own name, or "Bracket <slot>" when it has none.
   Older saves stored the person's name (or "Name #2") as the bracket name; treat those as unnamed. */
function bracketLabel(d){
  const bn = (d.bracketName || '').trim(), slot = d.slot || 1;
  if(!bn || bn === d.name || bn === d.name + ' #' + slot) return 'Bracket ' + slot;
  return bn;
}
function personAndBracket(d){ return (d.name || '—') + ' - ' + bracketLabel(d); }
function normVenmo(raw){ return '@' + String(raw || '').trim().replace(/^@+/, '').trim().toLowerCase(); }

/* =====================================================================
   Config load + banner
   ===================================================================== */
async function loadConfig(){
  try{
    const snap = await getDoc(doc(db, 'config', 'main'));
    if(snap.exists()){
      const cfg = snap.data();
      if(Array.isArray(cfg.teams) && cfg.teams.length === 12){ TEAMS = cfg.teams; fieldSet = true; }
      if(cfg.deadline && tsMs(cfg.deadline)) deadlineMs = tsMs(cfg.deadline);
    }
    configState = 'ok';
  }catch(e){ configState = 'error'; console.error('config load failed', e); }
  onStateChange();
}
function updateBanner(){
  const b = $('statusBanner');
  if(configState === 'loading'){ b.className = 'banner'; b.textContent = 'Loading…'; }
  else if(configState === 'error'){ b.className = 'banner closed'; b.textContent = 'Could not reach the database. Check your connection and refresh the page.'; }
  else if(!fieldSet){
    b.className = 'banner'; b.textContent = '🏈 The bracket opens when the field is announced on Selection Day — Sunday, Dec 6. Check back then!';
  } else if(entriesLocked()){
    b.className = 'banner closed'; b.textContent = '🔒 Entries are closed — the playoff is underway. Check the Leaderboard.';
  } else {
    b.className = 'banner open';
    b.textContent = '✅ Entries are open until ' + fmtET(deadlineMs) + '.';
  }
}
/* Re-evaluate everything that depends on config, auth or the clock crossing the deadline. */
let lockTimer = null;
function onStateChange(){
  updateBanner();
  renderBracket(bracketPickEl, myPicks, {editable: entriesOpen()});
  updateProgress();
  renderLbPanel();
  renderChat();
  clearTimeout(lockTimer);
  const wait = deadlineMs - Date.now();
  if(fieldSet && wait > 0 && wait < 2147483000) lockTimer = setTimeout(onStateChange, wait + 1500);
}

/* =====================================================================
   MY BRACKET
   ===================================================================== */
const myPicks = {};
const bracketPickEl = $('bracketPick');
bracketPickEl._onChange = updateProgress;
renderBracket(bracketPickEl, myPicks, {editable:false});

function updateProgress(){
  const done = MATCHES.filter(m => myPicks[m.id]).length;
  $('progressText').textContent = done + ' / ' + TOTAL_MATCHES + ' games picked';
}
function setSaveMsg(cls, text){
  const top = $('saveMsg'), bottom = $('saveMsgBottom');
  top.className = cls; top.textContent = text;
  if(bottom){ bottom.className = cls + ' msg-bottom'; bottom.textContent = text; }
}
/* One Venmo account can own up to MAX_BRACKETS brackets, in slots 1..MAX_BRACKETS. */
let currentSlot = null;      // null = a new, unsaved bracket
let currentVenmoSlug = null; // the Venmo the open bracket belongs to
function venmoSlug(){ return slug($('inpVenmo').value); }

async function fetchMyBrackets(vs){   // MAX_BRACKETS single-document reads, by id
  const slots = Array.from({length:MAX_BRACKETS}, (_,i) => i+1);
  const ids = await Promise.all(slots.map(s => bracketId(vs, s)));
  const snaps = await Promise.all(ids.map(id => getDoc(doc(db, 'brackets', id))));
  return snaps.filter(s => s.exists()).map(s => ({id:s.id, ...s.data(), venmoSlug:vs})).sort((a,b) => a.slot - b.slot);
}
let myRecs = [];
function renderMyList(){
  const el = $('myList');
  el.innerHTML = myRecs.map(d => '<button class="chip' + (d.slot === currentSlot ? ' on' : '') + '" data-slot="' + d.slot + '">#' + d.slot + ' ' + esc(d.name) + ' · <span class="chip-sub">' + esc(bracketLabel(d)) + '</span></button>').join('');
  el.querySelectorAll('.chip').forEach(chip => chip.onclick = function(){ loadBracketData(myRecs.find(d => String(d.slot) === chip.dataset.slot)); });
}
async function showMyBrackets(){
  try{ myRecs = await fetchMyBrackets(venmoSlug()); }catch(e){ console.error(e); return null; }
  renderMyList();
  return myRecs;
}
function loadBracketData(d){
  Object.keys(myPicks).forEach(k => delete myPicks[k]);
  Object.assign(myPicks, d.picks || {});
  cleanPicks(myPicks);
  currentSlot = d.slot; currentVenmoSlug = d.venmoSlug;
  $('inpName').value = d.name || '';
  $('inpBn').value = bracketLabel(d) === (d.bracketName || '').trim() ? d.bracketName : '';
  $('inpTb').value = d.tiebreak != null ? d.tiebreak : '';
  renderBracket(bracketPickEl, myPicks, {editable: entriesOpen()});
  updateProgress();
  renderMyList();
  syncChatAuthorDefault();
  setSaveMsg('msg ok', 'Loaded bracket #' + d.slot + (d.ts ? (' (saved ' + fmtET(d.ts) + ')') : '') + '.');
}

$('btnReset').onclick = function(){
  if(!confirm('Clear all your picks?')) return;
  Object.keys(myPicks).forEach(k => delete myPicks[k]);
  renderBracket(bracketPickEl, myPicks, {editable: entriesOpen()});
  updateProgress();
  setSaveMsg('msg','');
};

let saving = false;
async function saveBracket(){
  if(saving) return;
  if(!entriesOpen()){ setSaveMsg('msg err', fieldSet ? 'Entries are closed.' : 'The bracket is not open yet.'); return; }
  const name = $('inpName').value.trim().slice(0, 40);
  const venmoRaw = $('inpVenmo').value.trim();
  const vs = venmoSlug();
  const tbRaw = $('inpTb').value.trim();
  if(!name || !venmoRaw){ setSaveMsg('msg err', 'Enter your name and Venmo handle before saving.'); return; }
  if(!vs){ setSaveMsg('msg err', 'That Venmo handle needs at least one letter or number.'); return; }
  const tb = Number(tbRaw);
  if(tbRaw === '' || !Number.isInteger(tb) || tb < 0 || tb > 400){ setSaveMsg('msg err', 'Enter a tiebreaker: your guess for the total combined points in the title game (a whole number).'); return; }
  const done = MATCHES.filter(m => myPicks[m.id]).length;
  if(done < TOTAL_MATCHES){ setSaveMsg('msg err', 'Pick all ' + TOTAL_MATCHES + ' games first — you have ' + done + ' so far.'); return; }

  saving = true;
  setSaveMsg('msg', 'Saving...');
  try{
    try{ await ensureSignedIn(); }
    catch(e){ setSaveMsg('msg err', 'Could not connect to save your bracket: ' + errText(e)); return; }

    // Editing only counts if the open bracket still belongs to the Venmo in the box; otherwise this is a new one.
    let slot = (currentSlot != null && currentVenmoSlug === vs) ? currentSlot : null;
    const isNew = slot == null;
    if(isNew){   // brand-new bracket: take the lowest free slot for this Venmo
      let existing;
      try{ existing = await fetchMyBrackets(vs); }
      catch(e){ setSaveMsg('msg err', 'Could not check your existing brackets — please try again.'); return; }
      const used = new Set(existing.map(r => r.slot));
      if(used.size >= MAX_BRACKETS){ setSaveMsg('msg err', 'That Venmo already has ' + MAX_BRACKETS + ' brackets — the maximum. Use "Find My Brackets" to edit one.'); return; }
      slot = 1; while(used.has(slot)) slot++;
    }
    const id = await bracketId(vs, slot);
    const bnTyped = $('inpBn').value.trim().slice(0, 40);
    const bracket = {name:name, slot:slot, picks:{...myPicks}, tiebreak:tb, ts:serverTimestamp()};
    if(bnTyped) bracket.bracketName = bnTyped;   // optional; unnamed brackets display as "Bracket <slot>"
    const bn = bracketLabel(bracket);
    const payment = {venmo:normVenmo(venmoRaw).slice(0, 60), name:name, slot:slot, bracketId:id, ts:serverTimestamp()};
    try{
      const batch = writeBatch(db);
      batch.set(doc(db, 'brackets', id), bracket);
      batch.set(doc(db, 'payments', id), payment);
      await batch.commit();
    }catch(e){
      // The rules forbid changing a payment's stored Venmo. If an edit is refused, retry with the bracket alone.
      if(isNew || e.code !== 'permission-denied'){ setSaveMsg('msg err', 'Save failed: ' + errText(e)); return; }
      try{ await setDoc(doc(db, 'brackets', id), bracket); }
      catch(e2){ setSaveMsg('msg err', 'Save failed: ' + errText(e2)); return; }
    }
    currentSlot = slot; currentVenmoSlug = vs;
    setSaveMsg('msg ok', 'Saved bracket #' + slot + ' "' + bn + '" at ' + fmtET(Date.now()) + '. Tap "+ New Bracket" to enter another, or edit this one until entries close.');
    syncChatAuthorDefault();
    showMyBrackets();
  } finally { saving = false; }
}
$('btnSave').onclick = saveBracket;
$('btnSaveBottom').onclick = saveBracket;

$('btnLoad').onclick = async function(){
  if(!venmoSlug()){ setSaveMsg('msg err', 'Enter your Venmo handle first, then tap Find My Brackets.'); return; }
  setSaveMsg('msg', 'Looking...');
  const recs = await showMyBrackets();
  if(recs === null) setSaveMsg('msg err', 'Could not reach the database — please try again.');
  else if(!recs.length) setSaveMsg('msg err', 'No saved brackets found for that Venmo handle.');
  else if(recs.length === 1) loadBracketData(recs[0]);
  else setSaveMsg('msg ok', 'Found ' + recs.length + ' brackets — tap one above to open it.');
};
$('btnNew').onclick = function(){
  currentSlot = null;
  Object.keys(myPicks).forEach(k => delete myPicks[k]);
  $('inpBn').value = ''; $('inpTb').value = '';
  document.querySelectorAll('#myList .chip').forEach(c => c.classList.remove('on'));
  renderBracket(bracketPickEl, myPicks, {editable: entriesOpen()});
  updateProgress();
  setSaveMsg('msg', 'Starting a new bracket. Make your picks, then Save.');
};

$('btnPrint').onclick = function(){
  const name = $('inpName').value.trim(), venmo = $('inpVenmo').value.trim();
  $('printWho').textContent = (name ? ('Name: ' + name + '  ·  Bracket: ' + ($('inpBn').value.trim() || 'Bracket ' + (currentSlot || 1)) + (venmo ? '  ·  ' + venmo : '')) : 'Name: ______________________   Venmo: ______________________') + '  ·  Printed ' + new Date().toLocaleString();
  document.querySelector('.print-only').style.display = 'block';
  window.print();
};

/* =====================================================================
   SCORING
   ===================================================================== */
function eliminatedSeeds(official){
  const out = new Set();
  MATCHES.forEach(m => {
    const w = official[m.id]; if(!w) return;
    const [a,b] = getTeams(m, official);
    const loser = (w === a) ? b : a;
    if(loser) out.add(loser);
  });
  return out;
}
function scoreEntry(picks, official){
  let points = 0;
  MATCHES.forEach(m => { if(official[m.id] && picks[m.id] === official[m.id]) points += m.pts; });
  const dead = eliminatedSeeds(official);
  let max = points;
  MATCHES.forEach(m => { if(!official[m.id] && picks[m.id] && !dead.has(picks[m.id])) max += m.pts; });
  return {points:points, max:max};
}
function rankEntries(entries, officialTotal){
  entries.sort((x,y) => {
    if(y.points !== x.points) return y.points - x.points;
    if(officialTotal != null && x.tiebreak != null && y.tiebreak != null){
      const dx = Math.abs(x.tiebreak - officialTotal), dy = Math.abs(y.tiebreak - officialTotal);
      if(dx !== dy) return dx - dy;
    }
    return (x.ts||0) - (y.ts||0);
  });
  return entries;
}

/* =====================================================================
   LEADERBOARD — real-time listener, only after lock (or for the admin),
   only while the panel is on screen and the page is visible.
   ===================================================================== */
let lbEntries = [], lbOfficial = {}, lbOfficialTotal = null, lbBracketDocs = null;
let lbUnsubs = [], lbInView = false;
function canListBrackets(){ return isAdmin || entriesLocked(); }

function renderLbPanel(){
  const live = canListBrackets();
  $('lbPrelock').style.display = live ? 'none' : '';
  $('lbLive').style.display = live ? '' : 'none';
  $('lbAdminNote').style.display = (live && !entriesLocked()) ? '' : 'none';
  if(!live){
    $('boardStatus').textContent = '';
    $('lbDeadlineText').textContent = fieldSet ? ('Entries lock ' + fmtET(deadlineMs)) : 'The field is set on Selection Day — Sunday, Dec 6.';
    updateCountdown();
  }
  syncLeaderboardListener();
}
function updateCountdown(){
  const el = $('lbCountdown');
  if(!fieldSet){ el.textContent = 'Coming soon'; return; }
  let s = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
  const d = Math.floor(s/86400); s %= 86400; const h = Math.floor(s/3600); s %= 3600; const m = Math.floor(s/60); s %= 60;
  el.textContent = (d ? d + 'd ' : '') + h + 'h ' + String(m).padStart(2,'0') + 'm ' + String(s).padStart(2,'0') + 's';
}
setInterval(() => { if($('lbPrelock').style.display !== 'none') updateCountdown(); }, 1000);   // display only, no database reads

function syncLeaderboardListener(){
  const want = configState === 'ok' && canListBrackets() && lbInView && !document.hidden;
  if(want && !lbUnsubs.length){
    $('boardStatus').textContent = 'Loading…';
    const onErr = e => { console.error('leaderboard listener', e); detachLeaderboard(); $('boardStatus').textContent = 'Could not load the leaderboard: ' + errText(e); };
    lbUnsubs.push(onSnapshot(collection(db, 'brackets'), snap => {
      lbBracketDocs = snap.docs.map(d => ({id:d.id, ...d.data()}));
      renderLeaderboard();
    }, onErr));
    lbUnsubs.push(onSnapshot(doc(db, 'official', 'main'), snap => {
      const o = snap.exists() ? snap.data() : {};
      lbOfficial = o.picks || {}; lbOfficialTotal = o.finalTotal != null ? o.finalTotal : null;
      renderLeaderboard();
    }, onErr));
  } else if(!want && lbUnsubs.length){
    detachLeaderboard();
  }
}
function detachLeaderboard(){ lbUnsubs.forEach(u => u()); lbUnsubs = []; }

function renderLeaderboard(){
  if(!lbBracketDocs) return;
  const tbody = document.querySelector('#lbTable tbody');
  const entries = lbBracketDocs.map(d => {
    const s = scoreEntry(d.picks || {}, lbOfficial);
    return {name:d.name, bracketName:d.bracketName, bracket:bracketLabel(d), slot:d.slot, picks:d.picks || {}, tiebreak:d.tiebreak, ts:tsMs(d.ts), points:s.points, max:s.max};
  });
  rankEntries(entries, lbOfficialTotal);
  lbEntries = entries;
  if(!entries.length){ tbody.innerHTML = ''; $('boardStatus').textContent = 'No brackets saved yet.'; renderChat(); return; }
  tbody.innerHTML = entries.map((e,i) => {
    const champ = e.picks.final ? teamOf(e.picks.final).name : '—';
    return '<tr data-idx="' + i + '" tabindex="0" aria-label="' + esc(e.name + ', ' + e.bracket + ': view picks') + '"><td>' + (i+1) + '</td>' +
      '<td><span class="lb-name">' + esc(e.name) + '</span><span class="lb-sub">' + esc(e.bracket) + '</span></td>' +
      '<td class="lb-bn">' + esc(e.bracket) + '</td><td>' + esc(champ) +
      '</td><td><span class="pill">' + e.points + '</span></td><td>' + e.max + '</td></tr>';
  }).join('');
  tbody.querySelectorAll('tr').forEach(tr => {
    tr.onkeydown = e => { if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); tr.onclick(); } };
    tr.onclick = function(){
      const entry = lbEntries[parseInt(tr.dataset.idx, 10)];
      $('lbDetailName').textContent = entry.name + ' - ' + entry.bracket;
      $('lbDetailMeta').textContent = 'Tiebreak: ' + (entry.tiebreak != null ? entry.tiebreak : '—');
      $('lbDetailWrap').style.display = 'block';
      renderBracket($('bracketLbDetail'), entry.picks, {editable:false, official:lbOfficial});
      $('lbDetailWrap').scrollIntoView({behavior:'smooth'});
    };
  });
  $('boardStatus').textContent = entries.length + ' bracket' + (entries.length===1?'':'s') + ' · ' + Object.keys(lbOfficial).length + ' of ' + TOTAL_MATCHES + ' final · live';
  renderChat();   // refresh ranks next to chat names
}
$('btnCloseLbDetail').onclick = () => { $('lbDetailWrap').style.display = 'none'; };

/* =====================================================================
   TRASH TALK — newest 50 messages, live only while the panel is on screen
   ===================================================================== */
let chatDocs = null, chatUnsub = null, chatInView = false, lastSentAt = 0, chatFirstPaint = true;
const chatList = $('chatList'), chatAuthorEl = $('chatAuthor'), chatTextEl = $('chatText');

function syncChatListener(){
  const want = chatInView && !document.hidden;
  if(want && !chatUnsub){
    $('chatStatus').textContent = ''; $('chatErr').textContent = '';
    chatUnsub = onSnapshot(query(collection(db, 'chat'), orderBy('ts', 'desc'), limit(CHAT_LIMIT)), snap => {
      chatDocs = snap.docs.map(d => ({id:d.id, ...d.data({serverTimestamps:'estimate'})})).reverse();
      renderChat();
    }, e => {
      console.error('chat listener', e);
      chatUnsub = null;
      $('chatStatus').textContent = 'offline';
      $('chatErr').textContent = 'Could not load the chat: ' + errText(e);
    });
  } else if(!want && chatUnsub){
    chatUnsub(); chatUnsub = null;
  }
}
function rankLookup(){   // decorative: exact bracket-name / entrant-name match, only once standings are public
  const map = new Map();
  if(!entriesLocked() || !lbEntries.length) return map;
  lbEntries.forEach((e, i) => [e.bracketName, e.name].forEach(n => { if(n && !map.has(n)) map.set(n, i+1); }));
  return map;
}
function renderChat(){
  if(!chatDocs) return;
  const atBottom = chatList.scrollHeight - chatList.scrollTop - chatList.clientHeight < 60;
  if(!chatDocs.length){
    chatList.innerHTML = '<div class="chat-empty">No trash talk yet. Say something.</div>';
  } else {
    const ranks = rankLookup();
    chatList.innerHTML = chatDocs.map(m => {
      const r = ranks.get(m.author);
      return '<div class="cm"><div class="cm-h"><span class="cm-a">' + esc(m.author) + '</span>' +
        (r ? '<span class="cm-r">#' + r + '</span>' : '') +
        '<span class="cm-t">' + esc(relTime(tsMs(m.ts))) + '</span>' +
        (isAdmin ? '<button class="cm-del" data-id="' + esc(m.id) + '">Delete</button>' : '') +
        '</div><div class="cm-x">' + esc(m.text) + '</div></div>';
    }).join('');
  }
  if(atBottom || chatFirstPaint){ chatList.scrollTop = chatList.scrollHeight; chatFirstPaint = false; }
}
setInterval(() => { if(chatUnsub) renderChat(); }, 30000);   // refresh the "5m ago" labels (no reads)

chatList.addEventListener('click', async e => {
  const btn = e.target.closest('.cm-del');
  if(!btn || !isAdmin) return;
  if(!confirm('Delete this message?')) return;
  try{ await deleteDoc(doc(db, 'chat', btn.dataset.id)); }
  catch(err){ $('chatErr').textContent = 'Delete failed: ' + errText(err); }
});

/* Author name: whatever they set last time; otherwise their bracket name / name from the form. */
const AUTHOR_KEY = 'cfp:chatAuthor';
chatAuthorEl.value = lsGet(AUTHOR_KEY) || '';
function syncChatAuthorDefault(){
  if(lsGet(AUTHOR_KEY)) return;
  const v = ($('inpBn').value.trim() || $('inpName').value.trim()).slice(0, 40);
  if(v) chatAuthorEl.value = v;
}
['inpName','inpBn'].forEach(id => $(id).addEventListener('change', syncChatAuthorDefault));
chatAuthorEl.addEventListener('change', () => {
  const v = chatAuthorEl.value.trim().slice(0, 40);
  chatAuthorEl.value = v;
  lsSet(AUTHOR_KEY, v);
});
chatTextEl.addEventListener('input', () => {
  const n = chatTextEl.value.length;
  $('chatCount').textContent = n > CHAT_MAX_LEN - 60 ? (CHAT_MAX_LEN - n) + ' left' : '';
});

$('chatForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('chatErr'); err.textContent = '';
  const text = chatTextEl.value.trim();
  if(!text) return;
  if(text.length > CHAT_MAX_LEN){ err.textContent = 'Keep it under ' + CHAT_MAX_LEN + ' characters.'; return; }
  syncChatAuthorDefault();
  const author = chatAuthorEl.value.trim().slice(0, 40);
  if(!author){ err.textContent = 'Add your name next to "Posting as" first.'; chatAuthorEl.focus(); return; }
  if(Date.now() - lastSentAt < CHAT_GAP_MS){ err.textContent = 'Easy there — one message every 3 seconds.'; return; }
  lastSentAt = Date.now();
  lsSet(AUTHOR_KEY, author);
  // Clear the box right away so anything typed while the send is in flight isn't wiped; restore it on failure.
  chatTextEl.value = ''; $('chatCount').textContent = '';
  try{
    await ensureSignedIn();
    await addDoc(collection(db, 'chat'), {text:text, author:author, ts:serverTimestamp()});
    chatList.scrollTop = chatList.scrollHeight;
  }catch(e2){
    lastSentAt = 0;
    if(!chatTextEl.value) chatTextEl.value = text;
    err.textContent = 'Could not send: ' + errText(e2);
  }
});

/* =====================================================================
   Visibility: listeners attach only while their panel is on screen and the tab is visible
   ===================================================================== */
const paneIO = new IntersectionObserver(entries => entries.forEach(en => {
  if(en.target.id === 'leaderboard'){ lbInView = en.isIntersecting; syncLeaderboardListener(); }
  else { chatInView = en.isIntersecting; syncChatListener(); }
}));
paneIO.observe($('leaderboard')); paneIO.observe($('trashtalk'));
document.addEventListener('visibilitychange', () => { syncLeaderboardListener(); syncChatListener(); });

/* Navbar: highlight every section crossing a band just below the navbar (on desktop the top two sit side by side). */
const navLinks = Array.from(document.querySelectorAll('.topnav a[data-sec]'));
const onScreen = new Set();
const navIO = new IntersectionObserver(entries => {
  entries.forEach(en => en.isIntersecting ? onScreen.add(en.target.id) : onScreen.delete(en.target.id));
  navLinks.forEach(a => a.classList.toggle('active', onScreen.has(a.dataset.sec)));
}, {rootMargin:'-130px 0px -55% 0px'});
navLinks.forEach(a => navIO.observe($(a.dataset.sec)));

/* =====================================================================
   ADMIN — Google sign-in; the rules only honour ADMIN_EMAIL
   ===================================================================== */
const officialPicks = {};
const bracketAdminEl = $('bracketAdmin');
renderBracket(bracketAdminEl, officialPicks, {editable:true});

function buildCfgRows(){
  $('cfgRows').innerHTML = TEAMS.map(t =>
    '<div class="cfgrow"><div class="sd">#' + t.seed + '</div>' +
    '<input type="text" data-seed="' + t.seed + '" value="' + esc(fieldSet ? t.name : '') + '" placeholder="Team for seed ' + t.seed + '">' +
    '<input type="color" data-color="' + t.seed + '" value="' + esc(t.color || '#9aa3b2') + '"></div>').join('');
}
buildCfgRows();

function renderAdminState(){
  const u = auth.currentUser;
  $('adminGate').style.display = isAdmin ? 'none' : '';
  $('adminContent').style.display = isAdmin ? '' : 'none';
  const googleNonAdmin = !!(u && !u.isAnonymous && !isAdmin);
  $('adminGateText').textContent = googleNonAdmin ? ('Signed in as ' + (u.email || 'unknown') + ', which is not the organizer account.') : 'Organizer only.';
  $('btnAdminSignIn').style.display = googleNonAdmin ? 'none' : '';
  $('btnAdminSignOutGate').style.display = googleNonAdmin ? '' : 'none';
  if(isAdmin) $('adminWho').textContent = 'Signed in as ' + u.email;
}
async function loadAdminData(){
  await configLoaded;
  $('inpDeadline').value = isoET(deadlineMs);
  buildCfgRows(); loadOfficialResults(); loadSubmissions();
}
let adminLoaded = false;
onAuthStateChanged(auth, u => {
  const was = isAdmin;
  isAdmin = userIsAdmin(u);
  resolveAuthReady();
  renderAdminState();
  if(isAdmin && !adminLoaded){ adminLoaded = true; loadAdminData(); }
  if(!isAdmin) adminLoaded = false;
  if(was !== isAdmin){ renderLbPanel(); renderChat(); }
});
$('btnAdminSignIn').onclick = async function(){
  $('adminErr').textContent = '';
  try{ await signInWithPopup(auth, new GoogleAuthProvider()); }
  catch(e){
    if(e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return;
    $('adminErr').textContent = e.code === 'auth/popup-blocked' ? 'Your browser blocked the sign-in popup. Allow popups for this site and try again.' : ('Sign-in failed: ' + (e.message || e.code));
  }
};
$('btnAdminSignOut').onclick = $('btnAdminSignOutGate').onclick = () => signOut(auth);

$('btnSaveField').onclick = async function(){
  const msg = $('fieldMsg');
  const teams = [];
  for(let s = 1; s <= 12; s++){
    const name = document.querySelector('input[data-seed="' + s + '"]').value.trim();
    const color = document.querySelector('input[data-color="' + s + '"]').value;
    if(!name){ msg.style.color = '#ff9b8a'; msg.textContent = 'Seed ' + s + ' needs a team name.'; return; }
    teams.push({seed:s, name:name, color:color});
  }
  const dl = $('inpDeadline').value.trim();
  const dlMs = Date.parse(dl);
  if(isNaN(dlMs)){ msg.style.color = '#ff9b8a'; msg.textContent = 'Deadline format looks wrong. Example: 2026-12-18T20:00:00-05:00'; return; }
  msg.style.color = ''; msg.textContent = 'Saving...';
  try{
    await setDoc(doc(db, 'config', 'main'), {teams:teams, deadline:Timestamp.fromMillis(dlMs), updatedAt:serverTimestamp()});
  }catch(e){ msg.style.color = '#ff9b8a'; msg.textContent = 'Save failed: ' + errText(e); return; }
  msg.style.color = '#7ee0a8'; msg.textContent = 'Saved — the bracket is now open to everyone.';
  TEAMS = teams; fieldSet = true; configState = 'ok'; deadlineMs = dlMs;
  onStateChange();
  renderBracket(bracketAdminEl, officialPicks, {editable:true});
};

async function loadOfficialResults(){
  const msg = $('resultsMsg');
  msg.className = 'msg'; msg.textContent = 'Loading official results...';
  let snap;
  try{ snap = await getDoc(doc(db, 'official', 'main')); }
  catch(e){ msg.className = 'msg err'; msg.textContent = 'Could not load: ' + errText(e); return; }
  if(snap.exists()){
    const data = snap.data();
    Object.keys(officialPicks).forEach(k => delete officialPicks[k]);
    Object.assign(officialPicks, data.picks || {});
    $('admTb').value = data.finalTotal != null ? data.finalTotal : '';
    renderBracket(bracketAdminEl, officialPicks, {editable:true});
    $('lastUpdated').textContent = data.updatedAt ? ('Last updated: ' + new Date(tsMs(data.updatedAt)).toLocaleString()) : '';
    msg.className = 'msg ok'; msg.textContent = 'Loaded official results.';
  } else { msg.className = 'msg'; msg.textContent = 'No official results saved yet — click the winner of each game as it finishes.'; }
}
$('btnLoadResults').onclick = loadOfficialResults;
$('btnSaveResults').onclick = async function(){
  const msg = $('resultsMsg');
  msg.className = 'msg'; msg.textContent = 'Saving official results...';
  const tb = $('admTb').value.trim();
  try{
    await setDoc(doc(db, 'official', 'main'), {picks:{...officialPicks}, finalTotal: tb === '' ? null : Number(tb), updatedAt:serverTimestamp()});
  }catch(e){ msg.className = 'msg err'; msg.textContent = 'Save failed: ' + errText(e); return; }
  msg.className = 'msg ok'; msg.textContent = 'Saved. The leaderboard updates live.';
  $('lastUpdated').textContent = 'Last updated: ' + new Date().toLocaleString();
};

function renderPayments(rows){   // who owes what — one line per Venmo account, however many brackets they entered
  const by = {};
  rows.forEach(d => {
    const k = slug(d.venmo) || '(missing)';
    (by[k] = by[k] || {venmo:d.venmo || '(missing)', names:new Set(), brackets:[], n:0}).n++;
    by[k].names.add(d.name); by[k].brackets.push(bracketLabel(d));
  });
  const list = Object.values(by).sort((a,b) => b.n - a.n);
  const total = list.reduce((s,x) => s + x.n, 0);
  $('payStatus').textContent = list.length + ' Venmo account' + (list.length===1?'':'s') + ' · ' + total + ' bracket' + (total===1?'':'s') + ' · $' + (total*ENTRY_FEE) + ' expected at $' + ENTRY_FEE + ' each';
  document.querySelector('#payTable tbody').innerHTML = list.map(x =>
    '<tr><td>' + esc(x.venmo) + '</td><td>' + esc([...x.names].join(', ')) + '<span class="lb-sub show">' + esc(x.brackets.join(', ')) + '</span></td><td>' + x.n + '</td><td>$' + (x.n*ENTRY_FEE) + '</td></tr>').join('');
}
async function loadSubmissions(){
  const status = $('submissionsStatus');
  const tbody = document.querySelector('#submissionsTable tbody');
  status.textContent = 'Loading submissions...'; tbody.innerHTML = '';
  let bSnap, pSnap;
  try{ [bSnap, pSnap] = await Promise.all([getDocs(collection(db, 'brackets')), getDocs(collection(db, 'payments'))]); }
  catch(e){ status.textContent = 'Could not load: ' + errText(e); return; }
  const pay = Object.fromEntries(pSnap.docs.map(d => [d.id, d.data()]));
  const rows = bSnap.docs.map(d => ({id:d.id, ...d.data(), venmo:(pay[d.id] || {}).venmo || ''}));
  if(!rows.length){ status.textContent = 'No brackets submitted yet.'; renderPayments([]); return; }
  rows.sort((a,b) => (tsMs(a.ts)||0) - (tsMs(b.ts)||0));
  status.textContent = rows.length + ' bracket' + (rows.length===1?'':'s') + ' submitted';
  renderPayments(rows);
  tbody.innerHTML = rows.map((d,i) =>
    '<tr><td>' + esc(d.name) + '</td><td>' + esc(bracketLabel(d)) + '</td><td>' + esc(d.venmo || '—') + '</td><td>' + (d.ts ? fmtET(d.ts) : '—') + '</td><td>' +
    esc(d.picks && d.picks.final ? teamOf(d.picks.final).name : '—') + '</td><td>' + (d.tiebreak != null ? esc(d.tiebreak) : '—') +
    '</td><td style="white-space:nowrap;"><button class="btn btn-ghost btn-sm" data-view="' + i + '">View</button> ' +
    '<button class="btn btn-ghost btn-sm" data-del="' + i + '" style="color:#ff9b8a;">Delete</button></td></tr>').join('');
  tbody.querySelectorAll('button[data-view]').forEach(btn => btn.onclick = function(){
    const d = rows[parseInt(btn.dataset.view, 10)];
    $('submissionDetailName').textContent = personAndBracket(d) + ' — ' + (d.venmo || 'no Venmo on file');
    $('submissionDetailWrap').style.display = 'block';
    renderBracket($('bracketSubmissionDetail'), d.picks || {}, {editable:false});
    $('submissionDetailWrap').scrollIntoView({behavior:'smooth'});
  });
  tbody.querySelectorAll('button[data-del]').forEach(btn => btn.onclick = async function(){
    const d = rows[parseInt(btn.dataset.del, 10)];
    if(!confirm('Permanently delete "' + personAndBracket(d) + '" and its payment record?')) return;
    try{
      const batch = writeBatch(db);
      batch.delete(doc(db, 'brackets', d.id)); batch.delete(doc(db, 'payments', d.id));
      await batch.commit();
    }catch(e){ status.textContent = 'Delete failed: ' + errText(e); return; }
    loadSubmissions();
  });
}
$('btnLoadSubmissions').onclick = loadSubmissions;
$('btnCloseSubmissionDetail').onclick = () => { $('submissionDetailWrap').style.display = 'none'; };

/* Emulator-only hook so automated tests can sign in as a Google user without a real popup. */
if(USE_EMULATOR){
  window.__cfpTest = {
    signInGoogle: email => signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({sub:'test-' + email, email:email, email_verified:true}))),
    signOut: () => signOut(auth),
  };
}

const configLoaded = loadConfig();
updateProgress();
