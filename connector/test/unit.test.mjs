// Unit tests for the connector's checks (no network):  npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    checkShift, checkExpense, checkRateChange, checkDate, cleanText, fingerprint,
    logData, logText, utcDayId, brisbaneToday
} from '../src/entries.js';
import { ipAllowed } from '../src/net.js';
import { isAllowed } from '../src/google.js';
import { runTool } from '../src/tools.js';
import { FirestoreError } from '../src/firestore.js';

const CONFIG = { enabled: true, jobs: ['Avanale', 'Cinema', 'Thiess'], categories: ['Food', 'Bills'] };
const TODAY = '2026-12-19';

test('dates: format, real days, and a sensible window', () => {
    assert.equal(checkDate('2026-12-18', TODAY), null);
    assert.match(checkDate('18/12/2026', TODAY), /look like/);
    assert.match(checkDate('2026-02-30', TODAY), /does not exist/);
    assert.match(checkDate('2026-01-01', TODAY), /days ago/);
    assert.match(checkDate('2027-03-01', TODAY), /days ahead/);
    assert.match(checkDate(20261218, TODAY), /look like/);
});

test('Brisbane day and the UTC counter day', () => {
    const t = new Date('2026-12-19T15:30:00Z');          // 1:30am Sunday in Brisbane
    assert.equal(brisbaneToday(t), '2026-12-20');
    assert.equal(utcDayId(t), '2026-12-19');
    assert.equal(utcDayId(new Date('2026-03-05T01:00:00Z')), '2026-3-5');
});

test('text: tidied, capped, and no account numbers', () => {
    assert.deepEqual(cleanText('  NBN\n bill ', 100), { value: 'NBN bill' });
    assert.ok(cleanText('x'.repeat(101), 100).error);
    assert.ok(cleanText('BSB 064-000 acct 1234 5678', 100).error);
    assert.ok(cleanText('Card 4111111111111111', 100).error);
    assert.ok(cleanText('Order 249-1234567-1234567', 100).error);
    assert.ok(cleanText(42, 100).error);
    assert.ok(cleanText('', 100, { required: true }).error);
    assert.deepEqual(cleanText('Amazon: 2 mirrors', 100), { value: 'Amazon: 2 mirrors' });
});

test('shifts', () => {
    const ok = checkShift({ job: 'Cinema', date: '2026-12-18', hours: 5.5, source: 'Deputy email' }, CONFIG, TODAY);
    assert.deepEqual(ok.entry, { type: 'shift', date: '2026-12-18', job: 'Cinema', hours: 5.5, ph: false, source: 'Deputy email' });
    assert.equal(checkShift({ job: 'Cinema', date: '2026-12-18', hours: 7.666 }, CONFIG, TODAY).entry.hours, 7.67);
    assert.equal(checkShift({ job: 'Cinema', date: '2026-12-18', hours: 6, public_holiday: true }, CONFIG, TODAY).entry.ph, true);
    assert.match(checkShift({ job: 'Bunnings', date: '2026-12-18', hours: 5 }, CONFIG, TODAY).error, /Job must be one of/);
    assert.ok(checkShift({ job: 'Cinema', date: '2026-12-18', hours: 17 }, CONFIG, TODAY).error);
    assert.ok(checkShift({ job: 'Cinema', date: '2026-12-18', hours: 0.1 }, CONFIG, TODAY).error);
    assert.ok(checkShift({ job: 'Cinema', date: '2026-12-18', hours: '5' }, CONFIG, TODAY).error);
    assert.ok(checkShift({ job: 'Cinema', date: '2026-12-18', hours: NaN }, CONFIG, TODAY).error);
    assert.ok(checkShift({ job: 'Cinema', date: '2026-12-18', hours: 5, public_holiday: 'yes' }, CONFIG, TODAY).error);
});

test('expenses', () => {
    const ok = checkExpense({ date: '2026-12-10', amount: 79.999, category: 'Bills', description: 'NBN bill', split: true }, CONFIG, TODAY);
    assert.equal(ok.entry.amount, 80);
    assert.equal(ok.entry.split, true);
    assert.ok(checkExpense({ date: '2026-12-10', amount: 0, category: 'Bills', description: 'x' }, CONFIG, TODAY).error);
    assert.ok(checkExpense({ date: '2026-12-10', amount: -5, category: 'Bills', description: 'x' }, CONFIG, TODAY).error);
    assert.ok(checkExpense({ date: '2026-12-10', amount: 20000.01, category: 'Bills', description: 'x' }, CONFIG, TODAY).error);
    assert.ok(checkExpense({ date: '2026-12-10', amount: 50, category: 'Holidays', description: 'x' }, CONFIG, TODAY).error);
    assert.ok(checkExpense({ date: '2026-12-10', amount: 50, category: 'Bills', description: '' }, CONFIG, TODAY).error);
});

test('rate changes', () => {
    const ok = checkRateChange({ date: '2026-12-20', rate: 5.789, lender: 'Macquarie' }, CONFIG, TODAY);
    assert.equal(ok.entry.rate, 5.79);
    assert.ok(checkRateChange({ date: '2026-12-20', rate: 45, lender: 'Macquarie' }, CONFIG, TODAY).error);
    assert.ok(checkRateChange({ date: '2026-12-20', rate: 5.5, lender: '' }, CONFIG, TODAY).error);
});

test('fingerprints: same entry, same print', async () => {
    const a = checkExpense({ date: '2026-12-10', amount: 80, category: 'Bills', description: 'NBN Bill' }, CONFIG, TODAY);
    const b = checkExpense({ date: '2026-12-10', amount: 80.0, category: 'Bills', description: 'nbn bill!' }, CONFIG, TODAY);
    const c = checkExpense({ date: '2026-12-11', amount: 80, category: 'Bills', description: 'NBN Bill' }, CONFIG, TODAY);
    assert.equal(await fingerprint(a.key), await fingerprint(b.key));
    assert.notEqual(await fingerprint(a.key), await fingerprint(c.key));
    assert.match(await fingerprint(a.key), /^[a-f0-9]{40}$/);
});

test('log text never keeps long numbers and stays short', () => {
    assert.equal(logData({ d: 'acct 12345678' }), '{"d":"acct #"}');
    assert.ok(logData({ d: 'x'.repeat(3000) }).length <= 1500);
    assert.ok(logText('y'.repeat(300)).length <= 200);
});

test('only Anthropic\'s network by default', () => {
    assert.equal(ipAllowed('160.79.104.10', '160.79.104.0/21'), true);
    assert.equal(ipAllowed('160.79.111.255', '160.79.104.0/21'), true);
    assert.equal(ipAllowed('160.79.112.1', '160.79.104.0/21'), false);
    assert.equal(ipAllowed('1.2.3.4', '160.79.104.0/21'), false);
    assert.equal(ipAllowed(null, '160.79.104.0/21'), false);
    assert.equal(ipAllowed('2600::1', '160.79.104.0/21'), false);
    assert.equal(ipAllowed('1.2.3.4', 'any'), true);
});

test('only the one verified Google account', () => {
    const env = { ALLOWED_EMAIL: 'Nic@Example.com' };
    assert.equal(isAllowed(env, { email: 'nic@example.com', email_verified: true, sub: '1' }), true);
    assert.equal(isAllowed(env, { email: 'nic@example.com', email_verified: false, sub: '1' }), false);
    assert.equal(isAllowed(env, { email: 'someone@example.com', email_verified: true, sub: '1' }), false);
    assert.equal(isAllowed({}, { email: 'nic@example.com', email_verified: true }), false);
    assert.equal(isAllowed({ ...env, ALLOWED_GOOGLE_SUB: '1' }, { email: 'nic@example.com', email_verified: true, sub: '2' }), false);
});

// A stand-in for Firestore that behaves like the rules for these tests
function fakeStore() {
    const docs = new Map();
    let failNext = 0;
    return {
        docs,
        failOnce() { failNext = 1; },
        async get(path) { return docs.has(path) ? structuredClone(docs.get(path)) : null; },
        usageWrite(day, current, addEntry) { return { kind: 'usage', day, current, addEntry }; },
        createWrite(path, fields) { return { kind: 'create', path, fields }; },
        async commit(writes) {
            if (failNext) { failNext = 0; throw new FirestoreError(400, 'FAILED_PRECONDITION'); }
            for (const w of writes) if (w.kind === 'create' && docs.has(w.path)) throw new FirestoreError(403, 'PERMISSION_DENIED');
            for (const w of writes) {
                if (w.kind === 'usage') {
                    const u = docs.get(`usage/${w.day}`) || { requests: 0, entries: 0 };
                    docs.set(`usage/${w.day}`, { requests: u.requests + 1, entries: u.entries + (w.addEntry ? 1 : 0) });
                } else docs.set(w.path, w.fields);
            }
        }
    };
}

const NOW = new Date('2026-12-19T02:00:00Z');
const day = utcDayId(NOW);

test('adding: queued once, then ignored as a duplicate, all logged', async () => {
    const fs = fakeStore();
    const input = { job: 'Cinema', date: '2026-12-18', hours: 5.5, source: 'Deputy' };
    const a = await runTool(fs, CONFIG, 'add_shift', input, NOW);
    assert.match(a.text, /Queued/);
    assert.equal(a.isError, false);
    const b = await runTool(fs, CONFIG, 'add_shift', input, NOW);
    assert.match(b.text, /Already sent/);
    assert.deepEqual(fs.docs.get(`usage/${day}`), { requests: 2, entries: 1 });
    assert.equal(fs.docs.get(`log/${day}_r1`).result, 'queued');
    assert.equal(fs.docs.get(`log/${day}_r2`).result, 'duplicate');
    assert.equal(fs.docs.get(`pending/${day}_e1`).hours, 5.5);
    assert.equal(fs.docs.get(`pending/${day}_e1`).status, 'pending');
});

test('adding: refused when off, invalid, or over the daily limit', async () => {
    const fs = fakeStore();
    const off = await runTool(fs, { ...CONFIG, enabled: false }, 'add_shift', { job: 'Cinema', date: '2026-12-18', hours: 5 }, NOW);
    assert.match(off.text, /switched off/);
    const bad = await runTool(fs, CONFIG, 'add_expense', { date: '2026-12-18', amount: 5, category: 'Nope', description: 'x' }, NOW);
    assert.match(bad.text, /Category must be/);
    assert.equal(fs.docs.get(`log/${day}_r1`).result, 'off');
    assert.equal(fs.docs.get(`log/${day}_r2`).result, 'rejected');
    fs.docs.set(`usage/${day}`, { requests: 10, entries: 50 });
    const lim = await runTool(fs, CONFIG, 'add_shift', { job: 'Cinema', date: '2026-12-17', hours: 5 }, NOW);
    assert.match(lim.text, /Daily limit/);
    fs.docs.set(`usage/${day}`, { requests: 200, entries: 1 });
    const lim2 = await runTool(fs, CONFIG, 'list_jobs', {}, NOW);
    assert.match(lim2.text, /Daily limit/);
});

test('lists return names only, and are logged', async () => {
    const fs = fakeStore();
    assert.equal((await runTool(fs, CONFIG, 'list_jobs', {}, NOW)).text, 'Avanale\nCinema\nThiess');
    assert.equal((await runTool(fs, CONFIG, 'list_expense_categories', {}, NOW)).text, 'Food\nBills');
    assert.equal(fs.docs.get(`log/${day}_r1`).tool, 'list_jobs');
});

test('a race for the same counter is retried', async () => {
    const fs = fakeStore();
    fs.failOnce();
    const r = await runTool(fs, CONFIG, 'add_expense', { date: '2026-12-18', amount: 12.5, category: 'Food', description: 'Lunch' }, NOW);
    assert.match(r.text, /Queued/);
});
