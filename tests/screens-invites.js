// Screenshots: member "Invite a friend" panel, admin member settings + Members list, summary-based leaderboard (390 / 1280).
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
import { serve, testEnv, setConfig, seedInvite, INVITE, clearAuth, expectedId, waitFor, ADMIN_EMAIL, OPEN, LOCKED } from './helpers.js';
const OUT = new URL('./screenshots/invites/', import.meta.url).pathname; mkdirSync(OUT, { recursive: true });
const PORT = 5073, BASE = `http://localhost:${PORT}/?emulator`;
const server = await serve(PORT), env = await testEnv();
await env.clearFirestore(); await clearAuth(); await seedInvite(env); await setConfig(env, OPEN);
const browser = await chromium.launch();
const open = async (vp, k = INVITE) => { const c = await browser.newContext({ viewport: vp, deviceScaleFactor: vp.width < 500 ? 2 : 1 }); const p = await c.newPage(); p.on('dialog', d => d.accept()); await p.goto(BASE + (k ? '&k=' + k : '')); return p; };
for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  const m = await open(vp);
  await waitFor(m, () => document.body.dataset.view === 'site');
  await m.click('#inviteBox summary'); await waitFor(m, () => /left/.test(document.getElementById('invMsg').textContent));
  await m.click('#btnMakeCode'); await waitFor(m, () => !!document.getElementById('invNewLink').value);
  const link = await m.inputValue('#invNewLink');
  await m.click('#btnMakeCode'); await waitFor(m, () => document.querySelectorAll('#invList li').length === 2);
  const f = await open(vp, null); await f.goto(link + '&emulator'); await waitFor(f, () => document.body.dataset.view === 'site'); await f.context().close();
  await m.click('#inviteBox summary'); await m.click('#inviteBox summary');
  await waitFor(m, () => /used by a friend/.test(document.getElementById('invList').textContent));
  await m.locator('#invite').screenshot({ path: `${OUT}invite-panel-${vp.width}.png` });
  await m.context().close();
}
await env.withSecurityRulesDisabled(async ctx => { const d = ctx.firestore();
  for (const [i, n] of ['Jordan Lee', 'Nick', 'Sam Rivera', 'Alex Kim'].entries())
    await setDoc(doc(d, 'brackets', expectedId('s' + i, 1)), { name: n, ...(i % 2 ? { bracketName: 'Bracket ' + ['A', 'B'][i % 2] + i } : {}), slot: 1, picks: { r89: 8, r710: i % 2 ? 10 : 7, r611: 6, r512: 5, q1: 1, q2: 2, q3: 3, q4: 4, s1: 1, s2: i % 2 ? 3 : 2, final: 1 }, tiebreak: 40 + i, ts: Timestamp.now() });
  await setDoc(doc(d, 'official/main'), { picks: { r89: 8, r710: 10, r611: 6 }, finalTotal: null, updatedAt: Timestamp.now() });
});
await setConfig(env, LOCKED);
for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  const a = await open(vp, null);
  await a.evaluate(e => window.__cfpTest.signInGoogle(e), ADMIN_EMAIL);
  await waitFor(a, () => /rebuilt from|Rebuild/.test(document.getElementById('lbBuildMsg').textContent) || document.querySelectorAll('#membersTable tbody tr').length > 0);
  await a.click('#btnRebuildLb'); await waitFor(a, () => /rebuilt from/.test(document.getElementById('lbBuildMsg').textContent));
  await waitFor(a, () => document.querySelectorAll('#membersTable tbody tr').length > 0);
  await a.locator('#adminContent .panelwrap').first().screenshot({ path: `${OUT}admin-pool-settings-${vp.width}.png` });
  await a.locator('#membersTable').locator('xpath=ancestor::div[contains(@class,"panelwrap")]').screenshot({ path: `${OUT}admin-members-${vp.width}.png` });
  await a.context().close();
  const m = await open(vp);
  await waitFor(m, () => document.querySelectorAll('#lbTable tbody tr').length === 4);
  await m.locator('#leaderboard').screenshot({ path: `${OUT}leaderboard-summary-${vp.width}.png` });
  console.log('leaderboard', vp.width, await m.evaluate(() => ({ status: document.getElementById('boardStatus').textContent, page: document.documentElement.scrollWidth })));
  await m.context().close();
}
await browser.close(); server.close(); await env.cleanup();
