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
const MAX_BRACKETS = 5;                        // brackets one Venmo handle may enter by default (also 5 in firestore.rules)
const MAX_BRACKET_LIMIT = 50;                  // highest per-handle limit the admin can set in bracketLimits (also in the rules)
const ENTRY_FEE = 20;                          // $ per bracket — only shown in the Admin payments table, never on public pages
/* Admin → Payments → "Copy message" / "Text it". Edit the words freely. Placeholders:
   {hey} = "Hey Pat!" (first word of the name on their brackets) or "Hey!" when there is no name,
   {n} = brackets still unpaid, {brackets} = "bracket"/"brackets", {are} = "is"/"are",
   {amount} = ENTRY_FEE × {n}, {fee} = ENTRY_FEE, {site} = this site's address (https://cfppool.com on the live site). */
const PAYMENT_REMINDER = '{hey} Your {n} {brackets} {are} saved in the CFP Pool. To finalize, send ${amount} (${fee} per bracket) to @nickydollars on Venmo. Then remember to follow your bracket, watch the leaderboard and talk trash at {site}';
const CHAT_LIMIT = 10, CHAT_LIMIT_ADMIN = 50, CHAT_MAX_LEN = 280, CHAT_GAP_MS = 3000;   // members see the newest 10; the admin 50 (moderation)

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
import { SCHOOLS, findSchool, contrastText } from '/colors.js';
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
function fmtLaunch(ms){   // "Sunday, Dec 6 at 12:00 PM ET"
  const d = new Date(ms), et = {timeZone:'America/New_York'};
  return d.toLocaleDateString('en-US', {...et, weekday:'long', month:'short', day:'numeric'}) + ' at ' +
    d.toLocaleTimeString('en-US', {...et, hour:'numeric', minute:'2-digit'}) + ' ET';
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

function teamBtnHTML(matchId, seed, slot, picked, editable, state, pct){
  if(!seed) return '<button class="teambtn tbd" disabled>TBD</button>';
  const t = teamOf(seed);
  const cls = 'teambtn' + (picked?' picked':'') + (pct != null?' has-pct':'') + (editable?'':' ro') + (state?(' '+state):'');
  const bye = (slot && slot.seed && slot.seed <= 4) ? '<span class="bye">BYE</span>' : '';
  return '<button class="' + cls + '" ' + (editable?'':'disabled ') + 'data-match="' + matchId + '" data-team="' + seed + '">' +
    '<span class="seed" style="background:' + esc(t.color) + ';color:' + contrastText(t.color) + '">' + seed + '</span><span class="dot" style="background:' + esc(t.color) + '"></span>' +
    '<span class="nm">' + esc(t.name) + '</span>' + bye + (pct != null ? '<span class="pct">' + pct + '%</span>' : '') + '</button>';
}

/* Pool percentages on a bracket (opts.share), after lock only: finished rounds plus the current one, so a round
   appears when the round before it is complete (the moment Pool Picks moves on). Same numbers as Pool Picks.
   In later rounds a bracket can show teams that never met, so the line under each game names the two real teams;
   a team that isn't in the real game gets no percentage. Once a result is saved the line compares the winner
   with what most brackets still alive in that game picked: Expected, Upset or Even split. */
function bracketShare(m){   // {pct:{seed: n}, note} or null
  if(!canListBrackets() || !lbOfficialLoaded || !lbMeta || !lbMeta.counts) return null;
  const order = ROUNDS.map(r => r.key);
  if(order.indexOf(m.round) > order.indexOf(currentRound(lbOfficial))) return null;
  const teams = getTeams(m, lbOfficial);
  if(!teams[0] || !teams[1]) return null;
  const s = gameShare(lbMeta.counts, m.id, teams), nm = i => esc(teamOf(teams[i]).name) + (s.pct ? ' (' + s.pct[i] + '%)' : '');
  const w = teams.indexOf(lbOfficial[m.id]), votes = (lbMeta.counts[m.id] || {})[lbOfficial[m.id]] || 0;
  const kind = !s.live ? 'No picks for either team' : w < 0 ? '' : votes * 2 > s.live ? 'Expected' : votes * 2 < s.live ? 'Upset' : 'Even split';
  return {pct: s.pct ? {[teams[0]]:s.pct[0], [teams[1]]:s.pct[1]} : {},
    note:'<div class="gm-result' + (kind === 'Upset' ? ' upset' : '') + '">' + (kind ? '<b>' + kind + ':</b> ' : '') +
      (w < 0 ? nm(0) + ' vs ' + nm(1) : nm(w) + ' beat ' + nm(1 - w)) + '</div>'};
}
function renderMyBracket(){ renderBracket(bracketPickEl, myPicks, {editable: entriesOpen(), share: !entriesOpen()}); }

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
      const sh = opts.share ? bracketShare(m) : null;
      html += '<div class="match" style="grid-row:' + start + '/' + end + '">' +
        teamBtnHTML(id, a, m.slots[0], picks[id] === a && !!a, editable, stateFor(a), sh && sh.pct[a]) +
        teamBtnHTML(id, b, m.slots[1], picks[id] === b && !!b, editable, stateFor(b), sh && sh.pct[b]) + (sh ? sh.note : '') + '</div>';
    });
    html += '</div></div>';
  });
  const champ = picks.final ? teamOf(picks.final) : null;
  html += '<div class="champion-col"><div style="width:100%;"><div class="col-head">Champion</div><div class="trophy-card">' +
    '<div class="cup">🏆</div><div class="label">2026-27 National Champion</div>' +
    '<div class="blank">' + (champ ? esc(champ.name) : '—') + '</div></div></div></div>';
  container.innerHTML = html;
  container.classList.toggle('shared', html.includes('class="gm-result'));   // taller rows for the extra line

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
async function sha256Hex(s){
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2,'0')).join('');
}
async function bracketId(venmoS, slot){ return (await sha256Hex(venmoS + ':' + slot)).slice(0, 32); }
/* bracketLimits/{sha256(slug + ':limit')} { handle, limit }: a per-handle bracket limit set by the admin.
   Hashed id, so a page can only look up the handle typed into it; the rules forbid listing them. */
const limitDocId = venmoS => sha256Hex(venmoS + ':limit');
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
  onSnapshot(doc(db, 'config', 'jackpot'), snap => {   // optional extra: a failure here never affects the rest of the page
    jackpot = snap.exists() ? snap.data() : null;
    renderLanding(); renderLbJackpot();
  }, e => console.error('jackpot listener', e));
}

/* Current jackpot, shown above the countdown until entries lock. config/jackpot {total, paidCount} is public
   and written only by the admin's browser (publishJackpot). Nothing is shown while it is $0 or hidden. */
let jackpot = null;
function jackpotHtml(){
  const total = jackpot && Number(jackpot.total), n = jackpot && Number(jackpot.paidCount);
  if(!(total > 0) || !(n > 0) || entriesLocked()) return '';
  return '<div class="jackpot"><div class="jp-label">Current Jackpot</div><div class="jp-amt">$' + total.toLocaleString('en-US') + '</div>' +
    '<div class="jp-count">' + n.toLocaleString('en-US') + ' paid bracket' + (n === 1 ? '' : 's') + '</div></div>';
}
function renderLbJackpot(){ if(mounted) $('lbJackpot').innerHTML = jackpotHtml(); }
function afterConfigSnapshot(){
  if(loaded.main && loaded.launch){ configState = 'ok'; resolveConfigReady(); }
  onStateChange();
}

/* =====================================================================
   Invite-only membership. ?k=CODE is remembered, removed from the address
   bar, and used once to create members/{uid}. The rules check the code.
   ===================================================================== */
/* Open entrance: a visitor with no invite link (or a used-up one) joins with this code, so plain cfppool.com goes
   straight to the pool. It must match secrets/invite; after "Generate new code", change it here too ('' = invite-only).
   Emulator: off unless the URL has &open=CODE. */
const OPEN_CODE = USE_EMULATOR ? (new URLSearchParams(location.search).get('open') || '') : 'TSQ8QHSUWE';
const INVITE_KEY = 'cfp:invite', INVITER_KEY = 'cfp:inviteBy';
let memberState = 'none';   // 'none' | 'checking' | 'member' | 'bad' | 'error'
let memberDoc = null;       // this user's own members/{uid} data (for codesMade)
let badInviteKind = '';     // 'master' | 'member' — which kind of link was refused
(function captureInviteFromUrl(){
  const url = new URL(location.href);
  const k = url.searchParams.get('k'), by = url.searchParams.get('by');
  if(k == null) return;
  if(k.trim()){
    lsSet(INVITE_KEY, k.trim().toUpperCase().slice(0, 40));
    if(by && by.trim()) lsSet(INVITER_KEY, by.trim().slice(0, 128)); else lsDel(INVITER_KEY);   // ?by= marks a member's single-use code
  }
  const rest = location.search.slice(1).split('&').filter(p => p && !/^(k|by)(=|$)/.test(p));   // drop only k=/by=, keep the rest as typed
  history.replaceState(null, '', location.pathname + (rest.length ? '?' + rest.join('&') : '') + location.hash);
})();
function lsDel(k){ try{ localStorage.removeItem(k); }catch(e){} }

let memberCheckSeq = 0;
async function checkMembership(u){
  const seq = ++memberCheckSeq;
  const code = lsGet(INVITE_KEY) || OPEN_CODE;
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
  const by = lsGet(INVITER_KEY);
  try{
    const mine = await getDoc(doc(db, 'members', u.uid));
    if(mine.exists()){ memberDoc = mine.data(); return set('member'); }
    if(!code) return set('none');
    if(by){
      // A member's single-use code: join and mark the code used in ONE batch (the rules require both).
      const batch = writeBatch(db);
      batch.set(doc(db, 'members', u.uid), {code:code, invitedBy:by, ts:serverTimestamp()});
      batch.update(doc(db, 'codes', code), {usedBy:u.uid, usedAt:serverTimestamp()});
      await batch.commit();
      memberDoc = {code:code, invitedBy:by};
    } else {
      await setDoc(doc(db, 'members', u.uid), {code:code, invitedBy:'admin', ts:serverTimestamp()});
      memberDoc = {code:code, invitedBy:'admin'};
    }
    set('member');
  }catch(e){
    console.error('membership', e);
    if(e.code === 'permission-denied' || e.code === 'not-found'){
      badInviteKind = by ? 'member' : 'master';
      lsDel(INVITE_KEY); lsDel(INVITER_KEY);
      if(OPEN_CODE && code !== OPEN_CODE && seq === memberCheckSeq) return checkMembership(u);   // old or used link: use the open entrance
      set('bad');
    } else set('error');
  }
}

/* view: what this visitor gets. 'site' = the live site; 'landing' = countdown / rules / invite message. */
function view(){
  const p = phase();
  if(p === 'loading' || p === 'error') return p;
  if(isAdmin) return 'site';
  if((p === 'live' || p === 'locked') && memberState === 'member') return 'site';
  if(OPEN_CODE && (p === 'live' || p === 'locked') && (memberState === 'none' || memberState === 'checking')) return 'loading';   // joining: no flash of the invite page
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
  document.body.dataset.view = v; document.body.dataset.phase = p; document.body.dataset.member = memberState;
  if(v === 'site' && !mounted) mountLive();
  if(v !== 'site' && mounted) unmountLive();
  if(wantChat() && !chatMounted) mountChat();
  if(!wantChat() && chatMounted) unmountChat();
  placeChat();
  placeRules();
  renderNav(); renderLanding(); updateBanner(); renderAdminPreview(); renderInvitePanel(); renderRequestCard();
  if(mounted){
    renderMyBracket();
    updateProgress();
    renderLbPanel();
  }
  if(chatMounted){ syncChatListener(); renderChat(); }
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

/* Rules & Scoring sits under the countdown before entries open; once the bracket is live it moves to the
   bottom of the page (just above Admin) so the leaderboard, chat and picks come first. */
function placeRules(){
  const rules = $('rules');
  const anchor = mounted ? $('admin') : $('invite');
  if(rules.nextElementSibling !== anchor) anchor.before(rules);
}
function renderNav(){
  document.querySelectorAll('.topnav a[data-live]').forEach(a => { a.hidden = !mounted; });
  document.querySelectorAll('.topnav a[data-chat]').forEach(a => { a.hidden = !chatMounted; });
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
  const youreIn = memberState === 'member' && (p === 'prelaunch' || p === 'announcing');
  if(youreIn) html = '<div class="land-msg youre-in" id="youreIn">You’re in!</div>';
  if(p === 'prelaunch'){
    html += '<div class="cd-label">Entries open in</div><div class="cd" id="cdBoxes" role="timer" aria-label="Time until entries open"></div>' +
      '<div class="small" id="cdWhen">' + esc(fmtET(opensAtMs)) + '</div>';
  } else if(p === 'announcing'){
    html += youreIn ? '<div class="land-msg" id="announcingMsg">The 12 teams are being announced. Check back in a few minutes.</div>'
                    : '<div class="land-msg" id="announcingMsg">The field is being announced. Check back in a few minutes.</div>';
  } else if(memberState === 'checking'){
    html = '<div class="land-msg">Checking your invite…</div>';
  }
  let note = '', warn = false;
  if(memberState === 'error'){ note = (OPEN_CODE ? 'Could not open the pool.' : 'Could not check your invite.') + ' Check your connection and refresh the page.'; warn = true; }
  else if(memberState === 'bad' && badInviteKind === 'member'){ note = 'This invite code was already used or is no longer valid. This pool is invite-only: ask the person who invited you for a new link.'; warn = true; }
  else if(memberState === 'bad' || ((p === 'live' || p === 'locked') && memberState === 'none')){ note = 'This pool is invite-only. Use the link you were texted.'; warn = memberState === 'bad'; }
  else if(memberState === 'member' && p === 'prelaunch'){ note = 'You’re in. The bracket opens ' + fmtLaunch(opensAtMs) + '. Invite friends below.'; }
  else if(memberState === 'member'){ note = 'The bracket opens as soon as the teams are entered. Invite friends below.'; }
  else if(memberState !== 'checking'){ note = 'Invite-only. Entries open when the field is announced.'; }
  el.innerHTML = jackpotHtml() + html + (note ? '<div class="land-note' + (warn ? ' warn' : '') + '" id="landNote">' + esc(note) + '</div>' : '');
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
    '<p>Enter your guess for the total combined points scored in the national championship game. If brackets are tied on points, the closest guess <b>without going over</b> wins, like on The Price Is Right: any guess at or under the actual total beats every guess over it (if all the tied guesses went over, the closest one wins). If it’s still a tie, those brackets share the prize.</p></div>' +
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
  if(chatMounted) moveChat($('chatLandingSlot'));   // the chat lives on outside the live site
  if(paneIO){ paneIO.disconnect(); paneIO = null; }
  ['leaderboard','mybracket'].forEach(id => { const el = $(id); if(el) navIO.unobserve(el); onScreen.delete(id); });
  lbPanes.clear();
  $('liveMount').innerHTML = '';
  mounted = false; lbInView = false;
  lbMeta = null; lbPages = {}; lbEntries = [];
  bracketPickEl = null;
}

/* ---- Trash Talk element: created once for a member/admin, moved between the countdown page and the live layout ---- */
let chatMounted = false;
function wantChat(){
  const v = view();
  return (isAdmin && v === 'site') || (memberState === 'member' && (v === 'landing' || v === 'site'));
}
function mountChat(){
  $('chatLandingSlot').appendChild($('chatTpl').content.cloneNode(true));
  chatMounted = true;
  chatList = $('chatList'); chatAuthorEl = $('chatAuthor'); chatTextEl = $('chatText');
  chatList.addEventListener('click', e => { if(e.target.closest('#btnShowChat')) setChatOpen(true); });
  $('btnHideChat').onclick = () => setChatOpen(false);
  chatList.addEventListener('click', async e => {
    const btn = e.target.closest('.cm-del');
    if(!btn || !isAdmin) return;
    if(!confirm('Delete this message?')) return;
    try{ await deleteDoc(doc(db, 'chat', btn.dataset.id)); }
    catch(err){ $('chatErr').textContent = 'Delete failed: ' + errText(err); }
  });
  chatAuthorEl.value = lsGet(AUTHOR_KEY) || '';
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
  navIO.observe($('trashtalk'));
}
function unmountChat(){
  if(chatUnsub){ chatUnsub(); chatUnsub = null; }
  const el = $('trashtalk');
  if(el){ navIO.unobserve(el); el.remove(); }
  onScreen.delete('trashtalk');
  chatMounted = false; chatOpen = false; chatDocs = null; chatFirstPaint = true;
  chatList = chatAuthorEl = chatTextEl = null;
}
function moveChat(target){   // keeps the live listener, the messages and the reader's scroll position
  const el = $('trashtalk');
  if(!el || !target || el.parentElement === target) return;
  const top = chatList ? chatList.scrollTop : 0;
  target.appendChild(el);
  if(chatList) chatList.scrollTop = top;
}
function placeChat(){
  if(!chatMounted) return;
  moveChat(mounted ? $('liveMount').querySelector('.toprow') : $('chatLandingSlot'));
}

function wireLive(){
  bracketPickEl = $('bracketPick');
  bracketPickEl._onChange = updateProgress;
  renderMyBracket();
  updateProgress();

  $('btnReset').onclick = function(){
    if(!confirm('Clear all your picks?')) return;
    Object.keys(myPicks).forEach(k => delete myPicks[k]);
    renderMyBracket();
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
    renderMyBracket();
    updateProgress();
    setSaveMsg('msg', 'Starting a new bracket. Make your picks, then Save.');
  };
  $('btnPrint').onclick = function(){
    const saved = myRecs.find(r => r.slot === currentSlot && r.venmoSlug === venmoSlug());
    const bn = $('inpBn').value.trim();
    printBrackets([{name:$('inpName').value.trim(), bracketName:bn || undefined, slot:currentSlot || 1, picks:{...myPicks},
      tiebreak:$('inpTb').value.trim() === '' ? null : Number($('inpTb').value), ts:saved ? tsMs(saved.ts) : null}]);
  };
  $('btnPrintAll').onclick = () => printBrackets(myRecs.map(r => ({...r, ts:tsMs(r.ts)})));
  $('btnPrintLb').onclick = () => { if(lbDetailCurrent) printBrackets([lbDetailCurrent]); };
  $('btnCloseLbDetail').onclick = () => { $('lbDetailWrap').style.display = 'none'; };

  ['inpName','inpBn'].forEach(id => $(id).addEventListener('change', syncChatAuthorDefault));

  // Listeners attach only while their panel is on screen and the tab is visible
  // (the leaderboard, the games panel and the percentages on My Bracket share the same two docs)
  paneIO = new IntersectionObserver(entries => entries.forEach(en => {
    if(en.isIntersecting) lbPanes.add(en.target.id); else lbPanes.delete(en.target.id);
    lbInView = lbPanes.size > 0; syncLeaderboardListener();
    // Trash Talk is not tied to scrolling: it loads only after a tap on "Show Trash Talk" (see chatOpen).
  }));
  ['leaderboard','games','results','mybracket'].forEach(id => paneIO.observe($(id)));
  $('resultsBox').open = window.matchMedia('(min-width: 900px)').matches;   // open on desktop, closed on phones (it is long there)
  ['leaderboard','mybracket'].forEach(id => navIO.observe($(id)));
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
/* One Venmo handle can own up to MAX_BRACKETS brackets (slots 1..MAX_BRACKETS), or its own limit from bracketLimits. */
let currentSlot = null;      // null = a new, unsaved bracket
let currentVenmoSlug = null; // the Venmo the open bracket belongs to
function venmoSlug(){ return slug($('inpVenmo').value); }

async function fetchBracketLimit(vs){   // one read: this handle's limit, or MAX_BRACKETS when it has none
  const snap = await getDoc(doc(db, 'bracketLimits', await limitDocId(vs)));
  const n = snap.exists() ? snap.data().limit : null;
  return Number.isInteger(n) && n >= 1 && n <= MAX_BRACKET_LIMIT ? n : MAX_BRACKETS;
}
async function readSlots(vs, from, to){   // one single-document read per slot, by id
  const slots = Array.from({length:Math.max(0, to - from + 1)}, (_,i) => from + i);
  const ids = await Promise.all(slots.map(s => bracketId(vs, s)));
  const snaps = await Promise.all(ids.map(id => getDoc(doc(db, 'brackets', id))));
  return snaps.filter(s => s.exists()).map(s => ({id:s.id, ...s.data(), venmoSlug:vs}));
}
/* The handle's brackets, sorted by slot, with .limit = how many it may have. Slots 1..5 are read alongside the
   limit (6 reads); only a handle with a higher limit reads slots 6..limit too. */
async function fetchMyBrackets(vs){
  const [limit, first] = await Promise.all([fetchBracketLimit(vs), readSlots(vs, 1, MAX_BRACKETS)]);
  const rest = limit > MAX_BRACKETS ? await readSlots(vs, MAX_BRACKETS + 1, limit) : [];
  const recs = first.concat(rest).sort((a,b) => a.slot - b.slot);
  recs.limit = limit;
  return recs;
}
let myRecs = [];
function renderMyList(){
  const el = $('myList');
  el.innerHTML = myRecs.map(d => '<button class="chip' + (d.slot === currentSlot ? ' on' : '') + '" data-slot="' + d.slot + '">#' + d.slot + ' ' + esc(d.name) + ' · <span class="chip-sub">' + esc(bracketLabel(d)) + '</span></button>').join('');
  el.querySelectorAll('.chip').forEach(chip => chip.onclick = function(){ loadBracketData(myRecs.find(d => String(d.slot) === chip.dataset.slot)); });
  $('btnPrintAll').hidden = myRecs.length < 2;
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
  renderMyBracket();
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
    let me;
    try{ me = await ensureSignedIn(); }
    catch(e){ setSaveMsg('msg err', 'Could not connect to save your bracket: ' + errText(e)); return; }

    // Editing only counts if the open bracket still belongs to the Venmo in the box; otherwise this is a new one.
    let slot = (currentSlot != null && currentVenmoSlug === vs) ? currentSlot : null;
    const isNew = slot == null;
    if(isNew){   // brand-new bracket: take the lowest free slot for this Venmo
      let existing;
      try{ existing = await fetchMyBrackets(vs); }
      catch(e){ setSaveMsg('msg err', 'Could not check your existing brackets — please try again.'); return; }
      const used = new Set(existing.map(r => r.slot));
      const limit = existing.limit || MAX_BRACKETS;
      if(used.size >= limit){ setSaveMsg('msg err', 'That Venmo already has ' + limit + ' bracket' + (limit === 1 ? '' : 's') + ' — the maximum. Use "Find My Brackets" to edit one.'); return; }
      slot = 1; while(used.has(slot)) slot++;
    }
    const id = await bracketId(vs, slot);
    const bnTyped = $('inpBn').value.trim().slice(0, 40);
    const bracket = {name:name, slot:slot, picks:{...myPicks}, tiebreak:tb, ts:serverTimestamp()};
    if(bnTyped) bracket.bracketName = bnTyped;   // optional; unnamed brackets display as "Bracket <slot>"
    const bn = bracketLabel(bracket);
    // uid lets the admin's payment reminder find this person's "Want in?" request (and its phone). Payments are admin-only.
    const payment = {venmo:normVenmo(venmoRaw).slice(0, 60), name:name, slot:slot, bracketId:id, ts:serverTimestamp(), uid:me.uid};
    const saveWith = pay => {
      const batch = writeBatch(db);
      batch.set(doc(db, 'brackets', id), bracket);
      if(pay) batch.set(doc(db, 'payments', id), pay, {merge:true});   // merge: keeps the admin's paid/paidAt
      return batch.commit();
    };
    try{ await saveWith(payment); }
    catch(e){
      // An edit can be refused because the payment already has another login's uid (saved on another device), or
      // a different stored Venmo spelling. Retry without the uid, then with the bracket alone.
      if(isNew || e.code !== 'permission-denied'){ setSaveMsg('msg err', 'Save failed: ' + errText(e)); return; }
      const {uid, ...noUid} = payment;
      try{ await saveWith(noUid); }
      catch(e2){
        try{ await saveWith(null); }
        catch(e3){ setSaveMsg('msg err', 'Save failed: ' + errText(e3)); return; }
      }
    }
    currentSlot = slot; currentVenmoSlug = vs;
    setSaveMsg('msg ok', 'Saved bracket #' + slot + ' "' + bn + '" at ' + fmtET(Date.now()) + '. Tap "+ New Bracket" to enter another, or edit this one until entries close.');
    syncChatAuthorDefault();
    showMyBrackets();
  } finally { saving = false; }
}

/* =====================================================================
   PRINT / PDF — fills #printArea with one page per bracket and opens the
   browser's print dialog ("Save as PDF"). Uses data already on the page:
   no new reads. Correct/wrong picks are marked ✓ / ✗ (not colour only).
   ===================================================================== */
const SITE_TITLE = 'College Football Playoff Pool 2026';
function printBrackets(list){
  list = (list || []).filter(Boolean);
  if(!list.length) return;
  const area = $('printArea');
  const official = lbOfficial || {};
  const graded = Object.keys(official).length > 0;
  const key = ROUNDS.map(r => ROUND_META[r.key].label + ' ' + PTS[r.key]).join(' · ');
  area.innerHTML = list.map((d, i) => {
    const champ = d.picks && d.picks.final ? teamOf(d.picks.final).name : '—';
    return '<section class="print-page">' +
      '<div class="pp-head"><div><div class="pp-title">' + esc(SITE_TITLE) + '</div><div style="font-size:10px;">Brought to you by Pig Entertainment</div></div>' +
      '<div class="pp-who"><b>' + esc(d.name || 'Name: ____________') + '</b><br>' + esc(bracketLabel(d)) + '</div></div>' +
      '<div class="pp-meta"><span><b>Champion pick:</b> ' + esc(champ) + '</span>' +
      '<span><b>Tiebreaker (title-game total):</b> ' + (d.tiebreak != null && d.tiebreak !== '' ? esc(d.tiebreak) : '—') + '</span>' +
      '<span><b>Entered:</b> ' + (d.ts ? esc(fmtET(d.ts)) : 'not saved yet') + '</span>' +
      '<span><b>Printed:</b> ' + esc(fmtET(Date.now())) + '</span></div>' +
      '<div class="bracket" id="ppB' + i + '"></div>' +
      '<div class="pp-key"><span><b>Points per correct pick:</b> ' + esc(key) + '</span><span>Seeds 1–4 have a first-round bye</span>' +
      '<span>● pick' + (graded ? ' · ✓ correct · ✗ wrong' : '') + '</span></div></section>';
  }).join('');
  list.forEach((d, i) => renderBracket($('ppB' + i), d.picks || {}, {editable:false, official: graded ? official : null}));
  const prev = document.title;
  const who = list[0].name || 'Bracket';
  document.title = 'CFP Pool 2026 - ' + who + ' - ' + (list.length > 1 ? 'All brackets' : bracketLabel(list[0]));   // default PDF file name
  const restore = () => { document.title = prev; window.removeEventListener('afterprint', restore); };
  window.addEventListener('afterprint', restore);
  setTimeout(restore, 60000);   // some mobile browsers never fire afterprint
  window.print();
}

/* =====================================================================
   "WANT IN?" REQUEST CARD — public visitors leave name / who sent them /
   phone. One request per browser (doc id = anonymous uid; the rules refuse
   a second write). Does not grant access. Phone numbers are never logged,
   never shown to visitors or members, and never leave Firestore.
   ===================================================================== */
const REQ_KEY = 'cfp:inviteRequested', REQ_GAP_MS = 20000;
let reqLastAt = 0;
function normPhone(raw){   // US mobile -> 10 digits, or null
  let d = String(raw || '').replace(/\D/g, '');
  if(d.length === 11 && d[0] === '1') d = d.slice(1);
  return /^[2-9]\d{9}$/.test(d) ? d : null;
}
function fmtPhone(d){ return d && d.length === 10 ? '(' + d.slice(0,3) + ') ' + d.slice(3,6) + '-' + d.slice(6) : (d || ''); }
function renderRequestCard(){
  const show = !OPEN_CODE && (isAdmin || (view() === 'landing' && memberState !== 'member'));   // only when the pool is invite-only
  $('requestInvite').hidden = !show;
  $('reqAdminNote').hidden = !isAdmin;
  const done = !isAdmin && lsGet(REQ_KEY) === '1';
  $('reqForm').hidden = done;
  $('reqDone').hidden = !done;
}
$('reqForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('reqErr'); err.textContent = '';
  if($('reqWebsite').value){ lsSet(REQ_KEY, '1'); renderRequestCard(); return; }   // honeypot: bots get the thank-you, nothing is saved
  const name = $('reqName').value.trim().replace(/\s+/g, ' ');
  const referrer = $('reqRef').value.trim().replace(/\s+/g, ' ');
  const phone = normPhone($('reqPhone').value);
  if(name.length < 2 || name.length > 60){ err.textContent = 'Please enter your name (2 to 60 characters).'; return; }
  if(!phone){ err.textContent = 'Please enter a 10-digit US mobile number, like (404) 555-1234.'; return; }
  if(referrer.length < 2 || referrer.length > 60){ err.textContent = 'Please tell us who invited you (2 to 60 characters).'; return; }
  if(Date.now() - reqLastAt < REQ_GAP_MS){ err.textContent = 'Please wait a few seconds and try again.'; return; }
  reqLastAt = Date.now();
  $('reqSend').disabled = true;
  try{
    const u = await ensureSignedIn();   // anonymous; does not make anyone a member
    await setDoc(doc(db, 'inviteRequests', u.uid), {name:name, phone:phone, referrer:referrer, ts:serverTimestamp(), contacted:false});
    lsSet(REQ_KEY, '1');
    renderRequestCard();
  }catch(e2){
    console.error('invite request not sent:', e2 && e2.code);   // never log the form values
    err.textContent = 'Couldn’t send that. Please check your details and try again in a moment.';
  }finally{ $('reqSend').disabled = false; }
});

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
/* Tiebreaker, "Price Is Right" style: among brackets tied on points, the title-game guess closest to the
   actual total WITHOUT GOING OVER wins. Any guess at or under the total beats every guess over it; if all
   the tied guesses went over, the closest one still ranks first. Brackets still tied after that share the
   place (same rank, shown as "T2") and split the prize. Before the title-game total is entered, brackets
   tied on points simply share the place. */
function tiebreakKey(x, total){
  if(total == null) return [0, 0];
  if(x.tiebreak == null || x.tiebreak === '') return [2, 0];          // no guess: after every guess
  const diff = total - Number(x.tiebreak);
  return diff >= 0 ? [0, diff] : [1, -diff];                          // [0] at/under the total, [1] over it
}
function rankEntries(entries, officialTotal){
  entries.forEach(e => { e._tb = tiebreakKey(e, officialTotal); });
  entries.sort((x,y) => (y.points - x.points) || (x._tb[0] - y._tb[0]) || (x._tb[1] - y._tb[1]) ||
    String(x.name || '').localeCompare(String(y.name || '')));      // display order only; ties still share the rank
  entries.forEach((e, i) => {
    const p = entries[i - 1];
    e.rank = (p && p.points === e.points && p._tb[0] === e._tb[0] && p._tb[1] === e._tb[1]) ? p.rank : i + 1;
  });
  entries.forEach((e, i) => { e.tied = (entries[i - 1] && entries[i - 1].rank === e.rank) || (entries[i + 1] && entries[i + 1].rank === e.rank); delete e._tb; });
  return entries;
}

/* =====================================================================
   LEADERBOARD — reads ONE summary doc (leaderboard/main, plus p2, p3… for
   pools over 1000 brackets) that the admin's browser writes. Live via
   onSnapshot, only after lock (or for the admin), only while the panel is
   on screen and the page is visible. A full bracket is fetched by id only
   when a row is clicked, and kept for 24 h (brackets can't change after lock).
   ===================================================================== */
const LB_PAGE_ROWS = 1000;
const BRACKET_CACHE_TTL = 24 * 3600e3;
let lbOfficialLoaded = false;
let lbEntries = [], lbOfficial = {}, lbOfficialTotal = null;
let lbPages = {}, lbMeta = null, lbDetailCurrent = null;          // page id -> rows; meta from leaderboard/main
let lbUnsubs = [], lbPageUnsubs = {}, lbInView = false;
const lbPanes = new Set();   // which of the panels that use them are on screen
function canListBrackets(){ return isAdmin || entriesLocked(); }
function lbPageId(i){ return i === 0 ? 'main' : 'p' + (i + 1); }
function slimBracket(d){ const x = d.data(); return {name:x.name, bracketName:x.bracketName, slot:x.slot, picks:x.picks || {}, tiebreak:x.tiebreak, ts:tsMs(x.ts)}; }

async function fetchBracket(id){   // one read, cached for 24 h once entries are locked
  const key = 'cfp:b:' + (USE_EMULATOR ? 'emu:' : '') + id;
  const cacheable = entriesLocked();
  if(cacheable){
    try{ const c = JSON.parse(lsGet(key) || 'null'); if(c && Date.now() - c.at < BRACKET_CACHE_TTL) return c.d; }catch(e){}
  }
  const snap = await getDoc(doc(db, 'brackets', id));
  if(!snap.exists()) return null;
  const d = slimBracket(snap);
  if(cacheable) lsSet(key, JSON.stringify({at:Date.now(), d:d}));
  return d;
}

function renderLbPanel(){
  if(!mounted) return;
  const live = canListBrackets();
  $('lbPrelock').style.display = live ? 'none' : '';
  $('lbLive').style.display = live ? '' : 'none';
  $('lbAdminNote').style.display = (live && !entriesLocked()) ? '' : 'none';
  if(!live){
    $('boardStatus').textContent = '';
    $('lbDeadlineText').textContent = fieldSet ? ('Entries lock ' + fmtET(deadlineMs)) : 'The field is set on Selection Day — Sunday, Dec 6.';
    renderLbJackpot();
    updateCountdown();
  }
  renderGames();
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
    lbUnsubs.push(onSnapshot(doc(db, 'leaderboard', 'main'), snap => {
      lbMeta = snap.exists() ? snap.data() : null;
      lbPages = {main: (lbMeta && lbMeta.rows) || []};
      syncLbPageListeners((lbMeta && lbMeta.pages) || 1, onErr);
      renderLeaderboard();
    }, onErr));
    lbUnsubs.push(onSnapshot(doc(db, 'official', 'main'), snap => {   // only for ✓/✗ marks in the picks view
      const o = snap.exists() ? snap.data() : {};
      lbOfficial = o.picks || {}; lbOfficialTotal = o.finalTotal != null ? o.finalTotal : null;
      lbOfficialLoaded = true; renderGames();
    }, onErr));
  } else if(!want && lbUnsubs.length){
    detachLeaderboard();
  }
}
function syncLbPageListeners(pages, onErr){   // extra pages only exist for pools over 1000 brackets
  Object.keys(lbPageUnsubs).forEach(id => { const i = parseInt(id.slice(1), 10) - 1; if(i >= pages){ lbPageUnsubs[id](); delete lbPageUnsubs[id]; } });
  for(let i = 1; i < pages; i++){
    const id = lbPageId(i);
    if(lbPageUnsubs[id]) continue;
    lbPageUnsubs[id] = onSnapshot(doc(db, 'leaderboard', id), snap => { lbPages[id] = snap.exists() ? (snap.data().rows || []) : []; renderLeaderboard(); }, onErr);
  }
}
function detachLeaderboard(){
  lbUnsubs.forEach(u => u()); lbUnsubs = [];
  Object.values(lbPageUnsubs).forEach(u => u()); lbPageUnsubs = {};
}

/* =====================================================================
   POOL PICKS — the current round's games (after lock) and how the pool picked them.
   A bracket counts for a team if it has that team winning this game, whoever it expected the opponent to be.
   Brackets whose pick is already out are left out, so a game's two percentages always add up to 100.
   counts = {gameId: {seed: number of brackets}} from leaderboard/main, written by rebuildLeaderboard().
   ===================================================================== */
function countPicks(allPicks){
  const counts = {};
  MATCHES.forEach(m => { counts[m.id] = {}; });
  allPicks.forEach(p => MATCHES.forEach(m => { const t = p[m.id]; if(t) counts[m.id][t] = (counts[m.id][t] || 0) + 1; }));
  return counts;
}
function currentRound(official){   // the first round with a game still to finish; the title game stays up at the end
  const r = ROUNDS.find(rd => MATCHES.some(m => m.round === rd.key && !official[m.id]));
  return r ? r.key : 'F';
}
function gameShare(counts, matchId, teams){   // {live: brackets still alive in this game, pct: [a, b] or null}
  const [a, b] = teams.map(t => (t && counts[matchId] && counts[matchId][t]) || 0), live = a + b;
  if(!live) return {live:0, pct:null};
  let pa = Math.round(100 * a / live);
  if(a && b) pa = Math.min(99, Math.max(1, pa));   // never 0% or 100% while both teams have a pick
  return {live:live, pct:[pa, 100 - pa]};
}
function renderResults(){   // the saved official results, for everyone, after lock
  const show = canListBrackets() && fieldSet && lbOfficialLoaded;
  $('results').hidden = !show;
  if(!show) return;
  const done = MATCHES.filter(m => lbOfficial[m.id]).length;
  $('resultsNote').textContent = done + ' of ' + TOTAL_MATCHES + ' games final. A check marks the winner.';
  renderBracket($('bracketResults'), lbOfficial, {editable:false});
}
function renderGames(){
  if(!mounted) return;
  renderResults();
  if(!entriesOpen()) renderMyBracket();   // refresh the pool percentages
  const show = canListBrackets() && fieldSet;
  $('games').hidden = !show;
  $('liveMount').querySelector('.toprow').classList.toggle('has-games', show);
  if(!show) return;
  if(!lbOfficialLoaded || !lbMeta){ $('gamesRound').textContent = ''; $('gamesBody').innerHTML = '<div class="small">' + (lbOfficialLoaded && lbUnsubs.length ? 'Pool picks will appear here shortly.' : 'Loading…') + '</div>'; return; }
  const round = currentRound(lbOfficial), counts = lbMeta.counts || null, total = lbMeta.count || 0;
  $('gamesRound').textContent = ROUND_META[round].label;
  $('gamesBody').innerHTML = ORDER[round].map(id => {
    const teams = getTeams(MBY[id], lbOfficial), won = lbOfficial[id] || null, s = gameShare(counts || {}, id, teams);
    return '<div class="gm" data-game="' + id + '">' + teams.map((seed, i) => {
      if(!seed) return '<div class="gm-row"><div class="gm-line"><span class="gm-nm">TBD</span></div></div>';
      const t = teamOf(seed), pct = s.pct ? s.pct[i] : null;
      return '<div class="gm-row' + (won && won !== seed ? ' lost' : '') + '"><div class="gm-line">' +
        '<span class="gm-seed" style="background:' + esc(t.color) + ';color:' + contrastText(t.color) + '">' + seed + '</span>' +
        '<span class="gm-nm">' + esc(t.name) + '</span>' + (won === seed ? '<span class="gm-won">✓ Won</span>' : '') +
        '<span class="gm-pct">' + (pct == null ? '—' : pct + '%') + '</span></div>' +
        '<div class="gm-bar" aria-hidden="true"><i style="width:' + (pct || 0) + '%"></i></div></div>';
    }).join('') + '<div class="small gm-note">' + (!counts ? 'Percentages will appear here shortly.'
      : s.live ? s.live + ' of ' + total + ' bracket' + (total === 1 ? '' : 's') + ' still alive in this game' : 'No bracket has either team winning this game.') + '</div></div>';
  }).join('');
}

function renderLeaderboard(){
  if(!mounted || !lbPages) return;
  renderGames();
  const tbody = document.querySelector('#lbTable tbody');
  const pages = (lbMeta && lbMeta.pages) || 1;
  const rows = [];
  for(let i = 0; i < pages; i++) rows.push(...(lbPages[lbPageId(i)] || []));
  lbEntries = rows.map((r, i) => ({id:r.id, name:r.name, bracketName:r.bracketName, bracket:bracketLabel(r), champion:r.champion || '—', points:r.pts, max:r.max, tiebreak:r.tiebreak,
    rank: r.rank != null ? r.rank : i + 1, tied: !!r.tied}));
  const pot = $('potLine');
  const showPot = !!lbMeta && lbMeta.showPot !== false && typeof lbMeta.potPaid === 'number';
  pot.hidden = !showPot;
  if(showPot) pot.textContent = 'Jackpot: $' + lbMeta.potPaid.toLocaleString('en-US');
  if(!lbMeta || lbMeta.count == null){   // no standings built yet (the doc may only hold the pot)
    tbody.innerHTML = '';
    $('boardStatus').textContent = isAdmin ? 'No standings yet. Use "Rebuild leaderboard" in Admin.' : 'Standings will appear here shortly.';
    renderChat(); return;
  }
  if(!lbEntries.length){ tbody.innerHTML = ''; $('boardStatus').textContent = 'No brackets saved yet.'; renderChat(); return; }
  tbody.innerHTML = lbEntries.map((e,i) =>
    '<tr data-idx="' + i + '" tabindex="0" aria-label="' + esc(e.name + ', ' + e.bracket + ': view picks') + '"><td>' + (e.tied ? 'T' : '') + e.rank + '</td>' +
      '<td><span class="lb-name">' + esc(e.name) + '</span><span class="lb-sub">' + esc(e.bracket) + '</span></td>' +
      '<td class="lb-bn">' + esc(e.bracket) + '</td><td>' + esc(e.champion) +
      '</td><td><span class="pill">' + e.points + '</span></td><td>' + e.max + '</td></tr>').join('');
  tbody.querySelectorAll('tr').forEach(tr => {
    tr.onkeydown = e => { if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); tr.onclick(); } };
    tr.onclick = async function(){
      const entry = lbEntries[parseInt(tr.dataset.idx, 10)];
      $('lbDetailName').textContent = entry.name + ' - ' + entry.bracket;
      $('lbDetailMeta').textContent = 'Tiebreak: ' + (entry.tiebreak != null ? entry.tiebreak : '—') + ' · loading picks…';
      $('lbDetailWrap').style.display = 'block';
      $('bracketLbDetail').innerHTML = ''; lbDetailCurrent = null;
      $('lbDetailWrap').scrollIntoView({behavior:'smooth'});
      let d = null;
      try{ d = await fetchBracket(entry.id); }catch(err){ console.error(err); }
      if(!mounted) return;
      $('lbDetailMeta').textContent = 'Tiebreak: ' + (entry.tiebreak != null ? entry.tiebreak : '—') + (d ? '' : ' · could not load these picks');
      if(d){ renderBracket($('bracketLbDetail'), d.picks, {editable:false, official:lbOfficial, share:true}); lbDetailCurrent = {...d, name:entry.name, bracketName:entry.bracketName}; }
    };
  });
  const finals = lbMeta.finals != null ? lbMeta.finals : '?';
  $('boardStatus').textContent = lbEntries.length + ' bracket' + (lbEntries.length===1?'':'s') + ' · ' + finals + ' of ' + TOTAL_MATCHES + ' final' +
    (lbMeta.updatedAt ? ' · updated ' + new Date(tsMs(lbMeta.updatedAt)).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) : '');
  renderChat();   // refresh ranks next to chat names
}

/* Admin only: read every bracket once, score with the same code as always, write the summary pages. */
async function rebuildLeaderboard(){
  const [bSnap, oSnap, pSnap, sSnap] = await Promise.all([getDocs(collection(db, 'brackets')), getDoc(doc(db, 'official', 'main')),
    getDocs(collection(db, 'payments')), getDoc(doc(db, 'config', 'settings'))]);
  const ids = new Set(bSnap.docs.map(d => d.id));
  const paidCount = pSnap.docs.filter(p => ids.has(p.id) && p.data().paid === true).length;
  const showPot = !sSnap.exists() || sSnap.data().showPotPublicly !== false;
  const off = oSnap.exists() ? oSnap.data() : {};
  const picks = off.picks || {}, total = off.finalTotal != null ? off.finalTotal : null;
  const entries = bSnap.docs.map(d => {
    const x = d.data(), sc = scoreEntry(x.picks || {}, picks);
    return {id:d.id, name:x.name || '', bracketName:x.bracketName || '', slot:x.slot || 1,
      champion:(x.picks && x.picks.final) ? teamOf(x.picks.final).name : '', points:sc.points, max:sc.max,
      tiebreak:x.tiebreak != null ? x.tiebreak : null, ts:tsMs(x.ts) || 0};
  });
  rankEntries(entries, total);
  const rows = entries.map(e => ({id:e.id, name:e.name, bracketName:e.bracketName, slot:e.slot, champion:e.champion, pts:e.points, max:e.max, tiebreak:e.tiebreak, rank:e.rank, tied:!!e.tied}));
  const pages = Math.max(1, Math.ceil(rows.length / LB_PAGE_ROWS));
  const oldPages = (await getDoc(doc(db, 'leaderboard', 'main'))).data()?.pages || 1;
  const batch = writeBatch(db);
  for(let i = 0; i < pages; i++){
    const chunk = rows.slice(i * LB_PAGE_ROWS, (i + 1) * LB_PAGE_ROWS);
    batch.set(doc(db, 'leaderboard', lbPageId(i)), i === 0
      ? {updatedAt:serverTimestamp(), pages:pages, count:rows.length, finals:Object.keys(picks).length, rows:chunk,
         paidCount:paidCount, potPaid:paidCount * ENTRY_FEE, showPot:showPot,
         counts:countPicks(bSnap.docs.map(d => d.data().picks || {}))}
      : {updatedAt:serverTimestamp(), rows:chunk});
  }
  for(let i = pages; i < oldPages; i++) batch.delete(doc(db, 'leaderboard', lbPageId(i)));
  await batch.commit();
  return rows.length;
}
async function rebuildWithMessage(){
  const el = $('lbBuildMsg');
  el.style.color = ''; el.textContent = 'Rebuilding leaderboard…';
  try{ const n = await rebuildLeaderboard(); el.style.color = '#7ee0a8'; el.textContent = 'Leaderboard rebuilt from ' + n + ' bracket' + (n === 1 ? '' : 's') + ' at ' + new Date().toLocaleTimeString() + '.'; }
  catch(e){ console.error(e); el.style.color = '#ff9b8a'; el.textContent = 'Leaderboard rebuild failed: ' + errText(e); }
}

/* =====================================================================
   TRASH TALK — loads only after a tap on "Show Trash Talk" (the admin's opens by itself),
   then stays live only while it is open and the page is visible. Members get the newest 10.
   ===================================================================== */
let chatDocs = null, chatUnsub = null, chatOpen = false, lastSentAt = 0, chatFirstPaint = true;
const AUTHOR_KEY = 'cfp:chatAuthor';

function syncChatListener(){
  if(chatMounted && isAdmin && !chatOpen) setChatOpen(true, false);   // the admin keeps the full chat open
  const want = chatMounted && chatOpen && !document.hidden;
  if(want && !chatUnsub){
    $('chatStatus').textContent = ''; $('chatErr').textContent = '';
    chatUnsub = onSnapshot(query(collection(db, 'chat'), orderBy('ts', 'desc'), limit(isAdmin ? CHAT_LIMIT_ADMIN : CHAT_LIMIT)), snap => {
      chatDocs = snap.docs.map(d => ({id:d.id, ...d.data({serverTimestamps:'estimate'})})).reverse();
      renderChat();
    }, e => {
      console.error('chat listener', e);
      chatUnsub = null;
      if(!chatMounted) return;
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
  lbEntries.forEach(e => [e.bracketName, e.name].forEach(n => { if(n && !map.has(n)) map.set(n, e.rank); }));
  return map;
}
function setChatOpen(open, sync = true){
  chatOpen = open;
  if(chatMounted){
    $('chatCompose').hidden = !open;
    $('trashtalk').classList.toggle('chat-closed', !open);
    $('btnHideChat').hidden = !open || isAdmin;
    if(!open){
      chatDocs = null; chatFirstPaint = true;
      chatList.innerHTML = '<div class="chat-empty" id="chatGate"><button class="btn btn-primary" id="btnShowChat">Show Trash Talk</button>' +
        '<div class="small" style="margin-top:8px;">Loads the latest messages and keeps them live while it’s open.</div></div>';
    } else if(!chatDocs){
      chatList.innerHTML = '<div class="chat-empty">Loading the trash talk…</div>';
    }
  }
  if(sync) syncChatListener();
}
function renderChat(){
  if(!chatDocs || !chatMounted || !chatOpen) return;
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
  $('cfgRows').innerHTML = TEAMS.map(t => {
    const c = (t.color || '#9aa3b2').toUpperCase();
    return '<div class="cfgrow"><div class="sd">#' + t.seed + '</div>' +
      '<input type="text" data-seed="' + t.seed + '" value="' + esc(fieldSet ? t.name : '') + '" placeholder="Team for seed ' + t.seed + '" aria-label="Seed ' + t.seed + ' team">' +
      '<input type="color" data-color="' + t.seed + '" value="' + esc(c) + '" aria-label="Seed ' + t.seed + ' color">' +
      '<input type="text" class="hexin" data-hex="' + t.seed + '" value="' + esc(c) + '" maxlength="7" aria-label="Seed ' + t.seed + ' color hex">' +
      '<span class="cfgmatch small" data-match="' + t.seed + '"></span></div>';
  }).join('');
  for(let s = 1; s <= 12; s++){
    const nameEl = document.querySelector('input[data-seed="' + s + '"]'), pick = document.querySelector('input[data-color="' + s + '"]'), hex = document.querySelector('input[data-hex="' + s + '"]');
    nameEl.addEventListener('change', () => autoColor(s));
    pick.addEventListener('input', () => { hex.value = pick.value.toUpperCase(); pick.dataset.manual = '1'; });
    hex.addEventListener('change', () => {
      let v = hex.value.trim(); if(v && v[0] !== '#') v = '#' + v;
      if(/^#[0-9a-f]{6}$/i.test(v)){ pick.value = v.toLowerCase(); hex.value = v.toUpperCase(); pick.dataset.manual = '1'; }
      else hex.value = pick.value.toUpperCase();
    });
  }
}
/* Fill a seed's colour from the school table, unless it was set by hand. */
function autoColor(seed, force){
  const nameEl = document.querySelector('input[data-seed="' + seed + '"]'), pick = document.querySelector('input[data-color="' + seed + '"]');
  const hex = document.querySelector('input[data-hex="' + seed + '"]'), tag = document.querySelector('[data-match="' + seed + '"]');
  const sch = findSchool(nameEl.value);
  tag.textContent = !nameEl.value.trim() ? '' : (sch ? '' : 'no color match: pick by hand');
  if(sch && (force || !pick.dataset.manual)){ pick.value = sch.color.toLowerCase(); hex.value = sch.color.toUpperCase(); }
  return sch;
}
/* "1. Ohio State", "2) Oregon (11-1)", "#3 Texas", "Ohio State (OSU)", "Miami (FL)" -> {name, school} */
function parseTeamLine(line){
  let t = String(line).trim()
    .replace(/^(?:no\.?\s*|seed\s*)?[#(]?\s*\d{1,2}\s*[).:\-–—]?\s+/i, '')   // leading seed number
    .replace(/\s*[(\[]\s*\d{1,2}\s*[-–]\s*\d{1,2}\s*[)\]]\s*$/, '')          // trailing record (11-1)
    .replace(/\s+\d{1,2}\s*[-–]\s*\d{1,2}\s*$/, '')                           // trailing record 11-1
    .trim();
  let sch = findSchool(t);
  const noParen = t.replace(/\s*[(\[][^)\]]*[)\]]\s*$/, '').trim();          // "Ohio State (OSU)" -> "Ohio State"
  if(!sch) sch = findSchool(noParen);
  return {name: sch ? sch.name : noParen, school: sch, raw: t};
}
$('btnFillSeeds').onclick = function(){
  const msg = $('pasteMsg');
  const lines = $('pasteTeams').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const warn = [];
  if(lines.length !== 12) warn.push('You pasted ' + lines.length + ' line' + (lines.length === 1 ? '' : 's') + '; expected exactly 12 (one per seed, seed 1 first).');
  lines.slice(0, 12).forEach((line, i) => {
    const seed = i + 1, r = parseTeamLine(line);
    document.querySelector('input[data-seed="' + seed + '"]').value = r.name;
    const pick = document.querySelector('input[data-color="' + seed + '"]'); delete pick.dataset.manual;
    autoColor(seed, true);
    if(!r.school) warn.push('Seed ' + seed + ': "' + r.raw + '" has no match in the color list; check the name and pick a color by hand.');
  });
  msg.style.color = warn.length ? '#ff9b8a' : '#7ee0a8';
  msg.innerHTML = warn.length ? warn.map(esc).join('<br>') : 'Filled all 12 seeds and colors. Check them, then press Save Field.';
};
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
  buildCfgRows(); loadOfficialResults(); loadSubmissions(); loadInvite(); loadMemberCount(); loadSettings(); loadMembers(); loadNewRequestCount();
  autoRebuildIfStale();
}
/* After lock, make sure the standings exist and were built after the deadline (brackets can't change after that). */
async function autoRebuildIfStale(){
  if(!entriesLocked()) return;
  try{
    const m = await getDoc(doc(db, 'leaderboard', 'main'));
    const built = m.exists() && m.data().updatedAt ? tsMs(m.data().updatedAt) : 0;
    if(built < deadlineMs || !m.data().counts) await rebuildWithMessage();
  }catch(e){ console.error('auto rebuild', e); }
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
  if(reqLoaded) drawRequests();   // "Text invite" links need the master link
}
async function loadInvite(){
  try{ const s = await getDoc(doc(db, 'secrets', 'invite')); showInvite(s.exists() ? s.data().code : ''); }
  catch(e){ setMsg('inviteMsg', false, 'Could not load: ' + errText(e)); }
}
$('btnNewCode').onclick = async function(){
  if(OPEN_CODE && currentInvite === OPEN_CODE && !confirm('cfppool.com lets everyone in with the current code. A new code sends new visitors back to the invite page until the site is updated to match. Continue?')) return;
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
  if(!confirm('Remove ALL members? ' + (OPEN_CODE ? 'Anyone who opens the site joins again automatically. ' : 'Everyone will need the invite link again (with the current code) to get back in. ') + 'Brackets and chat are not deleted.')) return;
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

/* ---- Member invite settings (config/settings) ---- */
const DEFAULT_INVITE_CAP = 10;
async function loadSettings(){
  try{
    const s = await getDoc(doc(db, 'config', 'settings'));
    const d = s.exists() ? s.data() : {};
    $('inpInviteCap').value = d.memberInviteCap != null ? d.memberInviteCap : DEFAULT_INVITE_CAP;
    $('chkInvitesPaused').checked = !!d.memberInvitesPaused;
    $('chkStopAtDeadline').checked = !!d.stopInvitesAtDeadline;
    showPotSetting = d.showPotPublicly !== false; $('chkShowPot').checked = showPotSetting;
    loadBracketLimits(d.bracketLimitsSeeded === true);
  }catch(e){ setMsg('settingsMsg', false, 'Could not load: ' + errText(e)); }
}

/* ---- Higher bracket limit for specific Venmo handles (bracketLimits, admin only) ---- */
const SEED_LIMITS = [{handle:'john-wilson-95', limit:30}];   // added once, the first time the admin opens Pool settings
let bracketLimits = [];
async function loadBracketLimits(seeded){
  setMsg('limitsMsg', null, 'Loading...');
  try{
    if(!seeded){   // one-time seed; config/settings.bracketLimitsSeeded stops it coming back after a removal
      for(const x of SEED_LIMITS){
        const id = await limitDocId(x.handle);
        if(!(await getDoc(doc(db, 'bracketLimits', id))).exists()) await setDoc(doc(db, 'bracketLimits', id), x);
      }
      await setDoc(doc(db, 'config', 'settings'), {bracketLimitsSeeded:true}, {merge:true});
    }
    const snap = await getDocs(collection(db, 'bracketLimits'));
    bracketLimits = snap.docs.map(d => ({id:d.id, ...d.data()})).sort((a,b) => String(a.handle).localeCompare(String(b.handle)));
  }catch(e){ setMsg('limitsMsg', false, 'Could not load: ' + errText(e)); return; }
  drawBracketLimits();
  setMsg('limitsMsg', null, '');
}
function drawBracketLimits(){
  const ul = $('limitsList');
  ul.innerHTML = bracketLimits.length ? bracketLimits.map(x =>
    '<li><b>@' + esc(x.handle) + '</b><span>up to ' + esc(x.limit) + ' brackets</span>' +
    '<button class="btn btn-ghost btn-sm" data-limedit="' + esc(x.id) + '">Edit</button>' +
    '<button class="btn btn-ghost btn-sm danger" data-limdel="' + esc(x.id) + '">Remove</button></li>').join('')
    : '<li class="small">None. Everyone has the normal limit of ' + MAX_BRACKETS + '.</li>';
  ul.querySelectorAll('[data-limedit]').forEach(b => b.onclick = () => {
    const x = bracketLimits.find(y => y.id === b.dataset.limedit); if(!x) return;
    $('inpLimitHandle').value = '@' + x.handle; $('inpLimitN').value = x.limit; $('inpLimitN').focus();
  });
  ul.querySelectorAll('[data-limdel]').forEach(b => b.onclick = async () => {
    const x = bracketLimits.find(y => y.id === b.dataset.limdel); if(!x) return;
    if(!confirm('Remove the higher limit for @' + x.handle + '? They go back to ' + MAX_BRACKETS + ' brackets. Brackets they already saved are kept and stay editable.')) return;
    try{ await deleteDoc(doc(db, 'bracketLimits', x.id)); }
    catch(e){ setMsg('limitsMsg', false, 'Remove failed: ' + errText(e)); return; }
    bracketLimits = bracketLimits.filter(y => y.id !== x.id);
    drawBracketLimits();
    setMsg('limitsMsg', true, 'Removed @' + x.handle + '.');
  });
}
$('btnSaveLimit').onclick = async function(){
  const handle = slug($('inpLimitHandle').value);   // same normalization as the bracket page: "@John-Wilson-95" -> "john-wilson-95"
  const n = Number($('inpLimitN').value);
  if(!handle){ setMsg('limitsMsg', false, 'Type a Venmo handle.'); return; }
  if(handle.length > 60){ setMsg('limitsMsg', false, 'That handle is too long.'); return; }
  if(!Number.isInteger(n) || n < 1 || n > MAX_BRACKET_LIMIT){ setMsg('limitsMsg', false, 'The limit must be a whole number from 1 to ' + MAX_BRACKET_LIMIT + '.'); return; }
  setMsg('limitsMsg', null, 'Saving...');
  const id = await limitDocId(handle);
  try{ await setDoc(doc(db, 'bracketLimits', id), {handle:handle, limit:n}); }
  catch(e){ setMsg('limitsMsg', false, 'Save failed: ' + errText(e)); return; }
  bracketLimits = bracketLimits.filter(y => y.id !== id).concat([{id, handle, limit:n}]).sort((a,b) => a.handle.localeCompare(b.handle));
  drawBracketLimits();
  $('inpLimitHandle').value = '';
  setMsg('limitsMsg', true, 'Saved: @' + handle + ' can enter up to ' + n + ' brackets.');
};
$('btnSaveSettings').onclick = async function(){
  const cap = Number($('inpInviteCap').value);
  if(!Number.isInteger(cap) || cap < 0 || cap > 100){ setMsg('settingsMsg', false, 'Codes per member must be a whole number from 0 to 100.'); return; }
  setMsg('settingsMsg', null, 'Saving...');
  try{
    await setDoc(doc(db, 'config', 'settings'), {memberInviteCap:cap, memberInvitesPaused:$('chkInvitesPaused').checked, stopInvitesAtDeadline:$('chkStopAtDeadline').checked}, {merge:true});
  }catch(e){ setMsg('settingsMsg', false, 'Save failed: ' + errText(e)); return; }
  setMsg('settingsMsg', true, 'Saved.');
};

/* ---- Members list (admin) ---- */
const shortId = uid => uid ? '#' + uid.slice(0, 6) : '—';
async function loadMembers(){
  const status = $('membersStatus'), tbody = document.querySelector('#membersTable tbody');
  status.textContent = 'Loading members...';
  let mSnap, cSnap;
  try{ [mSnap, cSnap] = await Promise.all([getDocs(collection(db, 'members')), getDocs(collection(db, 'codes'))]); }
  catch(e){ status.textContent = 'Could not load: ' + errText(e); return; }
  const used = {};
  cSnap.docs.forEach(c => { const x = c.data(); if(x.usedBy) used[x.owner] = (used[x.owner] || 0) + 1; });
  const rows = mSnap.docs.map(d => ({uid:d.id, ...d.data()})).sort((a,b) => (tsMs(a.ts)||0) - (tsMs(b.ts)||0));
  const invitees = uid => rows.filter(r => r.invitedBy === uid);
  status.textContent = rows.length + ' member' + (rows.length === 1 ? '' : 's') + '. Members have no names (they join anonymously); each is shown by a short ID.';
  tbody.innerHTML = rows.map((r,i) =>
    '<tr><td>' + esc(shortId(r.uid)) + '</td><td>' + (r.invitedBy && r.invitedBy !== 'admin' ? esc(shortId(r.invitedBy)) : 'admin link') + '</td>' +
    '<td>' + (r.ts ? fmtET(r.ts) : '—') + '</td><td>' + (r.codesMade || 0) + '</td><td>' + (used[r.uid] || 0) + '</td>' +
    '<td style="white-space:nowrap;"><button class="btn btn-ghost btn-sm danger" data-rm="' + i + '">Remove</button>' +
    (invitees(r.uid).length ? ' <button class="btn btn-ghost btn-sm danger" data-rmall="' + i + '">Remove + ' + invitees(r.uid).length + ' invited</button>' : '') + '</td></tr>').join('');
  const remove = async (list, label) => {
    if(!confirm('Remove ' + label + '? ' + (OPEN_CODE ? 'They can rejoin just by opening the site again.' : 'They lose access until they join again with a new invite.') + ' Brackets and chat are kept.')) return;
    try{ const b = writeBatch(db); list.forEach(u => b.delete(doc(db, 'members', u))); await b.commit(); }
    catch(e){ status.textContent = 'Remove failed: ' + errText(e); return; }
    loadMembers(); loadMemberCount();
  };
  tbody.querySelectorAll('button[data-rm]').forEach(b => b.onclick = () => { const r = rows[+b.dataset.rm]; remove([r.uid], 'member ' + shortId(r.uid)); });
  tbody.querySelectorAll('button[data-rmall]').forEach(b => b.onclick = () => {
    const r = rows[+b.dataset.rmall], inv = invitees(r.uid);
    remove([r.uid, ...inv.map(x => x.uid)], 'member ' + shortId(r.uid) + ' and the ' + inv.length + ' people they invited');
  });
}
$('btnLoadMembers').onclick = loadMembers;

/* ---- Invite a friend (members) ---- */
function memberInviteLink(code){ return location.origin + '/?k=' + encodeURIComponent(code) + '&by=' + encodeURIComponent(auth.currentUser ? auth.currentUser.uid : ''); }
function renderInvitePanel(){
  const show = memberState === 'member' && !isAdmin && !!auth.currentUser;
  $('invite').hidden = !show;
}
let myCodesLoaded = false;
async function loadMyCodes(){
  const u = auth.currentUser; if(!u) return;
  try{
    const [sSnap, cSnap] = await Promise.all([getDoc(doc(db, 'config', 'settings')), getDocs(query(collection(db, 'codes'), where('owner', '==', u.uid)))]);
    const st = sSnap.exists() ? sSnap.data() : {};
    const cap = st.memberInviteCap != null ? st.memberInviteCap : DEFAULT_INVITE_CAP;
    const paused = !!st.memberInvitesPaused || (!!st.stopInvitesAtDeadline && entriesLocked());
    const made = (memberDoc && memberDoc.codesMade) || 0;
    $('invCap').textContent = cap;
    $('btnMakeCode').disabled = paused || made >= cap;
    $('invMsg').textContent = paused ? 'Member invites are paused right now.' : (made >= cap ? 'You have made all ' + cap + ' of your links.' : (cap - made) + ' left.');
    const codes = cSnap.docs.map(d => ({code:d.id, ...d.data()})).sort((a,b) => (a.n||0) - (b.n||0));   // Friend 1, Friend 2, …
    $('invList').innerHTML = codes.map(c => '<li><span class="friend">Friend ' + (c.n || '') + '</span>' +
      (c.usedBy ? '<span class="st-used">Joined</span>'
                : '<span class="st-unused">Not used yet</span><button class="btn btn-ghost btn-sm" data-copy="' + esc(c.code) + '">Copy link</button>') + '</li>').join('');
    $('invList').querySelectorAll('button[data-copy]').forEach(b => b.onclick = () => copyTo(memberInviteLink(b.dataset.copy), 'invMsg'));
    myCodesLoaded = true;
  }catch(e){ console.error(e); $('invMsg').textContent = 'Could not load your codes: ' + errText(e); }
}
async function copyTo(text, msgId){
  try{ await navigator.clipboard.writeText(text); $(msgId).textContent = 'Link copied.'; }
  catch(e){ $(msgId).textContent = 'Copy this link: ' + text; }
}
$('inviteBox').addEventListener('toggle', () => { if($('inviteBox').open) loadMyCodes(); });
$('btnMakeCode').onclick = async function(){
  const u = auth.currentUser; if(!u) return;
  const n = ((memberDoc && memberDoc.codesMade) || 0) + 1;
  const code = newInviteCode(12);
  $('btnMakeCode').disabled = true; $('invMsg').textContent = 'Making a code…';
  try{
    const b = writeBatch(db);
    b.update(doc(db, 'members', u.uid), {codesMade:n});
    b.set(doc(db, 'codes', code), {owner:u.uid, n:n, ts:serverTimestamp()});
    await b.commit();
    memberDoc = {...(memberDoc || {}), codesMade:n};
    $('invNew').hidden = false;
    $('invNewLink').value = memberInviteLink(code);
  }catch(e){
    console.error(e);
    $('invMsg').textContent = e.code === 'permission-denied' ? 'You can’t make another code right now (limit reached or invites paused).' : 'Could not make a code: ' + errText(e);
    $('btnMakeCode').disabled = false;
    return;
  }
  loadMyCodes();
};
$('btnCopyNew').onclick = () => copyTo($('invNewLink').value, 'invMsg');

/* ---- Invite requests (admin): one query on open / Refresh, no live listener ---- */
let reqRows = [], reqFilter = 'all', reqLoaded = false;
async function loadNewRequestCount(){   // header badge: one aggregation read
  try{ $('reqNewCount').textContent = (await getCountFromServer(query(collection(db, 'inviteRequests'), where('contacted', '==', false)))).data().count; }
  catch(e){ $('reqNewCount').textContent = '?'; }
}
async function loadRequests(){
  $('reqStatus').textContent = 'Loading…';
  try{
    const snap = await getDocs(collection(db, 'inviteRequests'));
    reqRows = snap.docs.map(d => ({id:d.id, ...d.data()})).sort((a,b) => (tsMs(b.ts)||0) - (tsMs(a.ts)||0));
    reqLoaded = true;
  }catch(e){ $('reqStatus').textContent = 'Could not load: ' + errText(e); return; }
  drawRequests();
}
/* "Live text": the go-live message with the master link, the organizer's Venmo handle and the lock time.
   The handle is asked for on first use and kept ONLY in this browser's localStorage. It is never written to
   Firestore, never put in the page (the sms: link is built at tap time), and never logged. */
const ADMIN_VENMO_KEY = 'cfp:adminVenmoHandle';
function fmtLock(ms){   // "Dec 18 at 8:00 PM ET"
  const d = new Date(ms), et = {timeZone:'America/New_York'};
  return d.toLocaleDateString('en-US', {...et, month:'short', day:'numeric'}) + ' at ' + d.toLocaleTimeString('en-US', {...et, hour:'numeric', minute:'2-digit'}) + ' ET';
}
function lockMsForMessage(){   // the saved deadline, or what's typed in "Entries lock at" if the field isn't saved yet
  if(fieldSet) return deadlineMs;
  const typed = Date.parse(($('inpDeadline').value || '').trim());
  return isNaN(typed) ? deadlineMs : typed;
}
function liveTextBody(handle){
  const link = inviteUrl(currentInvite);
  return 'The field is set, the brackets are live! 🏈 Here\'s your link: ' + link + '\n\n' +
    'How it works: pick the winner of all 11 games in the 12-team playoff, first round through the title game. Scoring is 1 / 2 / 4 / 8 points per correct pick by round. Up to 5 brackets per person.\n\n' +
    'Buy-in is $20 per bracket. Venmo it to @' + handle + ' with the same handle you enter on your bracket, and I\'ll mark you paid.\n\n' +
    'Picks lock at the first kickoff, ' + fmtLock(lockMsForMessage()) + '. After that everyone\'s picks are revealed and the leaderboard goes live. Tiebreaker: your guess for total combined points in the title game, closest without going over.\n\n' +
    'Trash talk is encouraged. Good luck!';
}
function cleanHandle(v){ return String(v || '').trim().replace(/^@+/, ''); }
function askVenmoHandle(){   // small prompt; returns the handle or '' if cancelled / cleared
  const cur = lsGet(ADMIN_VENMO_KEY) || '';
  const v = window.prompt('Your Venmo handle for the Live text message (saved only on this device):', cur ? '@' + cur : '@');
  if(v === null) return null;                                  // cancelled: leave as is
  const h = cleanHandle(v);
  if(!h){ lsDel(ADMIN_VENMO_KEY); return ''; }
  if(!/^[A-Za-z0-9_-]{2,30}$/.test(h)){ alert('That doesn’t look like a Venmo handle (letters, numbers, - and _).'); return null; }
  lsSet(ADMIN_VENMO_KEY, h);
  return h;
}
function openSms(href){
  if(USE_EMULATOR && typeof window.__cfpSmsSpy === 'function') return window.__cfpSmsSpy(href);   // tests only
  window.location.href = href;
}
function sendLiveText(r){
  if(!currentInvite) return;
  let h = lsGet(ADMIN_VENMO_KEY);
  if(!h){ h = askVenmoHandle(); if(!h) return; }
  openSms('sms:+1' + r.phone + '?&body=' + encodeURIComponent(liveTextBody(h)));   // built now, never stored in the page
}
function requestSmsHref(r){
  if(!currentInvite) return '';
  const first = (r.name || '').trim().split(/\s+/)[0] || 'there';
  const body = 'Hey ' + first + ', you’re invited to the College Football Playoff Pool 2026, brought to you by Pig Entertainment. Join here: ' + inviteUrl(currentInvite);
  return 'sms:+1' + r.phone + '?&body=' + encodeURIComponent(body);   // "?&body=" works on both iPhone and Android
}
function drawRequests(flashId){
  const counts = {}; reqRows.forEach(r => { counts[r.phone] = (counts[r.phone] || 0) + 1; });
  const newCount = reqRows.filter(r => !r.contacted).length;
  $('reqNewCount').textContent = newCount;
  const q = $('reqSearch').value.trim().toLowerCase(), qd = q.replace(/\D/g, '');
  const list = reqRows
    .filter(r => reqFilter === 'all' || (reqFilter === 'contacted') === !!r.contacted)
    .filter(r => !q || (r.name || '').toLowerCase().includes(q) || (r.referrer || '').toLowerCase().includes(q) || (qd && (r.phone || '').includes(qd)));
  $('reqStatus').textContent = reqRows.length + ' request' + (reqRows.length === 1 ? '' : 's') + ' · ' + newCount + ' new · showing ' + list.length +
    (currentInvite ? '' : ' · generate the master invite code (Pool settings) to enable Text invite and Live text');
  const tbody = document.querySelector('#reqTable tbody');
  tbody.innerHTML = list.map(r => {
    const sms = requestSmsHref(r);
    return '<tr class="' + (r.contacted ? 'paid' : 'unpaid') + '" data-id="' + esc(r.id) + '"><td>' + esc(r.name) + '</td>' +
      '<td style="white-space:nowrap;">' + esc(fmtPhone(r.phone)) + (counts[r.phone] > 1 ? '<span class="dup" title="Same number on several requests">x' + counts[r.phone] + '</span>' : '') + '</td>' +
      '<td>' + esc(r.referrer || '—') + '</td><td>' + (r.ts ? esc(fmtET(r.ts)) : '—') + '</td>' +
      '<td><label><input type="checkbox" data-contacted="' + esc(r.id) + '"' + (r.contacted ? ' checked' : '') + ' aria-label="Contacted: ' + esc(r.name) + '">' +
      '<span class="paylbl">' + (r.contacted ? 'Contacted' : 'New') + '</span></label>' + (flashId === r.id ? '<span class="flash">Saved</span>' : '') + '</td>' +
      '<td style="white-space:nowrap;">' + (sms ? '<a class="btn btn-primary btn-sm" data-sms="' + esc(r.id) + '" href="' + esc(sms) + '">Text invite</a>' : '<button class="btn btn-ghost btn-sm" disabled>Text invite</button>') +
      ' ' + (currentInvite ? '<button class="btn btn-primary btn-sm" data-live="' + esc(r.id) + '">Live text</button>'
                           : '<button class="btn btn-ghost btn-sm" disabled title="Generate the master invite code first">Live text</button>') +
      ' <a href="#" class="small changehandle" data-changehandle>change handle</a>' +
      ' <button class="btn btn-ghost btn-sm danger" data-reqdel="' + esc(r.id) + '">Delete</button></td></tr>';
  }).join('');
  tbody.querySelectorAll('input[data-contacted]').forEach(cb => cb.onchange = async () => {
    cb.disabled = true;
    try{ await setDoc(doc(db, 'inviteRequests', cb.dataset.contacted), {contacted:cb.checked}, {merge:true}); }
    catch(e){ cb.checked = !cb.checked; cb.disabled = false; $('reqStatus').textContent = 'Save failed: ' + errText(e); return; }
    const r = reqRows.find(x => x.id === cb.dataset.contacted); if(r) r.contacted = cb.checked;
    drawRequests(cb.dataset.contacted);
  });
  tbody.querySelectorAll('button[data-live]').forEach(b => b.onclick = () => { const r = reqRows.find(x => x.id === b.dataset.live); if(r) sendLiveText(r); });
  tbody.querySelectorAll('[data-changehandle]').forEach(l => l.onclick = e => {
    e.preventDefault();
    const h = askVenmoHandle();
    if(h !== null) $('reqStatus').textContent = h ? 'Venmo handle saved on this device.' : 'Venmo handle cleared on this device.';
  });
  tbody.querySelectorAll('button[data-reqdel]').forEach(b => b.onclick = async () => {
    const r = reqRows.find(x => x.id === b.dataset.reqdel);
    if(!r || !confirm('Delete the request from ' + r.name + '? This can’t be undone.')) return;
    try{ await deleteDoc(doc(db, 'inviteRequests', r.id)); }
    catch(e){ $('reqStatus').textContent = 'Delete failed: ' + errText(e); return; }
    reqRows = reqRows.filter(x => x.id !== r.id);
    drawRequests();
  });
  if(flashId) setTimeout(() => { const f = tbody.querySelector('tr[data-id="' + CSS.escape(flashId) + '"] .flash'); if(f) f.remove(); }, 1500);
}
$('reqBox').addEventListener('toggle', () => { if($('reqBox').open && !reqLoaded) loadRequests(); });
$('btnReqRefresh').onclick = loadRequests;
$('reqSearch').addEventListener('input', () => drawRequests());
document.querySelectorAll('[data-reqf]').forEach(c => c.onclick = () => {
  reqFilter = c.dataset.reqf;
  document.querySelectorAll('[data-reqf]').forEach(x => x.classList.toggle('on', x === c));
  drawRequests();
});
$('btnReqCopy').onclick = async () => {
  const phones = [...new Set(reqRows.map(r => r.phone).filter(Boolean))].map(fmtPhone);
  if(!phones.length){ $('reqStatus').textContent = 'No phone numbers to copy.'; return; }
  try{ await navigator.clipboard.writeText(phones.join('\n')); $('reqStatus').textContent = 'Copied ' + phones.length + ' phone number' + (phones.length === 1 ? '' : 's') + ' (duplicates removed).'; }
  catch(e){ $('reqStatus').textContent = 'Copy failed; your browser blocked clipboard access.'; }
};

/* ---- Set the field ---- */
$('btnSaveField').onclick = async function(){
  const msg = $('fieldMsg');
  const teams = [];
  for(let s = 1; s <= 12; s++){
    const name = document.querySelector('input[data-seed="' + s + '"]').value.trim();
    const color = document.querySelector('input[data-color="' + s + '"]').value.toUpperCase();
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
  msg.className = 'msg ok'; msg.textContent = 'Saved. Rebuilding the leaderboard…';
  $('lastUpdated').textContent = 'Last updated: ' + new Date().toLocaleString();
  await rebuildWithMessage();
  msg.textContent = 'Saved.';
};
$('btnRebuildLb').onclick = rebuildWithMessage;

/* ---- Payment reminders: built from the rows the Payments table already loaded (no reads). Grouped by Venmo
   handle (same normalization as bracket ids). Sent by hand: copy, or open Messages with no number filled in. ---- */
const payKey = r => slug(r.venmo || '');
function reminderFor(key){   // {handle, first, n, amount, text} for one handle, or null when nothing is owed
  const rows = payRows.filter(r => payKey(r) === key);
  const unpaid = rows.filter(r => !r.paid);
  if(!key || !unpaid.length) return null;
  const named = rows.slice().sort((a,b) => (tsMs(a.ts)||0) - (tsMs(b.ts)||0)).find(r => (r.name || '').trim());
  const first = named ? named.name.trim().split(/\s+/)[0] : '';
  const n = unpaid.length, amount = n * ENTRY_FEE;
  const vals = {hey: first ? 'Hey ' + first + '!' : 'Hey!', n:String(n), brackets: n === 1 ? 'bracket' : 'brackets', are: n === 1 ? 'is' : 'are',
    amount:amount.toLocaleString('en-US'), fee:ENTRY_FEE.toLocaleString('en-US'), site:location.origin};
  const text = PAYMENT_REMINDER.replace(/\{(\w+)\}/g, (m, k) => k in vals ? vals[k] : m);
  return {handle:(rows.find(r => r.venmo) || {}).venmo || '@' + key, first, n, amount, text};
}
// "sms:+1XXXXXXXXXX?&body=" as for Text invite. Strict encoding: ( ) ! ' * become %28 %29 … too.
const reminderSms = (text, phone) => 'sms:' + (phone ? '+1' + phone : '') + '?&body=' + encodeURIComponent(text).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
/* Phone numbers for "Text it": typed by the admin once per handle and kept ONLY in this browser's localStorage
   (never in Firestore, never shown on the page). Another device asks again the first time. */
const remindPhoneKey = k => 'cfp:remindPhone:' + k;
/* Where "Text it" gets the number for a handle, first match wins:
   1. a number you typed for it on this device ("change number"),
   2. the "Want in?" request made by the same login that saved the bracket (payments.uid = inviteRequests id),
   3. a "Want in?" request whose name is exactly the name on the handle's brackets (only if exactly one number matches).
   Otherwise Text it asks you. Uses rows already loaded (payments + requests); the number is never shown on the page. */
const normName = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
function phoneFor(k){
  const saved = lsGet(remindPhoneKey(k));
  if(saved) return {phone:saved, source:'saved on this device'};
  const rows = payRows.filter(r => payKey(r) === k);
  const one = list => { const ph = [...new Set(list.map(q => q.phone))]; return ph.length === 1 ? list.find(q => q.phone === ph[0]) : null; };
  const uids = new Set(rows.map(r => r.uid).filter(Boolean));
  const byUid = one(reqRows.filter(q => q.phone && uids.has(q.id)));
  if(byUid) return {phone:byUid.phone, source:'from ' + (byUid.name || 'their') + '’s invite request'};
  const names = new Set(rows.map(r => normName(r.name)).filter(Boolean));
  const byName = one(reqRows.filter(q => q.phone && names.has(normName(q.name))));
  if(byName) return {phone:byName.phone, source:'from ' + byName.name + '’s invite request (name match)'};
  return null;
}
function askReminderPhone(k, handle){   // the saved number, '' if cleared, or null if cancelled / invalid
  const cur = lsGet(remindPhoneKey(k)) || '';
  const v = window.prompt('Mobile number for ' + handle + ' (saved only on this device; leave empty to forget it):', cur ? fmtPhone(cur) : '');
  if(v === null) return null;
  if(!v.trim()){ lsDel(remindPhoneKey(k)); return ''; }
  const d = normPhone(v);
  if(!d){ alert('That doesn’t look like a US mobile number (10 digits).'); return null; }
  lsSet(remindPhoneKey(k), d);
  return d;
}
async function copyPlain(text){
  try{ await navigator.clipboard.writeText(text); return true; }
  catch(e){   // older phones / blocked clipboard API: copy from a hidden textarea
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); let ok = false; try{ ok = document.execCommand('copy'); }catch(_){} ta.remove(); return ok;
  }
}
function flashNear(el, text){
  const f = document.createElement('span'); f.className = 'flash'; f.textContent = text;
  el.insertAdjacentElement('afterend', f); setTimeout(() => f.remove(), 1500);
}
$('btnCopyAllReminders').onclick = async function(){
  const keys = [...new Set(payRows.map(payKey))].filter(Boolean);
  const all = keys.map(reminderFor).filter(Boolean);
  if(!all.length){ $('payStatus').textContent = 'Nobody owes anything right now.'; return; }
  const block = all.map(x => x.handle + '\n' + x.text).join('\n\n');
  $('payStatus').textContent = (await copyPlain(block)) ? 'Copied ' + all.length + ' reminder' + (all.length === 1 ? '' : 's') + ' ($' + all.reduce((t, x) => t + x.amount, 0).toLocaleString('en-US') + ' owed).' : 'Copy failed; your browser blocked clipboard access.';
};

/* ---- Payments: one row per bracket, Paid checkbox saves immediately (payments/{bracketId}.paid / paidAt) ---- */
let payRows = [], payFilter = 'all', showPotSetting = true;
function renderPayments(rows){ payRows = rows; drawPayments(); }
function drawPayments(flashId){
  const paid = payRows.filter(r => r.paid).length, total = payRows.length;
  $('psEntered').textContent = total; $('psPaid').textContent = paid;
  $('psPot').textContent = '$' + (paid * ENTRY_FEE).toLocaleString('en-US');
  $('psOwed').textContent = '$' + ((total - paid) * ENTRY_FEE).toLocaleString('en-US');
  const q = $('paySearch').value.trim().toLowerCase();
  const list = payRows
    .filter(r => payFilter === 'all' || (payFilter === 'paid') === !!r.paid)
    .filter(r => !q || (r.name || '').toLowerCase().includes(q) || bracketLabel(r).toLowerCase().includes(q) || (r.venmo || '').toLowerCase().includes(q));
  $('payStatus').textContent = 'Showing ' + list.length + ' of ' + total + ' bracket' + (total === 1 ? '' : 's') + ' · $' + ENTRY_FEE + ' each';
  const tbody = document.querySelector('#payTable tbody');
  // Rows of one Venmo handle sit together (groups in order of their first bracket), under one header row with
  // that handle's reminder buttons. Totals count ALL of the handle's brackets, whatever the filter or search shows.
  const groups = new Map();
  list.forEach(r => { const k = payKey(r); if(!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
  const rowHTML = r =>
    '<tr class="' + (r.paid ? 'paid' : 'unpaid') + '" data-id="' + esc(r.id) + '"><td>' + esc(r.name) + '</td><td>' + esc(bracketLabel(r)) + '</td><td>' + esc(r.venmo || '—') + '</td>' +
    '<td><label><input type="checkbox" data-pay="' + esc(r.id) + '"' + (r.paid ? ' checked' : '') + ' aria-label="Paid: ' + esc(personAndBracket(r)) + '">' +
    '<span class="paylbl">' + (r.paid ? 'Paid' : 'Unpaid') + '</span></label>' + (flashId === r.id ? '<span class="flash">Saved</span>' : '') + '</td></tr>';
  const headHTML = k => {
    const all = payRows.filter(r => payKey(r) === k), rem = reminderFor(k);
    const handle = k ? ((all.find(r => r.venmo) || {}).venmo || '@' + k) : 'No Venmo on file';
    const owed = rem ? rem.n + ' unpaid · $' + rem.amount.toLocaleString('en-US') + ' owed' : (k ? 'Paid in full' : '');
    return '<tr class="paygroup" data-group="' + esc(k) + '"><td colspan="4"><div class="paygroup-in"><b>' + esc(handle) + '</b>' +
      '<span class="small">' + all.length + ' bracket' + (all.length === 1 ? '' : 's') + (owed ? ' · ' + owed : '') + '</span>' +
      (rem ? '<span class="paygroup-btns"><button class="btn btn-ghost btn-sm" data-remcopy="' + esc(k) + '">Copy message</button>' +
             '<button class="btn btn-primary btn-sm" data-remsms="' + esc(k) + '">Text it</button>' +
             ' <a href="#" class="small" data-remphone="' + esc(k) + '">' + (phoneFor(k) ? 'change number' : 'add number') + '</a>' + '</span>' +
             '<span class="small remsrc" data-remsrc="' + esc(k) + '">' + (phoneFor(k) ? '📱 ' + esc(phoneFor(k).source) : 'No phone on file: Text it will ask') + '</span>'
           : (k ? '<span class="paygroup-btns"><button class="btn btn-ghost btn-sm" disabled>Paid in full</button></span>' : '')) +
      '</div></td></tr>';
  };
  tbody.innerHTML = [...groups].map(([k, rows]) => headHTML(k) + rows.map(rowHTML).join('')).join('');
  tbody.querySelectorAll('input[data-pay]').forEach(cb => cb.onchange = () => togglePaid(cb.dataset.pay, cb.checked, cb));
  tbody.querySelectorAll('[data-remcopy]').forEach(b => b.onclick = async () => {
    const rem = reminderFor(b.dataset.remcopy); if(!rem) return;
    flashNear(b, (await copyPlain(rem.text)) ? 'Copied' : 'Copy failed');
  });
  tbody.querySelectorAll('[data-remsms]').forEach(b => b.onclick = () => {
    const k = b.dataset.remsms, rem = reminderFor(k); if(!rem) return;
    let phone = (phoneFor(k) || {}).phone;
    if(!phone){ phone = askReminderPhone(k, rem.handle); if(!phone) return; drawPayments(); }
    openSms(reminderSms(rem.text, phone));   // built at tap time
  });
  tbody.querySelectorAll('[data-remphone]').forEach(l => l.onclick = e => {
    e.preventDefault();
    const k = l.dataset.remphone, rem = reminderFor(k);
    const r = askReminderPhone(k, rem ? rem.handle : '@' + k);
    if(r !== null){ drawPayments(); $('payStatus').textContent = r ? 'Number saved on this device.' : 'Number forgotten on this device.'; }
  });
  if(flashId) setTimeout(() => { const f = tbody.querySelector('tr[data-id="' + CSS.escape(flashId) + '"] .flash'); if(f) f.remove(); }, 1500);
}
async function togglePaid(id, paid, cb){
  cb.disabled = true;
  try{ await setDoc(doc(db, 'payments', id), {paid:paid, paidAt: paid ? serverTimestamp() : null}, {merge:true}); }   // creates the doc if the bracket has none yet
  catch(e){ cb.checked = !paid; cb.disabled = false; $('payStatus').textContent = 'Save failed: ' + errText(e); return; }
  const row = payRows.find(r => r.id === id); if(row) row.paid = paid;
  drawPayments(id);
  writePotSummary();
}
async function writePotSummary(){   // members only ever see this one number (if showPotPublicly), never who paid
  const n = payRows.filter(r => r.paid).length;
  try{ await setDoc(doc(db, 'leaderboard', 'main'), {paidCount:n, potPaid:n * ENTRY_FEE, showPot:showPotSetting}, {merge:true}); }
  catch(e){ console.error('pot summary', e); }
  publishJackpot();
}
/* The public number above the countdown. Reads the show/hide setting fresh, and stores zeros while hidden,
   because anyone can read config/*. Only ever writes config/jackpot. */
async function publishJackpot(){
  try{
    const [s, j] = await Promise.all([getDoc(doc(db, 'config', 'settings')), getDoc(doc(db, 'config', 'jackpot'))]);
    const show = !s.exists() || s.data().showPotPublicly !== false;
    const n = show ? payRows.filter(r => r.paid).length : 0;
    const cur = j.exists() ? j.data() : {total:0, paidCount:0};
    if(cur.paidCount === n && cur.total === n * ENTRY_FEE) return;   // nothing new to publish
    await setDoc(doc(db, 'config', 'jackpot'), {total:n * ENTRY_FEE, paidCount:n});
  }catch(e){ console.error('jackpot', e); $('payStatus').textContent = 'Could not update the public jackpot: ' + errText(e); }
}
document.querySelectorAll('[data-payf]').forEach(c => c.onclick = () => {
  payFilter = c.dataset.payf;
  document.querySelectorAll('[data-payf]').forEach(x => x.classList.toggle('on', x === c));
  drawPayments();
});
$('paySearch').addEventListener('input', () => drawPayments());
$('chkShowPot').onchange = async function(){
  showPotSetting = this.checked;
  try{
    await setDoc(doc(db, 'config', 'settings'), {showPotPublicly:showPotSetting}, {merge:true});
    await setDoc(doc(db, 'leaderboard', 'main'), {showPot:showPotSetting}, {merge:true});
    $('payStatus').textContent = showPotSetting ? 'The jackpot is shown to everyone.' : 'The jackpot is hidden.';
    publishJackpot();
  }catch(e){ this.checked = !showPotSetting; showPotSetting = this.checked; $('payStatus').textContent = 'Save failed: ' + errText(e); }
};
async function loadSubmissions(){
  const status = $('submissionsStatus');
  const tbody = document.querySelector('#submissionsTable tbody');
  status.textContent = 'Loading submissions...'; tbody.innerHTML = '';
  let bSnap, pSnap;
  // invite requests too (once): the payment reminder's phone numbers come from them
  try{ [bSnap, pSnap] = await Promise.all([getDocs(collection(db, 'brackets')), getDocs(collection(db, 'payments')), reqLoaded ? null : loadRequests()]); }
  catch(e){ status.textContent = 'Could not load: ' + errText(e); return; }
  const pay = Object.fromEntries(pSnap.docs.map(d => [d.id, d.data()]));
  const fromServer = !bSnap.metadata.fromCache && !pSnap.metadata.fromCache;   // never publish a jackpot from an offline, partial read
  const rows = bSnap.docs.map(d => ({id:d.id, ...d.data(), venmo:(pay[d.id] || {}).venmo || '', paid:(pay[d.id] || {}).paid === true, uid:(pay[d.id] || {}).uid || ''}));
  if(!rows.length){ status.textContent = 'No brackets submitted yet.'; renderPayments([]); if(fromServer) publishJackpot(); return; }
  rows.sort((a,b) => (tsMs(a.ts)||0) - (tsMs(b.ts)||0));
  status.textContent = rows.length + ' bracket' + (rows.length===1?'':'s') + ' submitted';
  renderPayments(rows);
  if(fromServer) publishJackpot();   // also catches deleted brackets and brackets marked paid before this existed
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
    if(entriesLocked()) rebuildWithMessage();   // keep the public standings in step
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
