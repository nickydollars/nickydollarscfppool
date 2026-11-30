// Shared helpers: a tiny static server for ../index.html, a privileged emulator handle for seeding/inspecting data.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp } from 'firebase/firestore';

export const ADMIN_EMAIL = 'nickydollars@gmail.com';
export const OPEN = 24 * 3600e3, LOCKED = -60e3;
export const teams = ['Oregon', 'Georgia', 'Texas', 'Ohio State', 'Notre Dame', 'Penn State', 'Tennessee', 'Indiana', 'SMU', 'Clemson', 'Boise State', 'Arizona State']
  .map((name, i) => ({ seed: i + 1, name, color: ['#154733', '#ba0c2f', '#bf5700', '#bb0000', '#0c2340', '#041e42', '#ff8200', '#990000', '#0033a0', '#f56600', '#0033a0', '#8c1d40'][i] }));

// Serves ../public exactly like Firebase Hosting would, with the "**" headers from ../firebase.json.
// The only change: the local emulator origins are added to connect-src/frame-src, because in ?emulator mode
// the page talks to 127.0.0.1:8080/9099 instead of Google. Everything else in the CSP is the production policy.
const EMU = 'http://127.0.0.1:8080 http://127.0.0.1:9099 ws://127.0.0.1:8080';
export function hostingHeaders() {
  const cfg = JSON.parse(readFileSync(new URL('../firebase.json', import.meta.url), 'utf8'));
  const all = cfg.hosting.headers.find(h => h.source === '**').headers;
  return Object.fromEntries(all.map(({ key, value }) => [key, key === 'Content-Security-Policy'
    ? value.replace('connect-src ', `connect-src ${EMU} `).replace('frame-src ', `frame-src ${EMU} `) : value]));
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };
export function serve(port) {
  const root = new URL('../public/', import.meta.url);
  const server = createServer((req, res) => {
    let path = decodeURIComponent(req.url.split('?')[0]);
    if (path === '/') path = '/index.html';
    if (path.includes('..')) { res.writeHead(400); return res.end(); }
    let body;
    try { body = readFileSync(new URL('.' + path, root)); } catch { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.slice(path.lastIndexOf('.'))] || 'application/octet-stream', ...hostingHeaders() });
    res.end(body);
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r(server)));
}

export async function testEnv() {
  return initializeTestEnvironment({
    projectId: 'demo-cfppool',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 },
  });
}
export const INVITE = 'TESTK2345M';
// Sets the field + deadline. By default also sets a launch time in the past, so the site is past the countdown.
export async function setConfig(env, offsetMs, { launch = -3600e3 } = {}) {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'config/main'),
    { teams, deadline: Timestamp.fromMillis(Date.now() + offsetMs), updatedAt: Timestamp.now() }));
  if (launch != null) await setLaunch(env, launch);
}
export async function setLaunch(env, offsetMs) {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'config/launch'), { opensAt: Timestamp.fromMillis(Date.now() + offsetMs) }));
}
export async function seedInvite(env, code = INVITE) {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'secrets/invite'), { code }));
}
export async function clearAuth() {
  await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-cfppool/accounts', { method: 'DELETE' });
}
export const expectedId = (venmoSlug, slot) => createHash('sha256').update(venmoSlug + ':' + slot).digest('hex').slice(0, 32);

// Fill every game: side 0 = higher seed / top slot, side 1 = bottom slot.
export async function pickAll(page, side) {
  await page.evaluate(side => {
    for (let i = 0; i < 30; i++) {
      const m = [...document.querySelectorAll('#bracketPick .match')]
        .find(m => !m.querySelector('.picked') && m.querySelectorAll('.teambtn:not(.tbd)').length === 2);
      if (!m) break;
      m.querySelectorAll('.teambtn:not(.tbd)')[side].click();
    }
  }, side);
}
export const text = (page, sel) => page.locator(sel).first().textContent();

// page.waitForFunction needs 'unsafe-eval', which our CSP (correctly) forbids. Poll with page.evaluate instead.
export async function waitFor(page, fn, arg, { timeout = 15000 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(fn, arg)) return;
    if (Date.now() > end) throw new Error('waitFor timed out: ' + fn.toString().slice(0, 140));
    await new Promise(r => setTimeout(r, 100));
  }
}
