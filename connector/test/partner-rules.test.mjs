// Firestore rules tests for partner pages, run against Google's local
// emulator with made-up data:  npm run test:rules
// The owner shares Shopping with the partner. The partner has her own
// finances; the owner can see and edit them while he still shares with
// her. She can never reach his.
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, where, deleteField } from 'firebase/firestore';

const OWNER = 'owner1', HER = 'her1', OTHER = 'other1';
const google = (email) => ({ firebase: { sign_in_provider: 'google.com' }, email, email_verified: true });

let env;
before(async () => {
    env = await initializeTestEnvironment({
        projectId: 'demo-finance',
        firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 }
    });
});
after(async () => { await env.cleanup(); });

beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'users', OWNER), { currentYear: 2026 });
        await setDoc(doc(db, 'users', OWNER, 'years', '2026'), { json: '{"his":1}', rev: 1 });
        await setDoc(doc(db, 'shared', OWNER), { owner: OWNER, members: ['her@example.com'], json: '{}', rev: 1 });
        await setDoc(doc(db, 'members', 'her@example.com'), { owner: OWNER, ownerName: 'Nic' });
        await setDoc(doc(db, 'users', HER, 'years', '2026'), { json: '{"hers":1}', rev: 1 });
    });
});

const owner = () => env.authenticatedContext(OWNER, google('nic@example.com')).firestore();
const her = () => env.authenticatedContext(HER, google('her@example.com')).firestore();
const other = () => env.authenticatedContext(OTHER, google('other@example.com')).firestore();
const link = (db, extra = {}) => setDoc(doc(db, 'users', HER), { partnerOwner: OWNER, email: 'her@example.com', name: 'Her', ...extra }, { merge: true });

// ---- before she links ----
test('Without her link, the owner can\'t see her years', async () => {
    await assertFails(getDoc(doc(owner(), 'users', HER, 'years', '2026')));
});

// ---- the link ----
test('She can link her pages to the owner who shares with her', async () => {
    await assertSucceeds(link(her()));
});
test('She can\'t link with someone else\'s email', async () => {
    await assertFails(link(her(), { email: 'other@example.com' }));
});
test('She can\'t link to someone who doesn\'t share with her', async () => {
    await assertFails(setDoc(doc(her(), 'users', HER), { partnerOwner: OTHER, email: 'her@example.com' }, { merge: true }));
});
test('An account that shares its own Shopping can\'t be linked as a partner', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'shared', HER), { owner: HER, members: ['nic@example.com'], json: '{}', rev: 1 });
    });
    await assertFails(link(her()));
});
test('An empty Shopping of her own (from signing in before being added) doesn\'t stop the link', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'shared', HER), { owner: HER, members: [], json: '{}', rev: 1 });
    });
    await assertSucceeds(link(her()));
    await assertSucceeds(getDoc(doc(owner(), 'users', HER, 'years', '2026')));
});
test('She can still save her own settings while linked, and unlink', async () => {
    await link(her());
    await assertSucceeds(setDoc(doc(her(), 'users', HER), { currentYear: 2027 }, { merge: true }));
    await assertSucceeds(updateDoc(doc(her(), 'users', HER), { partnerOwner: deleteField() }));
});

// ---- the owner, once linked ----
test('Once linked, the owner can find, read and edit her years', async () => {
    await link(her());
    const found = await assertSucceeds(getDocs(query(collection(owner(), 'users'), where('partnerOwner', '==', OWNER))));
    if (found.docs.map(d => d.id).join() !== HER) throw new Error('not found');
    await assertSucceeds(getDoc(doc(owner(), 'users', HER)));
    await assertSucceeds(getDocs(collection(owner(), 'users', HER, 'years')));
    await assertSucceeds(getDoc(doc(owner(), 'users', HER, 'years', '2026')));
    await assertSucceeds(setDoc(doc(owner(), 'users', HER, 'years', '2026'), { json: '{"hers":2}', rev: 2 }));
    await assertSucceeds(setDoc(doc(owner(), 'users', HER, 'years', '2027'), { json: '{}', rev: 1 }));
});
test('The owner can\'t delete her years or change her settings', async () => {
    await link(her());
    await assertFails(deleteDoc(doc(owner(), 'users', HER, 'years', '2026')));
    await assertFails(setDoc(doc(owner(), 'users', HER), { currentYear: 2030 }, { merge: true }));
    await assertFails(updateDoc(doc(owner(), 'users', HER), { partnerOwner: deleteField() }));
});
test('Once he stops sharing with her, the owner loses access', async () => {
    await link(her());
    await env.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'shared', OWNER), { members: [] });
    });
    await assertFails(getDoc(doc(owner(), 'users', HER, 'years', '2026')));
    await assertFails(setDoc(doc(owner(), 'users', HER, 'years', '2026'), { json: '{}', rev: 9 }));
});
test('Nobody else can see her years, linked or not', async () => {
    await link(her());
    await assertFails(getDoc(doc(other(), 'users', HER, 'years', '2026')));
    await assertFails(getDoc(doc(other(), 'users', HER)));
    await assertFails(getDocs(query(collection(other(), 'users'), where('partnerOwner', '==', OWNER))));
});

// ---- his data stays his ----
test('She can never read or write his finances', async () => {
    await link(her());
    await assertFails(getDoc(doc(her(), 'users', OWNER)));
    await assertFails(getDoc(doc(her(), 'users', OWNER, 'years', '2026')));
    await assertFails(getDocs(collection(her(), 'users', OWNER, 'years')));
    await assertFails(setDoc(doc(her(), 'users', OWNER, 'years', '2026'), { json: '{}', rev: 2 }));
    await assertFails(setDoc(doc(her(), 'users', OWNER), { partnerOwner: HER, email: 'nic@example.com' }, { merge: true }));
});
test('She can\'t get at his finances by sharing back with him', async () => {
    // She makes her own share and adds him, then tries to link his account
    await assertSucceeds(setDoc(doc(her(), 'shared', HER), { owner: HER, members: ['nic@example.com'], json: '{}', rev: 1 }));
    await assertFails(getDoc(doc(her(), 'users', OWNER, 'years', '2026')));
    // Even if his own app linked him (it never does: he owns a share), his years stay closed
    await assertFails(setDoc(doc(owner(), 'users', OWNER), { partnerOwner: HER, email: 'nic@example.com' }, { merge: true }));
    await assertFails(getDoc(doc(her(), 'users', OWNER, 'years', '2026')));
});
test('His own access is unchanged', async () => {
    await assertSucceeds(getDoc(doc(owner(), 'users', OWNER, 'years', '2026')));
    await assertSucceeds(setDoc(doc(owner(), 'users', OWNER), { currentYear: 2027 }, { merge: true }));
    await assertSucceeds(setDoc(doc(owner(), 'users', OWNER, 'years', '2026'), { json: '{}', rev: 2 }));
});
