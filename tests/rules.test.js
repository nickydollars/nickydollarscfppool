// Firestore security-rules tests. Run with `npm test` (starts the emulators).
import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, query, where, writeBatch, serverTimestamp, Timestamp } from 'firebase/firestore';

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
  await seed(db => setDoc(doc(db, 'members', uid), { code: CODE, invitedBy: 'admin', ts: Timestamp.now() }));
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

describe('picks open only when the launch time has passed AND the field is saved', () => {
  test('launch passed but no field: no bracket or payment writes; field saved: allowed; deadline still closes', async () => {
    await setLaunch(-60e3);                                     // launch time passed, config/main not saved yet
    const db = await member();
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket()));
    await assertFails(setDoc(doc(db, 'payments/b1'), payment()));
    await setConfig(OPEN);                                      // the admin presses Save Field
    await assertSucceeds(setDoc(doc(db, 'brackets/b1'), bracket()));
    await assertSucceeds(setDoc(doc(db, 'payments/b1'), payment()));
    await setLaunch(3600e3);                                    // field saved but launch time in the future: still closed
    await assertFails(setDoc(doc(db, 'brackets/b2'), bracket({ slot: 2 })));
    await setLaunch(-60e3); await setConfig(LOCKED);            // after the deadline: closed again
    await assertFails(setDoc(doc(db, 'brackets/b3'), bracket({ slot: 3 })));
  });
});

describe('invite + members', () => {
  test('joining with the current code works; wrong code, no invite, other uid, extra keys, bad ts are denied', async () => {
    const db = authed('new1');
    await assertFails(setDoc(doc(db, 'members/new1'), { code: 'WRONGCODE1', invitedBy: 'admin', ts: serverTimestamp() }));
    await assertFails(setDoc(doc(db, 'members/someone-else'), { code: CODE, invitedBy: 'admin', ts: serverTimestamp() }));
    await assertFails(setDoc(doc(db, 'members/new1'), { code: CODE, invitedBy: 'admin', ts: serverTimestamp(), admin: true }));
    await assertFails(setDoc(doc(db, 'members/new1'), { code: CODE, invitedBy: 'admin', ts: Timestamp.now() }));
    await assertFails(setDoc(doc(nobody(), 'members/new1'), { code: CODE, invitedBy: 'admin', ts: serverTimestamp() }));
    await assertSucceeds(setDoc(doc(db, 'members/new1'), { code: CODE, invitedBy: 'admin', ts: serverTimestamp() }));
    await seed(d => deleteDoc(doc(d, 'secrets/invite')));
    await assertFails(setDoc(doc(authed('new2'), 'members/new2'), { code: CODE, invitedBy: 'admin', ts: serverTimestamp() }));
  });
  test('rotating the code blocks new joins but keeps existing members', async () => {
    const old = await member('m-old');
    await seed(d => setDoc(doc(d, 'secrets/invite'), { code: 'NEWCODE234' }));
    await assertFails(setDoc(doc(authed('late'), 'members/late'), { code: CODE, invitedBy: 'admin', ts: serverTimestamp() }));
    await assertSucceeds(setDoc(doc(authed('late2'), 'members/late2'), { code: 'NEWCODE234', invitedBy: 'admin', ts: serverTimestamp() }));
    await assertSucceeds(getDocs(collection(old, 'chat')));
  });
  test('members can read only their own member doc; no edits; only admin lists/deletes', async () => {
    const db = await member('m1');
    await member('m2');
    await assertSucceeds(getDoc(doc(db, 'members/m1')));
    await assertSucceeds(getDoc(doc(outsider('x9'), 'members/x9')));   // checking "am I a member?" (doc missing)
    await assertFails(getDoc(doc(db, 'members/m2')));
    await assertFails(getDocs(collection(db, 'members')));
    await assertFails(setDoc(doc(db, 'members/m1'), { code: CODE, invitedBy: 'admin', ts: serverTimestamp() }));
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

describe('payments: paid flag (admin only)', () => {
  test('the admin marks paid / unpaid, including on a bracket with no payment doc yet', async () => {
    await setConfig(OPEN);
    await setDoc(doc(await member(), 'payments/b1'), payment());
    await assertSucceeds(setDoc(doc(admin(), 'payments/b1'), { paid: true, paidAt: serverTimestamp() }, { merge: true }));
    await assertSucceeds(setDoc(doc(admin(), 'payments/b1'), { paid: false, paidAt: null }, { merge: true }));
    await assertSucceeds(setDoc(doc(admin(), 'payments/no-doc-yet'), { paid: true, paidAt: serverTimestamp() }, { merge: true }));
  });
  test('members can never read payments, mark themselves paid, change paid/paidAt, or delete', async () => {
    await setConfig(OPEN);
    const db = await member();
    await assertFails(setDoc(doc(db, 'payments/b1'), payment({ paid: true })));                       // create with paid
    await setDoc(doc(db, 'payments/b1'), payment());
    await assertFails(setDoc(doc(db, 'payments/b1'), { paid: true }, { merge: true }));
    await seed(d => setDoc(doc(d, 'payments/b1'), { paid: true, paidAt: Timestamp.now() }, { merge: true }));
    await assertFails(setDoc(doc(db, 'payments/b1'), { paid: false }, { merge: true }));
    await assertFails(setDoc(doc(db, 'payments/b1'), { paidAt: Timestamp.now() }, { merge: true }));
    await assertFails(setDoc(doc(db, 'payments/b1'), payment()));                                      // full overwrite would drop paid
    await assertFails(getDoc(doc(db, 'payments/b1')));
    await assertFails(getDocs(collection(db, 'payments')));
    await assertFails(getDocs(query(collection(db, 'payments'), where('paid', '==', true))));
    await assertFails(deleteDoc(doc(db, 'payments/b1')));
    await assertFails(setDoc(doc(outsider(), 'payments/b9'), payment()));
  });
  test('a member re-saving keeps the admin\'s paid flag (merge write passes paid/paidAt through unchanged)', async () => {
    await setConfig(OPEN);
    const db = await member();
    await setDoc(doc(db, 'payments/b1'), payment());
    await seed(d => setDoc(doc(d, 'payments/b1'), { paid: true, paidAt: Timestamp.now() }, { merge: true }));
    await assertSucceeds(setDoc(doc(db, 'payments/b1'), payment({ name: 'Pat D.' }), { merge: true }));
    let after; await seed(async d => { after = (await getDoc(doc(d, 'payments/b1'))).data(); });
    assert.equal(after.paid, true);
    assert.equal(after.name, 'Pat D.');
  });
});

describe('brackets before lock: no browsing other people\'s brackets', () => {
  test('members cannot list, filter or query brackets before lock (only an exact id can be fetched)', async () => {
    await setConfig(OPEN);
    await setDoc(doc(await member('m1'), 'brackets/b1'), bracket());
    const other = await member('m2');
    await assertFails(getDocs(collection(other, 'brackets')));
    await assertFails(getDocs(query(collection(other, 'brackets'), where('name', '==', 'Pat Doe'))));
    await assertFails(getDocs(query(collection(other, 'brackets'), where('slot', '==', 1))));
    await assertFails(getDoc(doc(outsider(), 'brackets/b1')));
    // Known limit, by design: an exact id (SHA-256 of a Venmo handle + slot) can be fetched by any member, so
    // Find My Brackets works on a new phone. Knowing the id means knowing that person's handle.
    await assertSucceeds(getDoc(doc(other, 'brackets/b1')));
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
  test('before entries open: joined members can read and post; signed-out visitors and non-members cannot read', async () => {
    await setConfig(OPEN); await setLaunch(3 * 86400e3);    // launch is days away
    const db = await member('early');
    await assertSucceeds(addDoc(collection(db, 'chat'), chat({ text: 'early trash talk' })));
    await assertSucceeds(getDocs(query(collection(db, 'chat'))));
    await assertFails(getDocs(collection(nobody(), 'chat')));
    await assertFails(getDocs(collection(outsider('o5'), 'chat')));
    await assertFails(addDoc(collection(outsider('o5'), 'chat'), chat()));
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

// ---------------------------------------------------------------------------------------------
// Member-made single-use invite codes
// ---------------------------------------------------------------------------------------------
async function makeCode(db, uid, code, n) {
  const b = writeBatch(db);
  b.update(doc(db, 'members', uid), { codesMade: n });
  b.set(doc(db, 'codes', code), { owner: uid, n, ts: serverTimestamp() });
  return b.commit();
}
async function redeem(db, uid, code, owner) {
  const b = writeBatch(db);
  b.set(doc(db, 'members', uid), { code, invitedBy: owner, ts: serverTimestamp() });
  b.update(doc(db, 'codes', code), { usedBy: uid, usedAt: serverTimestamp() });
  return b.commit();
}
const setSettings = data => seed(d => setDoc(doc(d, 'config/settings'), data));

describe('member invite codes', () => {
  test('a member makes a code (counter + code in one batch); non-members and signed-out users cannot', async () => {
    const db = await member('m1');
    await assertSucceeds(makeCode(db, 'm1', 'AAAABBBBCCCC', 1));
    await assertFails(makeCode(outsider('o1'), 'o1', 'DDDDEEEEFFFF', 1));
    await assertFails(setDoc(doc(nobody(), 'codes/GGGGHHHHJJJJ'), { owner: 'x', n: 1, ts: serverTimestamp() }));
  });
  test('code creation must bump the counter by exactly one and match n; no codes for someone else', async () => {
    const db = await member('m1');
    await assertFails(setDoc(doc(db, 'codes/AAAABBBBCCCC'), { owner: 'm1', n: 1, ts: serverTimestamp() }));   // no counter bump
    await assertFails(makeCode(db, 'm1', 'AAAABBBBCCCC', 2));                                                 // skips a number
    const b = writeBatch(db);
    b.update(doc(db, 'members', 'm1'), { codesMade: 1 });
    b.set(doc(db, 'codes', 'AAAABBBBCCCC'), { owner: 'm2', n: 1, ts: serverTimestamp() });
    await assertFails(b.commit());
    await assertFails(makeCode(db, 'm1', 'short', 1));                                                         // too short / bad chars
    await assertFails(updateDoc(doc(db, 'members', 'm1'), { codesMade: 2 }));                                  // +2
    await assertFails(updateDoc(doc(db, 'members', 'm1'), { invitedBy: 'someone' }));                          // other fields
  });
  test('cap: default 10; admin can lower it; raising it later applies to existing members', async () => {
    const db = await member('m1');
    for (let n = 1; n <= 10; n++) await assertSucceeds(makeCode(db, 'm1', 'CAPCODE' + String(n).padStart(5, '0'), n));
    await assertFails(makeCode(db, 'm1', 'CAPCODE00011', 11));
    await setSettings({ memberInviteCap: 12 });
    await assertSucceeds(makeCode(db, 'm1', 'CAPCODE00011', 11));
    const db2 = await member('m2');
    await setSettings({ memberInviteCap: 1 });
    await assertSucceeds(makeCode(db2, 'm2', 'LOWCAP000001', 1));
    await assertFails(makeCode(db2, 'm2', 'LOWCAP000002', 2));
  });
  test('redeeming: works once; records invitedBy; second redemption denied', async () => {
    const owner = await member('m1');
    await makeCode(owner, 'm1', 'SINGLEUSE001', 1);
    await assertSucceeds(redeem(authed('j1'), 'j1', 'SINGLEUSE001', 'm1'));
    let joined; await seed(async d => { joined = (await getDoc(doc(d, 'members/j1'))).data(); });
    assert.equal(joined.invitedBy, 'm1');
    await assertFails(redeem(authed('j2'), 'j2', 'SINGLEUSE001', 'm1'));
  });
  test('concurrent redemption of one code: exactly one succeeds', async () => {
    const owner = await member('m1');
    await makeCode(owner, 'm1', 'RACECODE0001', 1);
    const results = await Promise.allSettled([1, 2, 3].map(i => redeem(authed('r' + i), 'r' + i, 'RACECODE0001', 'm1')));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, JSON.stringify(results.map(r => r.status)));
    let members; await seed(async d => { members = (await getDocs(collection(d, 'members'))).docs.map(x => x.id); });
    assert.equal(members.filter(id => id.startsWith('r')).length, 1);
  });
  test('redemption must do both halves, name the right inviter, and not reuse an existing membership', async () => {
    const owner = await member('m1');
    await makeCode(owner, 'm1', 'HALFHALF0001', 1);
    const j = authed('j1');
    await assertFails(setDoc(doc(j, 'members/j1'), { code: 'HALFHALF0001', invitedBy: 'm1', ts: serverTimestamp() }));   // code not marked
    await assertFails(updateDoc(doc(j, 'codes/HALFHALF0001'), { usedBy: 'j1', usedAt: serverTimestamp() }));             // no membership
    await assertFails(redeem(j, 'j1', 'HALFHALF0001', 'm2'));                                                            // wrong inviter
    await assertFails(redeem(owner, 'm1', 'HALFHALF0001', 'm1'));                                                        // owner can't use own code
    await assertFails(redeem(j, 'j1', 'NOSUCHCODE01', 'm1'));                                                            // unknown code
    await seed(d => deleteDoc(doc(d, 'members/m1')));                                                                   // inviter removed
    await assertFails(redeem(j, 'j1', 'HALFHALF0001', 'm1'));
  });
  test('codes are readable only by their owner and the admin', async () => {
    const owner = await member('m1');
    await makeCode(owner, 'm1', 'PRIVATE00001', 1);
    await assertSucceeds(getDoc(doc(owner, 'codes/PRIVATE00001')));
    await assertSucceeds(getDocs(query(collection(owner, 'codes'), where('owner', '==', 'm1'))));
    const other = await member('m2');
    await assertFails(getDoc(doc(other, 'codes/PRIVATE00001')));
    await assertFails(getDocs(query(collection(other, 'codes'), where('owner', '==', 'm1'))));
    await assertFails(getDocs(collection(other, 'codes')));
    await assertFails(getDoc(doc(outsider(), 'codes/PRIVATE00001')));
    await assertFails(getDoc(doc(nobody(), 'codes/PRIVATE00001')));
    await assertSucceeds(getDocs(collection(admin(), 'codes')));
  });
  test('members cannot read or list other members', async () => {
    const m1 = await member('m1'); await member('m2');
    await assertFails(getDoc(doc(m1, 'members/m2')));
    await assertFails(getDocs(collection(m1, 'members')));
  });
  test('paused member invites deny making and redeeming codes; the master code still works', async () => {
    const owner = await member('m1');
    await makeCode(owner, 'm1', 'PAUSE0000001', 1);
    await setSettings({ memberInvitesPaused: true });
    await assertFails(makeCode(owner, 'm1', 'PAUSE0000002', 2));
    await assertFails(redeem(authed('j1'), 'j1', 'PAUSE0000001', 'm1'));
    await assertSucceeds(setDoc(doc(authed('j2'), 'members/j2'), { code: CODE, invitedBy: 'admin', ts: serverTimestamp() }));
    await setSettings({ memberInvitesPaused: false });
    await assertSucceeds(redeem(authed('j1'), 'j1', 'PAUSE0000001', 'm1'));
  });
  test('"stop member invites at the deadline" applies only after lock', async () => {
    const owner = await member('m1');
    await setSettings({ stopInvitesAtDeadline: true });
    await setConfig(OPEN);
    await assertSucceeds(makeCode(owner, 'm1', 'DEADLINE0001', 1));
    await setConfig(LOCKED);
    await assertFails(makeCode(owner, 'm1', 'DEADLINE0002', 2));
    await assertFails(redeem(authed('j1'), 'j1', 'DEADLINE0001', 'm1'));
    await setSettings({ stopInvitesAtDeadline: false });
    await assertSucceeds(redeem(authed('j1'), 'j1', 'DEADLINE0001', 'm1'));
  });
  test('master code: the older page shape (no invitedBy) is still accepted; a member code cannot pose as the master', async () => {
    await assertSucceeds(setDoc(doc(authed('legacy'), 'members/legacy'), { code: CODE, ts: serverTimestamp() }));
    await assertFails(setDoc(doc(authed('legacy2'), 'members/legacy2'), { code: 'WRONGCODE1', ts: serverTimestamp() }));
    const owner = await member('m1');
    await makeCode(owner, 'm1', 'NOTMASTER001', 1);
    await assertFails(setDoc(doc(authed('j9'), 'members/j9'), { code: 'NOTMASTER001', invitedBy: 'admin', ts: serverTimestamp() }));
    await assertFails(setDoc(doc(authed('j8'), 'members/j8'), { code: 'NOTMASTER001', ts: serverTimestamp() }));
  });
  test('config/settings: public read, admin-only write', async () => {
    await assertSucceeds(getDoc(doc(nobody(), 'config/settings')));
    await assertFails(setDoc(doc(await member(), 'config/settings'), { memberInviteCap: 99 }));
    await assertSucceeds(setDoc(doc(admin(), 'config/settings'), { memberInviteCap: 10, memberInvitesPaused: false }));
  });
});

describe('early joining: before opensAt', () => {
  const FUTURE = 3 * 86400e3;
  test('(a) joining with the master code works before opensAt', async () => {
    await setConfig(OPEN); await setLaunch(FUTURE);
    await assertSucceeds(setDoc(doc(authed('early1'), 'members/early1'), { code: CODE, invitedBy: 'admin', ts: serverTimestamp() }));
  });
  test('(b) making a code and joining with a member code both work before opensAt', async () => {
    await setConfig(OPEN); await setLaunch(FUTURE);
    const owner = await member('m1');
    await assertSucceeds(makeCode(owner, 'm1', 'EARLYCODE001', 1));
    await assertSucceeds(redeem(authed('early2'), 'early2', 'EARLYCODE001', 'm1'));
  });
  test('(c) members cannot create or edit a bracket or a payment before opensAt (admin still can)', async () => {
    await setConfig(OPEN);
    const db = await member('m1');
    await setDoc(doc(db, 'brackets/b1'), bracket());          // saved while entries were open…
    await setDoc(doc(db, 'payments/b1'), payment());
    await setLaunch(FUTURE);                                    // …then the launch moved into the future
    await assertFails(setDoc(doc(db, 'brackets/b2'), bracket({ slot: 2 })));
    await assertFails(setDoc(doc(db, 'brackets/b1'), bracket({ tiebreak: 60 })));
    await assertFails(setDoc(doc(db, 'payments/b2'), payment({ slot: 2, bracketId: 'b2' })));
    await assertFails(setDoc(doc(db, 'payments/b1'), payment({ name: 'Edited' }), { merge: true }));
    await assertSucceeds(setDoc(doc(admin(), 'brackets/b3'), bracket()));
  });
  test('(d) a visitor with no code (or a made-up one) cannot become a member before opensAt', async () => {
    await setConfig(OPEN); await setLaunch(FUTURE);
    await assertFails(setDoc(doc(authed('x1'), 'members/x1'), { code: 'NOTACODE12', invitedBy: 'admin', ts: serverTimestamp() }));
    await assertFails(setDoc(doc(authed('x2'), 'members/x2'), { code: 'NOTACODE12', invitedBy: 'someone', ts: serverTimestamp() }));
    await assertFails(setDoc(doc(nobody(), 'members/x3'), { code: CODE, invitedBy: 'admin', ts: serverTimestamp() }));
  });
  test('(e) cap, pause and stop-at-deadline still block member invites before opensAt', async () => {
    await setConfig(OPEN); await setLaunch(FUTURE);
    const owner = await member('m1');
    await setSettings({ memberInviteCap: 1 });
    await assertSucceeds(makeCode(owner, 'm1', 'CAPEARLY0001', 1));
    await assertFails(makeCode(owner, 'm1', 'CAPEARLY0002', 2));                      // cap reached: no more codes to hand out
    await setSettings({ memberInviteCap: 1, memberInvitesPaused: true });
    await assertFails(redeem(authed('j1'), 'j1', 'CAPEARLY0001', 'm1'));              // paused
    await setSettings({ memberInviteCap: 1, stopInvitesAtDeadline: true });
    await setConfig(LOCKED);
    await assertFails(redeem(authed('j1'), 'j1', 'CAPEARLY0001', 'm1'));              // past the entry deadline
    await setSettings({ memberInviteCap: 1 });
    await assertSucceeds(redeem(authed('j1'), 'j1', 'CAPEARLY0001', 'm1'));
  });
});

describe('invite requests (public "Want in?" form)', () => {
  const req = (over = {}) => ({ name: 'Jamie Fox', phone: '4045551234', referrer: 'Nick', ts: serverTimestamp(), contacted: false, ...over });
  test('a signed-in visitor (anonymous) can create exactly one valid request under their own uid', async () => {
    const v = authed('v1');
    await assertSucceeds(setDoc(doc(v, 'inviteRequests/v1'), req()));
    await assertFails(setDoc(doc(v, 'inviteRequests/v1'), req({ name: 'Second Try' })));   // no overwrite / update
    await assertFails(setDoc(doc(v, 'inviteRequests/v2'), req()));                          // someone else's id
    await assertFails(setDoc(doc(nobody(), 'inviteRequests/x'), req()));                    // not signed in
  });
  test('strict validation: keys, lengths, phone format, server ts, contacted=false', async () => {
    const v = authed('v1'), r = doc(v, 'inviteRequests/v1');
    await assertFails(setDoc(r, req({ website: 'http://spam' })));           // honeypot / extra field
    await assertFails(setDoc(r, req({ admin: true })));
    const { referrer, ...noRef } = req(); await assertFails(setDoc(r, noRef));
    for (const name of ['J', 'x'.repeat(61), 42]) await assertFails(setDoc(r, req({ name })));
    for (const referrer of ['N', 'x'.repeat(61), null]) await assertFails(setDoc(r, req({ referrer })));
    for (const phone of ['(404) 555-1234', '404555123', '40455512345', '14045551234', '1045551234', '40455512AB', 4045551234])
      await assertFails(setDoc(r, req({ phone })));
    await assertFails(setDoc(r, req({ ts: Timestamp.now() })));
    await assertFails(setDoc(r, req({ contacted: true })));
    await assertSucceeds(setDoc(r, req()));
  });
  test('nobody but the admin can read, list, update or delete (not the author, members, outsiders, other Google accounts)', async () => {
    await assertSucceeds(setDoc(doc(authed('v1'), 'inviteRequests/v1'), req()));
    for (const db of [authed('v1'), await member('m1'), outsider('o9'), otherGoogle(), nobody()]) {
      await assertFails(getDoc(doc(db, 'inviteRequests/v1')));
      await assertFails(getDocs(collection(db, 'inviteRequests')));
      await assertFails(getDocs(query(collection(db, 'inviteRequests'), where('phone', '==', '4045551234'))));
      await assertFails(updateDoc(doc(db, 'inviteRequests/v1'), { contacted: true }));
      await assertFails(deleteDoc(doc(db, 'inviteRequests/v1')));
    }
  });
  test('the admin reads, lists, marks contacted and deletes', async () => {
    await assertSucceeds(setDoc(doc(authed('v1'), 'inviteRequests/v1'), req()));
    await assertSucceeds(getDocs(collection(admin(), 'inviteRequests')));
    await assertSucceeds(updateDoc(doc(admin(), 'inviteRequests/v1'), { contacted: true }));
    await assertSucceeds(deleteDoc(doc(admin(), 'inviteRequests/v1')));
  });
});

describe('leaderboard summary', () => {
  const row = { id: 'b1', name: 'Pat', bracketName: 'Chalk', champion: 'Team 1', pts: 4, max: 28, tiebreak: 54 };
  test('only the admin can write it (members, outsiders, other Google accounts, signed-out: denied)', async () => {
    await setConfig(LOCKED);
    for (const db of [await member(), outsider(), otherGoogle(), nobody()]) {
      await assertFails(setDoc(doc(db, 'leaderboard/main'), { updatedAt: serverTimestamp(), rows: [row] }));
      await assertFails(setDoc(doc(db, 'leaderboard/p2'), { rows: [] }));
    }
    await assertSucceeds(setDoc(doc(admin(), 'leaderboard/main'), { updatedAt: serverTimestamp(), rows: [row] }));
    await assertFails(updateDoc(doc(await member(), 'leaderboard/main'), { rows: [] }));
    await assertFails(deleteDoc(doc(await member(), 'leaderboard/main')));
  });
  test('members read it after lock only; outsiders never; admin always', async () => {
    await seed(d => setDoc(doc(d, 'leaderboard/main'), { rows: [row] }));
    await setConfig(OPEN);
    await assertFails(getDoc(doc(await member(), 'leaderboard/main')));
    await assertSucceeds(getDoc(doc(admin(), 'leaderboard/main')));
    await setConfig(LOCKED);
    await assertSucceeds(getDoc(doc(await member(), 'leaderboard/main')));
    await assertFails(getDoc(doc(outsider(), 'leaderboard/main')));
    await assertFails(getDoc(doc(nobody(), 'leaderboard/main')));
  });
});
