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

export function serve(port) {
  const html = () => readFileSync(new URL('../index.html', import.meta.url));
  const server = createServer((req, res) => {
    if (req.url.split('?')[0] === '/' || req.url.startsWith('/index.html')) { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html()); }
    else { res.writeHead(404); res.end(); }
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r(server)));
}

export async function testEnv() {
  return initializeTestEnvironment({
    projectId: 'demo-cfppool',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 },
  });
}
export async function setConfig(env, offsetMs) {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'config/main'),
    { teams, deadline: Timestamp.fromMillis(Date.now() + offsetMs), updatedAt: Timestamp.now() }));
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
