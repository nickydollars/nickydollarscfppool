// Firestore security-rules tests. Run with `npm test` (starts the emulators).
import { test, before, after, beforeEach, describe } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, serverTimestamp, Timestamp } from 'firebase/firestore';

const ADMIN = { email: 'nickydollars@gmail.com', email_verified: true };
let env;

const teams = Array.from({ length: 12 }, (_, i) => ({ seed: i + 1, name: 'Team ' + (i + 1), color: '#123456' }));
async function setConfig(deadlineOffsetMs) {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'config/main'),
    { teams, deadline: Timestamp.fromMillis(Date.now() + deadlineOffsetMs), updatedAt: Timestamp.now() }));
}
const OPEN = 24 * 3600e3, LOCKED = -60e3;
const anon = (uid = 'anon1') => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const nobody = () => env.unauthenticatedContext().firestore();
const admin = () => env.authenticatedContext('admin', ADMIN).firestore();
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
beforeEach(async () => { await env.clearFirestore(); });

describe('brackets', () => {
  test('anonymous can create a valid bracket before the deadline', async () => {
    await setConfig(OPEN);
    await assertSucceeds(setDoc(doc(anon(), 'brackets/b1'), bracket()));
  });
  test('bracketName and tiebreak are optional; tiebreak may be null', async () => {
    await setConfig(OPEN);
    await assertSucceeds(setDoc(doc(anon(), 'brackets/b1'), { name: 'Pat', slot: 1, picks, ts: serverTimestamp() }));
    await assertSucceeds(setDoc(doc(anon(), 'brackets/b2'), bracket({ tiebreak: null })));
  });
  test('cannot create after the deadline', async () => {
    await setConfig(LOCKED);
    await assertFails(setDoc(doc(anon(), 'brackets/b1'), bracket()));
  });
  test('cannot create before config/main exists', async () => {
    await assertFails(setDoc(doc(anon(), 'brackets/b1'), bracket()));
  });
  test('cannot create when not signed in', async () => {
    await setConfig(OPEN);
    await assertFails(setDoc(doc(nobody(), 'brackets/b1'), bracket()));
  });
  test('cannot write extra fields, including venmo', async () => {
    await setConfig(OPEN);
    await assertFails(setDoc(doc(anon(), 'brackets/b1'), bracket({ venmo: '@pat' })));
    await assertFails(setDoc(doc(anon(), 'brackets/b1'), bracket({ score: 999 })));
  });
  test('validation: name, slot, tiebreak, picks size, ts', async () => {
    await setConfig(OPEN);
    const db = anon();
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
  test('update keeps the slot and needs a fresh server ts', async () => {
    await setConfig(OPEN);
    const db = anon();
    await assertSucceeds(setDoc(doc(db, 'brackets/b1'), bracket()));
    await assertSucceeds(setDoc(doc(db, 'brackets/b1'), bracket({ tiebreak: 60 })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ slot: 2 })));
    await assertFails(updateDoc(doc(db, 'brackets/b1'), { tiebreak: 61 }));   // ts not refreshed
  });
  test('get by id works for anyone, any time', async () => {
    await setConfig(OPEN);
    await setDoc(doc(anon(), 'brackets/b1'), bracket());
    await assertSucceeds(getDoc(doc(nobody(), 'brackets/b1')));
    await assertSucceeds(getDoc(doc(nobody(), 'brackets/does-not-exist')));
    await setConfig(LOCKED);
    await assertSucceeds(getDoc(doc(anon('anon2'), 'brackets/b1')));
  });
  test('list is denied before the deadline, allowed after; admin can always list', async () => {
    await setConfig(OPEN);
    await assertFails(getDocs(collection(anon(), 'brackets')));
    await assertFails(getDocs(collection(nobody(), 'brackets')));
    await assertSucceeds(getDocs(collection(admin(), 'brackets')));
    await setConfig(LOCKED);
    await assertSucceeds(getDocs(collection(anon(), 'brackets')));
    await assertSucceeds(getDocs(collection(nobody(), 'brackets')));
  });
  test('only the admin can delete', async () => {
    await setConfig(OPEN);
    await setDoc(doc(anon(), 'brackets/b1'), bracket());
    await assertFails(deleteDoc(doc(anon(), 'brackets/b1')));
    await assertSucceeds(deleteDoc(doc(admin(), 'brackets/b1')));
  });
  test('admin can write after the deadline', async () => {
    await setConfig(LOCKED);
    await assertSucceeds(setDoc(doc(admin(), 'brackets/b1'), bracket()));
  });
});

describe('payments', () => {
  test('nobody but the admin can read', async () => {
    await setConfig(OPEN);
    await setDoc(doc(anon(), 'payments/b1'), payment());
    await assertFails(getDoc(doc(anon(), 'payments/b1')));
    await assertFails(getDocs(collection(anon(), 'payments')));
    await assertFails(getDoc(doc(nobody(), 'payments/b1')));
    await assertSucceeds(getDocs(collection(admin(), 'payments')));
  });
  test('create before the deadline; not after; not with extra fields', async () => {
    await setConfig(OPEN);
    await assertSucceeds(setDoc(doc(anon(), 'payments/b1'), payment()));
    await assertFails(setDoc(doc(anon(), 'payments/b2'), payment({ picks })));
    await assertFails(setDoc(doc(anon(), 'payments/b3'), payment({ venmo: '' })));
    await setConfig(LOCKED);
    await assertFails(setDoc(doc(anon(), 'payments/b4'), payment()));
  });
  test('venmo cannot change on update', async () => {
    await setConfig(OPEN);
    await setDoc(doc(anon(), 'payments/b1'), payment());
    await assertSucceeds(setDoc(doc(anon(), 'payments/b1'), payment({ name: 'Pat D.' })));
    await assertFails(setDoc(doc(anon(), 'payments/b1'), payment({ venmo: '@someone-else' })));
  });
});

describe('config and official', () => {
  test('anyone can read; only the verified admin email can write', async () => {
    await setConfig(OPEN);
    await assertSucceeds(getDoc(doc(nobody(), 'config/main')));
    await assertSucceeds(getDoc(doc(nobody(), 'official/main')));
    for (const path of ['config/main', 'official/main']) {
      await assertFails(setDoc(doc(anon(), path), { x: 1 }));
      await assertFails(setDoc(doc(nobody(), path), { x: 1 }));
      await assertFails(setDoc(doc(env.authenticatedContext('u2', { email: 'someone@gmail.com', email_verified: true }).firestore(), path), { x: 1 }));
      await assertFails(setDoc(doc(env.authenticatedContext('u3', { email: ADMIN.email, email_verified: false }).firestore(), path), { x: 1 }));
    }
    await assertSucceeds(setDoc(doc(admin(), 'config/main'), { teams, deadline: Timestamp.fromMillis(Date.now() + OPEN), updatedAt: serverTimestamp() }));
    await assertSucceeds(setDoc(doc(admin(), 'official/main'), { picks: { r89: 8 }, finalTotal: null, updatedAt: serverTimestamp() }));
  });
});

describe('chat', () => {
  test('signed-in users can post a valid message; anyone can read', async () => {
    await assertSucceeds(addDoc(collection(anon(), 'chat'), chat()));
    await assertSucceeds(getDocs(collection(nobody(), 'chat')));
  });
  test('rejects bad messages', async () => {
    const db = anon();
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
    const ref = doc(anon(), 'chat/m1');
    await setDoc(ref, chat());
    await assertFails(setDoc(ref, chat({ text: 'edited' })));
    await assertFails(deleteDoc(ref));
    await assertFails(deleteDoc(doc(env.authenticatedContext('u2', { email: 'someone@gmail.com', email_verified: true }).firestore(), 'chat/m1')));
    await assertSucceeds(deleteDoc(doc(admin(), 'chat/m1')));
  });
});
