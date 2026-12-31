// End-to-end tests of index.html in headless Chromium against the Firestore + Auth emulators.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { collection, doc, getDocs, setDoc, deleteDoc, Timestamp } from 'firebase/firestore';
import { serve, testEnv, setConfig, setLaunch, seedInvite, INVITE, clearAuth, expectedId, pickAll, text, OPEN, LOCKED, ADMIN_EMAIL, waitFor } from './helpers.js';

const PORT = 5055, URL = `http://localhost:${PORT}/?emulator`;
let server, browser, env;
const pageErrors = [], cspErrors = [];

// Opens the page as an invited member (?k=INVITE) and waits for the expected view ('site' | 'landing').
async function openPage(viewport = { width: 1280, height: 900 }, { k = INVITE, expect = 'site', ctx = null, beforeGoto = null } = {}) {
  const context = ctx || await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on('dialog', d => d.accept());
  page.on('console', m => { if (/Content Security Policy|Refused to/i.test(m.text())) { cspErrors.push(m.text()); console.error('CSP', m.text()); } });
  page.on('pageerror', e => { pageErrors.push(String(e)); console.error('PAGE ERROR', e); });
  if (beforeGoto) await beforeGoto(page);
  await page.goto(URL + (k ? '&k=' + encodeURIComponent(k) : ''), { waitUntil: 'domcontentloaded' });   // don't wait on third-party fonts
  if (expect) await waitFor(page, v => document.body.dataset.view === v, expect);
  // with an invite link, also wait until the join has settled (member / refused), so member-only parts are on the page
  if (k && expect) await waitFor(page, () => ['member', 'bad', 'error'].includes(document.body.dataset.member));
  return page;
}
const dbDocs = async name => {
  let out;
  await env.withSecurityRulesDisabled(async ctx => { out = (await getDocs(collection(ctx.firestore(), name))).docs.map(d => ({ id: d.id, ...d.data() })); });
  return out;
};
async function eventually(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 200)); }
  assert.fail('timed out waiting for: ' + what);
}
async function rebuildAsAdmin() {
  const page = await openPage(undefined, { k: null, expect: null });
  await page.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
  await waitFor(page, () => document.getElementById('adminContent').style.display !== 'none');
  await page.click('#btnRebuildLb');
  await waitFor(page, () => /rebuilt from/.test(document.getElementById('lbBuildMsg').textContent));
  await page.context().close();
}
const waitMsg = (page, re) => waitFor(page, re => new RegExp(re).test(document.getElementById('saveMsg').textContent), re.source, { timeout: 15000 });

before(async () => {
  server = await serve(PORT);
  browser = await chromium.launch();
  // Tests never need Google Fonts; skipping them stops a slow font server from stalling page loads (seen as flaky timeouts).
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async opts => { const c = await newContext(opts); await c.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort()); return c; };
  env = await testEnv();
  await env.clearFirestore(); await clearAuth();
  await seedInvite(env);
});
after(async () => {
  await browser.close(); server.close(); await env.cleanup();   // clean up first, so a failed check below can't leave the run hanging
  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  assert.deepEqual(cspErrors, [], 'no CSP violations');
});

describe('app against the emulators', () => {
  test('launched but field not saved: "being announced" landing, nothing live in the DOM', async () => {
    await setLaunch(env, -3600e3);
    const page = await openPage(undefined, { expect: 'landing' });
    assert.equal(await page.evaluate(() => document.body.dataset.phase), 'announcing');
    assert.equal(await text(page, '#youreIn'), 'You’re in!');
    assert.equal(await text(page, '#announcingMsg'), 'The 12 teams are being announced. Check back in a few minutes.');
    assert.ok(await page.locator('#invite').isVisible(), 'invite box shown while the teams are announced');
    for (const sel of ['#bracketPick', '#mybracket', '#lbTable', '#leaderboard'])
      assert.equal(await page.locator(sel).count(), 0, sel + ' must not be in the DOM');
    assert.equal(await page.locator('#chatLandingSlot #trashtalk').count(), 1, 'members get Trash Talk before entries open');
    assert.ok(await page.locator('#rules').isVisible());
    await page.context().close();
  });

  test('two brackets under one Venmo; Find My Brackets; editing keeps the id; no venmo in public docs', async () => {
    await setConfig(env, OPEN);
    const page = await openPage();
    assert.match(await text(page, '#statusBanner'), /Entries are open/);
    assert.ok(await page.locator('#lbPrelock').isVisible(), 'leaderboard hidden pre-lock');
    assert.equal(await page.locator('#lbTable tbody tr').count(), 0);

    await page.fill('#inpName', 'Pat Doe');
    await page.fill('#inpVenmo', '@Tester');
    await page.fill('#inpTb', '54');
    await pickAll(page, 0);
    assert.equal(await text(page, '#progressText'), '11 / 11 games picked');
    await page.click('#btnSave');
    await waitMsg(page, /Saved bracket #1/);

    await page.click('#btnNew');
    await page.fill('#inpBn', 'Upset Special');
    await page.fill('#inpTb', '40');
    await pickAll(page, 1);
    await page.click('#btnSave');
    await waitMsg(page, /Saved bracket #2/);

    const brackets = await dbDocs('brackets');
    assert.deepEqual(brackets.map(b => b.id).sort(), [expectedId('tester', 1), expectedId('tester', 2)].sort());
    for (const b of brackets) {
      assert.ok(!('venmo' in b), 'bracket doc must not contain venmo');
      assert.ok(!JSON.stringify(b).toLowerCase().includes('tester'), 'no venmo anywhere in bracket doc');
      assert.ok(b.ts instanceof Timestamp);
    }
    assert.equal(brackets.find(b => b.slot === 2).bracketName, 'Upset Special');
    assert.equal(brackets.find(b => b.slot === 1).bracketName, undefined, 'blank bracket name is not auto-filled');
    const payments = await dbDocs('payments');
    assert.equal(payments.length, 2);
    assert.ok(payments.every(p => p.venmo === '@tester' && p.bracketId === p.id));
    await page.context().close();

    // A fresh visit, typing the handle differently, finds both and edits #1 in place.
    const page2 = await openPage();
    await page2.fill('#inpVenmo', 'TESTER');
    await page2.click('#btnLoad');
    await waitFor(page2, () => document.querySelectorAll('#myList .chip').length === 2);
    await page2.locator('#myList .chip', { hasText: '#1' }).click();
    assert.equal(await page2.inputValue('#inpTb'), '54');
    await page2.fill('#inpTb', '77');
    await page2.click('#btnSave');
    await waitMsg(page2, /Saved bracket #1/);
    const after = await dbDocs('brackets');
    assert.equal(after.length, 2);
    assert.equal(after.find(b => b.id === expectedId('tester', 1)).tiebreak, 77);
    assert.equal((await dbDocs('payments')).length, 2);
    await page2.context().close();
  });

  test('after the deadline: entries closed, leaderboard populated and scored', async () => {
    await setConfig(env, LOCKED);
    await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'official/main'),
      { picks: { r89: 8, r710: 7, r611: 6, r512: 5 }, finalTotal: null, updatedAt: Timestamp.now() }));
    await rebuildAsAdmin();
    const lb = (await dbDocs('leaderboard')).find(d => d.id === 'main');
    assert.equal(lb.rows.length, 2);
    assert.deepEqual(Object.keys(lb.rows[0]).sort(), ['bracketName', 'champion', 'id', 'max', 'name', 'pts', 'rank', 'slot', 'tiebreak', 'tied']);
    assert.equal(lb.rows[0].pts, 4); assert.equal(lb.rows[1].pts, 0);
    const page = await openPage();
    assert.match(await text(page, '#statusBanner'), /Entries are closed/);
    await waitFor(page, () => document.querySelectorAll('#lbTable tbody tr').length === 2);
    assert.ok(!(await page.locator('#lbPrelock').isVisible()));
    const rows = await page.locator('#lbTable tbody tr').allTextContents();
    assert.match(rows[0], /Pat Doe/);          // top seeds won all four first-round games: 4 pts
    assert.match(rows[0], /Oregon/);
    assert.match(await page.locator('#lbTable tbody tr').first().locator('.pill').textContent(), /^4$/);
    assert.match(await page.locator('#lbTable tbody tr').nth(1).locator('.pill').textContent(), /^0$/);
    assert.equal(await page.locator('#bracketPick .teambtn:not([disabled])').count(), 0);
    await page.click('#btnSave');
    await waitMsg(page, /Entries are closed/);
    // click a row -> bracket detail
    await page.locator('#lbTable tbody tr').first().click();
    assert.ok(await page.locator('#lbDetailWrap').isVisible());
    await page.context().close();
  });

  test('chat: send, escape, throttle, ignore empty, rank badge after lock', async () => {
    const page = await openPage();
    await waitFor(page, () => document.querySelectorAll('#lbTable tbody tr').length === 2);
    // Trash Talk does not load until tapped: no messages, no compose box, and no listener yet
    assert.ok(await page.locator('#btnShowChat').isVisible());
    assert.ok(!(await page.locator('#chatCompose').isVisible()));
    await page.locator('#trashtalk').scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#chatList .cm').count(), 0, 'scrolling alone does not load chat');
    await page.click('#btnShowChat');
    assert.ok(await page.locator('#chatCompose').isVisible());
    await page.fill('#chatAuthor', 'Upset Special'); await page.locator('#chatAuthor').dispatchEvent('change');
    const evil = '<b>hi</b> & <img src=x onerror=alert(1)>';
    await page.fill('#chatText', evil);
    await page.click('#chatSend');
    await waitFor(page, () => document.querySelectorAll('#chatList .cm').length === 1);
    assert.equal(await text(page, '#chatList .cm-x'), evil);
    assert.equal(await page.locator('#chatList .cm-x b, #chatList .cm-x img').count(), 0);
    assert.equal(await text(page, '#chatList .cm-r'), '#2');   // Upset Special is 2nd

    await page.fill('#chatText', 'again');
    await page.click('#chatSend');
    await waitFor(page, () => /3 seconds/.test(document.getElementById('chatErr').textContent));
    await page.waitForTimeout(3100);
    await page.fill('#chatText', 'third');
    await page.click('#chatSend');
    await waitFor(page, () => document.querySelectorAll('#chatList .cm').length === 2);

    await page.waitForTimeout(3100);
    await page.fill('#chatText', '    ');
    await page.click('#chatSend');
    await page.waitForTimeout(1000);
    assert.equal(await page.locator('#chatList .cm').count(), 2);
    assert.equal(await page.locator('.cm-del').count(), 0, 'non-admins see no delete buttons');

    const msgs = await dbDocs('chat');
    assert.equal(msgs.length, 2);
    for (const m of msgs) assert.deepEqual(Object.keys(m).filter(k => k !== 'id').sort(), ['author', 'text', 'ts']);
    // author name is remembered
    const page2 = await openPage(undefined, { k: null, ctx: page.context() });   // same browser, new visit, no ?k (already a member)
    assert.equal(await page2.inputValue('#chatAuthor'), 'Upset Special');
    await page.context().close();
  });

  test('admin: wrong Google account is refused; the admin sees payments, submissions and can delete chat', async () => {
    const page = await openPage();
    await page.evaluate(() => window.__cfpTest.signInGoogle('someone@gmail.com'));
    await waitFor(page, () => /not the organizer/.test(document.getElementById('adminGateText').textContent));
    assert.ok(!(await page.locator('#adminContent').isVisible()));
    await page.evaluate(() => window.__cfpTest.signOut());
    // Signing out makes the page re-join anonymously with the saved invite; let that finish first, or it can
    // land after the admin's sign-in and replace it (a person can't sign out and back in that fast).
    await waitFor(page, () => document.body.dataset.view === 'site' && !document.getElementById('invite').hidden);

    await page.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(page, () => document.getElementById('adminContent').style.display !== 'none');
    await waitFor(page, () => document.querySelectorAll('#payTable tbody tr[data-id]').length === 2);   // one row per bracket
    assert.equal(await text(page, '#psEntered'), '2');
    assert.equal(await text(page, '#psPaid'), '0');
    assert.equal(await text(page, '#psPot'), '$0');
    assert.equal(await text(page, '#psOwed'), '$40');   // $20 per bracket
    await waitFor(page, () => document.querySelectorAll('#submissionsTable tbody tr').length === 2);
    const sub = await page.locator('#submissionsTable tbody tr').allTextContents();
    assert.ok(sub.some(r => r.startsWith('Pat DoeUpset Special')) && sub.some(r => r.startsWith('Pat DoeBracket 1')), 'submissions: person, then bracket');
    await waitFor(page, () => document.querySelectorAll('#submissionsTable tbody tr').length === 2);
    assert.equal(await page.inputValue('input[data-seed="1"]'), 'Oregon');
    await waitFor(page, () => document.querySelectorAll('.cm-del').length === 2);
    await page.locator('.cm-del').first().click();
    await waitFor(page, () => document.querySelectorAll('#chatList .cm').length === 1);
    await eventually(async () => (await dbDocs('chat')).length === 1, 'chat message deleted on the server');
    await page.context().close();
  });

  test('the Admin sign-in button opens the Google popup without CSP errors', async () => {
    const page = await openPage();
    const [popup] = await Promise.all([page.waitForEvent('popup', { timeout: 15000 }), page.click('#btnAdminSignIn')]);
    await popup.waitForLoadState();
    assert.match(popup.url(), /\/emulator\/auth\/handler|__\/auth\/handler/);
    await popup.close();
    await page.context().close();
  });

  test('admin sees the leaderboard before lock; everyone else does not', async () => {
    await setConfig(env, OPEN);
    const page = await openPage();
    assert.ok(await page.locator('#lbPrelock').isVisible());
    await page.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(page, () => document.querySelectorAll('#lbTable tbody tr').length === 2);
    assert.ok(await page.locator('#lbAdminNote').isVisible());
    // admin saves the field through the UI: deadline becomes a Firestore Timestamp
    await page.fill('#inpDeadline', '2026-12-18T20:00:00-05:00');
    await page.click('#btnSaveField');
    await waitFor(page, () => /Saved/.test(document.getElementById('fieldMsg').textContent));
    const cfg = (await dbDocs('config')).find(d => d.id === 'main');
    assert.ok(cfg.deadline instanceof Timestamp);
    assert.equal(cfg.deadline.toMillis(), Date.parse('2026-12-18T20:00:00-05:00'));
    await page.context().close();
  });

  test('leaderboard: person in Name, bracket label in Bracket; mobile stacks them without horizontal scroll', async () => {
    await setConfig(env, LOCKED);
    await env.withSecurityRulesDisabled(async ctx => {
      const db = ctx.firestore();
      const p = { r89: 9, r710: 10, r611: 11, r512: 12, q1: 1, q2: 2, q3: 3, q4: 4, s1: 1, s2: 2, final: 1 };
      await setDoc(doc(db, 'brackets', expectedId('nick', 1)), { name: 'Nick', bracketName: 'Main Bracket', slot: 1, picks: p, tiebreak: 50, ts: Timestamp.now() });
      await setDoc(doc(db, 'brackets', expectedId('nick', 2)), { name: 'Nick', bracketName: 'Wild Card', slot: 2, picks: { ...p, final: 2 }, tiebreak: 61, ts: Timestamp.now() });
    });
    await rebuildAsAdmin();
    const page = await openPage();
    await waitFor(page, () => document.querySelectorAll('#lbTable tbody tr').length === 4);
    const rows = await page.evaluate(() => [...document.querySelectorAll('#lbTable tbody tr')].map(tr => ({
      name: tr.querySelector('.lb-name').textContent, bracket: tr.querySelector('td.lb-bn').textContent })));
    const nick = rows.filter(r => r.name === 'Nick').map(r => r.bracket).sort();
    assert.deepEqual(nick, ['Main Bracket', 'Wild Card']);
    assert.ok(rows.some(r => r.name === 'Pat Doe' && r.bracket === 'Bracket 1'), 'unnamed bracket falls back to "Bracket <slot>"');
    assert.ok(rows.every(r => r.name !== r.bracket));
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#lbTable thead th')].map(t => t.textContent)), ['#', 'Name', 'Bracket', 'Champion Pick', 'Pts', 'Max']);
    assert.ok(!(await page.locator('#lbTable .lb-sub').first().isVisible()), 'desktop: bracket only in its own column');
    // whole row opens the picks view, heading "<Name> - <Bracket name>"
    await page.locator('#lbTable tbody tr', { hasText: 'Wild Card' }).locator('td').last().click();
    assert.equal(await text(page, '#lbDetailName'), 'Nick - Wild Card');
    await waitFor(page, () => document.getElementById('lbDetailMeta').textContent === 'Tiebreak: 61');
    assert.ok(await page.locator('#bracketLbDetail .match').count() > 0, 'picks fetched by id on click');
    assert.ok(await page.evaluate(id => !!localStorage.getItem('cfp:b:emu:' + id), (await dbDocs('leaderboard')).find(d => d.id === 'main').rows.find(r => r.bracketName === 'Wild Card').id), 'bracket cached for 24 h');
    await page.context().close();

    const m = await openPage({ width: 390, height: 844 });
    await waitFor(m, () => document.querySelectorAll('#lbTable tbody tr').length === 4);
    assert.ok(!(await m.locator('#lbTable th.lb-bn').isVisible()), 'mobile: Bracket column hidden');
    const cell = m.locator('#lbTable tbody tr', { hasText: 'Wild Card' }).locator('td').nth(1);
    assert.equal(await cell.locator('.lb-name').textContent(), 'Nick');
    assert.ok(await cell.locator('.lb-sub').isVisible());
    assert.equal(await cell.locator('.lb-sub').textContent(), 'Wild Card');
    const overflow = await m.evaluate(() => {
      const body = document.querySelector('#leaderboard .pane-body');
      return { page: document.documentElement.scrollWidth, pane: body.scrollWidth - body.clientWidth };
    });
    assert.ok(overflow.page <= 390, 'page width ' + overflow.page);
    assert.ok(overflow.pane <= 0, 'leaderboard pane overflows by ' + overflow.pane);
    await m.context().close();
  });

  test('pre-launch: countdown + rules + points, and no form / chat / leaderboard in the DOM', async () => {
    await setConfig(env, OPEN, { launch: 3600e3 });
    const page = await openPage(undefined, { expect: 'landing' });
    assert.equal(await page.evaluate(() => document.body.dataset.phase), 'prelaunch');
    await waitFor(page, () => document.querySelectorAll('#cdBoxes > div').length === 4);
    assert.deepEqual(await page.locator('#cdBoxes small').allTextContents(), ['Days', 'Hours', 'Minutes', 'Seconds']);
    assert.match(await text(page, '#landNote'), /^You’re in\. The bracket opens .+ ET\. Invite friends below\.$/);
    for (const sel of ['#bracketPick', '#mybracket', '#lbTable', '#leaderboard', '#statusBanner:not([hidden])'])
      assert.equal(await page.locator(sel).count(), 0, sel + ' must not be rendered');
    assert.equal(await page.locator('#chatLandingSlot #trashtalk').count(), 1, 'members get Trash Talk under the countdown');
    assert.equal(await page.locator('.topnav a[data-live]:not([hidden])').count(), 0, 'live nav links hidden');
    const pts = await page.evaluate(() => [...document.querySelectorAll('#ptsTable tbody tr')].map(tr => [...tr.cells].map(c => c.textContent)));
    assert.deepEqual(pts, [
      ['First Round', '1', '4', '4'], ['Quarterfinals', '2', '4', '8'], ['Semifinals', '4', '2', '8'],
      ['National Championship', '8', '1', '8'], ['Perfect bracket', '', '11', '28']]);
    assert.match(await text(page, '#rulesBody'), /closest guess without going over wins, like on The Price Is Right/);
    assert.match(await text(page, '#rulesBody'), /still a tie, those brackets share the prize/);
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /\$|venmo|buy-in|payout/i, 'landing never mentions money');
    await page.context().close();
  });

  test('countdown reaching zero switches to the live site by itself (fake clock, no reload)', async () => {
    const t0 = Date.now();
    await setConfig(env, OPEN, { launch: 120e3 });                 // opens in 2 minutes (real time)
    const page = await openPage(undefined, { expect: 'landing', beforeGoto: p => p.clock.install({ time: t0 }) });
    await page.evaluate(() => { window.__noReload = 'still here'; });
    assert.equal(await page.locator('#bracketPick').count(), 0);
    await page.clock.setSystemTime(t0 + 125e3);                    // the page now believes 2m05s have passed
    await waitFor(page, () => document.body.dataset.view === 'site', undefined, { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.__noReload), 'still here', 'switched without a reload');
    assert.equal(await page.locator('#bracketPick').count(), 1);
    assert.match(await text(page, '#statusBanner'), /Entries are open/);
    await page.context().close();
  });

  test('invite link: joins (members doc), strips ?k from the address bar, shows the live site', async () => {
    await setConfig(env, OPEN);
    const before = (await dbDocs('members')).length;
    const page = await openPage();
    assert.equal(await page.evaluate(() => location.search), '?emulator', 'k removed from the URL');
    assert.equal(await page.evaluate(() => localStorage.getItem('cfp:invite')), INVITE);
    assert.equal((await dbDocs('members')).length, before + 1);
    assert.ok(await page.locator('#bracketPick').isVisible());
    await page.context().close();
  });

  test('Rules & Scoring: under the countdown before entries open, at the bottom (above Admin) once live', async () => {
    const order = p => p.evaluate(() => [...document.body.querySelectorAll('#landing, #rules, #invite, #leaderboard, #mybracket, #admin')].filter(e => !e.hidden).map(e => e.id));
    await setConfig(env, OPEN, { launch: 3600e3 });
    const pre = await openPage(undefined, { expect: 'landing' });
    assert.deepEqual(await order(pre), ['landing', 'rules', 'invite', 'admin']);
    await pre.context().close();
    await setConfig(env, OPEN);
    const live = await openPage();
    assert.deepEqual(await order(live), ['invite', 'leaderboard', 'mybracket', 'rules', 'admin']);
    assert.equal(await live.evaluate(() => document.getElementById('rules').nextElementSibling.id), 'admin');
    await live.click('.topnav a[data-sec="rules"]');                    // the nav link still finds it
    await live.waitForTimeout(800);
    assert.ok(await live.evaluate(() => { const r = document.getElementById('rules').getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }));
    await live.context().close();
  });

  test('"Want in?" request: visitor sends one, admin sees it (x2 dup), marks contacted, Text invite sms link, deletes; no phone leaks', async () => {
    await setConfig(env, OPEN, { launch: 3600e3 });
    const v = await openPage(undefined, { k: null, expect: 'landing' });
    assert.ok(await v.locator('#requestInvite').isVisible());
    assert.equal(await text(v, '#reqTitle'), 'Want in? Leave your name and number and we will text you.');
    assert.equal(await text(v, '.reqconsent'), 'By submitting you agree to be texted about this pool. No spam.');
    assert.deepEqual(await v.locator('#reqForm .reqfield > span').allTextContents(), ['Name', 'Mobile phone', 'Who invited you?'], 'field order');
    const form = await v.evaluate(() => { const f = document.getElementById('reqForm'), hp = document.querySelector('.hp'), r = hp.getBoundingClientRect();
      return { method: f.method, named: f.querySelectorAll('[name]').length, hpHidden: hp.getAttribute('aria-hidden'), inert: hp.hasAttribute('inert'),
        tab: document.getElementById('reqWebsite').tabIndex, offscreen: r.right <= 0 || r.left >= innerWidth }; });
    assert.deepEqual(form, { method: 'post', named: 0, hpHidden: 'true', inert: true, tab: -1, offscreen: true }, 'script-only form; honeypot hidden, not tabbable');
    const urlBefore = await v.evaluate(() => location.href);
    await v.fill('#reqName', 'Jamie Fox'); await v.fill('#reqRef', 'Sam Rivera');
    await v.fill('#reqPhone', '12');
    await v.click('#reqSend');
    assert.match(await text(v, '#reqErr'), /10-digit US mobile/);
    await v.fill('#reqPhone', '+1 (404) 555-1234');
    await v.click('#reqSend');
    await waitFor(v, () => !document.getElementById('reqDone').hidden);
    assert.equal(await text(v, '#reqDone'), "You'll get a text soon.");
    assert.equal(await v.evaluate(() => location.href), urlBefore, 'submitting never changes the URL');
    assert.ok(await v.locator('#reqForm').isHidden());
    const reqs = await dbDocs('inviteRequests');
    assert.equal(reqs.length, 1);
    assert.deepEqual({ name: reqs[0].name, phone: reqs[0].phone, referrer: reqs[0].referrer, contacted: reqs[0].contacted }, { name: 'Jamie Fox', phone: '4045551234', referrer: 'Sam Rivera', contacted: false });
    assert.equal((await dbDocs('members')).filter(m => m.id === reqs[0].id).length, 0, 'a request does not grant membership');
    await v.reload(); await waitFor(v, () => document.body.dataset.view === 'landing');
    assert.ok(await v.locator('#reqDone').isVisible(), 'same browser: still the thank-you, not the form');
    const html = await v.content();
    assert.ok(!/4045551234|555-1234|555\D?1234/.test(await v.evaluate(() => document.body.innerText)) && !html.includes('4045551234'), 'no phone in the visitor page');
    assert.ok(!(await v.evaluate(() => location.href)).includes('555'), 'no phone in the URL');
    await v.context().close();

    // a bot filling the honeypot gets the thank-you but nothing is stored
    const bot = await openPage(undefined, { k: null, expect: 'landing' });
    await bot.fill('#reqName', 'Spam Bot'); await bot.fill('#reqRef', 'Nobody'); await bot.fill('#reqPhone', '4045559999');
    await bot.evaluate(() => { document.getElementById('reqWebsite').value = 'http://spam.example'; });
    await bot.click('#reqSend');
    assert.ok(await bot.locator('#reqDone').isVisible());
    await bot.context().close();
    assert.equal((await dbDocs('inviteRequests')).length, 1, 'honeypot submission dropped');
    // a second visitor with the same phone -> x2 badge for the admin
    await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'inviteRequests/dupvisitor'), { name: 'Jamie F', phone: '4045551234', referrer: 'Alex', ts: Timestamp.now(), contacted: false }));

    // members don't see the card
    const m = await openPage(undefined, { expect: 'landing' });
    assert.ok(await m.locator('#requestInvite').isHidden());
    assert.ok(!(await m.evaluate(() => document.body.innerText)).includes('555'), 'no phone shown to members');
    await m.context().close();

    const a = await openPage(undefined, { k: null, expect: null });
    await a.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(a, () => document.getElementById('reqNewCount').textContent === '2');
    await waitFor(a, () => document.getElementById('inviteCode').textContent.length > 3);
    await a.click('#reqBox summary');
    await waitFor(a, () => document.querySelectorAll('#reqTable tbody tr').length === 2);
    const row = a.locator('#reqTable tbody tr', { hasText: 'Jamie Fox' });
    assert.match(await row.textContent(), /\(404\) 555-1234x2.*Sam Rivera/s);
    // Live text: asks for the handle once (prompt), keeps it only in this browser, builds the sms: link at tap time
    const prompts = [];
    a.removeAllListeners('dialog');
    a.on('dialog', d => { if (d.type() === 'prompt') { prompts.push(d.message()); d.accept(prompts.length === 1 ? '@Pig-Ent_Nick' : '@NewHandle'); } else d.accept(); });
    await a.evaluate(() => { window.__smsHrefs = []; window.__cfpSmsSpy = h => window.__smsHrefs.push(h); });
    const liveBtn = () => a.locator('#reqTable tbody tr', { hasText: 'Jamie Fox' }).locator('button[data-live]');
    assert.ok(await liveBtn().isEnabled());
    // (the "Higher bracket limit for specific Venmo handles" box is about players' handles, not the organizer's)
    const adminText = await a.evaluate(() => { const c = document.getElementById('adminContent').cloneNode(true); c.querySelector('#limitsBlock').remove(); return c.textContent; });
    assert.ok(!/Venmo handle/i.test(adminText), 'no Venmo handle field in Admin');
    await liveBtn().click();
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /saved only on this device/);
    let hrefs = await a.evaluate(() => window.__smsHrefs);
    assert.equal(hrefs.length, 1);
    assert.match(hrefs[0], /^sms:\+14045551234\?&body=/);
    const liveBody = decodeURIComponent(hrefs[0].split('?&body=')[1]);
    const link = 'http://localhost:5055/?k=' + INVITE;
    assert.equal(liveBody, 'The field is set, the brackets are live! 🏈 Here\'s your link: ' + link + '\n\n' +
      'How it works: pick the winner of all 11 games in the 12-team playoff, first round through the title game. Scoring is 1 / 2 / 4 / 8 points per correct pick by round. Up to 5 brackets per person.\n\n' +
      'Buy-in is $20 per bracket. Venmo it to @Pig-Ent_Nick with the same handle you enter on your bracket, and I\'ll mark you paid.\n\n' +
      'Picks lock at the first kickoff, ' + await a.evaluate(() => { const d = new Date(Date.parse(document.getElementById('inpDeadline').value)), et = { timeZone: 'America/New_York' }; return d.toLocaleDateString('en-US', { ...et, month: 'short', day: 'numeric' }) + ' at ' + d.toLocaleTimeString('en-US', { ...et, hour: 'numeric', minute: '2-digit' }) + ' ET'; }) +
      '. After that everyone\'s picks are revealed and the leaderboard goes live. Tiebreaker: your guess for total combined points in the title game, closest without going over.\n\nTrash talk is encouraged. Good luck!');
    assert.match(liveBody, /Picks lock at the first kickoff, [A-Z][a-z]{2} \d{1,2} at \d{1,2}:\d{2} [AP]M ET\./);
    // stored only on this device: localStorage yes; Firestore and the page no
    assert.equal(await a.evaluate(() => localStorage.getItem('cfp:adminVenmoHandle')), 'Pig-Ent_Nick');
    assert.deepEqual((await dbDocs('secrets')).map(d => d.id), ['invite'], 'nothing new in secrets');
    for (const c of ['config', 'secrets', 'leaderboard', 'inviteRequests', 'members']) assert.ok(!JSON.stringify(await dbDocs(c)).includes('Pig-Ent_Nick'), 'handle not in ' + c);
    assert.ok(!(await a.content()).includes('Pig-Ent_Nick'), 'handle not in the page');
    // second tap: no prompt, same handle
    await liveBtn().click();
    assert.equal(prompts.length, 1);
    hrefs = await a.evaluate(() => window.__smsHrefs);
    assert.ok(decodeURIComponent(hrefs[1]).includes('Venmo it to @Pig-Ent_Nick '));
    // "change handle" edits it
    await a.locator('#reqTable tbody tr', { hasText: 'Jamie Fox' }).locator('[data-changehandle]').click();
    assert.equal(prompts.length, 2);
    assert.equal(await a.evaluate(() => localStorage.getItem('cfp:adminVenmoHandle')), 'NewHandle');
    await liveBtn().click();
    hrefs = await a.evaluate(() => window.__smsHrefs);
    assert.ok(decodeURIComponent(hrefs[2]).includes('Venmo it to @NewHandle '));
    assert.equal((await dbDocs('inviteRequests')).find(r => r.name === 'Jamie Fox').contacted, false, 'Live text does not mark contacted');
    a.removeAllListeners('dialog'); a.on('dialog', d => d.accept());
    const href = await row.locator('a[data-sms]').getAttribute('href');
    assert.match(href, /^sms:\+14045551234\?&body=/);
    const body = decodeURIComponent(href.split('?&body=')[1]);
    assert.equal(body, 'Hey Jamie, you’re invited to the College Football Playoff Pool 2026, brought to you by Pig Entertainment. Join here: http://localhost:5055/?k=' + INVITE);
    assert.ok(!body.includes('Sam Rivera'), '"Sent by" is not in the text');
    await a.fill('#reqSearch', 'alex');
    assert.equal(await a.locator('#reqTable tbody tr').count(), 1);
    await a.fill('#reqSearch', '');
    await row.locator('input[data-contacted]').check();
    await waitFor(a, () => /Saved/.test(document.querySelector('#reqTable tbody').textContent));
    assert.equal((await dbDocs('inviteRequests')).find(r => r.name === 'Jamie Fox').contacted, true);
    assert.equal(await text(a, '#reqNewCount'), '1');
    await a.click('[data-reqf="new"]');
    assert.equal(await a.locator('#reqTable tbody tr').count(), 1);
    await a.click('[data-reqf="contacted"]');
    assert.equal(await a.locator('#reqTable tbody tr').count(), 1);
    await a.click('[data-reqf="all"]');
    await a.click('#btnReqCopy');
    await waitFor(a, () => /Copied 1 phone number/.test(document.getElementById('reqStatus').textContent));
    assert.equal(await a.evaluate(() => navigator.clipboard.readText()), '(404) 555-1234');
    await a.locator('#reqTable tbody tr', { hasText: 'Jamie Fox' }).locator('button[data-reqdel]').click();
    await waitFor(a, () => document.querySelectorAll('#reqTable tbody tr').length === 1);
    assert.equal((await dbDocs('inviteRequests')).length, 1);
    await a.context().close();
    await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'inviteRequests/dupvisitor')));
  });

  test('Selection Day: paste 12 teams (mixed formats) -> seeds + colors; override one; Save Field opens picks for an open member page, no refresh', async () => {
    await setLaunch(env, -60e3);
    await env.withSecurityRulesDisabled(async ctx => { await deleteDoc(doc(ctx.firestore(), 'config/main')); await deleteDoc(doc(ctx.firestore(), 'official/main')); });
    const member = await openPage(undefined, { expect: 'landing' });
    await waitFor(member, () => !!document.getElementById('announcingMsg'));
    assert.equal(await text(member, '#announcingMsg'), 'The 12 teams are being announced. Check back in a few minutes.');
    await member.evaluate(() => { window.__noReload = 'same page'; });

    const a = await openPage(undefined, { k: null, expect: null });
    await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(a, () => document.getElementById('adminContent').style.display !== 'none' && !!document.querySelector('input[data-seed="1"]'));
    // 11 lines first: warns, fills what it can, saves nothing
    await a.fill('#pasteTeams', 'Ohio State\nOregon');
    await a.click('#btnFillSeeds');
    assert.match(await text(a, '#pasteMsg'), /You pasted 2 lines; expected exactly 12/);
    const pasted = ['1. Ohio State', '2) Oregon (11-1)', '#3 Texas', 'Georgia 11-2', '5 - Penn State', 'Notre Dame (ND)', 'ole miss',
      'Miami (FL)', 'Texas A&M', 'SMU', 'Boise St.', 'Foo Tech'].join('\n');
    await a.fill('#pasteTeams', pasted);
    await a.click('#btnFillSeeds');
    const msg = await text(a, '#pasteMsg');
    assert.match(msg, /Seed 12: "Foo Tech" has no match/);
    assert.doesNotMatch(msg, /expected exactly 12/);
    const seeds = await a.evaluate(() => Array.from({ length: 12 }, (_, i) => [document.querySelector(`input[data-seed="${i + 1}"]`).value, document.querySelector(`input[data-hex="${i + 1}"]`).value]));
    assert.deepEqual(seeds.map(x => x[0]), ['Ohio State', 'Oregon', 'Texas', 'Georgia', 'Penn State', 'Notre Dame', 'Ole Miss', 'Miami (FL)', 'Texas A&M', 'SMU', 'Boise State', 'Foo Tech']);
    assert.deepEqual(seeds.slice(0, 4).map(x => x[1]), ['#BB0000', '#154733', '#BF5700', '#BA0C2F']);
    assert.equal(seeds[10][1], '#0033A0', 'Boise St. -> Boise State color');
    assert.ok(!(await dbDocs('config')).some(d => d.id === 'main'), 'Fill the seeds saves nothing');
    // override seed 4 by hand, and fix seed 12
    await a.fill('input[data-hex="4"]', '#ffffff'); await a.locator('input[data-hex="4"]').dispatchEvent('change');
    assert.equal(await a.inputValue('input[data-color="4"]'), '#ffffff');
    await a.fill('input[data-seed="12"]', 'Arizona State'); await a.locator('input[data-seed="12"]').dispatchEvent('change');
    assert.equal(await a.inputValue('input[data-hex="12"]'), '#8C1D40');
    await a.fill('#inpDeadline', new Date(Date.now() + OPEN).toISOString());   // the default deadline (Dec 18, 2026) has passed
    await a.click('#btnSaveField');
    await waitFor(a, () => /Saved/.test(document.getElementById('fieldMsg').textContent));
    const main = (await dbDocs('config')).find(d => d.id === 'main');
    assert.equal(main.teams[3].color, '#FFFFFF', 'the hand override is saved');
    assert.equal(main.teams[0].color, '#BB0000');

    // the member page (already open) switches to the pick form by itself
    await waitFor(member, () => document.body.dataset.view === 'site' && !!document.getElementById('bracketPick'));
    assert.equal(await member.evaluate(() => window.__noReload), 'same page', 'no refresh');
    assert.match(await text(member, '#statusBanner'), /Entries are open/);
    // white seed badge gets dark text; dark red gets white text
    const badge = await member.evaluate(() => [...document.querySelectorAll('#bracketPick .teambtn .seed')].map(e => [e.textContent, getComputedStyle(e).color, getComputedStyle(e).backgroundColor]));
    const s4 = badge.find(b => b[0] === '4'), s1 = badge.find(b => b[0] === '1');
    assert.equal(s4[2], 'rgb(255, 255, 255)'); assert.equal(s4[1], 'rgb(17, 17, 17)');
    assert.equal(s1[2], 'rgb(187, 0, 0)'); assert.equal(s1[1], 'rgb(255, 255, 255)');
    await Promise.all([member.context().close(), a.context().close()]);
  });

  test('logo: Pig Entertainment logo above the title on the countdown page and on the live site, fixed size, loads', async () => {
    const check = async p => p.evaluate(() => { const i = document.querySelector('header img.logo'), h1 = document.querySelector('header h1');
      return { alt: i.alt, w: i.getAttribute('width'), h: i.getAttribute('height'), loaded: i.complete && i.naturalWidth > 1000,
        above: i.getBoundingClientRect().bottom <= h1.getBoundingClientRect().top + 1, credit: document.querySelector('.presenter').textContent,
        shown: Math.round(i.getBoundingClientRect().width) }; });
    await setConfig(env, OPEN, { launch: 3600e3 });
    const pre = await openPage(undefined, { k: null, expect: 'landing' });
    await waitFor(pre, () => document.querySelector('header img.logo').complete);
    assert.deepEqual(await check(pre), { alt: 'Pig Entertainment logo', w: '140', h: '138', loaded: true, above: true, credit: 'Brought to you by Pig Entertainment', shown: 140 });
    await pre.context().close();
    await setConfig(env, OPEN);
    const live = await openPage({ width: 390, height: 844 });
    await waitFor(live, () => document.querySelector('header img.logo').complete);
    const c = await check(live);
    assert.ok(c.loaded && c.above && c.shown === 120, JSON.stringify(c));
    await live.context().close();
  });

  test('Trash Talk before entries open: members read + post under the countdown; non-members get none; at launch it moves into the live layout with its messages', async () => {
    const t0 = Date.now();
    await setConfig(env, OPEN, { launch: 120e3 });
    await env.withSecurityRulesDisabled(async ctx => { for (const x of (await getDocs(collection(ctx.firestore(), 'chat'))).docs) await deleteDoc(x.ref); });
    // non-member: no chat in the page, no nav link
    const out = await openPage(undefined, { k: null, expect: 'landing' });
    assert.equal(await out.locator('#trashtalk, #chatList, #btnShowChat').count(), 0);
    assert.ok(await out.locator('.topnav a[data-sec="trashtalk"]').isHidden());
    assert.ok(await out.locator('#requestInvite').isVisible());
    await out.context().close();

    // member before launch (fake clock so the launch can arrive without waiting)
    const m = await openPage(undefined, { expect: 'landing', beforeGoto: p => p.clock.install({ time: t0 }) });
    assert.equal(await m.evaluate(() => document.body.dataset.phase), 'prelaunch');
    const order = await m.evaluate(() => [...document.body.querySelectorAll('#landing, #chatLandingSlot, #rules, #invite')].filter(e => !e.hidden).map(e => e.id));
    assert.deepEqual(order, ['landing', 'chatLandingSlot', 'rules', 'invite'], 'chat sits below the countdown');
    assert.ok(await m.locator('.topnav a[data-sec="trashtalk"]').isVisible());
    await m.click('#btnShowChat');
    await m.fill('#chatAuthor', 'Early Bird'); await m.locator('#chatAuthor').dispatchEvent('change');
    await m.fill('#chatText', 'Counting down already');
    await m.click('#chatSend');
    await waitFor(m, () => /Counting down already/.test(document.getElementById('chatList').textContent));
    const msgs = await dbDocs('chat');
    assert.equal(msgs.length, 1); assert.equal(msgs[0].author, 'Early Bird');
    await m.evaluate(() => { document.getElementById('trashtalk').__same = 'same element'; window.__noReload = 'same page'; });

    // launch time arrives: full layout, same chat element (history + listener kept), no reload
    await m.clock.setSystemTime(t0 + 125e3);
    await waitFor(m, () => document.body.dataset.view === 'site' && !!document.querySelector('.toprow #trashtalk'), undefined, { timeout: 10000 });
    const after = await m.evaluate(() => { const el = document.getElementById('trashtalk');
      return { same: el.__same, reload: window.__noReload, inRow: el.parentElement.classList.contains('toprow'), withLb: !!el.parentElement.querySelector('#leaderboard'),
        open: !el.classList.contains('chat-closed'), text: document.getElementById('chatList').textContent, author: document.getElementById('chatAuthor').value, form: !!document.getElementById('bracketPick') }; });
    assert.deepEqual({ ...after, text: /Counting down already/.test(after.text) },
      { same: 'same element', reload: 'same page', inRow: true, withLb: true, open: true, text: true, author: 'Early Bird', form: true });
    assert.equal(await m.locator('#chatLandingSlot #trashtalk').count(), 0);
    await m.context().close();
    await env.withSecurityRulesDisabled(async ctx => { for (const x of (await getDocs(collection(ctx.firestore(), 'chat'))).docs) await deleteDoc(x.ref); });
  });

  test('open entrance: no link, or a used-up one, goes straight to the pool; brackets and chat are untouched', async () => {
    await setConfig(env, LOCKED);
    const seeded = { name: 'Old Timer', bracketName: 'Keep Me', slot: 1, picks: { r89: 8 }, tiebreak: 50, ts: Timestamp.now() };
    const id = expectedId('old-timer', 1);
    await env.withSecurityRulesDisabled(async ctx => {
      await setDoc(doc(ctx.firestore(), 'brackets/' + id), seeded);
      await setDoc(doc(ctx.firestore(), 'chat/keepme'), { text: 'still here', author: 'Old Timer', ts: Timestamp.now() });
    });
    const snap = async () => JSON.stringify([await dbDocs('brackets'), await dbDocs('chat'), await dbDocs('payments')]);
    const before = await snap();
    for (const q of ['', '&k=USEDCODE1234&by=someone', '&k=' + INVITE]) {
      const c = await browser.newContext(); const page = await c.newPage();
      page.on('pageerror', e => pageErrors.push(String(e)));
      await page.addInitScript(() => {   // records every view shown while loading
        window.__views = [];
        new MutationObserver(() => { const v = document.body && document.body.dataset.view; if (v && window.__views.at(-1) !== v) window.__views.push(v); })
          .observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-view'] });
      });
      await page.goto(URL + '&open=' + INVITE + q, { waitUntil: 'domcontentloaded' });
      await waitFor(page, () => document.body.dataset.view === 'site' && document.body.dataset.member === 'member');
      assert.ok(!(await page.evaluate(() => window.__views)).includes('landing'), 'the invite page never flashes: ' + q);
      assert.ok(!(await page.locator('#requestInvite').isVisible()), 'no sign-up card');
      await page.click('#btnShowChat');
      await waitFor(page, () => /still here/.test(document.getElementById('chatList').textContent));
      await page.fill('#inpVenmo', '@Old-Timer'); await page.click('#btnLoad');
      await waitFor(page, () => /Keep Me/.test(document.getElementById('myList').textContent));
      await page.reload();
      await waitFor(page, () => document.body.dataset.view === 'site');
      await c.close();
    }
    assert.equal(await snap(), before, 'brackets, chat and payments unchanged');
    // the admin doesn't see the "Want in?" card either
    const ac = await browser.newContext(); const a = await ac.newPage();
    await a.goto(URL + '&open=' + INVITE, { waitUntil: 'domcontentloaded' });
    await waitFor(a, () => document.body.dataset.member === 'member');
    await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(a, () => document.getElementById('adminContent').style.display !== 'none');
    assert.ok(!(await a.locator('#requestInvite').isVisible()), 'no sign-up card for the admin');
    await ac.close();
    // a rotated-out open code falls back to the invite page instead of looping
    const c = await browser.newContext(); const page = await c.newPage();
    await page.goto(URL + '&open=STALECODE99', { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => document.body.dataset.view === 'landing' && document.body.dataset.member === 'bad');
    await c.close();
    await env.withSecurityRulesDisabled(async ctx => { await deleteDoc(doc(ctx.firestore(), 'brackets/' + id)); await deleteDoc(doc(ctx.firestore(), 'chat/keepme')); });
  });

  test('no code = landing only (even after launch); a wrong code is refused and not remembered', async () => {
    await setConfig(env, OPEN);
    const before = (await dbDocs('members')).length;
    const page = await openPage(undefined, { k: null, expect: 'landing' });
    assert.match(await text(page, '#landNote'), /This pool is invite-only\. Use the link you were texted\./);
    assert.equal(await page.locator('#bracketPick, #chatList, #lbTable').count(), 0);
    await page.context().close();

    const bad = await openPage(undefined, { k: 'WRONGCODE9', expect: 'landing' });
    await waitFor(bad, () => /invite-only/.test((document.getElementById('landNote') || {}).textContent || ''));
    assert.equal(await bad.evaluate(() => localStorage.getItem('cfp:invite')), null);
    assert.equal(await bad.locator('#bracketPick, #chatList, #lbTable').count(), 0);
    assert.equal((await dbDocs('members')).length, before, 'no member doc for a wrong code');
    await bad.context().close();
  });

  test('admin sees the full site with an "Admin preview" label before launch', async () => {
    await setConfig(env, OPEN, { launch: 3600e3 });
    const page = await openPage(undefined, { k: null, expect: 'landing' });
    await page.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(page, () => document.body.dataset.view === 'site');
    assert.ok(await page.locator('#adminPreview').isVisible());
    assert.match(await text(page, '#adminPreview'), /Admin preview.*countdown/);
    assert.ok(await page.locator('#bracketPick').isVisible());
    await page.context().close();
  });

  test('admin Pool settings: invite code, launch time, house rules, member count, reset field', async () => {
    await setConfig(env, OPEN);
    await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'official/main'), { picks: { r89: 8 }, finalTotal: null, updatedAt: Timestamp.now() }));
    const page = await openPage(undefined, { k: null, expect: 'landing' });
    await page.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(page, () => document.getElementById('inviteCode').textContent === 'TESTK2345M');
    await waitFor(page, () => /^\d+$/.test(document.getElementById('memberCount').textContent));
    assert.ok(Number(await text(page, '#memberCount')) >= 1);

    await page.click('#btnNewCode');
    await waitFor(page, () => /New code saved/.test(document.getElementById('inviteMsg').textContent));
    const code = (await dbDocs('secrets')).find(d => d.id === 'invite').code;
    assert.match(code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{10}$/);
    assert.notEqual(code, INVITE);
    assert.equal(await text(page, '#inviteCode'), code);
    assert.ok((await page.inputValue('#inviteLink')).endsWith('/?k=' + code));

    await page.fill('#inpOpensAt', '2026-12-06T12:00:00-05:00');
    await page.click('#btnSaveLaunch');
    await waitFor(page, () => /Saved/.test(document.getElementById('launchMsg').textContent));
    assert.equal((await dbDocs('config')).find(d => d.id === 'launch').opensAt.toMillis(), Date.parse('2026-12-06T12:00:00-05:00'));
    await setLaunch(env, -3600e3);   // put it back in the past for the next checks

    const house = 'Payout notes go here\n<b>not bold</b> https://example.com';
    await page.fill('#inpHouseRules', house);
    await page.click('#btnSaveHouse');
    await waitFor(page, () => /Saved/.test(document.getElementById('houseMsg').textContent));
    const member = await openPage(undefined, { k: code });   // the new link works
    await waitFor(member, () => !document.getElementById('houseRules').hidden);
    assert.equal(await text(member, '#houseRulesText'), house);
    assert.equal(await member.locator('#houseRulesText b, #houseRulesText a').count(), 0, 'plain text only');
    await member.context().close();
    const oldLink = await openPage(undefined, { k: INVITE, expect: 'landing' });   // the rotated-out code no longer joins
    await oldLink.context().close();
    await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'secrets/invite'), { code: INVITE }));

    await page.click('#btnResetField');
    await waitFor(page, () => /Field reset/.test(document.getElementById('fieldMsg').textContent));
    const cfgIds = (await dbDocs('config')).map(d => d.id).filter(id => id !== 'settings').sort();   // settings: written by the bracket-limit seed
    assert.deepEqual(cfgIds, ['launch', 'rules'], 'config/main deleted, launch + rules kept');
    assert.equal((await dbDocs('official')).length, 0);
    await page.context().close();
  });

  test('tiebreaker: closest WITHOUT going over wins; exact ties share the place (T2); all-over falls back to closest', async () => {
    let saved;   // park the other tests' brackets, run on a clean set, then put them back
    await env.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      saved = (await getDocs(collection(d, 'brackets'))).docs.map(x => ({ id: x.id, data: x.data() }));
      for (const b of saved) await deleteDoc(doc(d, 'brackets', b.id));
    });
    const p = { r89: 8, r710: 7, r611: 6, r512: 5, q1: 1, q2: 2, q3: 3, q4: 4, s1: 1, s2: 2, final: 1 };
    const seedTb = async list => env.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      for (const b of (await getDocs(collection(d, 'brackets'))).docs) await deleteDoc(b.ref);
      for (const [name, tb] of list) await setDoc(doc(d, 'brackets', 'tb' + name), { name, slot: 1, picks: p, tiebreak: tb, ts: Timestamp.now() });
    });
    await setConfig(env, LOCKED);
    await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'official/main'), { picks: { r89: 8 }, finalTotal: 52, updatedAt: Timestamp.now() }));
    // Final total 52. Everyone has the same points.
    await seedTb([['Over1', 53], ['Under2', 50], ['UnderA', 48], ['UnderB', 48], ['Over8', 60], ['Exact', 52]]);
    await rebuildAsAdmin();
    const rows = (await dbDocs('leaderboard')).find(d => d.id === 'main').rows.map(r => [r.name, r.rank, r.tied]);
    assert.deepEqual(rows, [['Exact', 1, false], ['Under2', 2, false], ['UnderA', 3, true], ['UnderB', 3, true], ['Over1', 5, false], ['Over8', 6, false]],
      'at/under beats over (53 is 1 away but over, so it loses to 48); 48 and 48 share 3rd');
    const m = await openPage();
    await waitFor(m, () => document.querySelectorAll('#lbTable tbody tr').length === 6);
    const shown = await m.evaluate(() => [...document.querySelectorAll('#lbTable tbody tr')].map(tr => tr.cells[0].textContent + ' ' + tr.querySelector('.lb-name').textContent));
    assert.deepEqual(shown, ['1 Exact', '2 Under2', 'T3 UnderA', 'T3 UnderB', '5 Over1', '6 Over8']);
    await m.context().close();

    // Everyone tied went over: the closest over still wins; identical guesses share.
    await seedTb([['OverFar', 70], ['OverNear', 55], ['OverNear2', 55]]);
    await rebuildAsAdmin();
    assert.deepEqual((await dbDocs('leaderboard')).find(d => d.id === 'main').rows.map(r => [r.name, r.rank]), [['OverNear', 1], ['OverNear2', 1], ['OverFar', 3]]);

    await env.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      for (const b of (await getDocs(collection(d, 'brackets'))).docs) await deleteDoc(b.ref);
      for (const b of saved) await setDoc(doc(d, 'brackets', b.id), b.data);
      await setDoc(doc(d, 'official/main'), { picks: {}, finalTotal: null, updatedAt: Timestamp.now() });
    });
  });

  test('Rules & Scoring starts closed on phones and open on desktop', async () => {
    await setConfig(env, OPEN, { launch: 3600e3 });
    const m = await openPage({ width: 390, height: 844 }, { expect: 'landing' });
    assert.equal(await m.evaluate(() => document.getElementById('rulesBox').open), false);
    await m.click('#rulesBox summary');
    assert.equal(await m.evaluate(() => document.getElementById('rulesBox').open), true);
    assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= 390));
    await m.context().close();
    const d = await openPage(undefined, { expect: 'landing' });
    assert.equal(await d.evaluate(() => document.getElementById('rulesBox').open), true);
    await d.context().close();
  });

  test('member invite: make a code, a friend redeems it in another browser, a second redeem is refused', async () => {
    await setConfig(env, OPEN);
    const owner = await openPage();
    await owner.click('#inviteBox summary');
    await waitFor(owner, () => /left\./.test(document.getElementById('invMsg').textContent));
    assert.equal(await text(owner, '#invCap'), '10');
    await owner.click('#btnMakeCode');
    await waitFor(owner, () => !!document.getElementById('invNewLink').value);
    const link = await owner.inputValue('#invNewLink');
    const code = new globalThis.URL(link).searchParams.get('k');   // the code is only in the link now
    assert.equal(await owner.locator('#invNewCode, #invNew code, #invList code').count(), 0, 'no raw code shown');
    assert.match(code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{12}$/);
    assert.match(link, /\/\?k=[A-Z0-9]{12}&by=.+$/);
    const toLocal = l => l + '&emulator';

    const friend = await (await browser.newContext()).newPage();
    friend.on('pageerror', e => pageErrors.push(String(e)));
    await friend.goto(toLocal(link));
    await waitFor(friend, () => document.body.dataset.view === 'site');
    assert.ok(await friend.locator('#bracketPick').isVisible(), 'the friend sees the live site');
    assert.equal(await friend.evaluate(() => location.search), '?emulator');
    const c = (await dbDocs('codes')).find(d => d.id === code);
    assert.ok(c.usedBy);
    assert.equal((await dbDocs('members')).find(m => m.id === c.usedBy).invitedBy, c.owner);

    const third = await (await browser.newContext()).newPage();
    await third.goto(toLocal(link));
    await waitFor(third, () => document.body.dataset.view === 'landing' && /already used/.test((document.getElementById('landNote') || {}).textContent || ''));
    assert.match(await text(third, '#landNote'), /invite-only/);
    assert.equal(await third.locator('#bracketPick').count(), 0);

    await owner.click('#inviteBox summary'); await owner.click('#inviteBox summary');   // close + reopen reloads the list
    await waitFor(owner, () => /Joined/.test(document.getElementById('invList').textContent));
    assert.deepEqual(await owner.locator('#invList li').allTextContents(), ['Friend 1Joined'], 'labelled Friend N, no raw code');
    assert.match(await text(owner, '#invIntro'), /^Each link works for one friend\. You can make up to 10\.$/);
    assert.equal(await text(owner, '#invNew .small'), 'Send this link to one friend:');
    await Promise.all([owner.context().close(), friend.context().close(), third.context().close()]);
  });

  test('admin Members section: invitedBy shown, pause disables member codes, "Remove + invited" removes both', async () => {
    await setConfig(env, OPEN);
    const admin = await openPage(undefined, { k: null, expect: null });
    await admin.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(admin, () => document.querySelectorAll('#membersTable tbody tr').length > 0);
    const rows = await admin.locator('#membersTable tbody tr').allTextContents();
    assert.ok(rows.some(r => /admin link/.test(r)) && rows.some(r => /#\w{6}/.test(r)));
    const withInvitee = admin.locator('#membersTable button[data-rmall]').first();
    assert.ok(await withInvitee.count() > 0, 'the inviter from the previous test has an invitee');
    const before = (await dbDocs('members')).length;
    await withInvitee.click();
    await waitFor(admin, n => document.querySelectorAll('#membersTable tbody tr').length === n, before - 2);
    assert.equal((await dbDocs('members')).length, before - 2);

    await admin.check('#chkInvitesPaused'); await admin.click('#btnSaveSettings');
    await waitFor(admin, () => /Saved/.test(document.getElementById('settingsMsg').textContent));
    assert.equal((await dbDocs('config')).find(d => d.id === 'settings').memberInvitesPaused, true);
    const m = await openPage();
    await m.click('#inviteBox summary');
    await waitFor(m, () => /paused/.test(document.getElementById('invMsg').textContent));
    assert.ok(await m.locator('#btnMakeCode').isDisabled());
    await admin.uncheck('#chkInvitesPaused'); await admin.click('#btnSaveSettings');
    await Promise.all([m.context().close(), admin.context().close()]);
  });

  test('Trash Talk: members get the newest 10 after tapping; Hide detaches; the admin sees up to 50 without tapping', async () => {
    await setConfig(env, OPEN);
    await env.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      for (let i = 0; i < 30; i++) await setDoc(doc(d, 'chat', 'bulk' + String(i).padStart(2, '0')), { author: 'Bot', text: 'message ' + i, ts: Timestamp.fromMillis(Date.now() - (30 - i) * 1000) });
    });
    const m = await openPage();
    assert.equal(await m.locator('#chatList .cm').count(), 0);
    await m.click('#btnShowChat');
    await waitFor(m, () => document.querySelectorAll('#chatList .cm').length === 10);
    const texts = await m.locator('#chatList .cm-x').allTextContents();
    assert.equal(texts[texts.length - 1], 'message 29', 'newest at the bottom');
    assert.equal(texts[0], 'message 20');
    await m.click('#btnHideChat');
    assert.ok(await m.locator('#btnShowChat').isVisible());
    assert.equal(await m.locator('#chatList .cm').count(), 0);
    await m.context().close();

    const a = await openPage(undefined, { k: null, expect: null });
    await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(a, () => document.querySelectorAll('#chatList .cm').length >= 30);
    assert.ok(!(await a.locator('#btnHideChat').isVisible()), 'the admin chat stays open');
    await a.context().close();
  });

  test('Payments: Paid checkbox saves at once, filters + search, pot totals, works without a payment doc', async () => {
    await setConfig(env, OPEN);
    await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'brackets', 'nopaymentdoc0001'),
      { name: 'Walk In', bracketName: 'Cash Bracket', slot: 1, picks: {}, tiebreak: 40, ts: Timestamp.now() }));
    const a = await openPage(undefined, { k: null, expect: null });
    await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(a, () => document.querySelectorAll('#payTable tbody tr[data-id]').length >= 3);
    const total = Number(await text(a, '#psEntered'));
    assert.equal(await text(a, '#psPaid'), '0');
    assert.equal(await text(a, '#psOwed'), '$' + total * 20);
    assert.equal(await a.locator('#payTable tr.unpaid').count(), total, 'unpaid rows are marked');

    await a.check('#payTable input[data-pay="nopaymentdoc0001"]');
    await waitFor(a, () => /Saved/.test(document.querySelector('#payTable tr[data-id="nopaymentdoc0001"]').textContent));
    const pay = (await dbDocs('payments')).find(d => d.id === 'nopaymentdoc0001');
    assert.equal(pay.paid, true); assert.ok(pay.paidAt instanceof Timestamp, 'paidAt is a server timestamp');
    assert.equal(await text(a, '#psPaid'), '1');
    assert.equal(await text(a, '#psPot'), '$20');
    assert.equal(await text(a, '#psOwed'), '$' + (total - 1) * 20);
    await waitFor(a, () => true);
    let lb; for (let t = 0; t < 50 && !(lb && lb.potPaid === 20); t++) { lb = (await dbDocs('leaderboard')).find(d => d.id === 'main'); await new Promise(r => setTimeout(r, 100)); }
    assert.equal(lb.potPaid, 20); assert.equal(lb.paidCount, 1);
    assert.ok(!('rows' in lb) || lb.rows.every(r => !('paid' in r) && !('venmo' in r)), 'no per-person paid status in the public summary');

    await a.click('[data-payf="paid"]');
    assert.equal(await a.locator('#payTable tbody tr[data-id]').count(), 1);
    await a.click('[data-payf="unpaid"]');
    assert.equal(await a.locator('#payTable tbody tr[data-id]').count(), total - 1);
    await a.click('[data-payf="all"]');
    await a.fill('#paySearch', 'cash brack');
    assert.equal(await a.locator('#payTable tbody tr[data-id]').count(), 1);
    await a.fill('#paySearch', 'walk');
    assert.equal(await a.locator('#payTable tbody tr[data-id]').count(), 1);
    await a.fill('#paySearch', '');

    await a.uncheck('#payTable input[data-pay="nopaymentdoc0001"]');
    await waitFor(a, () => document.getElementById('psPaid').textContent === '0');
    assert.equal((await dbDocs('payments')).find(d => d.id === 'nopaymentdoc0001').paid, false);
    await a.check('#payTable input[data-pay="nopaymentdoc0001"]');   // leave it paid for the pot test
    await waitFor(a, () => document.getElementById('psPaid').textContent === '1');
    await a.context().close();
  });

  test('jackpot above the countdown: public, live, follows Paid and the hide setting, never touches brackets', async () => {
    await setConfig(env, OPEN);
    const before = JSON.stringify(await dbDocs('brackets'));
    const a = await openPage(undefined, { k: null, expect: null });
    await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(a, () => document.querySelectorAll('#payTable tbody tr[data-id]').length >= 3);
    const m = await openPage();
    const v = await openPage(undefined, { k: null, expect: 'landing' });   // a visitor with no invite
    for (const [p, sel] of [[m, '#lbJackpot'], [v, '#landing']]) {
      await waitFor(p, s => document.querySelector(s + ' .jp-amt')?.textContent === '$20', sel);
      assert.equal(await text(p, sel + ' .jp-count'), '1 paid bracket');
    }
    assert.ok(await m.evaluate(() => document.querySelector('.jp-amt').getBoundingClientRect().bottom <= document.getElementById('lbCountdown').getBoundingClientRect().top), 'above the countdown');
    const other = await a.evaluate(() => document.querySelector('#payTable input[data-pay]:not(:checked)').dataset.pay);
    await a.check(`#payTable input[data-pay="${other}"]`);
    for (const p of [m, v]) await waitFor(p, () => document.querySelector('.jp-amt')?.textContent === '$40' && document.querySelector('.jp-count').textContent === '2 paid brackets');
    await waitFor(a, () => document.getElementById('psPaid').textContent === '2');
    await a.uncheck('#chkShowPot');
    for (const p of [m, v]) await waitFor(p, () => !document.querySelector('.jackpot'));
    const hidden = (await dbDocs('config')).find(d => d.id === 'jackpot');
    assert.equal(hidden.total, 0); assert.equal(hidden.paidCount, 0);
    await a.check('#chkShowPot');
    await waitFor(v, () => document.querySelector('.jp-amt')?.textContent === '$40');
    await a.uncheck(`#payTable input[data-pay="${other}"]`);
    await waitFor(v, () => document.querySelector('.jp-amt')?.textContent === '$20');
    assert.equal(JSON.stringify(await dbDocs('brackets')), before, 'brackets and their timestamps are unchanged');
    for (const p of [a, m, v]) await p.context().close();
  });

  test('pot on the leaderboard: one number for members after lock; hidden when showPotPublicly is off', async () => {
    await setConfig(env, LOCKED);
    await rebuildAsAdmin();
    const m = await openPage();
    await waitFor(m, () => !document.getElementById('potLine').hidden);
    assert.equal(await text(m, '#potLine'), 'Jackpot: $20');
    await m.context().close();
    const a = await openPage(undefined, { k: null, expect: null });
    await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(a, () => document.getElementById('adminContent').style.display !== 'none');
    await waitFor(a, () => document.querySelectorAll('#payTable tbody tr[data-id]').length > 0);
    await a.uncheck('#chkShowPot');
    await waitFor(a, () => /hidden/.test(document.getElementById('payStatus').textContent));
    assert.equal((await dbDocs('config')).find(d => d.id === 'settings').showPotPublicly, false);
    await a.context().close();
    const m2 = await openPage();
    await waitFor(m2, () => document.querySelectorAll('#lbTable tbody tr').length > 0);
    assert.ok(await m2.locator('#potLine').isHidden());
    await m2.context().close();
    await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'config/settings'), { showPotPublicly: true }, { merge: true }));
  });

  test('Download / Print PDF: own bracket, all my brackets (one per page), leaderboard bracket with ✓/✗', async () => {
    const stubPrint = p => p.evaluate(() => { window.__prints = []; window.print = () => { window.__prints.push({ title: document.title, pages: document.querySelectorAll('#printArea .print-page').length }); window.dispatchEvent(new Event('afterprint')); }; });   // real browsers fire afterprint when the dialog closes
    const pdfPages = async p => { const buf = await p.pdf({ format: 'Letter', landscape: true, preferCSSPageSize: true, printBackground: true }); return (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length; };

    await setConfig(env, OPEN);
    const page = await openPage();
    await stubPrint(page);
    await page.fill('#inpVenmo', 'tester');
    await page.click('#btnLoad');
    await waitFor(page, () => document.querySelectorAll('#myList .chip').length === 2);
    assert.ok(await page.locator('#btnPrintAll').isVisible(), '"Print all my brackets" appears with more than one');
    await page.locator('#myList .chip', { hasText: '#2' }).click();
    await page.click('#btnPrint');
    let pr = await page.evaluate(() => window.__prints);
    assert.equal(pr.length, 1);
    assert.equal(pr[0].title, 'CFP Pool 2026 - Pat Doe - Upset Special');
    assert.equal(pr[0].pages, 1);
    assert.equal(await page.title(), 'College Football Playoff Pool 2026', 'title restored after printing (afterprint/timeout)');
    const head = await page.evaluate(() => document.querySelector('#printArea .print-page').innerText);
    for (const s of ['College Football Playoff Pool 2026', 'Pat Doe', 'Upset Special', 'Champion pick:', 'Tiebreaker', 'Entered:', 'First Round 1', 'Quarterfinals 2', 'Semifinals 4', 'National Championship 8', 'BYE'])
      assert.ok(head.includes(s), 'print page shows ' + s);
    await page.emulateMedia({ media: 'print' });
    for (const sel of ['.topnav', '#leaderboard', '#trashtalk', '#mybracket', '#admin', '#rules', '#statusBanner'])
      assert.ok(await page.locator(sel).first().isHidden(), sel + ' hidden in print');
    assert.ok(await page.locator('#printArea').isVisible());
    assert.equal(await pdfPages(page), 1, 'one bracket = one landscape page');
    await page.emulateMedia({ media: 'screen' });
    await page.click('#btnPrintAll');
    pr = await page.evaluate(() => window.__prints);
    assert.equal(pr[1].pages, 2);
    assert.equal(pr[1].title, 'CFP Pool 2026 - Pat Doe - All brackets');
    await page.emulateMedia({ media: 'print' });   // page.pdf() follows the emulated media; real printing always uses print
    assert.equal(await pdfPages(page), 2, 'print all = one page per bracket');
    await page.context().close();

    await setConfig(env, LOCKED);
    await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'official/main'),
      { picks: { r89: 8, r710: 7, r611: 11, r512: 12 }, finalTotal: null, updatedAt: Timestamp.now() }));
    await rebuildAsAdmin();
    const m = await openPage();
    await stubPrint(m);
    await waitFor(m, () => document.querySelectorAll('#lbTable tbody tr').length > 0);
    await m.locator('#lbTable tbody tr', { hasText: 'Pat Doe' }).first().click();
    await waitFor(m, () => document.querySelectorAll('#bracketLbDetail .match').length > 0);
    await m.click('#btnPrintLb');
    const marks = await m.evaluate(() => ({ ok: document.querySelectorAll('#printArea .teambtn.correct.picked').length, bad: document.querySelectorAll('#printArea .teambtn.wrong.picked').length, key: document.querySelector('#printArea .pp-key').innerText }));
    assert.ok(marks.ok + marks.bad > 0, 'graded picks are marked');
    assert.match(marks.key, /✓ correct · ✗ wrong/);
    await m.context().close();
  });

  test('early join: master link before opensAt shows "You\'re in!", a personal link brings a friend in, neither can save a bracket', async () => {
    await setConfig(env, OPEN, { launch: 3 * 86400e3 });
    const tryWrite = p => p.evaluate(async () => {   // a direct write, bypassing the (hidden) form
      const { getApp } = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js');
      const { getFirestore, doc, setDoc, serverTimestamp } = await import('https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js');
      try { await setDoc(doc(getFirestore(getApp()), 'brackets', 'earlywrite0001'), { name: 'Early', slot: 1, picks: {}, tiebreak: 40, ts: serverTimestamp() }); return 'saved'; }
      catch (e) { return e.code; }
    });
    const a = await openPage(undefined, { expect: 'landing' });   // fresh profile, ?k=MASTER
    await waitFor(a, () => !!document.getElementById('youreIn'));
    assert.equal(await text(a, '#youreIn'), 'You’re in!');
    assert.match(await text(a, '#landNote'), /^You’re in\. The bracket opens \w+day, \w{3} \d{1,2} at \d{1,2}:\d{2} [AP]M ET\. Invite friends below\.$/);
    assert.ok(await a.locator('#cdBoxes').isVisible(), 'countdown still shown');
    assert.ok(await a.locator('#rulesBox').count() === 1 && await a.locator('#invite').isVisible(), 'rules + invite box');
    assert.equal(await a.locator('#bracketPick, #mybracket, #btnSave').count(), 0, 'no bracket form before opensAt');
    await a.click('#inviteBox summary');
    await waitFor(a, () => /left\./.test(document.getElementById('invMsg').textContent));
    await a.click('#btnMakeCode');
    await waitFor(a, () => !!document.getElementById('invNewLink').value);
    const link = await a.inputValue('#invNewLink');

    const f = await (await browser.newContext()).newPage();   // second fresh profile
    f.on('pageerror', e => pageErrors.push(String(e)));
    await f.goto(link + '&emulator');
    await waitFor(f, () => !!document.getElementById('youreIn'));
    assert.ok(await f.locator('#invite').isVisible(), 'the friend can invite too');
    const code = new globalThis.URL(link).searchParams.get('k');
    const joined = (await dbDocs('codes')).find(d => d.id === code);
    assert.ok(joined.usedBy);
    assert.equal((await dbDocs('members')).find(m => m.id === joined.usedBy).invitedBy, joined.owner);

    assert.equal(await tryWrite(a), 'permission-denied', 'the rules refuse a bracket before opensAt (master joiner)');
    assert.equal(await tryWrite(f), 'permission-denied', 'the rules refuse a bracket before opensAt (friend)');

    const outsider = await openPage(undefined, { k: null, expect: 'landing' });
    assert.equal(await outsider.locator('#youreIn').count(), 0);
    assert.ok(await outsider.locator('#invite').isHidden(), 'no invite box without an invite');
    assert.match(await text(outsider, '#landNote'), /Invite-only/);
    await Promise.all([a.context().close(), f.context().close(), outsider.context().close()]);
  });

  test('bracket limit per Venmo: admin override box; a normal handle is refused a 6th; @john-wilson-95 saves 6 and 7, Find lists all, Print all = one page each', async () => {
    const JW = 'john-wilson-95';
    const full = { r89: 8, r710: 7, r611: 6, r512: 5, q1: 1, q2: 2, q3: 3, q4: 4, s1: 1, s2: 2, final: 1 };
    await setConfig(env, OPEN);

    // Admin: the one-time seed shows john-wilson-95 at 30; add, edit and remove another handle; bad limits are refused.
    const a = await openPage(undefined, { k: null, expect: 'landing' });
    await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(a, () => /@john-wilson-95\s*up to 30 brackets/.test(document.getElementById('limitsList').textContent));
    await a.fill('#inpLimitHandle', '  @Other_Person ');
    await a.fill('#inpLimitN', '7');
    await a.click('#btnSaveLimit');
    await waitFor(a, () => /Saved: @other-person can enter up to 7/.test(document.getElementById('limitsMsg').textContent));
    assert.ok((await dbDocs('bracketLimits')).some(d => d.handle === 'other-person' && d.limit === 7), 'stored normalized');
    await a.locator('#limitsList li', { hasText: '@other-person' }).locator('[data-limedit]').click();
    assert.equal(await a.inputValue('#inpLimitHandle'), '@other-person');
    await a.fill('#inpLimitN', '51');
    await a.click('#btnSaveLimit');
    await waitFor(a, () => /from 1 to 50/.test(document.getElementById('limitsMsg').textContent));
    await a.locator('#limitsList li', { hasText: '@other-person' }).locator('[data-limdel]').click();   // confirm() auto-accepted
    await waitFor(a, () => /Removed @other-person/.test(document.getElementById('limitsMsg').textContent));
    assert.deepEqual((await dbDocs('bracketLimits')).map(d => [d.handle, d.limit]), [[JW, 30]]);
    await a.context().close();

    // Both handles already have 5 brackets.
    await env.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      for (const [h, nm] of [['capped', 'Cap Person'], [JW, 'John Wilson']]) for (let s = 1; s <= 5; s++) {
        const id = expectedId(h, s);
        await setDoc(doc(d, 'brackets', id), { name: nm, slot: s, picks: full, tiebreak: 40 + s, ts: Timestamp.now() });
        await setDoc(doc(d, 'payments', id), { venmo: '@' + h, name: nm, slot: s, bracketId: id, ts: Timestamp.now() });
      }
    });

    const page = await openPage();
    await page.fill('#inpName', 'Cap Person');
    await page.fill('#inpVenmo', '@Capped');
    await page.fill('#inpTb', '50');
    await pickAll(page, 0);
    await page.click('#btnSave');
    await waitMsg(page, /That Venmo already has 5 brackets — the maximum/);
    assert.equal((await dbDocs('brackets')).filter(b => b.name === 'Cap Person').length, 5, 'no 6th for a normal handle');

    await page.click('#btnNew');
    await page.fill('#inpName', 'John Wilson');
    await page.fill('#inpVenmo', '@John-Wilson-95');
    await page.fill('#inpBn', 'Grandma');
    await page.fill('#inpTb', '51');
    await pickAll(page, 0);
    await page.click('#btnSave');
    await waitMsg(page, /Saved bracket #6 "Grandma"/);
    await page.click('#btnNew');
    await page.fill('#inpBn', 'Cousin Al');
    await page.fill('#inpTb', '52');
    await pickAll(page, 1);
    await page.click('#btnSave');
    await waitMsg(page, /Saved bracket #7 "Cousin Al"/);
    const ids = (await dbDocs('brackets')).filter(b => b.name === 'John Wilson').map(b => b.id).sort();
    assert.deepEqual(ids, [1, 2, 3, 4, 5, 6, 7].map(s => expectedId(JW, s)).sort());

    await page.fill('#inpVenmo', 'JOHN-WILSON-95');   // any spelling finds the same brackets
    await page.click('#btnLoad');
    await waitMsg(page, /Found 7 brackets/);
    assert.equal(await page.locator('#myList .chip').count(), 7);
    const chips = await page.locator('#myList .chip').allTextContents();
    assert.deepEqual(chips.map(c => c.split(' ')[0]), ['#1', '#2', '#3', '#4', '#5', '#6', '#7']);

    await page.evaluate(() => { window.__prints = []; window.print = () => { window.__prints.push(document.querySelectorAll('#printArea .print-page').length); window.dispatchEvent(new Event('afterprint')); }; });
    await page.click('#btnPrintAll');
    assert.deepEqual(await page.evaluate(() => window.__prints), [7]);
    await page.emulateMedia({ media: 'print' });
    const buf = await page.pdf({ format: 'Letter', landscape: true, preferCSSPageSize: true, printBackground: true });
    assert.equal((buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length, 7, 'one PDF page per bracket');
    await page.emulateMedia({ media: 'screen' });

    // Phone width: the 7 chips wrap inside the screen, no sideways scrolling.
    await page.setViewportSize({ width: 375, height: 800 });
    const wrap = await page.evaluate(() => {
      const chips = [...document.querySelectorAll('#myList .chip')];
      return { rows: new Set(chips.map(c => Math.round(c.getBoundingClientRect().top))).size,
        overflow: chips.some(c => c.getBoundingClientRect().right > window.innerWidth + 1) || document.documentElement.scrollWidth > window.innerWidth + 1 };
    });
    assert.ok(wrap.rows > 1 && !wrap.overflow, 'chips wrap onto several rows without overflowing: ' + JSON.stringify(wrap));
    await page.context().close();
  });

  test('Payments: one reminder per Venmo handle (unpaid count, $ total, wording), Copy + Text it (sms, no number), Copy all, filters/search, no extra reads', async () => {
    await setConfig(env, OPEN);
    const full = { r89: 8, r710: 7, r611: 6, r512: 5, q1: 1, q2: 2, q3: 3, q4: 4, s1: 1, s2: 2, final: 1 };
    await env.withSecurityRulesDisabled(async ctx => {   // emulator only: start this test from a clean payments table
      const d = ctx.firestore();
      for (const c of ['brackets', 'payments', 'inviteRequests']) for (const x of (await getDocs(collection(d, c))).docs) await deleteDoc(x.ref);
      await setDoc(doc(d, 'inviteRequests', 'uid-pat'), { name: 'Patricia Doe', phone: '4045550123', referrer: 'Sam', ts: Timestamp.now(), contacted: true });
      const put = async (handle, slot, name, paid, minutesAgo) => {
        const id = expectedId(handle.replace(/[^a-z0-9]+/g, '-'), slot), ts = Timestamp.fromMillis(Date.now() - minutesAgo * 60e3);
        await setDoc(doc(d, 'brackets', id), { name, slot, picks: full, tiebreak: 40, ts });
        await setDoc(doc(d, 'payments', id), { venmo: '@' + handle, name, slot, bracketId: id, ts, ...(paid ? { paid: true, paidAt: ts } : {}), ...(handle === 'pat-three' ? { uid: 'uid-pat' } : {}) });
        return id;
      };
      await put('pat-three', 1, 'Pat Doe', true, 50);    // 3 brackets, one already paid
      await put('solo_one', 1, '', false, 40);           // 1 bracket, no name -> "Hey!"
      await put('pat-three', 2, 'Pat Doe', false, 30);
      await put('pat-three', 3, 'Pat Doe', false, 20);
    });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `http://localhost:${PORT}` });
    const a = await openPage(undefined, { k: null, expect: null, ctx });
    await a.evaluate(() => { window.__smsHrefs = []; window.__cfpSmsSpy = h => window.__smsHrefs.push(h); });
    await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(a, () => document.querySelectorAll('#payTable tbody tr[data-id]').length === 4);

    const SITE = `http://localhost:${PORT}`;
    const msg = (hey, n, amt) => `${hey} Your ${n} ${n === 1 ? 'bracket is' : 'brackets are'} saved in the CFP Pool. To finalize, send $${amt} ($20 per bracket) to @nickydollars on Venmo. Then remember to follow your bracket, watch the leaderboard and talk trash at ${SITE}`;
    const group = h => a.locator(`#payTable tr.paygroup[data-group="${h}"]`);
    // grouped: one header per handle, its rows right under it (even though solo's bracket was entered in between)
    assert.deepEqual(await a.evaluate(() => [...document.querySelectorAll('#payTable tbody tr')].map(r => r.dataset.group != null ? 'G:' + r.dataset.group : 'row')),
      ['G:pat-three', 'row', 'row', 'row', 'G:solo-one', 'row']);
    assert.equal(await group('pat-three').locator('[data-remcopy]').count(), 1, 'one button per handle, not per bracket');
    assert.match(await group('pat-three').textContent(), /@pat-three\s*3 brackets · 2 unpaid · \$40 owed/);
    assert.match(await group('solo-one').textContent(), /@solo_one\s*1 bracket · 1 unpaid · \$20 owed/);

    // no Firestore traffic from any reminder button
    // (the page's existing realtime channel keeps polling in the background; a new listener would show up as addTarget)
    const fsReqs = []; a.on('request', r => { if (/127\.0\.0\.1:8080/.test(r.url())) fsReqs.push({ url: r.url().split('?')[0], body: r.postData() || '' }); });
    const clip = () => a.evaluate(() => navigator.clipboard.readText());
    await group('pat-three').locator('[data-remcopy]').click();
    await waitFor(a, () => /Copied/.test(document.querySelector('#payTable tr.paygroup[data-group="pat-three"]').textContent));
    assert.equal(await clip(), msg('Hey Pat!', 2, 40));
    await group('solo-one').locator('[data-remcopy]').click();
    assert.equal(await clip(), msg('Hey!', 1, 20), 'no name -> "Hey!", singular wording');

    // Text it, @pat-three: the number comes from the "Want in?" request of the login that saved the brackets.
    // No question; the request's name (Patricia) differs from the bracket name, so this is the uid link, not a name match.
    const answers = [], dialogs = [];
    a.removeAllListeners('dialog');
    a.on('dialog', d => { dialogs.push(d.type() + ': ' + d.message()); d.type() === 'prompt' && answers.length ? (v => v === null ? d.dismiss() : d.accept(v))(answers.shift()) : d.accept(); });
    const hrefs = () => a.evaluate(() => window.__smsHrefs.length);
    const lastHref = () => a.evaluate(() => window.__smsHrefs.at(-1));
    assert.match(await group('pat-three').locator('.remsrc').textContent(), /📱 from Patricia Doe’s invite request$/);
    await group('pat-three').locator('[data-remsms]').click();
    assert.equal(dialogs.length, 0, 'no question asked');
    const href = await lastHref();
    assert.ok(href.startsWith('sms:+14045550123?&body='), 'number filled in automatically: ' + href.slice(0, 30));
    const body = href.slice('sms:+14045550123?&body='.length);
    assert.ok(!/[ $@()\n!']/.test(body), 'spaces, $, @, ( ), line breaks all encoded: ' + body);
    assert.match(body, /send%20%2440%20%28%2420%20per%20bracket%29%20to%20%40nickydollars/);
    assert.equal(decodeURIComponent(body), msg('Hey Pat!', 2, 40));
    assert.ok(!/555|0123/.test(await a.evaluate(() => document.getElementById('payTable').innerText)), 'the number is never shown in Payments');

    // @solo_one never asked to join: no number on file, so Text it asks once (fallback) and remembers it on this device
    assert.match(await group('solo-one').locator('.remsrc').textContent(), /No phone on file/);
    answers.push(null);                                           // cancel -> nothing opens
    await group('solo-one').locator('[data-remsms]').click();
    assert.equal(await hrefs(), 1);
    assert.match(dialogs.at(-1), /^prompt: Mobile number for @solo_one/);
    answers.push('555-1234');                                     // not 10 digits -> alert, nothing opens
    await group('solo-one').locator('[data-remsms]').click();
    assert.equal(await hrefs(), 1);
    assert.match(dialogs.at(-1), /^alert: .*10 digits/);
    answers.push('(470) 555-0177');
    await group('solo-one').locator('[data-remsms]').click();
    assert.ok((await lastHref()).startsWith('sms:+14705550177?&body='));
    const nDialogs = dialogs.length;
    await group('solo-one').locator('[data-remsms]').click();
    assert.equal(dialogs.length, nDialogs, 'not asked again');
    assert.equal(await a.evaluate(() => localStorage.getItem('cfp:remindPhone:solo-one')), '4705550177');
    assert.match(await group('solo-one').locator('.remsrc').textContent(), /saved on this device/);

    // "change number" overrides the request's number on this device; forgetting it goes back to the request's number
    answers.push('+1 678 555 0199');
    await group('pat-three').locator('[data-remphone]').click();
    await waitFor(a, () => /Number saved on this device/.test(document.getElementById('payStatus').textContent));
    await group('pat-three').locator('[data-remsms]').click();
    assert.ok((await lastHref()).startsWith('sms:+16785550199?&body='));
    answers.push('');
    await group('pat-three').locator('[data-remphone]').click();
    await waitFor(a, () => /Number forgotten/.test(document.getElementById('payStatus').textContent));
    await group('pat-three').locator('[data-remsms]').click();
    assert.ok((await lastHref()).startsWith('sms:+14045550123?&body='), 'back to the invite request number');

    await a.click('#btnCopyAllReminders');
    await waitFor(a, () => /Copied 2 reminders \(\$60 owed\)/.test(document.getElementById('payStatus').textContent));
    assert.equal(await clip(), '@pat-three\n' + msg('Hey Pat!', 2, 40) + '\n\n@solo_one\n' + msg('Hey!', 1, 20));
    const extra = fsReqs.filter(r => !r.url.endsWith('/Listen/channel') || /addTarget/.test(decodeURIComponent(r.body)));
    assert.deepEqual(extra.map(r => r.url), [], 'reminders use loaded data only: no reads, writes, queries or new listeners');

    // filters and search keep the handle's real totals
    await a.click('[data-payf="unpaid"]');
    assert.equal(await a.locator('#payTable tbody tr[data-id]').count(), 3);
    assert.match(await group('pat-three').textContent(), /3 brackets · 2 unpaid · \$40 owed/);
    await a.click('[data-payf="paid"]');
    assert.equal(await a.locator('#payTable tbody tr[data-id]').count(), 1);
    assert.equal(await group('pat-three').locator('[data-remsms]').count(), 1, 'still remindable while showing only the paid row');
    assert.equal(await group('solo-one').count(), 0);
    await a.click('[data-payf="all"]');
    await a.fill('#paySearch', 'solo');
    assert.equal(await group('pat-three').count(), 0);
    assert.equal(await group('solo-one').locator('[data-remcopy]').count(), 1);
    await a.fill('#paySearch', '');

    // ticking Paid updates the count and total; all paid -> "Paid in full", no buttons
    const patIds = await a.evaluate(() => [...document.querySelectorAll('#payTable tr.unpaid[data-id]')].filter(r => /Pat Doe/.test(r.textContent)).map(r => r.dataset.id));
    await a.check(`#payTable input[data-pay="${patIds[0]}"]`);
    await waitFor(a, () => /1 unpaid · \$20 owed/.test(document.querySelector('#payTable tr.paygroup[data-group="pat-three"]').textContent));
    await group('pat-three').locator('[data-remcopy]').click();
    assert.equal(await clip(), msg('Hey Pat!', 1, 20));
    await a.check(`#payTable input[data-pay="${patIds[1]}"]`);
    await waitFor(a, () => /Paid in full/.test(document.querySelector('#payTable tr.paygroup[data-group="pat-three"]').textContent));
    assert.equal(await group('pat-three').locator('[data-remcopy], [data-remsms]').count(), 0);
    assert.ok(await group('pat-three').locator('button:disabled', { hasText: 'Paid in full' }).isVisible());
    await a.click('#btnCopyAllReminders');
    await waitFor(a, () => /Copied 1 reminder \(\$20 owed\)/.test(document.getElementById('payStatus').textContent));
    assert.equal(await clip(), '@solo_one\n' + msg('Hey!', 1, 20));

    // phone width: header buttons wrap, no sideways page scroll
    await a.setViewportSize({ width: 375, height: 800 });
    assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await ctx.close();

    // members never get the reminder UI or any payment data
    const m = await openPage();
    assert.equal(await m.locator('#payTable tr.paygroup').count(), 0);
    assert.ok(!(await m.locator('#btnCopyAllReminders').isVisible()));
    await m.context().close();
  });

  test('Payment reminder phone comes from the "Want in?" request: request -> join -> save fills it automatically; name match for older brackets; ambiguous names are not guessed', async () => {
    const full = { r89: 8, r710: 7, r611: 6, r512: 5, q1: 1, q2: 2, q3: 3, q4: 4, s1: 1, s2: 2, final: 1 };
    await env.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      for (const c of ['brackets', 'payments', 'inviteRequests']) for (const x of (await getDocs(collection(d, c))).docs) await deleteDoc(x.ref);
    });
    // 1. a visitor asks to join (before launch), then opens the invite link in the same browser and saves a bracket
    await setConfig(env, OPEN, { launch: 3600e3 });
    const v = await openPage(undefined, { k: null, expect: 'landing' });
    await v.fill('#reqName', 'Riley'); await v.fill('#reqRef', 'Nick'); await v.fill('#reqPhone', '(404) 555-0188');
    await v.click('#reqSend');
    await waitFor(v, () => !document.getElementById('reqDone').hidden);
    await setLaunch(env, -3600e3);
    await v.goto(URL + '&k=' + INVITE, { waitUntil: 'domcontentloaded' });
    await waitFor(v, () => document.body.dataset.view === 'site' && document.body.dataset.member === 'member');
    await v.fill('#inpName', 'Riley Stone'); await v.fill('#inpVenmo', '@Riley-S'); await v.fill('#inpTb', '45');
    await pickAll(v, 0);
    await v.click('#btnSave');
    await waitMsg(v, /Saved bracket #1/);
    const req = (await dbDocs('inviteRequests'))[0], pay = (await dbDocs('payments'))[0];
    assert.equal(pay.uid, req.id, 'the payment records the login that made the request');
    // editing keeps it (and still saves)
    await v.fill('#inpTb', '46'); await v.click('#btnSave'); await waitMsg(v, /Saved bracket #1/);
    assert.equal((await dbDocs('payments'))[0].uid, req.id);
    await v.context().close();

    // 2. older brackets without a uid: matched by name; two requests with the same name and different numbers are not guessed
    await env.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      const put = async (handle, name) => { const id = expectedId(handle, 1);
        await setDoc(doc(d, 'brackets', id), { name, slot: 1, picks: full, tiebreak: 40, ts: Timestamp.now() });
        await setDoc(doc(d, 'payments', id), { venmo: '@' + handle, name, slot: 1, bracketId: id, ts: Timestamp.now() }); };
      await put('casey-k', 'Casey King');
      await put('alex-m', 'Alex Morgan');
      const r = (id, name, phone) => setDoc(doc(d, 'inviteRequests', id), { name, phone, referrer: 'Nick', ts: Timestamp.now(), contacted: true });
      await r('req-casey', '  casey   KING ', '7705550111');
      await r('req-alex1', 'Alex Morgan', '7705550122');
      await r('req-alex2', 'Alex Morgan', '7705550133');
    });

    const a = await openPage(undefined, { k: null, expect: null });
    await a.evaluate(() => { window.__smsHrefs = []; window.__cfpSmsSpy = h => window.__smsHrefs.push(h); });
    const dialogs = []; a.removeAllListeners('dialog'); a.on('dialog', d => { dialogs.push(d.type()); d.dismiss(); });
    await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(a, () => document.querySelectorAll('#payTable tr.paygroup').length === 3 && !!document.querySelector('#payTable .remsrc'));
    const src = h => a.locator(`#payTable tr.paygroup[data-group="${h}"] .remsrc`).textContent();
    assert.match(await src('riley-s'), /📱 from Riley’s invite request$/, 'same login: linked although the names differ');
    assert.match(await src('casey-k'), /📱 from .*casey.*KING.*invite request \(name match\)$/);
    assert.match(await src('alex-m'), /No phone on file/);
    const tap = async h => { await a.locator(`#payTable tr.paygroup[data-group="${h}"] [data-remsms]`).click(); return a.evaluate(() => window.__smsHrefs.at(-1)); };
    assert.ok((await tap('riley-s')).startsWith('sms:+14045550188?&body='));
    assert.ok((await tap('casey-k')).startsWith('sms:+17705550111?&body='));
    assert.deepEqual(dialogs, [], 'no questions for numbers on file');
    const before = await a.evaluate(() => window.__smsHrefs.length);
    await tap('alex-m');
    assert.deepEqual(dialogs, ['prompt'], 'ambiguous name: asks instead of guessing');
    assert.equal(await a.evaluate(() => window.__smsHrefs.length), before, 'cancelled: nothing opened');
    assert.ok(!/555-?01|5550/.test(await a.evaluate(() => document.getElementById('payTable').innerText)), 'no numbers shown in Payments');
    await a.context().close();
  });

  test('Pool Picks: hidden before lock; live picks only; opponent does not matter; next round after the last result; brackets untouched', async () => {
    await env.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      for (const c of ['brackets', 'payments', 'leaderboard', 'official']) for (const x of (await getDocs(collection(d, c))).docs) await deleteDoc(x.ref);
      const base = { r89: 8, r710: 7, r611: 6, r512: 5, q1: 1, q2: 2, q3: 3, q4: 4, s1: 1, s2: 2, final: 1 };
      const all = [
        { ...base, r89: 9 },                              // the example: expected 9, but has 1 beating it -> counts for 1
        { ...base, r89: 9 },
        { ...base, q1: 8, s1: 8, final: 8 },              // counts for 8
        { ...base, r89: 9, q1: 9, s1: 9, final: 9 },      // 9 is out -> not counted in q1
      ];
      for (const [i, picks] of all.entries()) await setDoc(doc(d, 'brackets', 'poolpicks' + i), { name: 'P' + i, slot: 1, picks, tiebreak: 50, ts: Timestamp.fromMillis(1.79e12 + i) });
    });
    const results = picks => env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'official/main'), { picks, finalTotal: null, updatedAt: Timestamp.now() }));
    const before = JSON.stringify(await dbDocs('brackets'));
    await setConfig(env, OPEN);
    const pre = await openPage();
    assert.ok(await pre.locator('#games').isHidden(), 'not shown before lock');
    assert.ok(await pre.locator('#results').isHidden(), 'official results not shown before lock');
    await pre.context().close();

    await setConfig(env, LOCKED); await results({ r89: 8 });
    await rebuildAsAdmin();
    const m = await openPage();
    const game = id => m.evaluate(id => { const g = document.querySelector(`[data-game="${id}"]`); return { pct: [...g.querySelectorAll('.gm-pct')].map(x => x.textContent), note: g.querySelector('.gm-note').textContent, won: g.querySelectorAll('.gm-won').length }; }, id);
    await waitFor(m, () => document.querySelectorAll('#games .gm').length === 4);
    assert.equal(await text(m, '#gamesRound'), 'First Round');
    assert.deepEqual(await game('r89'), { pct: ['25%', '75%'], note: '4 of 4 brackets still alive in this game', won: 1 });
    const x = await m.evaluate(() => ['leaderboard', 'games', 'trashtalk'].map(id => document.getElementById(id).getBoundingClientRect().left));
    assert.ok(x[0] < x[1] && x[1] < x[2], 'desktop: leaderboard | games | trash talk');
    // Official Results: under that row, above My Bracket, read-only, and live
    const res = () => m.evaluate(() => [...document.querySelectorAll('#bracketResults .picked .nm')].map(e => e.textContent));
    assert.ok(await m.locator('#bracketResults').isVisible(), 'open on desktop');
    assert.equal((await res()).length, 1);
    const ry = await m.evaluate(() => [document.querySelector('.toprow').getBoundingClientRect().bottom, document.getElementById('results').getBoundingClientRect().top, document.getElementById('mybracket').getBoundingClientRect().top]);
    assert.ok(ry[0] <= ry[1] && ry[1] < ry[2], 'results sit between the leaderboard row and My Bracket');
    await m.evaluate(() => document.querySelectorAll('#bracketResults .teambtn').forEach(b => b.click()));
    assert.equal((await res()).length, 1, 'visitors cannot change results');

    await results({ r89: 8, r710: 7, r611: 6, r512: 5 });   // no reload, no rebuild needed
    await waitFor(m, () => document.getElementById('gamesRound').textContent === 'Quarterfinals');
    assert.equal((await res()).length, 4, 'results update without a reload');
    assert.deepEqual(await game('q1'), { pct: ['67%', '33%'], note: '3 of 4 brackets still alive in this game', won: 0 });
    assert.deepEqual((await game('q2')).pct, ['100%', '0%']);
    await results({ r89: 8, r710: 7, r611: 6, r512: 5, q1: 8, q2: 7, q3: 6, q4: 5 });
    await waitFor(m, () => document.getElementById('gamesRound').textContent === 'Semifinals');
    assert.deepEqual((await game('s1')).pct, ['100%', '0%']);
    assert.deepEqual(await game('s2'), { pct: ['—', '—'], note: 'No bracket has either team winning this game.', won: 0 });
    await results({ r89: 8, r710: 7, r611: 6, r512: 5, q1: 8, q2: 7, q3: 6, q4: 5, s1: 8, s2: 7, final: 8 });
    await waitFor(m, () => document.getElementById('gamesRound').textContent === 'National Championship');
    assert.equal((await game('final')).won, 1, 'the title game stays up with its winner');
    await m.setViewportSize({ width: 390, height: 844 });
    const y = await m.evaluate(() => ['leaderboard', 'trashtalk', 'games'].map(id => document.getElementById(id).getBoundingClientRect().top));
    assert.ok(y[0] < y[1] && y[1] < y[2], 'phone: leaderboard, trash talk, games');
    assert.ok(await m.evaluate(() => document.documentElement.scrollWidth) <= 390);
    await m.context().close();
    assert.equal(JSON.stringify(await dbDocs('brackets')), before, 'brackets and timestamps are unchanged');
  });

  test('pool percentages on the bracket: finished rounds + the current one, after lock only; real matchup named; brackets untouched', async () => {
    const base = { r89: 8, r710: 7, r611: 6, r512: 5, q1: 1, q2: 2, q3: 3, q4: 4, s1: 1, s2: 2, final: 1 };
    const results = picks => env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'official/main'), { picks, finalTotal: null, updatedAt: Timestamp.now() }));
    await env.withSecurityRulesDisabled(async ctx => {
      const d = ctx.firestore();
      for (const c of ['brackets', 'payments', 'leaderboard', 'official']) for (const x of (await getDocs(collection(d, c))).docs) await deleteDoc(x.ref);
      const all = [{ ...base, r89: 9 }, { ...base, r710: 10 }, { ...base, r710: 10 }, { ...base, r611: 11, q1: 8, s1: 8, final: 8 }];
      for (const [i, picks] of all.entries()) await setDoc(doc(d, 'brackets', 'share' + i), { name: 'S' + i, slot: 1, picks, tiebreak: 50, ts: Timestamp.fromMillis(1.79e12 + i) });
    });
    const r1 = { r89: 8, r710: 7, r611: 11, r512: 5 };
    await results(r1);
    const before = JSON.stringify(await dbDocs('brackets'));
    await setConfig(env, OPEN);
    await rebuildAsAdmin();   // counts exist, but must not show while entries are open
    const pre = await openPage();
    assert.equal(await pre.locator('#bracketPick .pct, #bracketPick .gm-result').count(), 0, 'nothing before lock');
    await pre.context().close();

    await setConfig(env, LOCKED);
    const n = Object.fromEntries((await dbDocs('config')).find(d => d.id === 'main').teams.map(t => [t.seed, t.name]));
    const m = await openPage();
    // all matches in page order; each as "percentages on the two teams | line under the game"
    const read = sel => m.evaluate(sel => [...document.querySelectorAll(sel + ' .match')].map(g =>
      [...g.querySelectorAll('.pct')].map(x => x.textContent).join(' ') + ' | ' + (g.querySelector('.gm-result')?.textContent || '')), sel);
    const has = (got, wants) => { for (const w of wants) assert.ok(got.includes(w), w + ' in ' + JSON.stringify(got)); };
    const lines = c => waitFor(m, c => document.querySelectorAll('#bracketPick .gm-result').length === c, c);

    // round one complete: rounds 1 and 2 show, round 3 does not
    await lines(8);
    has(await read('#bracketPick'), [`75% 25% | Expected: ${n[8]} (75%) beat ${n[9]} (25%)`, `50% 50% | Even split: ${n[7]} (50%) beat ${n[10]} (50%)`,
      `75% 25% | Upset: ${n[11]} (25%) beat ${n[6]} (75%)`]);
    assert.ok((await read('#bracketPick')).some(x => x.endsWith(`| ${n[1]} (75%) vs ${n[8]} (25%)`)), 'quarterfinal not played yet');

    // round two in progress: its results get labels one by one; round 3 still waits, then appears with the last result
    await results({ ...r1, q1: 8, q2: 7, q3: 11 });
    await waitFor(m, () => document.querySelectorAll('#games .gm-won').length === 3);
    await lines(8);
    assert.ok((await read('#bracketPick')).some(x => x.endsWith(`| Upset: ${n[8]} (25%) beat ${n[1]} (75%)`)));
    await results({ ...r1, q1: 8, q2: 7, q3: 11, q4: 4 });
    await lines(10);
    await results({ ...r1, q1: 8, q2: 7, q3: 11, q4: 4, s1: 8, s2: 7, final: 8 });
    await lines(11);

    await m.locator('#lbTable tbody tr', { hasText: 'S0' }).click();   // S0 had 9 beating 8
    await waitFor(m, () => document.querySelectorAll('#bracketLbDetail .gm-result').length === 11);
    has(await read('#bracketLbDetail'), [`75% | Upset: ${n[8]} (25%) beat ${n[1]} (75%)`,   // S0 shows 1 v 9: only seed 1 was in the real game
      ` | No picks for either team: ${n[7]} beat ${n[11]}`, ` | Expected: ${n[8]} (100%) beat ${n[7]} (0%)`]);
    await results({ r89: 8 });   // un-saving results takes the later rounds away again
    await lines(4);
    await m.context().close();
    assert.equal(JSON.stringify(await dbDocs('brackets')), before, 'brackets and timestamps are unchanged');
  });
});
