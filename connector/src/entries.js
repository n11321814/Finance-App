// Checking what Claude sends, before anything is saved. Pure functions,
// no network, so they can be tested on their own.

export const LIMITS = {
    hoursMin: 0.25, hoursMax: 16,
    amountMax: 20000,
    rateMin: 0.5, rateMax: 20,
    daysBack: 90, daysAhead: 30,
    entriesPerDay: 50, requestsPerDay: 200
};

// Today in Brisbane, YYYY-MM-DD (Brisbane has no daylight saving)
export function brisbaneToday(now = new Date()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

// The daily counter's name, matching the Firestore rules (UTC, no padding)
export function utcDayId(now = new Date()) {
    return `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}-${now.getUTCDate()}`;
}

function dayNumber(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / 86400000;
}

export function checkDate(value, today) {
    if (typeof value !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) {
        return 'Date must look like 2026-12-18';
    }
    const [y, m, d] = value.split('-').map(Number);
    const real = new Date(Date.UTC(y, m - 1, d));
    if (real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) return 'That date does not exist';
    const diff = dayNumber(value) - dayNumber(today);
    if (diff < -LIMITS.daysBack) return `Date is more than ${LIMITS.daysBack} days ago`;
    if (diff > LIMITS.daysAhead) return `Date is more than ${LIMITS.daysAhead} days ahead`;
    return null;
}

// Long runs of digits look like account, card or order numbers. Spaces and
// dashes between digits don't hide them.
const LONG_NUMBER = /(?:\d[\s-]?){8,}/;

// Tidy a text field: single spaces, no control characters, length and
// number checks. Returns { value } or { error }.
export function cleanText(value, max, { required = false, label = 'Text' } = {}) {
    if (value === undefined || value === null || value === '') {
        return required ? { error: `${label} is required` } : { value: '' };
    }
    if (typeof value !== 'string') return { error: `${label} must be text` };
    const v = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (required && !v) return { error: `${label} is required` };
    if (v.length > max) return { error: `${label} must be ${max} characters or fewer` };
    if (LONG_NUMBER.test(v) || /\d{6,}/.test(v)) return { error: `${label} can't contain long numbers (account or order numbers)` };
    return { value: v };
}

function round2(n) { return typeof n === 'number' ? Math.round(n * 100) / 100 : NaN; }

function checkNumber(value, min, max, label, { minExclusive = false } = {}) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${label} must be a number`;
    if (minExclusive ? value <= min : value < min) return `${label} must be ${minExclusive ? 'more than' : 'at least'} ${min}`;
    if (value > max) return `${label} must be ${max} or less`;
    return null;
}

// Each check returns { entry } (the fields to store) or { error }.
export function checkShift(input, config, today) {
    const jobs = config.jobs || [];
    if (!jobs.includes(input.job)) return { error: `Job must be one of: ${jobs.join(', ') || '(none set up)'}` };
    const dateErr = checkDate(input.date, today);
    if (dateErr) return { error: dateErr };
    const hours = round2(input.hours);
    const hoursErr = checkNumber(hours, LIMITS.hoursMin, LIMITS.hoursMax, 'Hours');
    if (hoursErr) return { error: hoursErr };
    if (input.public_holiday !== undefined && typeof input.public_holiday !== 'boolean') return { error: 'public_holiday must be true or false' };
    const note = cleanText(input.note, 100, { label: 'Note' });
    if (note.error) return { error: note.error };
    const source = cleanText(input.source, 120, { label: 'Source' });
    if (source.error) return { error: source.error };
    const entry = { type: 'shift', date: input.date, job: input.job, hours, ph: !!input.public_holiday, source: source.value };
    if (note.value) entry.note = note.value;
    return { entry, key: `shift|${input.job}|${input.date}|${hours}` };
}

export function checkExpense(input, config, today) {
    const dateErr = checkDate(input.date, today);
    if (dateErr) return { error: dateErr };
    const amount = round2(input.amount);
    const amountErr = checkNumber(amount, 0, LIMITS.amountMax, 'Amount', { minExclusive: true });
    if (amountErr) return { error: amountErr };
    const cats = config.categories || [];
    if (!cats.includes(input.category)) return { error: `Category must be one of: ${cats.join(', ') || '(none set up)'}` };
    const description = cleanText(input.description, 100, { required: true, label: 'Description' });
    if (description.error) return { error: description.error };
    if (input.split !== undefined && typeof input.split !== 'boolean') return { error: 'split must be true or false' };
    const source = cleanText(input.source, 120, { label: 'Source' });
    if (source.error) return { error: source.error };
    const norm = description.value.toLowerCase().replace(/[^a-z0-9]+/g, '');
    return {
        entry: { type: 'expense', date: input.date, amount, category: input.category, description: description.value, split: !!input.split, source: source.value },
        key: `expense|${input.date}|${amount.toFixed(2)}|${norm}`
    };
}

export function checkRateChange(input, config, today) {
    const dateErr = checkDate(input.date, today);
    if (dateErr) return { error: dateErr };
    const rate = round2(input.rate);
    const rateErr = checkNumber(rate, LIMITS.rateMin, LIMITS.rateMax, 'Rate');
    if (rateErr) return { error: rateErr };
    const lender = cleanText(input.lender, 60, { required: true, label: 'Lender' });
    if (lender.error) return { error: lender.error };
    const source = cleanText(input.source, 120, { label: 'Source' });
    if (source.error) return { error: source.error };
    return {
        entry: { type: 'rate', date: input.date, rate, lender: lender.value, source: source.value },
        key: `rate|${input.date}|${rate.toFixed(2)}`
    };
}

// Same entry, same fingerprint: 40 hex characters of SHA-256
export async function fingerprint(key) {
    const bytes = new TextEncoder().encode(key);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
}

// What goes in the log: what Claude sent, minus anything that looks like an
// account number, kept short
export function logData(input) {
    let s;
    try { s = JSON.stringify(input ?? {}); } catch { s = '{}'; }
    s = s.replace(/\d{6,}/g, '#');
    return s.length > 1500 ? s.slice(0, 1497) + '...' : s;
}

export function logText(s, max = 200) {
    const v = String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\d{6,}/g, '#');
    return v.length > max ? v.slice(0, max - 3) + '...' : v;
}
