// Screenshots of every page state at 390px and 1280px against seeded emulator data.
// Run: firebase emulators:exec --only firestore,auth --project demo-cfppool --config ../firebase.emulators.json 'node screens-states.js'
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { doc, setDoc, deleteDoc, Timestamp } from 'firebase/firestore';
import { serve, testEnv, setConfig, setLaunch, seedInvite, INVITE, clearAuth, expectedId, waitFor, ADMIN_EMAIL, OPEN, LOCKED } from './helpers.js';

const OUT = new URL('./screenshots/states/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const PORT = 5071, BASE = `http://localhost:${PORT}/?emulator`;
const server = await serve(PORT), env = await testEnv();
await env.clearFirestore(); await clearAuth(); await seedInvite(env);
const db = fn => env.withSecurityRulesDisabled(ctx => fn(ctx.firestore()));

const tree = [['r89', 8, 9], ['r710', 7, 10], ['r611', 6, 11], ['r512', 5, 12], ['q1', 1, 'r89'], ['q2', 2, 'r710'], ['q3', 3, 'r611'], ['q4', 4, 'r512'], ['s1', 'q1', 'q4'], ['s2', 'q2', 'q3'], ['final', 's1', 's2']];
const pick = bias => { const p = {}; for (const [id, a, b] of tree) { const A = typeof a === 'number' ? a : p[a], B = typeof b === 'number' ? b : p[b]; p[id] = Math.random() < bias ? Math.min(A, B) : Math.max(A, B); } return p; };
await db(async d => {
  const people = [['Jordan Lee', 'Chalk Walk'], ['Nick', 'Main Bracket'], ['Sam Rivera', ''], ['Alex Kim', 'Cinderella Story'], ['Taylor Brooks', '']];
  for (const [i, [name, bn]] of people.entries())
    await setDoc(doc(d, 'brackets', expectedId('demo' + i, 1)), { name, ...(bn ? { bracketName: bn } : {}), slot: 1, picks: pick(0.75 - i * 0.07), tiebreak: 44 + i * 3, ts: Timestamp.fromMillis(Date.now() - (6 - i) * 3600e3) });
  const lines = [['Jordan Lee', 'Chalk wins championships.'], ['Sam Rivera', 'Not this year.'], ['Nick', 'Brackets lock at kickoff, get yours in.']];
  for (const [i, [author, text]] of lines.entries()) await setDoc(doc(d, 'chat', 'm' + i), { author, text, ts: Timestamp.fromMillis(Date.now() - (3 - i) * 9 * 60e3) });
  await setDoc(doc(d, 'config/rules'), { text: 'Example house rule: brackets must be finished before kickoff.\nSecond line shows line breaks.', updatedAt: Timestamp.now() });
});

const browser = await chromium.launch();
async function shot(name, viewport, { expect = 'site', admin = false, k = INVITE, after } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: viewport.width < 500 ? 2 : 1 });
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  await page.goto(BASE + (k ? '&k=' + k : ''));
  if (admin) await page.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
  await waitFor(page, v => document.body.dataset.view === v, expect);
  await page.waitForTimeout(1200);
  if (after) await after(page);
  const w = viewport.width;
  await page.screenshot({ path: `${OUT}${name}-${w}.png`, fullPage: true });
  const info = await page.evaluate(() => ({ view: document.body.dataset.view, phase: document.body.dataset.phase, pageWidth: document.documentElement.scrollWidth }));
  console.log(name, w, JSON.stringify(info));
  return { page, ctx };
}
const both = async (name, opts) => { for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) { const { ctx } = await shot(name, vp, opts); await ctx.close(); } };

await setConfig(env, OPEN, { launch: 2 * 86400e3 + 5 * 3600e3 });
await both('1-prelaunch', { expect: 'landing' });
await db(d => deleteDoc(doc(d, 'config/main'))); await setLaunch(env, -60e3);
await both('2-field-not-saved', { expect: 'landing' });
await setConfig(env, OPEN);
await both('3-live');
await both('3b-no-invite', { expect: 'landing', k: null });
await setConfig(env, LOCKED);
await db(d => setDoc(doc(d, 'official/main'), { picks: { r89: 8, r710: 10, r611: 6, r512: 5 }, finalTotal: null, updatedAt: Timestamp.now() }));
await both('4-locked');
// Rules open (390 starts closed: open it) / closed (1280 starts open: close it)
for (const [vp, label] of [[{ width: 390, height: 844 }, 'rules-open'], [{ width: 1280, height: 900 }, 'rules-closed']]) {
  const { page, ctx } = await shot('5-' + label, vp, { after: p => p.click('#rulesBox summary') });
  await page.locator('#rules').screenshot({ path: `${OUT}5-${label}-${vp.width}-section.png` });
  await ctx.close();
}
for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  const { page, ctx } = await shot('6-admin', vp, { admin: true, k: null });
  await waitFor(page, () => document.getElementById('inviteCode').textContent.length > 3);
  await page.waitForTimeout(600);
  await page.locator('#adminContent .panelwrap').first().screenshot({ path: `${OUT}6-admin-pool-settings-${vp.width}.png` });
  await ctx.close();
}
await setConfig(env, OPEN, { launch: 3600e3 });
await both('7-admin-preview-prelaunch', { admin: true, k: null });
await browser.close(); server.close(); await env.cleanup();
