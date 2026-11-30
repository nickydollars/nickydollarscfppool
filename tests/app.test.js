// End-to-end tests of index.html in headless Chromium against the Firestore + Auth emulators.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { collection, doc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
import { serve, testEnv, setConfig, clearAuth, expectedId, pickAll, text, OPEN, LOCKED, ADMIN_EMAIL , waitFor } from './helpers.js';

const PORT = 5055, URL = `http://localhost:${PORT}/?emulator`;
let server, browser, env;
const pageErrors = [], cspErrors = [];

async function openPage(viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  page.on('console', m => { if (/Content Security Policy|Refused to/i.test(m.text())) { cspErrors.push(m.text()); console.error('CSP', m.text()); } });
  page.on('pageerror', e => { pageErrors.push(String(e)); console.error('PAGE ERROR', e); });
  await page.goto(URL);
  await waitFor(page, () => document.getElementById('statusBanner').textContent !== 'Loading…');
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
const waitMsg = (page, re) => waitFor(page, re => new RegExp(re).test(document.getElementById('saveMsg').textContent), re.source, { timeout: 15000 });

before(async () => {
  server = await serve(PORT);
  browser = await chromium.launch();
  env = await testEnv();
  await env.clearFirestore(); await clearAuth();
});
after(async () => { assert.deepEqual(pageErrors, [], 'no uncaught page errors'); assert.deepEqual(cspErrors, [], 'no CSP violations'); await browser.close(); server.close(); await env.cleanup(); });

describe('app against the emulators', () => {
  test('before the field is set: pre-field banner and pre-lock leaderboard', async () => {
    const page = await openPage();
    assert.match(await text(page, '#statusBanner'), /Selection Day/);
    assert.ok(await page.locator('#lbPrelock').isVisible());
    assert.equal(await text(page, '#lbCountdown'), 'Coming soon');
    assert.equal(await page.locator('#bracketPick .teambtn:not([disabled])').count(), 0);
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
    const page2 = await page.context().newPage();   // same browser profile, new visit
    await page2.goto(URL);
    assert.equal(await page2.inputValue('#chatAuthor'), 'Upset Special');
    await page.context().close();
  });

  test('admin: wrong Google account is refused; the admin sees payments, submissions and can delete chat', async () => {
    const page = await openPage();
    await page.evaluate(() => window.__cfpTest.signInGoogle('someone@gmail.com'));
    await waitFor(page, () => /not the organizer/.test(document.getElementById('adminGateText').textContent));
    assert.ok(!(await page.locator('#adminContent').isVisible()));
    await page.evaluate(() => window.__cfpTest.signOut());

    await page.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
    await waitFor(page, () => document.getElementById('adminContent').style.display !== 'none');
    await waitFor(page, () => document.querySelectorAll('#payTable tbody tr').length === 1);
    assert.match(await text(page, '#payTable tbody tr'), /@tester.*2.*\$20/s);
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
    const cfg = (await dbDocs('config'))[0];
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
    assert.equal(await text(page, '#lbDetailMeta'), 'Tiebreak: 61');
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
});
