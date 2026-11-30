// Firestore security-rules tests. Run with `npm test` (starts the emulators).
import { test, before, after, beforeEach, describe } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, query, where, serverTimestamp, Timestamp } from 'firebase/firestore';

const ADMIN = { email: 'nickydollars@gmail.com', email_verified: true };
const CODE = 'K7RM2XQP9T';
let env;

const teams = Array.from({ length: 12 }, (_, i) => ({ seed: i + 1, name: 'Team ' + (i + 1), color: '#123456' }));
const seed = fn => env.withSecurityRulesDisabled(ctx => fn(ctx.firestore()));
async function setConfig(deadlineOffsetMs) {
  await seed(db => setDoc(doc(db, 'config/main'), { teams, deadline: Timestamp.fromMillis(Date.now() + deadlineOffsetMs), updatedAt: Timestamp.now() }));
}
async function setLaunch(offsetMs) {
  await seed(db => setDoc(doc(db, 'config/launch'), { opensAt: Timestamp.fromMillis(Date.now() + offsetMs) }));
}
const OPEN = 24 * 3600e3, LOCKED = -60e3;
const authed = uid => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();
// A member: an anonymous user whose members/{uid} doc exists (seeded directly; joining is tested separately).
async function member(uid = 'm1') {
  await seed(db => setDoc(doc(db, 'members', uid), { code: CODE, ts: Timestamp.now() }));
  return authed(uid);
}
const outsider = (uid = 'o1') => authed(uid);              // signed in anonymously, never joined
const nobody = () => env.unauthenticatedContext().firestore();
const admin = () => env.authenticatedContext('admin', ADMIN).firestore();
const otherGoogle = () => env.authenticatedContext('u2', { email: 'someone@gmail.com', email_verified: true }).firestore();
const picks = { r89: 8, r710: 7, r611: 6, r512: 5, q1: 1, q2: 2, q3: 3, q4: 4, s1: 1, s2: 2, final: 1 };
const bracket = (over = {}) => ({ name: 'Pat Doe', bracketName: 'Chalk', slot: 1, picks, tiebreak: 54, ts: serverTimestamp(), ...over });
const payment = (over = {}) => ({ venmo: '@pat', name: 'Pat Doe', slot: 1, bracketId: 'b1', ts: serverTimestamp(), ...over });
const chat = (over = {}) => ({ text: 'Your bracket is busted', author: 'Pat', ts: serverTimestamp(), ...over });

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-cfppool',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seed(db => setDoc(doc(db, 'secrets/invite'), { code: CODE }));
});

describe('brackets', () => {
  test('a member can create a valid bracket before the deadline', async () => {
    await setConfig(OPEN);
    await assertSucceeds(setDoc(doc(await member(), 'brackets/b1'), bracket()));
  });
  test('bracketName and tiebreak are optional; tiebreak may be null', async () => {
    await setConfig(OPEN);
    const db = await member();
    await assertSucceeds(setDoc(doc(db, 'brackets/b1'), { name: 'Pat', slot: 1, picks, ts: serverTimestamp() }));
    await assertSucceeds(setDoc(doc(db, 'brackets/b2'), bracket({ tiebreak: null })));
  });
  test('cannot create after the deadline', async () => {
    await setConfig(LOCKED);
    await assertFails(setDoc(doc(await member(), 'brackets/b1'), bracket()));
  });
  test('cannot create before config/main exists', async () => {
    await assertFails(setDoc(doc(await member(), 'brackets/b1'), bracket()));
  });
  test('cannot create when not signed in, or signed in but not a member', async () => {
    await setConfig(OPEN);
    await assertFails(setDoc(doc(nobody(), 'brackets/b1'), bracket()));
    await assertFails(setDoc(doc(outsider(), 'brackets/b1'), bracket()));
    await assertFails(setDoc(doc(otherGoogle(), 'brackets/b1'), bracket()));
  });
  test('cannot write extra fields, including venmo', async () => {
    await setConfig(OPEN);
    const db = await member();
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ venmo: '@pat' })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ score: 999 })));
  });
  test('validation: name, slot, tiebreak, picks size, ts', async () => {
    await setConfig(OPEN);
    const db = await member();
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ name: '' })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ name: 'x'.repeat(41) })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ bracketName: 'x'.repeat(41) })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ slot: 6 })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ slot: 0 })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ tiebreak: 54.5 })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ tiebreak: 401 })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ picks: { ...picks, extra: 1 } })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ ts: Timestamp.now() })));
  });
  test('update keeps the slot and needs a fresh server ts; outsiders cannot update', async () => {
    await setConfig(OPEN);
    const db = await member();
    await assertSucceeds(setDoc(doc(db, 'brackets/b1'), bracket()));
    await assertSucceeds(setDoc(doc(db, 'brackets/b1'), bracket({ tiebreak: 60 })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ slot: 2 })));
    await assertFails(updateDoc(doc(db, 'brackets/b1'), { tiebreak: 61 }));   // ts not refreshed
    await assertFails(setDoc(doc(outsider(), 'brackets/b1'), bracket({ tiebreak: 62 })));
  });
  test('get by id: members and admin only (so Find My Brackets needs the invite), before and after lock', async () => {
    await setConfig(OPEN);
    await setDoc(doc(await member(), 'brackets/b1'), bracket());
    await assertSucceeds(getDoc(doc(await member('m2'), 'brackets/b1')));
    await assertSucceeds(getDoc(doc(await member('m2'), 'brackets/does-not-exist')));
    await assertSucceeds(getDoc(doc(admin(), 'brackets/b1')));
    await assertFails(getDoc(doc(nobody(), 'brackets/b1')));
    await assertFails(getDoc(doc(outsider(), 'brackets/b1')));
    await setConfig(LOCKED);
    await assertSucceeds(getDoc(doc(await member('m2'), 'brackets/b1')));
    await assertFails(getDoc(doc(outsider(), 'brackets/b1')));
  });
  test('list: denied before the deadline; members only after; admin always', async () => {
    await setConfig(OPEN);
    await assertFails(getDocs(collection(await member(), 'brackets')));
    await assertFails(getDocs(collection(nobody(), 'brackets')));
    await assertSucceeds(getDocs(collection(admin(), 'brackets')));
    await setConfig(LOCKED);
    await assertSucceeds(getDocs(collection(await member(), 'brackets')));
    await assertSucceeds(getDocs(query(collection(await member(), 'brackets'), where('ts', '>', Timestamp.fromMillis(0)))));   // the cached-leaderboard query
    await assertFails(getDocs(collection(outsider(), 'brackets')));
    await assertFails(getDocs(collection(nobody(), 'brackets')));
  });
  test('only the admin can delete', async () => {
    await setConfig(OPEN);
    await setDoc(doc(await member(), 'brackets/b1'), bracket());
    await assertFails(deleteDoc(doc(await member(), 'brackets/b1')));
    await assertSucceeds(deleteDoc(doc(admin(), 'brackets/b1')));
  });
  test('admin can write after the deadline and before launch', async () => {
    await setConfig(LOCKED);
    await assertSucceeds(setDoc(doc(admin(), 'brackets/b1'), bracket()));
    await setConfig(OPEN); await setLaunch(3600e3);
    await assertSucceeds(setDoc(doc(admin(), 'brackets/b2'), bracket()));
  });
});

describe('launch time (config/launch.opensAt)', () => {
  test('member writes before opensAt are denied; after are allowed; no launch doc = open', async () => {
    await setConfig(OPEN);
    const db = await member();
    await setLaunch(3600e3);
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket()));
    await assertFails(setDoc(doc(db, 'payments/b1'), payment()));
    await setLaunch(-60e3);
    await assertSucceeds(setDoc(doc(db, 'brackets/b1'), bracket()));
    await assertSucceeds(setDoc(doc(db, 'payments/b1'), payment()));
    await seed(d => deleteDoc(doc(d, 'config/launch')));
    await assertSucceeds(setDoc(doc(db, 'brackets/b2'), bracket({ slot: 2 })));
  });
  test('launch time does not reopen entries after the deadline', async () => {
    await setConfig(LOCKED); await setLaunch(-3600e3);
    await assertFails(setDoc(doc(await member(), 'brackets/b1'), bracket()));
  });
  test('config/launch and config/rules: public read, admin-only write', async () => {
    await setLaunch(3600e3);
    await assertSucceeds(getDoc(doc(nobody(), 'config/launch')));
    await assertSucceeds(getDoc(doc(nobody(), 'config/rules')));
    for (const path of ['config/launch', 'config/rules']) {
      await assertFails(setDoc(doc(await member(), path), { x: 1 }));
      await assertFails(setDoc(doc(nobody(), path), { x: 1 }));
      await assertFails(setDoc(doc(otherGoogle(), path), { x: 1 }));
    }
    await assertSucceeds(setDoc(doc(admin(), 'config/launch'), { opensAt: Timestamp.fromMillis(Date.now()) }));
    await assertSucceeds(setDoc(doc(admin(), 'config/rules'), { text: 'House rules', updatedAt: serverTimestamp() }));
  });
});

describe('invite + members', () => {
  test('joining with the current code works; wrong code, no invite, other uid, extra keys, bad ts are denied', async () => {
    const db = authed('new1');
    await assertFails(setDoc(doc(db, 'members/new1'), { code: 'WRONGCODE1', ts: serverTimestamp() }));
    await assertFails(setDoc(doc(db, 'members/someone-else'), { code: CODE, ts: serverTimestamp() }));
    await assertFails(setDoc(doc(db, 'members/new1'), { code: CODE, ts: serverTimestamp(), admin: true }));
    await assertFails(setDoc(doc(db, 'members/new1'), { code: CODE, ts: Timestamp.now() }));
    await assertFails(setDoc(doc(nobody(), 'members/new1'), { code: CODE, ts: serverTimestamp() }));
    await assertSucceeds(setDoc(doc(db, 'members/new1'), { code: CODE, ts: serverTimestamp() }));
    await seed(d => deleteDoc(doc(d, 'secrets/invite')));
    await assertFails(setDoc(doc(authed('new2'), 'members/new2'), { code: CODE, ts: serverTimestamp() }));
  });
  test('rotating the code blocks new joins but keeps existing members', async () => {
    const old = await member('m-old');
    await seed(d => setDoc(doc(d, 'secrets/invite'), { code: 'NEWCODE234' }));
    await assertFails(setDoc(doc(authed('late'), 'members/late'), { code: CODE, ts: serverTimestamp() }));
    await assertSucceeds(setDoc(doc(authed('late2'), 'members/late2'), { code: 'NEWCODE234', ts: serverTimestamp() }));
    await assertSucceeds(getDocs(collection(old, 'chat')));
  });
  test('members can read only their own member doc; no edits; only admin lists/deletes', async () => {
    const db = await member('m1');
    await member('m2');
    await assertSucceeds(getDoc(doc(db, 'members/m1')));
    await assertSucceeds(getDoc(doc(outsider('x9'), 'members/x9')));   // checking "am I a member?" (doc missing)
    await assertFails(getDoc(doc(db, 'members/m2')));
    await assertFails(getDocs(collection(db, 'members')));
    await assertFails(setDoc(doc(db, 'members/m1'), { code: CODE, ts: serverTimestamp() }));
    await assertFails(deleteDoc(doc(db, 'members/m1')));
    await assertSucceeds(getDocs(collection(admin(), 'members')));
    await assertSucceeds(deleteDoc(doc(admin(), 'members/m2')));
  });
  test('secrets: nobody but the admin can read or write', async () => {
    await assertFails(getDoc(doc(await member(), 'secrets/invite')));
    await assertFails(getDoc(doc(outsider(), 'secrets/invite')));
    await assertFails(getDoc(doc(nobody(), 'secrets/invite')));
    await assertFails(getDoc(doc(otherGoogle(), 'secrets/invite')));
    await assertFails(setDoc(doc(await member(), 'secrets/invite'), { code: 'MINE' }));
    await assertSucceeds(getDoc(doc(admin(), 'secrets/invite')));
    await assertSucceeds(setDoc(doc(admin(), 'secrets/invite'), { code: 'ABCDEFGH23' }));
  });
});

describe('payments', () => {
  test('nobody but the admin can read', async () => {
    await setConfig(OPEN);
    const db = await member();
    await setDoc(doc(db, 'payments/b1'), payment());
    await assertFails(getDoc(doc(db, 'payments/b1')));
    await assertFails(getDocs(collection(db, 'payments')));
    await assertFails(getDoc(doc(nobody(), 'payments/b1')));
    await assertSucceeds(getDocs(collection(admin(), 'payments')));
  });
  test('members create before the deadline; not after; not with extra fields; outsiders never', async () => {
    await setConfig(OPEN);
    const db = await member();
    await assertSucceeds(setDoc(doc(db, 'payments/b1'), payment()));
    await assertFails(setDoc(doc(db, 'payments/b2'), payment({ picks })));
    await assertFails(setDoc(doc(db, 'payments/b3'), payment({ venmo: '' })));
    await assertFails(setDoc(doc(outsider(), 'payments/b5'), payment()));
    await setConfig(LOCKED);
    await assertFails(setDoc(doc(db, 'payments/b4'), payment()));
  });
  test('venmo cannot change on update; outsiders cannot update', async () => {
    await setConfig(OPEN);
    const db = await member();
    await setDoc(doc(db, 'payments/b1'), payment());
    await assertSucceeds(setDoc(doc(db, 'payments/b1'), payment({ name: 'Pat D.' })));
    await assertFails(setDoc(doc(db, 'payments/b1'), payment({ venmo: '@someone-else' })));
    await assertFails(setDoc(doc(outsider(), 'payments/b1'), payment({ name: 'X' })));
  });
});

describe('config and official', () => {
  test('anyone can read; only the verified admin email can write', async () => {
    await setConfig(OPEN);
    await assertSucceeds(getDoc(doc(nobody(), 'config/main')));
    await assertSucceeds(getDoc(doc(nobody(), 'official/main')));
    for (const path of ['config/main', 'official/main']) {
      await assertFails(setDoc(doc(await member(), path), { x: 1 }));
      await assertFails(setDoc(doc(nobody(), path), { x: 1 }));
      await assertFails(setDoc(doc(otherGoogle(), path), { x: 1 }));
      await assertFails(setDoc(doc(env.authenticatedContext('u3', { email: ADMIN.email, email_verified: false }).firestore(), path), { x: 1 }));
    }
    await assertSucceeds(setDoc(doc(admin(), 'config/main'), { teams, deadline: Timestamp.fromMillis(Date.now() + OPEN), updatedAt: serverTimestamp() }));
    await assertSucceeds(setDoc(doc(admin(), 'official/main'), { picks: { r89: 8 }, finalTotal: null, updatedAt: serverTimestamp() }));
    await assertSucceeds(deleteDoc(doc(admin(), 'config/main')));     // "Reset field"
    await assertSucceeds(deleteDoc(doc(admin(), 'official/main')));
  });
});

describe('chat', () => {
  test('members (and the admin) can post and read; outsiders and signed-out visitors cannot read', async () => {
    await assertSucceeds(addDoc(collection(await member(), 'chat'), chat()));
    await assertSucceeds(addDoc(collection(admin(), 'chat'), chat({ author: 'Commissioner' })));
    await assertSucceeds(getDocs(collection(await member(), 'chat')));
    await assertSucceeds(getDocs(collection(admin(), 'chat')));
    await assertFails(getDocs(collection(outsider(), 'chat')));
    await assertFails(getDocs(collection(nobody(), 'chat')));
    await assertFails(addDoc(collection(outsider(), 'chat'), chat()));
  });
  test('rejects bad messages', async () => {
    const db = await member();
    await assertFails(addDoc(collection(nobody(), 'chat'), chat()));
    await assertFails(addDoc(collection(db, 'chat'), chat({ text: 'x'.repeat(281) })));
    await assertFails(addDoc(collection(db, 'chat'), chat({ text: '' })));
    await assertFails(addDoc(collection(db, 'chat'), chat({ author: '' })));
    await assertFails(addDoc(collection(db, 'chat'), chat({ author: 'x'.repeat(41) })));
    await assertFails(addDoc(collection(db, 'chat'), chat({ venmo: '@pat' })));
    await assertFails(addDoc(collection(db, 'chat'), chat({ ts: Timestamp.now() })));
    await assertSucceeds(addDoc(collection(db, 'chat'), chat({ text: 'x'.repeat(280) })));
  });
  test('no edits; only the admin deletes', async () => {
    const ref = doc(await member(), 'chat/m1');
    await setDoc(ref, chat());
    await assertFails(setDoc(ref, chat({ text: 'edited' })));
    await assertFails(deleteDoc(ref));
    await assertFails(deleteDoc(doc(otherGoogle(), 'chat/m1')));
    await assertSucceeds(deleteDoc(doc(admin(), 'chat/m1')));
  });
});
