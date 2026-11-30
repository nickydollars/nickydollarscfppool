import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, connectAuthEmulator, onAuthStateChanged, signInAnonymously, signInWithPopup, signInWithCredential,
         signOut, GoogleAuthProvider } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore, connectFirestoreEmulator, doc, collection, query, where, orderBy, limit, getDoc, getDocs, setDoc, addDoc,
         deleteDoc, writeBatch, onSnapshot, serverTimestamp, Timestamp, getCountFromServer } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

/* =====================================================================
   CONFIG — everything you might want to tweak lives here
   ===================================================================== */
const ADMIN_EMAIL = 'nickydollars@gmail.com';   // also enforced in firestore.rules — change both together
const DEFAULT_DEADLINE = '2026-12-18T20:00:00-05:00'; // first kickoff (Fri Dec 18, 8pm ET)
const DEFAULT_OPENS_AT = '2026-12-06T12:00:00-05:00'; // countdown target until the admin saves config/launch
const PTS = { R1:1, QF:2, SF:4, F:8 };         // points per correct game, by round
const MAX_BRACKETS = 5;                        // brackets one Venmo account may enter (rules allow slot 1-5)
const ENTRY_FEE = 20;                          // $ per bracket — only shown in the Admin payments table, never on public pages
const CHAT_LIMIT = 25, CHAT_MAX_LEN = 280, CHAT_GAP_MS = 3000;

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
// entriesOpen() / entriesLocked() are defined with the launch state machine below.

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
   Auth — anonymous for invited players (signed in when they join), Google for the admin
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
   Clock. The UI trusts the device clock, but if it is badly off (> 5 s) we
   correct it from the Date header of a HEAD request to our own site. That is
   free (no Firestore reads or writes). The rules enforce the real times on the
   server regardless, so a wrong clock can only make the countdown look wrong.
   ===================================================================== */
let clockSkewMs = 0;
function now(){ return Date.now() + clockSkewMs; }
async function estimateClockSkew(){
  if(USE_EMULATOR) return;   // tests drive a fake clock
  try{
    const t0 = Date.now();
    const res = await fetch(location.origin + '/', {method:'HEAD', cache:'no-store'});
    const t1 = Date.now();
    const server = Date.parse(res.headers.get('date') || '');
    if(isNaN(server)) return;
    const age = (parseInt(res.headers.get('age') || '0', 10) || 0) * 1000;   // a CDN-cached reply's Date is older by Age
    const off = server + age + 500 - (t0 + t1) / 2;                          // +500: the header only has whole seconds
    if(Math.abs(off) > 5000){ clockSkewMs = off; onStateChange(); }
  }catch(e){}
}

/* =====================================================================
   Pool state: config/main (field + deadline), config/launch (opensAt),
   config/rules (house rules). All three are live onSnapshot listeners.
   ===================================================================== */
let launchExists = false, opensAtMs = Date.parse(DEFAULT_OPENS_AT), houseRulesText = '';
const loaded = {main:false, launch:false};
let resolveConfigReady; const configReady = new Promise(r => resolveConfigReady = r);

/* phase: 'loading' | 'error' | 'prelaunch' | 'announcing' | 'live' | 'locked' */
function phase(){
  if(configState === 'error') return 'error';
  if(!loaded.main || !loaded.launch) return 'loading';
  if(fieldSet && now() >= deadlineMs) return 'locked';
  if(!launchExists || now() < opensAtMs) return 'prelaunch';
  if(!fieldSet) return 'announcing';
  return 'live';
}
function entriesOpen(){ return phase() === 'live'; }
function entriesLocked(){ return phase() === 'locked'; }

function listenConfig(){
  const fail = e => { console.error('config listener', e); configState = 'error'; onStateChange(); };
  onSnapshot(doc(db, 'config', 'main'), snap => {
    const cfg = snap.exists() ? snap.data() : null;
    if(cfg && Array.isArray(cfg.teams) && cfg.teams.length === 12){ TEAMS = cfg.teams; fieldSet = true; }
    else { TEAMS = defaultTeams(); fieldSet = false; }
    deadlineMs = (cfg && cfg.deadline && tsMs(cfg.deadline)) || Date.parse(DEFAULT_DEADLINE);
    loaded.main = true; afterConfigSnapshot();
  }, fail);
  onSnapshot(doc(db, 'config', 'launch'), snap => {
    const l = snap.exists() ? snap.data() : null;
    launchExists = !!(l && l.opensAt && tsMs(l.opensAt));
    opensAtMs = launchExists ? tsMs(l.opensAt) : Date.parse(DEFAULT_OPENS_AT);
    loaded.launch = true; afterConfigSnapshot();
  }, fail);
  onSnapshot(doc(db, 'config', 'rules'), snap => {
    houseRulesText = (snap.exists() && typeof snap.data().text === 'string') ? snap.data().text : '';
    renderHouseRules();
  }, e => console.error('rules listener', e));
}
function afterConfigSnapshot(){
  if(loaded.main && loaded.launch){ configState = 'ok'; resolveConfigReady(); }
  onStateChange();
}

/* =====================================================================
   Invite-only membership. ?k=CODE is remembered, removed from the address
   bar, and used once to create members/{uid}. The rules check the code.
   ===================================================================== */
const INVITE_KEY = 'cfp:invite';
let memberState = 'none';   // 'none' | 'checking' | 'member' | 'bad' | 'error'
(function captureInviteFromUrl(){
  const url = new URL(location.href);
  const k = url.searchParams.get('k');
  if(k == null) return;
  if(k.trim()) lsSet(INVITE_KEY, k.trim().slice(0, 40));
  const rest = location.search.slice(1).split('&').filter(p => p && !/^k(=|$)/.test(p));   // drop only k=…, keep the rest as typed
  history.replaceState(null, '', location.pathname + (rest.length ? '?' + rest.join('&') : '') + location.hash);
})();
function lsDel(k){ try{ localStorage.removeItem(k); }catch(e){} }

let memberCheckSeq = 0;
async function checkMembership(u){
  const seq = ++memberCheckSeq;
  const code = lsGet(INVITE_KEY);
  const set = st => { if(seq === memberCheckSeq){ memberState = st; onStateChange(); } };
  if(isAdmin) return set('none');                       // the admin doesn't need to be a member
  if(!u){
    if(!code) return set('none');
    set('checking');
    try{ await signInAnonymously(auth); }               // onAuthStateChanged runs again with the new user
    catch(e){ console.error(e); set('error'); }
    return;
  }
  set('checking');
  try{
    const mine = await getDoc(doc(db, 'members', u.uid));
    if(mine.exists()) return set('member');
    if(!code) return set('none');
    await setDoc(doc(db, 'members', u.uid), {code:code, ts:serverTimestamp()});
    set('member');
  }catch(e){
    console.error('membership', e);
    if(e.code === 'permission-denied'){ lsDel(INVITE_KEY); set('bad'); } else set('error');
  }
}

/* view: what this visitor gets. 'site' = the live site; 'landing' = countdown / rules / invite message. */
function view(){
  const p = phase();
  if(p === 'loading' || p === 'error') return p;
  if(isAdmin) return 'site';
  if((p === 'live' || p === 'locked') && memberState === 'member') return 'site';
  return 'landing';
}

/* =====================================================================
   Rendering the page for the current state. Runs on every snapshot, auth
   change, and when the 1-second ticker sees the phase change (countdown → 0,
   deadline). No reloads, no polling of the database.
   ===================================================================== */
let mounted = false;
function onStateChange(){
  const v = view(), p = phase();
  document.body.dataset.view = v; document.body.dataset.phase = p;
  if(v === 'site' && !mounted) mountLive();
  if(v !== 'site' && mounted) unmountLive();
  renderNav(); renderLanding(); updateBanner(); renderAdminPreview();
  if(mounted){
    renderBracket(bracketPickEl, myPicks, {editable: entriesOpen()});
    updateProgress();
    renderLbPanel();
    renderChat();
  }
  lastPhase = p;
  syncTicker();
}

let lastPhase = null, ticker = null;
function tick(){
  updateLandingCountdown();
  if(mounted) updateCountdown();
  if(phase() !== lastPhase) onStateChange();
}
function syncTicker(){   // one 1-second display timer, stopped while the tab is hidden
  if(document.hidden){ if(ticker){ clearInterval(ticker); ticker = null; } return; }
  if(!ticker) ticker = setInterval(tick, 1000);
}
document.addEventListener('visibilitychange', () => {
  syncTicker();
  if(!document.hidden) tick();
  syncLeaderboardListener(); syncChatListener();
});

function renderNav(){
  document.querySelectorAll('.topnav a[data-live]').forEach(a => { a.hidden = !mounted; });
}
function renderAdminPreview(){
  const p = phase(), el = $('adminPreview');
  const show = isAdmin && mounted && p !== 'live' && p !== 'locked';
  el.hidden = !show;
  if(show) el.textContent = 'Admin preview: everyone else currently sees the ' + (p === 'prelaunch' ? 'countdown' : '"field is being announced"') + ' page.';
}
function updateBanner(){
  const b = $('statusBanner'), v = view();
  b.hidden = !(v === 'site' || v === 'loading' || v === 'error');
  if(configState === 'error'){ b.className = 'banner closed'; b.textContent = 'Could not reach the database. Check your connection and refresh the page.'; }
  else if(v === 'loading'){ b.className = 'banner'; b.textContent = 'Loading…'; }
  else if(!fieldSet){
    b.className = 'banner'; b.textContent = '🏈 The bracket opens when the field is announced on Selection Day — Sunday, Dec 6. Check back then!';
  } else if(entriesLocked()){
    b.className = 'banner closed'; b.textContent = '🔒 Entries are closed — the playoff is underway. Check the Leaderboard.';
  } else {
    b.className = 'banner open';
    b.textContent = '✅ Entries are open until ' + fmtET(deadlineMs) + '.';
  }
}

function renderLanding(){
  const el = $('landing'), v = view(), p = phase();
  el.hidden = v !== 'landing';
  if(v !== 'landing'){ el.innerHTML = ''; return; }
  let html = '';
  if(p === 'prelaunch'){
    html = '<div class="cd-label">Entries open in</div><div class="cd" id="cdBoxes" role="timer" aria-label="Time until entries open"></div>' +
      '<div class="small" id="cdWhen">' + esc(fmtET(opensAtMs)) + '</div>';
  } else if(p === 'announcing'){
    html = '<div class="land-msg">The field is being announced. Check back in a few minutes.</div>';
  } else if(memberState === 'checking'){
    html = '<div class="land-msg">Checking your invite…</div>';
  }
  let note = '', warn = false;
  if(memberState === 'error'){ note = 'Could not check your invite. Check your connection and refresh the page.'; warn = true; }
  else if(memberState === 'bad' || ((p === 'live' || p === 'locked') && memberState === 'none')){ note = 'This pool is invite-only. Use the link you were texted.'; warn = memberState === 'bad'; }
  else if(memberState === 'member'){ note = 'You’re on the invite list. Entries open when the field is announced.'; }
  else if(memberState !== 'checking'){ note = 'Invite-only. Entries open when the field is announced.'; }
  el.innerHTML = html + (note ? '<div class="land-note' + (warn ? ' warn' : '') + '" id="landNote">' + esc(note) + '</div>' : '');
  updateLandingCountdown();
}
function updateLandingCountdown(){
  const box = $('cdBoxes');
  if(!box) return;
  let s = Math.max(0, Math.floor((opensAtMs - now()) / 1000));
  if(!launchExists && s === 0){ box.outerHTML = '<div class="land-msg">Opening soon.</div>'; return; }
  const d = Math.floor(s/86400); s %= 86400; const h = Math.floor(s/3600); s %= 3600; const m = Math.floor(s/60); s %= 60;
  box.innerHTML = [[d,'Days'],[h,'Hours'],[m,'Minutes'],[s,'Seconds']]
    .map(([n,l]) => '<div><b>' + String(n).padStart(2,'0') + '</b><small>' + l + '</small></div>').join('');
}

/* =====================================================================
   RULES & SCORING — generated from PTS / MATCHES so it can't drift from
   the scoring code. Extra "House rules" come from config/rules (admin).
   ===================================================================== */
function renderRules(){
  const rows = ROUNDS.map(r => {
    const games = MATCHES.filter(m => m.round === r.key).length;
    return {label:ROUND_META[r.key].label, pts:PTS[r.key], games:games, total:PTS[r.key] * games};
  });
  const perfect = rows.reduce((s, r) => s + r.total, 0);
  $('rulesBody').innerHTML =
    '<div><h3 class="sec">How it works</h3><ul>' +
      '<li>Pick the winner of all ' + TOTAL_MATCHES + ' games in the 12-team College Football Playoff bracket, from the first round through the national championship.</li>' +
      '<li>Seeds 1–4 have a first-round bye. The bracket is fixed: no re-seeding.</li>' +
      '<li>Up to ' + MAX_BRACKETS + ' brackets per person.</li>' +
      '<li>Entries lock at the deadline (the first kickoff). After lock, everyone’s picks are revealed and the leaderboard goes live.</li>' +
    '</ul><h3 class="sec">Tiebreaker</h3>' +
    '<p>Enter your guess for the total combined points scored in the national championship game. If brackets are tied on points, the guess closest to the actual total wins, whether it was over or under. If they are still tied, the bracket that was last saved earlier ranks higher.</p></div>' +
    '<div><h3 class="sec">Points</h3><table class="pts" id="ptsTable"><thead><tr><th>Round</th><th class="n">Points per correct pick</th><th class="n">Games</th><th class="n">Round total</th></tr></thead><tbody>' +
      rows.map(r => '<tr><td>' + esc(r.label) + '</td><td class="n">' + r.pts + '</td><td class="n">' + r.games + '</td><td class="n">' + r.total + '</td></tr>').join('') +
      '<tr class="total"><td>Perfect bracket</td><td class="n"></td><td class="n">' + TOTAL_MATCHES + '</td><td class="n">' + perfect + '</td></tr>' +
    '</tbody></table></div>';
}
function renderHouseRules(){
  const t = (houseRulesText || '').trim();
  $('houseRules').hidden = !t;
  $('houseRulesText').textContent = t;   // textContent: plain text only, no HTML or links
}
renderRules();
renderHouseRules();
$('rulesBox').open = window.matchMedia('(min-width: 900px)').matches;   // open on desktop, closed on phones

/* =====================================================================
   LIVE SITE — cloned from <template id="liveTpl"> only when allowed.
   ===================================================================== */
const myPicks = {};
let bracketPickEl = null, chatList = null, chatAuthorEl = null, chatTextEl = null, paneIO = null;

function mountLive(){
  $('liveMount').appendChild($('liveTpl').content.cloneNode(true));
  mounted = true;
  wireLive();
}
function unmountLive(){
  detachLeaderboard();
  if(chatUnsub){ chatUnsub(); chatUnsub = null; }
  if(paneIO){ paneIO.disconnect(); paneIO = null; }
  ['leaderboard','trashtalk','mybracket'].forEach(id => { const el = $(id); if(el) navIO.unobserve(el); onScreen.delete(id); });
  $('liveMount').innerHTML = '';
  mounted = false; lbInView = false; chatInView = false;
  chatDocs = null; chatFirstPaint = true; lbBracketDocs = null; lbEntries = [];
  bracketPickEl = chatList = chatAuthorEl = chatTextEl = null;
}

function wireLive(){
  bracketPickEl = $('bracketPick');
  bracketPickEl._onChange = updateProgress;
  renderBracket(bracketPickEl, myPicks, {editable: entriesOpen()});
  updateProgress();

  $('btnReset').onclick = function(){
    if(!confirm('Clear all your picks?')) return;
    Object.keys(myPicks).forEach(k => delete myPicks[k]);
    renderBracket(bracketPickEl, myPicks, {editable: entriesOpen()});
    updateProgress();
    setSaveMsg('msg','');
  };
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
  $('btnCloseLbDetail').onclick = () => { $('lbDetailWrap').style.display = 'none'; };

  // Trash Talk
  chatList = $('chatList'); chatAuthorEl = $('chatAuthor'); chatTextEl = $('chatText');
  chatList.addEventListener('click', async e => {
    const btn = e.target.closest('.cm-del');
    if(!btn || !isAdmin) return;
    if(!confirm('Delete this message?')) return;
    try{ await deleteDoc(doc(db, 'chat', btn.dataset.id)); }
    catch(err){ $('chatErr').textContent = 'Delete failed: ' + errText(err); }
  });
  chatAuthorEl.value = lsGet(AUTHOR_KEY) || '';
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
  $('chatForm').addEventListener('submit', sendChat);

  // Listeners attach only while their panel is on screen and the tab is visible
  paneIO = new IntersectionObserver(entries => entries.forEach(en => {
    if(en.target.id === 'leaderboard'){ lbInView = en.isIntersecting; syncLeaderboardListener(); }
    else { chatInView = en.isIntersecting; syncChatListener(); }
  }));
  paneIO.observe($('leaderboard')); paneIO.observe($('trashtalk'));
  ['leaderboard','trashtalk','mybracket'].forEach(id => navIO.observe($(id)));
}

/* =====================================================================
   MY BRACKET
   ===================================================================== */
function updateProgress(){
  if(!mounted) return;
  const done = MATCHES.filter(m => myPicks[m.id]).length;
  $('progressText').textContent = done + ' / ' + TOTAL_MATCHES + ' games picked';
}
function setSaveMsg(cls, text){
  const top = $('saveMsg'), bottom = $('saveMsgBottom');
  if(!top) return;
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

let saving = false;
async function saveBracket(){
  if(saving) return;
  if(!entriesOpen()){ setSaveMsg('msg err', fieldSet ? (entriesLocked() ? 'Entries are closed.' : 'Entries are not open yet.') : 'The bracket is not open yet.'); return; }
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
   After lock, brackets can't change, so members keep a 24-hour local copy
   and only fetch brackets newer than it (keeps us inside the free quota).
   ===================================================================== */
let lbEntries = [], lbOfficial = {}, lbOfficialTotal = null, lbBracketDocs = null;
let lbUnsubs = [], lbInView = false;
const LB_CACHE_TTL = 24 * 3600e3;
function canListBrackets(){ return isAdmin || entriesLocked(); }
function lbCacheKey(){ return 'cfp:lb:' + (USE_EMULATOR ? 'emu:' : '') + deadlineMs; }
function readLbCache(){
  try{ const c = JSON.parse(lsGet(lbCacheKey()) || 'null'); if(c && c.docs && Date.now() - c.savedAt < LB_CACHE_TTL) return c; }catch(e){}
  return null;
}
function slimBracket(d){ const x = d.data(); return {name:x.name, bracketName:x.bracketName, slot:x.slot, picks:x.picks || {}, tiebreak:x.tiebreak, ts:tsMs(x.ts)}; }

function renderLbPanel(){
  if(!mounted) return;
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
  if(!el || $('lbPrelock').style.display === 'none') return;
  if(!fieldSet){ el.textContent = 'Coming soon'; return; }
  let s = Math.max(0, Math.floor((deadlineMs - now()) / 1000));
  const d = Math.floor(s/86400); s %= 86400; const h = Math.floor(s/3600); s %= 3600; const m = Math.floor(s/60); s %= 60;
  el.textContent = (d ? d + 'd ' : '') + h + 'h ' + String(m).padStart(2,'0') + 'm ' + String(s).padStart(2,'0') + 's';
}

function syncLeaderboardListener(){
  const want = mounted && configState === 'ok' && canListBrackets() && lbInView && !document.hidden;
  if(want && !lbUnsubs.length){
    $('boardStatus').textContent = 'Loading…';
    const onErr = e => { console.error('leaderboard listener', e); detachLeaderboard(); if(mounted) $('boardStatus').textContent = 'Could not load the leaderboard: ' + errText(e); };
    const useCache = entriesLocked() && !isAdmin;
    const cache = useCache ? readLbCache() : null;
    const docs = cache ? {...cache.docs} : {};
    const q = cache ? query(collection(db, 'brackets'), where('ts', '>', Timestamp.fromMillis(cache.maxTs || 0))) : collection(db, 'brackets');
    lbUnsubs.push(onSnapshot(q, snap => {
      snap.docChanges().forEach(ch => {
        if(ch.type === 'removed'){ if(!cache) delete docs[ch.doc.id]; }
        else docs[ch.doc.id] = slimBracket(ch.doc);
      });
      lbBracketDocs = Object.entries(docs).map(([id, d]) => ({id:id, ...d}));
      if(useCache){
        const maxTs = lbBracketDocs.reduce((m, d) => Math.max(m, d.ts || 0), cache ? cache.maxTs || 0 : 0);
        lsSet(lbCacheKey(), JSON.stringify({savedAt: cache ? cache.savedAt : Date.now(), maxTs:maxTs, docs:docs}));
      }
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
  if(!lbBracketDocs || !mounted) return;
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

/* =====================================================================
   TRASH TALK — newest CHAT_LIMIT (25) messages, live only while the panel is on screen
   ===================================================================== */
let chatDocs = null, chatUnsub = null, chatInView = false, lastSentAt = 0, chatFirstPaint = true;
const AUTHOR_KEY = 'cfp:chatAuthor';

function syncChatListener(){
  const want = mounted && chatInView && !document.hidden;
  if(want && !chatUnsub){
    $('chatStatus').textContent = ''; $('chatErr').textContent = '';
    chatUnsub = onSnapshot(query(collection(db, 'chat'), orderBy('ts', 'desc'), limit(CHAT_LIMIT)), snap => {
      chatDocs = snap.docs.map(d => ({id:d.id, ...d.data({serverTimestamps:'estimate'})})).reverse();
      renderChat();
    }, e => {
      console.error('chat listener', e);
      chatUnsub = null;
      if(!mounted) return;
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
  if(!chatDocs || !mounted) return;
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

/* Author name: whatever they set last time; otherwise their bracket name / name from the form. */
function syncChatAuthorDefault(){
  if(lsGet(AUTHOR_KEY) || !chatAuthorEl) return;
  const v = ($('inpBn').value.trim() || $('inpName').value.trim()).slice(0, 40);
  if(v) chatAuthorEl.value = v;
}
async function sendChat(e){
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
    if(chatList) chatList.scrollTop = chatList.scrollHeight;
  }catch(e2){
    lastSentAt = 0;
    if(chatTextEl && !chatTextEl.value) chatTextEl.value = text;
    if($('chatErr')) $('chatErr').textContent = 'Could not send: ' + errText(e2);
  }
}

/* Navbar: highlight every section crossing a band just below the navbar (on desktop the top two sit side by side). */
const navLinks = Array.from(document.querySelectorAll('.topnav a[data-sec]'));
const onScreen = new Set();
const navIO = new IntersectionObserver(entries => {
  entries.forEach(en => en.isIntersecting ? onScreen.add(en.target.id) : onScreen.delete(en.target.id));
  navLinks.forEach(a => a.classList.toggle('active', onScreen.has(a.dataset.sec)));
}, {rootMargin:'-130px 0px -55% 0px'});
['rules','admin'].forEach(id => navIO.observe($(id)));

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
  await configReady;
  $('inpDeadline').value = isoET(deadlineMs);
  $('inpOpensAt').value = isoET(opensAtMs);
  $('inpHouseRules').value = houseRulesText; updateHouseCount();
  buildCfgRows(); loadOfficialResults(); loadSubmissions(); loadInvite(); loadMemberCount();
}
let adminLoaded = false;
onAuthStateChanged(auth, u => {
  isAdmin = userIsAdmin(u);
  resolveAuthReady();
  renderAdminState();
  if(isAdmin && !adminLoaded){ adminLoaded = true; loadAdminData(); }
  if(!isAdmin) adminLoaded = false;
  onStateChange();
  checkMembership(u);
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

/* ---- Pool settings: launch time, invite code, members, house rules ---- */
function setMsg(id, ok, text){ const el = $(id); el.style.color = ok == null ? '' : (ok ? '#7ee0a8' : '#ff9b8a'); el.textContent = text; }
$('btnSaveLaunch').onclick = async function(){
  const ms = Date.parse($('inpOpensAt').value.trim());
  if(isNaN(ms)){ setMsg('launchMsg', false, 'Format looks wrong. Example: 2026-12-06T12:00:00-05:00'); return; }
  setMsg('launchMsg', null, 'Saving...');
  try{ await setDoc(doc(db, 'config', 'launch'), {opensAt:Timestamp.fromMillis(ms)}); }
  catch(e){ setMsg('launchMsg', false, 'Save failed: ' + errText(e)); return; }
  setMsg('launchMsg', true, 'Saved. Entries open ' + fmtET(ms) + '.');
};

/* Invite codes: 10 characters from an alphabet without look-alikes (no 0/O, 1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // 31 characters
function newInviteCode(len = 10){
  let out = '';
  while(out.length < len){
    for(const b of crypto.getRandomValues(new Uint8Array(len * 2))){
      if(b < 248 && out.length < len) out += CODE_ALPHABET[b % 31];   // 248 = 8 × 31, so every character is equally likely
    }
  }
  return out;
}
let currentInvite = '';
function inviteUrl(code){ return location.origin + '/?k=' + encodeURIComponent(code); }
function showInvite(code){
  currentInvite = code || '';
  $('inviteCode').textContent = code || '(none yet: generate one)';
  $('inviteLink').value = code ? inviteUrl(code) : '';
}
async function loadInvite(){
  try{ const s = await getDoc(doc(db, 'secrets', 'invite')); showInvite(s.exists() ? s.data().code : ''); }
  catch(e){ setMsg('inviteMsg', false, 'Could not load: ' + errText(e)); }
}
$('btnNewCode').onclick = async function(){
  if(currentInvite && !confirm('Make a new invite code? The old link stops working for new people. Everyone who already joined keeps access.')) return;
  const code = newInviteCode();
  try{ await setDoc(doc(db, 'secrets', 'invite'), {code:code}); }
  catch(e){ setMsg('inviteMsg', false, 'Failed: ' + errText(e)); return; }
  showInvite(code); setMsg('inviteMsg', true, 'New code saved.');
};
async function copyText(text, msgId){
  if(!text){ setMsg(msgId, false, 'Nothing to copy yet.'); return; }
  try{ await navigator.clipboard.writeText(text); setMsg(msgId, true, 'Copied.'); }
  catch(e){ $('inviteLink').select(); setMsg(msgId, null, 'Press Ctrl/Cmd+C to copy.'); }
}
$('btnCopyCode').onclick = () => copyText(currentInvite, 'inviteMsg');
$('btnCopyLink').onclick = () => copyText($('inviteLink').value, 'inviteMsg');

async function loadMemberCount(){
  $('memberCount').textContent = '…';
  try{ $('memberCount').textContent = (await getCountFromServer(collection(db, 'members'))).data().count; }
  catch(e){ $('memberCount').textContent = '?'; setMsg('membersMsg', false, 'Could not count: ' + errText(e)); }
}
$('btnRefreshMembers').onclick = loadMemberCount;
$('btnRemoveMembers').onclick = async function(){
  if(!confirm('Remove ALL members? Everyone will need the invite link again (with the current code) to get back in. Brackets and chat are not deleted.')) return;
  setMsg('membersMsg', null, 'Removing...');
  try{
    const docs = (await getDocs(collection(db, 'members'))).docs;
    for(let i = 0; i < docs.length; i += 400){
      const batch = writeBatch(db);
      docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
    setMsg('membersMsg', true, 'Removed ' + docs.length + ' member' + (docs.length === 1 ? '' : 's') + '.');
  }catch(e){ setMsg('membersMsg', false, 'Failed: ' + errText(e)); }
  loadMemberCount();
};

function updateHouseCount(){ $('houseCount').textContent = $('inpHouseRules').value.length + ' / 2000'; }
$('inpHouseRules').addEventListener('input', updateHouseCount);
$('btnSaveHouse').onclick = async function(){
  const text = $('inpHouseRules').value.replace(/\s+$/, '').slice(0, 2000);
  setMsg('houseMsg', null, 'Saving...');
  try{ await setDoc(doc(db, 'config', 'rules'), {text:text, updatedAt:serverTimestamp()}); }
  catch(e){ setMsg('houseMsg', false, 'Save failed: ' + errText(e)); return; }
  setMsg('houseMsg', true, text ? 'Saved. Showing under the rules.' : 'Cleared. House rules hidden.');
};

/* ---- Set the field ---- */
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
  msg.style.color = '#7ee0a8'; msg.textContent = 'Saved — the bracket opens to invited members once the launch time has passed.';
  renderBracket(bracketAdminEl, officialPicks, {editable:true});
};
$('btnResetField').onclick = async function(){
  const msg = $('fieldMsg');
  if(!confirm('Reset the field? This deletes the 12 teams, the lock deadline and all official results. Brackets, chat, members, the launch time and house rules are kept.')) return;
  try{
    const batch = writeBatch(db);
    batch.delete(doc(db, 'config', 'main')); batch.delete(doc(db, 'official', 'main'));
    await batch.commit();
  }catch(e){ msg.style.color = '#ff9b8a'; msg.textContent = 'Reset failed: ' + errText(e); return; }
  Object.keys(officialPicks).forEach(k => delete officialPicks[k]);
  $('admTb').value = ''; $('lastUpdated').textContent = '';
  buildCfgRows(); renderBracket(bracketAdminEl, officialPicks, {editable:true});
  msg.style.color = '#7ee0a8'; msg.textContent = 'Field reset.';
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

listenConfig();
estimateClockSkew();
onStateChange();
