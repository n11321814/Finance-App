// Firestore rules tests for the Claude connector, run against Google's
// local emulator with made-up data:  npm run test:rules
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
    doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, writeBatch,
    increment, serverTimestamp
} from 'firebase/firestore';

const OWNER = 'owner1', BOT = 'bot1';
const google = (email) => ({ firebase: { sign_in_provider: 'google.com' }, email, email_verified: true });
const password = (email) => ({ firebase: { sign_in_provider: 'password' }, email });

let env;
before(async () => {
    env = await initializeTestEnvironment({
        projectId: 'demo-finance',
        firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 }
    });
});
after(async () => { await env.cleanup(); });

const CONFIG = { enabled: true, botUid: BOT, jobs: ['Avanale', 'Cinema', 'Thiess'], categories: ['Food', 'Bills', 'Car'], calCategories: ['Personal', 'Bayside Cinemas'] };
beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'users', OWNER), { name: 'Test' });
        await setDoc(doc(db, 'users', OWNER, 'years', '2026-27'), { json: '{"secret":1}', rev: 1 });
        await setDoc(doc(db, 'shared', OWNER), { owner: OWNER, members: ['partner@example.com'], json: '{}', rev: 1 });
        await setDoc(doc(db, 'connector', OWNER), CONFIG);
    });
});

const owner = () => env.authenticatedContext(OWNER, google('nic@example.com')).firestore();
const bot = () => env.authenticatedContext(BOT, password('bot@example.com')).firestore();
const otherBot = () => env.authenticatedContext('evil', password('evil@example.com')).firestore();
const stranger = () => env.authenticatedContext('stranger', google('stranger@example.com')).firestore();

const now = new Date();
const TODAY = `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}-${now.getUTCDate()}`;
const FP = 'a'.repeat(40), FP2 = 'b'.repeat(40);

// What the connector does for one request: count it, log it, and maybe add an entry
async function usage(db) {
    const s = await getDoc(doc(db, 'connector', OWNER, 'usage', TODAY));
    return s.exists() ? s.data() : { requests: 0, entries: 0 };
}
function shift(fp, extra = {}) {
    return { type: 'shift', status: 'pending', at: serverTimestamp(), fp, source: 'Deputy email', date: '2026-12-18',
        job: 'Cinema', hours: 5.5, ph: false, ...extra };
}
async function request(db, { entry = null, fp = FP, log = {}, usageDay = TODAY, extraWrites } = {}) {
    const u = await usage(db);
    const b = writeBatch(db);
    const uref = doc(db, 'connector', OWNER, 'usage', usageDay);
    const addEntry = !!entry;
    if (u.requests === 0) b.set(uref, { requests: 1, entries: addEntry ? 1 : 0 });
    else b.update(uref, { requests: increment(1), entries: increment(addEntry ? 1 : 0) });
    const r = u.requests + 1, e = u.entries + (addEntry ? 1 : 0);
    b.set(doc(db, 'connector', OWNER, 'log', `${TODAY}_r${r}`), {
        at: serverTimestamp(), tool: addEntry ? 'add_shift' : 'list_jobs', result: addEntry ? 'queued' : 'ok',
        reason: '', data: '{"job":"Cinema"}', ...log
    });
    if (addEntry) {
        const id = `${TODAY}_e${e}`;
        b.set(doc(db, 'connector', OWNER, 'pending', id), entry);
        b.set(doc(db, 'connector', OWNER, 'seen', fp), { entry: id, at: serverTimestamp() });
    }
    if (extraWrites) extraWrites(b, { r, e });
    return b.commit();
}

// ---- your finances stay out of reach -------------------------------------

test('owner can read and write their own finances', async () => {
    await assertSucceeds(getDoc(doc(owner(), 'users', OWNER, 'years', '2026-27')));
    await assertSucceeds(setDoc(doc(owner(), 'users', OWNER, 'years', '2026-27'), { json: '{}', rev: 2 }));
});

test('connector account cannot read or write finances, shopping or member records', async () => {
    const db = bot();
    await assertFails(getDoc(doc(db, 'users', OWNER)));
    await assertFails(getDoc(doc(db, 'users', OWNER, 'years', '2026-27')));
    await assertFails(getDocs(collection(db, 'users', OWNER, 'years')));
    await assertFails(setDoc(doc(db, 'users', OWNER, 'years', '2026-27'), { json: '{}', rev: 9 }));
    await assertFails(deleteDoc(doc(db, 'users', OWNER, 'years', '2026-27')));
    await assertFails(getDoc(doc(db, 'shared', OWNER)));
    await assertFails(setDoc(doc(db, 'users', BOT), { junk: 1 }));
    await assertFails(setDoc(doc(db, 'members', 'bot@example.com'), { owner: BOT }));
});

test('a stranger with Google sign-in sees nothing of the connector', async () => {
    const db = stranger();
    await assertFails(getDoc(doc(db, 'connector', OWNER)));
    await assertFails(getDocs(collection(db, 'connector', OWNER, 'pending')));
    await assertFails(getDocs(collection(db, 'connector', OWNER, 'log')));
});

test('another password account (not the saved connector ID) gets nothing', async () => {
    const db = otherBot();
    await assertFails(getDoc(doc(db, 'connector', OWNER)));
    await assertFails(request(db, { entry: shift(FP) }));
    await assertFails(request(db));
});

// ---- what the connector can do -----------------------------------------------

test('connector can read the settings but not change them or list anything', async () => {
    const db = bot();
    await assertSucceeds(getDoc(doc(db, 'connector', OWNER)));
    await assertFails(updateDoc(doc(db, 'connector', OWNER), { enabled: true }));
    await assertFails(updateDoc(doc(db, 'connector', OWNER), { botUid: 'x' }));
    await assertFails(getDocs(collection(db, 'connector')));
    await assertFails(getDocs(collection(db, 'connector', OWNER, 'pending')));
    await assertFails(getDocs(collection(db, 'connector', OWNER, 'log')));
    await assertFails(getDocs(collection(db, 'connector', OWNER, 'seen')));
});

test('connector can add an entry with its log line and count', async () => {
    await assertSucceeds(request(bot(), { entry: shift(FP) }));
    const s = await getDoc(doc(owner(), 'connector', OWNER, 'pending', `${TODAY}_e1`));
    assert.equal(s.data().hours, 5.5);
    assert.deepEqual(await usage(bot()), { requests: 1, entries: 1 });
});

test('connector can log a request without an entry', async () => {
    await assertSucceeds(request(bot()));
    await assertSucceeds(request(bot(), { log: { tool: 'add_expense', result: 'rejected', reason: 'Unknown category' } }));
});

test('connector cannot read, change or delete entries once added', async () => {
    const db = bot();
    await request(db, { entry: shift(FP) });
    const ref = doc(db, 'connector', OWNER, 'pending', `${TODAY}_e1`);
    await assertFails(getDoc(ref));
    await assertFails(updateDoc(ref, { status: 'approved' }));
    await assertFails(deleteDoc(ref));
    await assertFails(getDoc(doc(db, 'connector', OWNER, 'log', `${TODAY}_r1`)));
    await assertFails(deleteDoc(doc(db, 'connector', OWNER, 'log', `${TODAY}_r1`)));
    await assertFails(deleteDoc(doc(db, 'connector', OWNER, 'seen', FP)));
});

test('the same entry twice is refused, and the connector can tell', async () => {
    const db = bot();
    await assertSucceeds(request(db, { entry: shift(FP) }));
    await assertFails(request(db, { entry: shift(FP) }));
    const seen = await assertSucceeds(getDoc(doc(db, 'connector', OWNER, 'seen', FP)));
    assert.equal(seen.exists(), true);
    // The second attempt can still be logged as a duplicate
    await assertSucceeds(request(db, { log: { tool: 'add_shift', result: 'duplicate' } }));
});

test('entries are refused while the connector is switched off (logging still works)', async () => {
    await updateDoc(doc(owner(), 'connector', OWNER), { enabled: false });
    await assertFails(request(bot(), { entry: shift(FP) }));
    await assertSucceeds(request(bot(), { log: { tool: 'add_shift', result: 'off' } }));
});

test('every write must be counted', async () => {
    const db = bot();
    // A log line or entry with no count
    await assertFails(setDoc(doc(db, 'connector', OWNER, 'log', `${TODAY}_r1`),
        { at: serverTimestamp(), tool: 'list_jobs', result: 'ok', reason: '', data: '' }));
    const b = writeBatch(db);
    b.set(doc(db, 'connector', OWNER, 'pending', `${TODAY}_e1`), shift(FP));
    b.set(doc(db, 'connector', OWNER, 'seen', FP), { entry: `${TODAY}_e1`, at: serverTimestamp() });
    await assertFails(b.commit());
    // A count that skips ahead, or for another day
    await assertFails(setDoc(doc(db, 'connector', OWNER, 'usage', TODAY), { requests: 5, entries: 0 }));
    await assertFails(request(db, { usageDay: '2001-1-1' }));
});

test('one count can only cover one entry and one log line', async () => {
    const db = bot();
    await assertFails(request(db, {
        entry: shift(FP),
        extraWrites: (b, { e }) => {
            b.set(doc(db, 'connector', OWNER, 'pending', `${TODAY}_e${e + 1}`), shift(FP2));
            b.set(doc(db, 'connector', OWNER, 'seen', FP2), { entry: `${TODAY}_e${e + 1}`, at: serverTimestamp() });
        }
    }));
    await assertFails(request(db, {
        extraWrites: (b, { r }) => b.set(doc(db, 'connector', OWNER, 'log', `${TODAY}_r${r + 1}`),
            { at: serverTimestamp(), tool: 'list_jobs', result: 'ok', reason: '', data: '' })
    }));
});

test('daily caps: 50 entries and 200 requests', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'connector', OWNER, 'usage', TODAY), { requests: 60, entries: 50 });
    });
    await assertFails(request(bot(), { entry: shift(FP) }));
    await assertSucceeds(request(bot(), { log: { tool: 'add_shift', result: 'limit' } }));
    await env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'connector', OWNER, 'usage', TODAY), { requests: 200, entries: 10 });
    });
    await assertFails(request(bot()));
});

test('entries must be valid', async () => {
    const bad = [
        shift(FP, { job: 'Bunnings' }),                       // not one of your jobs
        shift(FP, { hours: 20 }),                             // too long
        shift(FP, { hours: 0 }),
        shift(FP, { hours: '5' }),                            // not a number
        shift(FP, { date: '18/12/2026' }),                    // wrong date format
        shift(FP, { note: 'BSB 064000 acct 12345678' }),      // account number
        shift(FP, { note: 'x'.repeat(101) }),                 // too long
        shift(FP, { balance: 1234 }),                         // field not allowed
        shift(FP, { status: 'approved' }),                    // must start pending
        shift(FP, { at: new Date('2020-01-01') }),            // time must be the server's
        { ...shift(FP), fp: 'nothex' },
        { type: 'expense', status: 'pending', at: serverTimestamp(), fp: FP, source: 'Email', date: '2026-12-18',
          amount: 25000, category: 'Food', description: 'Groceries', split: false },          // over the cap
        { type: 'expense', status: 'pending', at: serverTimestamp(), fp: FP, source: 'Email', date: '2026-12-18',
          amount: 50, category: 'Holidays', description: 'Groceries', split: false },          // unknown category
        { type: 'rate', status: 'pending', at: serverTimestamp(), fp: FP, source: 'Email', date: '2026-12-18',
          rate: 45, lender: 'Macquarie' },                                                     // silly rate
        { type: 'payslip', status: 'pending', at: serverTimestamp(), fp: FP, source: 'Email', date: '2026-12-18' }
    ];
    for (const entry of bad) {
        await assertFails(request(bot(), { entry }), JSON.stringify(entry));
    }
    const good = [
        { type: 'expense', status: 'pending', at: serverTimestamp(), fp: FP, source: 'amaysim email', date: '2026-12-18',
          amount: 75, category: 'Bills', description: 'NBN', split: true },
        { type: 'rate', status: 'pending', at: serverTimestamp(), fp: FP2, source: 'Macquarie email', date: '2026-12-18',
          rate: 5.79, lender: 'Macquarie' }
    ];
    await assertSucceeds(request(bot(), { entry: good[0], fp: FP }));
    await assertSucceeds(request(bot(), { entry: good[1], fp: FP2 }));
});

test('log lines must be short and free of account numbers', async () => {
    await assertFails(request(bot(), { log: { data: '{"description":"acct 12345678"}' } }));
    await assertFails(request(bot(), { log: { reason: 'x'.repeat(201) } }));
    await assertFails(request(bot(), { log: { tool: 'delete_everything' } }));
    await assertFails(request(bot(), { log: { extra: 1 } }));
});

test('your app can review, approve and tidy up', async () => {
    await request(bot(), { entry: shift(FP) });
    const db = owner();
    const list = await assertSucceeds(getDocs(collection(db, 'connector', OWNER, 'pending')));
    assert.equal(list.size, 1);
    await assertSucceeds(updateDoc(doc(db, 'connector', OWNER, 'pending', `${TODAY}_e1`), { status: 'approved' }));
    await assertSucceeds(getDocs(collection(db, 'connector', OWNER, 'log')));
    await assertSucceeds(deleteDoc(doc(db, 'connector', OWNER, 'log', `${TODAY}_r1`)));
    await assertSucceeds(updateDoc(doc(db, 'connector', OWNER), { enabled: false, jobs: ['Cinema'] }));
});

test('existing sharing still works for the partner', async () => {
    const partner = env.authenticatedContext('partner1', google('partner@example.com')).firestore();
    await assertSucceeds(getDoc(doc(partner, 'shared', OWNER)));
    await assertFails(getDoc(doc(partner, 'users', OWNER, 'years', '2026-27')));
    await assertFails(getDoc(doc(partner, 'connector', OWNER)));
});

test('calendar, shift change and sleep entries: valid ones in, bad ones out', async () => {
    const base = (fp, d) => ({ status: 'pending', at: serverTimestamp(), fp, source: 'Email', date: '2026-12-20', ...d });
    const good = [
        base('1'.repeat(40), { type: 'shift', job: 'Cinema', hours: 7, ph: false, start: '17:30', end: '00:30' }),
        base('2'.repeat(40), { type: 'shift_change', job: 'Cinema', removed: true }),
        base('3'.repeat(40), { type: 'shift_change', job: 'Cinema', removed: false, start: '18:00', end: '23:00', hours: 4.5 }),
        base('4'.repeat(40), { type: 'event', title: 'Dentist', start: '09:00', end: '10:00', category: 'Personal' }),
        base('5'.repeat(40), { type: 'event', title: 'Car service', start: '08:00', end: '09:00', category: '' }),
        base('6'.repeat(40), { type: 'sleep', wake: '06:15', bed: '23:00' }),
        base('7'.repeat(40), { type: 'sleep', bed: '00:30' })
    ];
    for (const entry of good) await assertSucceeds(request(bot(), { entry, fp: entry.fp }), JSON.stringify(entry));
    const bad = [
        base('8'.repeat(40), { type: 'shift', job: 'Cinema', hours: 7, ph: false, start: '17:30' }),           // start without end
        base('8'.repeat(40), { type: 'shift', job: 'Cinema', hours: 7, ph: false, start: '5pm', end: '11pm' }),
        base('8'.repeat(40), { type: 'shift_change', job: 'Bunnings', removed: true }),
        base('8'.repeat(40), { type: 'shift_change', job: 'Cinema', removed: 'yes' }),
        base('8'.repeat(40), { type: 'event', title: 'Dentist', start: '09:00', end: '10:00', category: 'Holidays' }),
        base('8'.repeat(40), { type: 'event', title: '', start: '09:00', end: '10:00', category: '' }),
        base('8'.repeat(40), { type: 'event', title: 'Ref 12345678', start: '09:00', end: '10:00', category: '' }),
        base('8'.repeat(40), { type: 'event', title: 'Dentist', start: '09:00', end: '10:00', category: '', partnerOnly: true }),
        base('8'.repeat(40), { type: 'sleep' }),                                                              // nothing to set
        base('8'.repeat(40), { type: 'sleep', bed: '25:00' }),
        base('8'.repeat(40), { type: 'sleep', bed: '23:00', partner: true })
    ];
    for (const entry of bad) await assertFails(request(bot(), { entry, fp: entry.fp }), JSON.stringify(entry));
});

test('the connector still can\'t touch the shared calendar itself', async () => {
    const db = bot();
    await assertFails(getDoc(doc(db, 'shared', OWNER)));
    await assertFails(updateDoc(doc(db, 'shared', OWNER), { calJson: '{}', calRev: 2 }));
});
