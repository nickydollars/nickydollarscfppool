// Screenshots for PR: admin Payments (chips + pot totals), leaderboard pot line, print preview of one bracket
// (desktop Chromium, Android Chrome emulation, iPhone Safari = WebKit emulation).
import { mkdirSync } from 'node:fs';
import { chromium, webkit, devices } from 'playwright';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
import { serve, testEnv, setConfig, seedInvite, INVITE, clearAuth, expectedId, waitFor, ADMIN_EMAIL, OPEN, LOCKED } from './helpers.js';
const OUT = new URL('./screenshots/pay-print/', import.meta.url).pathname; mkdirSync(OUT, { recursive: true });
const PORT = 5079, BASE = `http://localhost:${PORT}/?emulator`;
const server = await serve(PORT), env = await testEnv();
await env.clearFirestore(); await clearAuth(); await seedInvite(env); await setConfig(env, OPEN);
const tree = [['r89', 8, 9], ['r710', 7, 10], ['r611', 6, 11], ['r512', 5, 12], ['q1', 1, 'r89'], ['q2', 2, 'r710'], ['q3', 3, 'r611'], ['q4', 4, 'r512'], ['s1', 'q1', 'q4'], ['s2', 'q2', 'q3'], ['final', 's1', 's2']];
const pick = bias => { const p = {}; for (const [id, a, b] of tree) { const A = typeof a === 'number' ? a : p[a], B = typeof b === 'number' ? b : p[b]; p[id] = Math.random() < bias ? Math.min(A, B) : Math.max(A, B); } return p; };
const people = [['Jordan Lee', 'Chalk Walk', 'jordan'], ['Nick', 'Main Bracket', 'nick'], ['Nick', 'Wild Card', 'nick'], ['Sam Rivera', '', 'sam'], ['Alex Kim', 'Cinderella Story', 'alex'], ['Taylor Brooks', '', 'taylor']];
await env.withSecurityRulesDisabled(async ctx => { const d = ctx.firestore(); const slots = {};
  for (const [i, [name, bn, v]] of people.entries()) { const slot = slots[v] = (slots[v] || 0) + 1; const id = expectedId(v, slot);
    await setDoc(doc(d, 'brackets', id), { name, ...(bn ? { bracketName: bn } : {}), slot, picks: pick(0.7 - i * 0.05), tiebreak: 44 + i * 3, ts: Timestamp.fromMillis(Date.now() - (9 - i) * 3600e3) });
    await setDoc(doc(d, 'payments', id), { venmo: '@' + v, name, slot, bracketId: id, ts: Timestamp.now(), ...(i % 2 === 0 ? { paid: true, paidAt: Timestamp.now() } : {}) }); }
  await setDoc(doc(d, 'official/main'), { picks: { r89: 8, r710: 10, r611: 6, r512: 5, q1: 1 }, finalTotal: null, updatedAt: Timestamp.now() }); });
const cr = await chromium.launch(), wk = await webkit.launch();
const ctxFor = (b, opts) => b.newContext(opts);
// Admin Payments (+ writes the pot into the summary via Rebuild)
for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  const p = await (await ctxFor(cr, { viewport: vp, deviceScaleFactor: 2 })).newPage();
  await p.goto(BASE); await p.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
  await waitFor(p, () => document.querySelectorAll('#payTable tbody tr').length === 6);
  await p.click('#btnRebuildLb'); await waitFor(p, () => /rebuilt from/.test(document.getElementById('lbBuildMsg').textContent));
  await p.locator('#payTable').locator('xpath=ancestor::div[contains(@class,"panelwrap")]').screenshot({ path: `${OUT}admin-payments-${vp.width}.png` });
  await p.click('[data-payf="unpaid"]');
  await p.locator('#payTable').locator('xpath=ancestor::div[contains(@class,"panelwrap")]').screenshot({ path: `${OUT}admin-payments-unpaid-${vp.width}.png` });
  await p.context().close();
}
await setConfig(env, LOCKED);
// Leaderboard pot line (member, after lock)
for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  const p = await (await ctxFor(cr, { viewport: vp, deviceScaleFactor: 2 })).newPage();
  await p.goto(BASE + '&k=' + INVITE); await waitFor(p, () => !document.getElementById('potLine')?.hidden && document.querySelectorAll('#lbTable tbody tr').length === 6);
  await p.locator('#leaderboard').screenshot({ path: `${OUT}leaderboard-pot-${vp.width}.png` });
  await p.context().close();
}
// Print preview of one bracket: desktop Chromium, Android Chrome (Pixel 7), iPhone Safari (WebKit, iPhone 14)
for (const [label, browser, opts] of [['desktop', cr, { viewport: { width: 1280, height: 900 } }], ['android-chrome', cr, devices['Pixel 7']], ['iphone-safari', wk, devices['iPhone 14']]]) {
  const p = await (await ctxFor(browser, opts)).newPage();
  await p.goto(BASE + '&k=' + INVITE); await waitFor(p, () => document.querySelectorAll('#lbTable tbody tr').length === 6);
  await p.evaluate(() => { window.__printTitle = null; window.print = () => { window.__printTitle = document.title; }; });
  await p.locator('#lbTable tbody tr').first().click();
  await waitFor(p, () => document.querySelectorAll('#bracketLbDetail .match').length > 0);
  await p.locator('#btnPrintLb').click();
  const title = await p.evaluate(() => window.__printTitle);
  await p.emulateMedia({ media: 'print' });
  await p.setViewportSize({ width: 1056, height: 816 });   // the printed page: letter landscape at 96 dpi
  const vis = await p.evaluate(() => [...document.body.children].filter(c => getComputedStyle(c).display !== 'none').map(c => c.id || c.tagName));
  await p.screenshot({ path: `${OUT}print-preview-${label}.png` });
  console.log(label, JSON.stringify({ title, visibleInPrint: vis }));
  if (browser === cr) { const buf = await p.pdf({ format: 'Letter', landscape: true, preferCSSPageSize: true, printBackground: true }); console.log(label, 'pdf pages', (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length); }
  await p.context().close();
}
await cr.close(); await wk.close(); server.close(); await env.cleanup();
