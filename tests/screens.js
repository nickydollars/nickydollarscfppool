// Screenshots at 390px and 1280px, pre-lock and post-lock, against seeded emulator data.
// Run: PATH=/opt/homebrew/opt/openjdk@21/bin:$PATH firebase emulators:exec --only firestore,auth --project demo-cfppool --config ../firebase.emulators.json 'node screens.js'
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
import { serve, testEnv, setConfig, clearAuth, expectedId, OPEN, LOCKED , waitFor } from './helpers.js';

const OUT = new URL('./screenshots/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const PORT = 5057, PAGE_URL = `http://localhost:${PORT}/?emulator`;
const server = await serve(PORT), env = await testEnv();
await env.clearFirestore(); await clearAuth();

const tree = [['r89', 8, 9], ['r710', 7, 10], ['r611', 6, 11], ['r512', 5, 12], ['q1', 1, 'r89'], ['q2', 2, 'r710'], ['q3', 3, 'r611'], ['q4', 4, 'r512'], ['s1', 'q1', 'q4'], ['s2', 'q2', 'q3'], ['final', 's1', 's2']];
function randomPicks(bias) {
  const p = {};
  for (const [id, a, b] of tree) {
    const A = typeof a === 'number' ? a : p[a], B = typeof b === 'number' ? b : p[b];
    p[id] = Math.random() < bias ? Math.min(A, B) : Math.max(A, B);
  }
  return p;
}
const people = [['Jordan Lee', 'Chalk Walk', 1], ['Nick', 'Main Bracket', 1], ['Nick', 'Wild Card', 2], ['Sam Rivera', '', 1], ['Alex Kim', 'Cinderella Story', 1], ['Taylor Brooks', '', 1], ['Morgan Diaz', 'Upset City', 1], ['Casey Nguyen with a Long Name', 'An Extremely Long Bracket Name', 1]];
await setConfig(env, OPEN);
await env.withSecurityRulesDisabled(async ctx => {
  const db = ctx.firestore();
  for (const [i, [name, bn, slot]] of people.entries()) {
    await setDoc(doc(db, 'brackets', expectedId('demo' + i, slot)), { name, ...(bn ? { bracketName: bn } : {}), slot, picks: randomPicks(0.75 - i * 0.06), tiebreak: 40 + i * 4, ts: Timestamp.fromMillis(Date.now() - (9 - i) * 3600e3) });
  }
  const lines = [['Jordan Lee', 'Chalk wins championships. Book it.'], ['Sam Rivera', 'Chalk Walk is about to get walked.'], ['Alex Kim', 'Boise State to the title. You heard it here first 🐎'],
    ['Morgan Diaz', 'Alex, that is the most unhinged pick I have ever seen'], ['Taylor Brooks', 'Who else has Texas going out early?'], ['Jordan Lee', 'Nobody, Taylor. Nobody.']];
  for (const [i, [author, text]] of lines.entries()) await setDoc(doc(db, 'chat', 'm' + i), { author, text, ts: Timestamp.fromMillis(Date.now() - (lines.length - i) * 7 * 60e3) });
});

const browser = await chromium.launch();
async function shoot(name, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: viewport.width < 500 ? 2 : 1 });
  const page = await ctx.newPage();
  await page.goto(PAGE_URL);
  await waitFor(page, () => document.querySelectorAll('#chatList .cm').length > 0);
  await page.waitForTimeout(800);
  await page.screenshot({ path: OUT + name + '-full.png', fullPage: true });
  await page.locator('#leaderboard').screenshot({ path: OUT + name + '-leaderboard.png' });
  const nav = await page.evaluate(() => { const n = document.querySelector('.topnav .navin'); return { scroll: n.scrollWidth, client: n.clientWidth, h: document.querySelector('.topnav').offsetHeight }; });
  await page.click('.topnav a[data-sec="mybracket"]');
  await page.waitForTimeout(1200);
  const active = await page.evaluate(() => [...document.querySelectorAll('.topnav a.active')].map(a => a.dataset.sec));
  const top = await page.evaluate(() => Math.round(document.getElementById('mybracket').getBoundingClientRect().top));
  await page.screenshot({ path: OUT + name + '-nav-mybracket.png' });
  console.log(name, JSON.stringify({ nav, activeAfterClick: active, myBracketTopAfterClick: top }));
  await ctx.close();
}
await shoot('prelock-desktop', { width: 1280, height: 900 });
await shoot('prelock-mobile', { width: 390, height: 844 });

await setConfig(env, LOCKED);
await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'official/main'),
  { picks: { r89: 8, r710: 10, r611: 6, r512: 5, q1: 1, q2: 2 }, finalTotal: null, updatedAt: Timestamp.now() }));
await shoot('postlock-desktop', { width: 1280, height: 900 });
await shoot('postlock-mobile', { width: 390, height: 844 });

await browser.close(); server.close(); await env.cleanup();
