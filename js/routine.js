(globalThis.APP_FILES = globalThis.APP_FILES || {})['routine.js'] = '20261221-235539';
// ================================================================
// ROUTINE PAYMENTS - bills that repeat (insurance, rego, phone,
// subscriptions), what each month is expected to cost, and spending
// compared across financial years.
//
// A routine payment is { id, name, category, freq, start, prices, split,
// deductible, end, done }:
//   start   'YYYY-MM-DD' of one due date. Every other due date is worked
//           out from it, so the day of the month never drifts.
//   prices  [{ from, amount }] full cost from each date (price history)
//   done    due dates already added, linked or skipped (recent ones only)
// It carries over to each new financial year, done list included.
// ================================================================

const ROUTINE_FREQS = {
    weekly: { label: 'Weekly', days: 7, perYear: 365.25 / 7 },
    fortnightly: { label: 'Fortnightly', days: 14, perYear: 365.25 / 14 },
    monthly: { label: 'Monthly', months: 1, perYear: 12 },
    quarterly: { label: 'Quarterly', months: 3, perYear: 4 },
    halfyearly: { label: 'Half-yearly', months: 6, perYear: 2 },
    yearly: { label: 'Yearly', months: 12, perYear: 1 }
};
const ROUTINE_DUE_LOOKBACK = 60;     // days a missed due date stays on the list
const ROUTINE_DONE_KEEP = 200;       // days of done dates kept

// Spending from the other financial years (read-only), loaded after a year
// opens. { 2025: { expenses, partnerPayments } }
let otherYears = {};
let otherYearsStamp = 0;

// ---------- schedule maths ----------

function routineStepDays(r) {
    const f = ROUTINE_FREQS[r.freq] || ROUTINE_FREQS.monthly;
    return f.days || f.months * 30.44;
}

// The n-th due date counted from start (n can be negative). Monthly steps
// keep the start's day, or the month's last day when it's shorter.
function routineDateAt(r, n) {
    const f = ROUTINE_FREQS[r.freq] || ROUTINE_FREQS.monthly;
    const s = parseLocalDate(r.start);
    if (f.days) return new Date(s.getFullYear(), s.getMonth(), s.getDate() + n * f.days);
    const first = new Date(s.getFullYear(), s.getMonth() + n * f.months, 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    return new Date(first.getFullYear(), first.getMonth(), Math.min(s.getDate(), last));
}

// Due dates from..to inclusive ('YYYY-MM-DD'). Dates before start are only
// included with history (used to recognise past payments).
function routineDates(r, from, to, history = false) {
    if (!r.start) return [];
    const startD = parseLocalDate(r.start);
    const fromD = parseLocalDate(from);
    const step = routineStepDays(r);
    let n = Math.floor((fromD - startD) / 86400000 / step) - 2;
    if (!history && n < 0) n = 0;
    const out = [];
    for (let guard = 0; guard < 2000; guard++, n++) {
        const ds = toLocalISODate(routineDateAt(r, n));
        if (ds > to) break;
        if (r.end && ds > r.end) break;
        if (ds >= from) out.push(ds);
    }
    return out;
}

// Full cost on a date, from the price history
function routinePriceOn(r, date) {
    const prices = r.prices || [];
    if (!prices.length) return 0;
    let p = prices[0].amount;
    prices.forEach(x => { if (x.from <= date) p = x.amount; });
    return p;
}

// Your part of a cost (split payments are halved, like split expenses)
function routineMine(r, amount) {
    return r.split ? amount / 2 : amount;
}

function addDaysISO(date, days) {
    const d = parseLocalDate(date);
    return toLocalISODate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days));
}

function routineNextDue(r, today = toLocalISODate()) {
    return routineDates(r, today, addDaysISO(today, 800))[0] || null;
}

function normalizeRoutine(list) {
    const toNumber = v => { const n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : 0; };
    const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    const keepFrom = addDaysISO(toLocalISODate(), -ROUTINE_DONE_KEEP);
    return (Array.isArray(list) ? list : []).filter(r => r && isDate(r.start)).map(r => {
        let prices = (Array.isArray(r.prices) ? r.prices : [])
            .filter(p => p && isDate(p.from)).map(p => ({ from: String(p.from), amount: toNumber(p.amount) }));
        if (!prices.length) prices = [{ from: String(r.start), amount: toNumber(r.amount) }];
        prices.sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : 0);
        return {
            id: r.id ? String(r.id) : genId(),
            name: String(r.name || 'Payment'),
            category: String(r.category || 'Other'),
            freq: ROUTINE_FREQS[r.freq] ? r.freq : 'monthly',
            start: String(r.start),
            prices,
            split: !!r.split,
            deductible: !!r.deductible,
            end: isDate(r.end) ? String(r.end) : '',
            done: [...new Set((Array.isArray(r.done) ? r.done : []).filter(d => isDate(d) && d >= keepFrom))].sort()
        };
    });
}

// ---------- matching payments to expenses ----------

// Lower case words without numbers, for comparing descriptions
function routineWords(s) {
    return String(s || '').toLowerCase().replace(/[0-9]+/g, ' ').replace(/[^a-z& ]+/g, ' ')
        .split(/\s+/).filter(w => w.length > 1).slice(0, 3).join(' ');
}

function routineLooksLike(r, e) {
    if ((e.category || 'Other') === r.category) return true;
    const a = routineWords(r.name), b = routineWords(e.description);
    return !!a && !!b && (a === b || a.split(' ')[0] === b.split(' ')[0]);
}

// Every expense this app can see: this year's plus the other years', with
// the year it belongs to. Excluded expenses are left out.
function routineAllExpenses() {
    const seen = new Set();
    const out = [];
    const add = (e, year) => {
        if (!e || !e.date || e.excludeFromTotals) return;
        const key = `${e.date}|${e.amount}|${e.description || ''}|${e.category || ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ e, year });
    };
    (appData.expenses || []).forEach(e => { if (isInFY(e.date)) add(e, appData.financialYear); });
    Object.keys(otherYears).forEach(y => {
        const { start, end } = getFinancialYearRange(Number(y));
        (otherYears[y].expenses || []).forEach(e => {
            const d = parseLocalDate(e.date);
            if (d >= start && d <= end) add(e, Number(y));
        });
    });
    return out;
}

// Which expense paid which due date. Exact links first (added from the due
// list), then any similar expense within a few days at about the price.
// Cached until the payments, expenses or other years change.
let routineIndexCache = { key: null, value: null };
function routineIndex() {
    const all = routineAllExpenses();
    const routine = appData.routine || [];
    const key = JSON.stringify([routine, all.map(({ e }) => [e.date, e.amount, e.category, e.description, e.routineId, e.routineDue, e.split, e.myShare]), otherYearsStamp, toLocalISODate()]);
    if (routineIndexCache.key === key) return routineIndexCache.value;

    const matched = new Map();       // 'id|due' -> expense
    const used = new Set();          // expenses that paid a due date
    all.forEach(({ e }) => {
        if (!e.routineId || !e.routineDue) return;
        const k = `${e.routineId}|${e.routineDue}`;
        if (routine.some(r => r.id === e.routineId) && !matched.has(k)) { matched.set(k, e); used.add(e); }
    });
    if (all.length && routine.length) {
        const dates = all.map(({ e }) => e.date).sort();
        const from = addDaysISO(dates[0], -7), to = addDaysISO(dates[dates.length - 1], 7);
        routine.forEach(r => {
            const tol = Math.min(6, Math.floor(routineStepDays(r) / 2) - 1);
            routineDates(r, from, to, true).forEach(due => {
                const k = `${r.id}|${due}`;
                if (matched.has(k)) return;
                const price = routinePriceOn(r, due);
                let best = null, bestGap = Infinity;
                all.forEach(({ e }) => {
                    if (used.has(e) || e.routineId) return;
                    const gap = Math.abs((parseLocalDate(e.date) - parseLocalDate(due)) / 86400000);
                    if (gap > tol || gap >= bestGap) return;
                    if (price > 0 && Math.abs((e.amount || 0) - price) > price * 0.2) return;
                    if (!routineLooksLike(r, e)) return;
                    best = e; bestGap = gap;
                });
                if (best) { matched.set(k, best); used.add(best); }
            });
        });
    }
    const value = { matched, used, all };
    routineIndexCache = { key, value };
    return value;
}

// ---------- due list ----------

// Due dates up to today that haven't been added, linked or skipped. Only
// while the year on screen is the current one.
function getRoutineDue(today = toLocalISODate()) {
    const isCurrent = appData.financialYear === getCurrentFinancialYear().start.getFullYear();
    if (!isCurrent) return [];
    const idx = routineIndex();
    const from = addDaysISO(today, -ROUTINE_DUE_LOOKBACK);
    const out = [];
    (appData.routine || []).forEach(r => {
        routineDates(r, from, today).forEach(due => {
            if (r.done.includes(due)) return;
            const match = idx.matched.get(`${r.id}|${due}`) || null;
            out.push({ r, due, amount: routinePriceOn(r, due), match, lastYear: !isInFY(due) });
        });
    });
    return out.sort((a, b) => a.due < b.due ? -1 : 1);
}

function routineFind(id) { return (appData.routine || []).find(r => r.id === id); }
function routineMarkDone(r, due) { if (!r.done.includes(due)) { r.done.push(due); r.done.sort(); } }

// Record a price from a date (replaces one already on that date)
function routineSetPrice(r, from, amount) {
    r.prices = r.prices.filter(p => p.from !== from);
    r.prices.push({ from, amount });
    r.prices.sort((a, b) => a.from < b.from ? -1 : 1);
}

// Add the due payment as an expense. If you changed the amount, the new
// price is remembered from this due date on.
function routineConfirm(id, due) {
    const r = routineFind(id);
    if (!r || !isInFY(due)) return;
    const box = document.getElementById(`rdAmt-${id}-${due}`);
    const typed = box ? parseFloat(box.value) : NaN;
    const expected = routinePriceOn(r, due);
    const amount = isFinite(typed) && typed > 0 ? typed : expected;
    appData.expenses.push({
        date: due, category: r.category, description: r.name, amount,
        deductible: r.deductible, excludeFromTotals: false, split: r.split, myShare: null,
        routineId: r.id, routineDue: due
    });
    if (Math.abs(amount - expected) >= 0.01) routineSetPrice(r, due, amount);
    routineMarkDone(r, due);
    updateUI();
}

// The payment is already in your expenses (typed in or from the email import)
function routineLink(id, due) {
    const r = routineFind(id);
    const match = r && routineIndex().matched.get(`${id}|${due}`);
    if (!r || !match) return;
    match.routineId = r.id; match.routineDue = due;
    if (Math.abs((match.amount || 0) - routinePriceOn(r, due)) >= 0.01) routineSetPrice(r, due, match.amount || 0);
    routineMarkDone(r, due);
    updateUI();
}

function routineSkip(id, due) {
    const r = routineFind(id);
    if (!r) return;
    routineMarkDone(r, due);
    updateUI();
}

// ---------- editing the list ----------

function routineAdd() {
    const val = id => (document.getElementById(id) || {}).value || '';
    const name = val('routineName').trim();
    const amount = parseFloat(val('routineAmount'));
    const start = val('routineStart');
    if (!name || !(amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(start)) {
        alert('Enter a name, an amount and the next due date.');
        return;
    }
    appData.routine = appData.routine || [];
    appData.routine.push(normalizeRoutine([{
        id: genId(), name, category: val('routineCategory') || 'Other', freq: val('routineFreq') || 'monthly',
        start, prices: [{ from: start, amount }], split: !!(document.getElementById('routineSplit') || {}).checked
    }])[0]);
    ['routineName', 'routineAmount'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    updateUI();
}

function routineUpdate(id, field, value) {
    const r = routineFind(id);
    if (!r) return;
    if (field === 'amount') {
        const amount = parseFloat(value);
        if (!(amount >= 0)) return;
        // A new price from the next due date on; earlier ones keep theirs
        const today = toLocalISODate();
        routineSetPrice(r, routineNextDue(r, today) || today, amount);
    } else if (field === 'start') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
        r.start = value;
        if (!r.prices.some(p => p.from <= value)) r.prices[0].from = value;
    } else if (field === 'split' || field === 'deductible') {
        r[field] = !!value;
    } else if (field === 'end') {
        r.end = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
    } else if (field === 'freq') {
        if (ROUTINE_FREQS[value]) r.freq = value;
    } else if (field === 'name' || field === 'category') {
        if (String(value).trim()) r[field] = String(value).trim();
    }
    updateUI();
}

function routineDelete(id) {
    appData.routine = (appData.routine || []).filter(r => r.id !== id);
    updateUI();
}

// A known price change, e.g. insurance renewal from a set date
function routinePriceChange() {
    const val = id => (document.getElementById(id) || {}).value || '';
    const r = routineFind(val('routinePriceWhich'));
    const from = val('routinePriceFrom');
    const amount = parseFloat(val('routinePriceAmount'));
    if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !(amount >= 0)) {
        alert('Pick a payment, the date the new price starts, and the new amount.');
        return;
    }
    routineSetPrice(r, from, amount);
    const box = document.getElementById('routinePriceAmount');
    if (box) box.value = '';
    updateUI();
}

// ---------- suggestions from past expenses ----------

const ROUTINE_GAP_RANGES = [
    ['weekly', 6, 8], ['fortnightly', 12, 16], ['monthly', 26, 35],
    ['quarterly', 80, 100], ['halfyearly', 170, 195], ['yearly', 350, 380]
];

// Expenses with the same description and category that come back on a
// steady schedule at a steady price, and aren't a routine payment yet.
function getRoutineSuggestions(today = toLocalISODate()) {
    const idx = routineIndex();
    const ignored = new Set(appData.routineIgnored || []);
    const routine = appData.routine || [];
    const groups = {};
    idx.all.forEach(({ e }) => {
        const words = routineWords(e.description);
        if (!words) return;
        const key = `${e.category || 'Other'}|${words}`;
        (groups[key] = groups[key] || []).push(e);
    });
    const median = a => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
    const out = [];
    Object.entries(groups).forEach(([key, list]) => {
        if (ignored.has(key)) return;
        list.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
        if (list.length < 2) return;
        // Already a routine payment (linked, or same name and category)
        const [cat, words] = key.split('|');
        if (list.some(e => idx.used.has(e) || e.routineId)) return;
        if (routine.some(r => r.category === cat && routineWords(r.name) === words)) return;
        const gaps = list.slice(1).map((e, i) => (parseLocalDate(e.date) - parseLocalDate(list[i].date)) / 86400000);
        const gap = median(gaps);
        const range = ROUTINE_GAP_RANGES.find(([, lo, hi]) => gap >= lo && gap <= hi);
        if (!range) return;
        const freq = range[0];
        if (list.length < 3 && gap < 80) return;
        const fits = gaps.filter(g => g >= range[1] && g <= range[2]).length;
        if (fits < gaps.length - (gaps.length >= 4 ? 1 : 0)) return;
        const recent = list.slice(-3).map(e => e.amount || 0);
        const mid = median(recent);
        if (!(mid > 0) || recent.some(a => Math.abs(a - mid) > mid * 0.25)) return;
        const last = list[list.length - 1];
        // Stopped: two due dates have passed with nothing
        if (addDaysISO(last.date, Math.round(gap * 2)) < today) return;
        out.push({
            key, name: last.description || words, category: cat, freq, amount: last.amount || 0,
            last: last.date, count: list.length, split: !!last.split, deductible: !!last.deductible
        });
    });
    return out.sort((a, b) => b.count - a.count);
}

function routineAcceptSuggestion(key) {
    const s = getRoutineSuggestions().find(x => x.key === key);
    if (!s) return;
    appData.routine = appData.routine || [];
    appData.routine.push(normalizeRoutine([{
        id: genId(), name: s.name, category: s.category, freq: s.freq, start: s.last,
        prices: [{ from: s.last, amount: s.amount }], split: s.split, deductible: s.deductible, done: [s.last]
    }])[0]);
    updateUI();
}

function routineIgnoreSuggestion(key) {
    appData.routineIgnored = [...new Set([...(appData.routineIgnored || []), key])];
    updateUI();
}

// ---------- monthly estimates ----------

// Completed months with spending (newest first, up to 6), from this year
// and the other years, for averaging everyday spending.
function routineHistoryMonths(today = new Date()) {
    const current = monthKey(today);
    const keys = new Set(routineIndex().all.map(({ e }) => monthKey(parseLocalDate(e.date))).filter(k => k < current));
    if (!keys.size) return [];
    // Every month from the first with data, so quiet months count as $0
    const sorted = [...keys].sort();
    const months = [];
    let [y, m] = sorted[0].split('-').map(Number);
    for (let d = new Date(y, m - 1, 1); monthKey(d) < current; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) months.push(monthKey(d));
    return months.slice(-6).reverse();
}

// Average everyday spending per category per month: everything except
// routine payments, over the last 6 completed months. With no history yet,
// the budget less that category's routine payments.
function getEverydayEstimate() {
    const idx = routineIndex();
    const months = routineHistoryMonths();
    const cats = new Set([...getSpendingCategories(), ...(appData.routine || []).map(r => r.category)]);
    const byCat = {};
    cats.forEach(c => { byCat[c] = 0; });
    let partner = 0;
    if (months.length) {
        const set = new Set(months);
        idx.all.forEach(({ e }) => {
            if (idx.used.has(e) || !set.has(monthKey(parseLocalDate(e.date)))) return;
            const c = e.category || 'Other';
            byCat[c] = (byCat[c] || 0) + myAmount(e) / months.length;
        });
        const payments = [...(appData.partnerPayments || []), ...Object.values(otherYears).flatMap(y => y.partnerPayments || [])];
        const seen = new Set();
        payments.forEach(p => {
            const k = `${p.date}|${p.amount}`;
            if (!p.date || seen.has(k) || !set.has(monthKey(parseLocalDate(p.date)))) return;
            seen.add(k);
            partner += (Number(p.amount) || 0) / months.length;
        });
    } else {
        const budgets = appData.budgets || {};
        const yearly = routineYearlyByCategory();
        cats.forEach(c => { byCat[c] = Math.max(0, (budgets[c] || 0) - (yearly[c] || 0) / 12); });
    }
    return { byCat, partner, months };
}

// Your part of each category's routine payments over the next 12 months
function routineYearlyByCategory(today = toLocalISODate()) {
    const to = addDaysISO(today, 364);
    const out = {};
    (appData.routine || []).forEach(r => {
        routineDates(r, today, to).forEach(d => { out[r.category] = (out[r.category] || 0) + routineMine(r, routinePriceOn(r, d)); });
    });
    return out;
}

// What a month is expected to cost, per category.
//   Past months: what was spent.
//   This month: everyday spending (the larger of spent so far and the
//   average) plus every routine payment due this month, at what was paid
//   or the expected price. Skipped ones count as nothing.
//   Future months: average everyday spending plus routine payments due.
function getMonthEstimate(year, month, everyday = getEverydayEstimate()) {
    const idx = routineIndex();
    const now = new Date();
    const key = monthKey(new Date(year, month, 1));
    const current = monthKey(now);
    const from = `${key}-01`, to = toLocalISODate(new Date(year, month + 1, 0));
    const today = toLocalISODate(now);
    const spent = {}, routinePart = {}, everydayPart = {}, bills = [];
    idx.all.forEach(({ e }) => {
        if (monthKey(parseLocalDate(e.date)) !== key) return;
        const c = e.category || 'Other';
        spent[c] = (spent[c] || 0) + myAmount(e);
        if (!idx.used.has(e)) everydayPart[c] = (everydayPart[c] || 0) + myAmount(e);
    });
    (appData.routine || []).forEach(r => {
        routineDates(r, from, to).forEach(d => {
            const match = idx.matched.get(`${r.id}|${d}`);
            let mine;
            if (match) mine = myAmount(match);
            else if (r.done.includes(d) || (key < current)) mine = 0;   // skipped, or a past month
            else mine = routineMine(r, routinePriceOn(r, d));
            if (!match && key === current && d < today && r.done.includes(d)) mine = 0;
            routinePart[r.category] = (routinePart[r.category] || 0) + mine;
            bills.push({ name: r.name, category: r.category, date: d, amount: mine, paid: !!match, skipped: !match && r.done.includes(d) });
        });
    });
    // Routine expenses outside this routine's own dates still count as spent
    idx.all.forEach(({ e }) => {
        if (!idx.used.has(e) || monthKey(parseLocalDate(e.date)) !== key) return;
        const counted = [...idx.matched.entries()].find(([, x]) => x === e);
        const due = counted ? counted[0].split('|')[1] : '';
        if (due < from || due > to) {
            const c = e.category || 'Other';
            routinePart[c] = (routinePart[c] || 0) + myAmount(e);
        }
    });
    const cats = new Set([...Object.keys(everyday.byCat), ...Object.keys(spent), ...Object.keys(routinePart)]);
    const byCat = {};
    cats.forEach(c => {
        if (key < current) byCat[c] = spent[c] || 0;
        else if (key === current) byCat[c] = Math.max(everydayPart[c] || 0, everyday.byCat[c] || 0) + (routinePart[c] || 0);
        else byCat[c] = (everyday.byCat[c] || 0) + (routinePart[c] || 0);
    });
    const total = Object.values(byCat).reduce((s, v) => s + v, 0);
    return { key, byCat, spent, routinePart, everyday: everyday.byCat, bills: bills.sort((a, b) => a.date < b.date ? -1 : 1), total, partner: everyday.partner };
}

// ---------- rendering ----------

const rMoney = n => `$${Math.round(n || 0).toLocaleString('en-AU')}`;
const rMoney2 = n => `$${(n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const rShortDate = d => parseLocalDate(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
const rLongDate = d => parseLocalDate(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });

function renderRoutineCards() {
    try { renderRoutinePayments(); } catch (e) { console.warn('renderRoutinePayments failed:', e); }
    try { renderMonthAhead(); } catch (e) { console.warn('renderMonthAhead failed:', e); }
    try { renderComingUp(); } catch (e) { console.warn('renderComingUp failed:', e); }
    try { renderYearCompare(); } catch (e) { console.warn('renderYearCompare failed:', e); }
}

function renderRoutinePayments() {
    const container = document.getElementById('routinePayments');
    if (!container) return;
    const routine = appData.routine || [];
    const cats = getSpendingCategories();
    const today = toLocalISODate();
    const due = getRoutineDue(today);
    const suggestions = getRoutineSuggestions(today);
    const catOptions = sel => cats.map(c => `<option value="${escapeHtml(c)}"${c === sel ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('');
    const freqOptions = sel => Object.entries(ROUTINE_FREQS).map(([k, f]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${f.label}</option>`).join('');

    const badge = document.getElementById('expensesBadge');
    if (badge) { badge.textContent = due.length ? String(due.length) : ''; badge.style.display = due.length ? '' : 'none'; }

    const dueRows = due.map(d => {
        const id = escapeHtml(d.r.id);
        const name = `<span class="rt-name">${escapeHtml(d.r.name)}</span><span class="rt-muted">${rShortDate(d.due)}</span>`;
        if (d.lastYear) {
            return `<div class="rt-due-row">${name}<span class="rt-muted">Last FY, add it there</span>
                <button class="btn btn-sm" onclick="routineSkip('${id}', '${d.due}')">Dismiss</button></div>`;
        }
        if (d.match) {
            return `<div class="rt-due-row">${name}
                <span class="rt-found">Found ${escapeHtml(d.match.description || d.match.category || '')} ${rMoney2(d.match.amount)} on ${rShortDate(d.match.date)}</span>
                <button class="btn btn-primary btn-sm" onclick="routineLink('${id}', '${d.due}')">That's it</button>
                <button class="btn btn-sm" onclick="routineConfirm('${id}', '${d.due}')">Add new</button>
                <button class="btn btn-sm" onclick="routineSkip('${id}', '${d.due}')">Skip</button></div>`;
        }
        return `<div class="rt-due-row">${name}
            <span class="rt-amt">$<input type="number" step="0.01" id="rdAmt-${id}-${d.due}" value="${d.amount.toFixed(2)}" /></span>
            <button class="btn btn-primary btn-sm" onclick="routineConfirm('${id}', '${d.due}')">Add</button>
            <button class="btn btn-sm" onclick="routineSkip('${id}', '${d.due}')">Skip</button></div>`;
    }).join('');

    const suggestionRows = suggestions.map(s => {
        const key = escapeHtml(JSON.stringify(s.key));
        return `<div class="rt-due-row">
            <span class="rt-name">${escapeHtml(s.name)}</span>
            <span class="rt-muted">${ROUTINE_FREQS[s.freq].label} · ${rMoney2(s.amount)} · ${s.count} times</span>
            <button class="btn btn-primary btn-sm" onclick='routineAcceptSuggestion(${key})'>Add</button>
            <button class="btn btn-sm" onclick='routineIgnoreSuggestion(${key})'>No</button></div>`;
    }).join('');

    const yearly = r => routineDates(r, today, addDaysISO(today, 364)).reduce((s, d) => s + routineMine(r, routinePriceOn(r, d)), 0);
    let totalYear = 0;
    const listRows = routine.map(r => {
        const id = escapeHtml(r.id);
        const next = routineNextDue(r, today);
        const amount = routinePriceOn(r, next || today);
        const later = next ? r.prices.find(p => p.from > next) : null;
        const y = yearly(r);
        totalYear += y;
        return `<tr>
            <td style="text-align:left;"><input type="text" value="${escapeHtml(r.name)}" onchange="routineUpdate('${id}', 'name', this.value)" class="rt-in rt-in-name" /></td>
            <td><select class="rt-in" onchange="routineUpdate('${id}', 'category', this.value)">${catOptions(r.category)}${cats.includes(r.category) ? '' : `<option selected>${escapeHtml(r.category)}</option>`}</select></td>
            <td><select class="rt-in" onchange="routineUpdate('${id}', 'freq', this.value)">${freqOptions(r.freq)}</select></td>
            <td><input type="number" step="0.01" value="${amount.toFixed(2)}" onchange="routineUpdate('${id}', 'amount', this.value)" class="rt-in rt-in-num" />${later ? `<div class="rt-muted" title="Price change">${rMoney2(later.amount)} from ${rShortDate(later.from)}</div>` : ''}</td>
            <td><input type="date" value="${next || ''}" onchange="routineUpdate('${id}', 'start', this.value)" class="rt-in" />${r.end ? `<div class="rt-muted">Ends ${rShortDate(r.end)}</div>` : ''}</td>
            <td><input type="checkbox" ${r.split ? 'checked' : ''} onchange="routineUpdate('${id}', 'split', this.checked)" title="Split, you pay half" /></td>
            <td>${rMoney(y)}</td>
            <td><button class="btn btn-sm" onclick="routineDelete('${id}')" title="Remove">✕</button></td>
        </tr>`;
    }).join('');

    container.innerHTML = `
        ${due.length ? `<div class="rt-section"><div class="rt-head">Due now</div>${dueRows}</div>` : ''}
        ${suggestions.length ? `<div class="rt-section"><div class="rt-head">Looks routine</div>${suggestionRows}</div>` : ''}
        ${routine.length ? `
        <div class="mbh-scroll"><table class="mbh-table rt-table">
            <thead><tr><th class="mbh-cat-header">Payment</th><th>Category</th><th>How often</th><th>Amount</th><th>Next due</th><th title="Split">Split</th><th>Next 12 mo</th><th></th></tr></thead>
            <tbody>${listRows}</tbody>
        </table></div>
        <div class="rt-total">${rMoney(totalYear)} a year · ${rMoney(totalYear / 12)} a month on average</div>` : `<div class="rt-muted" style="margin:6px 0;">No routine payments yet.</div>`}
        <div class="form-row" style="margin-top:10px;">
            <input type="text" id="routineName" placeholder="Name, e.g. Car rego" style="min-width:140px;" />
            <select id="routineCategory" style="max-width:150px;">${catOptions('')}</select>
            <input type="number" id="routineAmount" placeholder="Amount ($)" step="0.01" style="max-width:110px;" />
            <select id="routineFreq" style="max-width:130px;">${freqOptions('monthly')}</select>
            <input type="date" id="routineStart" title="Next due date" style="max-width:140px;" />
            <div class="checkbox-group"><input type="checkbox" id="routineSplit" /><label for="routineSplit">Split</label></div>
            <button class="btn btn-primary" onclick="routineAdd()">+ Add</button>
        </div>
        ${routine.length ? `<div class="form-row" style="align-items:center;">
            <span class="rt-muted">Price change</span>
            <select id="routinePriceWhich" style="max-width:170px;">${routine.map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}</option>`).join('')}</select>
            <input type="date" id="routinePriceFrom" title="New price starts" style="max-width:140px;" />
            <input type="number" id="routinePriceAmount" placeholder="New amount" step="0.01" style="max-width:110px;" />
            <button class="btn btn-sm" onclick="routinePriceChange()">Save</button>
        </div>` : ''}
    `;
}

// This month by category: budget, expected, spent so far, bills still due
function renderMonthAhead() {
    const container = document.getElementById('monthAhead');
    if (!container) return;
    const now = new Date();
    const everyday = getEverydayEstimate();
    const est = getMonthEstimate(now.getFullYear(), now.getMonth(), everyday);
    const budgets = appData.budgets || {};
    const cats = [...new Set([...getSpendingCategories(), ...Object.keys(est.routinePart)])]
        .filter(c => (appData.categories || []).includes(c) || est.byCat[c] || est.spent[c]);
    let tB = 0, tE = 0, tS = 0, tD = 0;
    const rows = cats.map(c => {
        const budget = budgets[c] || 0, expected = est.byCat[c] || 0, spent = est.spent[c] || 0;
        const toCome = est.bills.filter(b => !b.paid && !b.skipped && b.category === c).reduce((s, b) => s + b.amount, 0);
        tB += budget; tE += expected; tS += spent; tD += toCome;
        const colour = budget > 0 ? (expected <= budget * 0.8 ? 'var(--green)' : expected <= budget ? 'var(--amber)' : 'var(--red)') : 'var(--text-primary)';
        return `<tr><td class="mbh-cat-name">${escapeHtml(c)}</td><td>${budget ? rMoney(budget) : '–'}</td>
            <td style="color:${colour};font-weight:700;">${rMoney(expected)}</td><td>${rMoney(spent)}</td><td>${toCome ? rMoney(toCome) : '–'}</td></tr>`;
    }).join('');
    const billsLeft = est.bills.filter(b => !b.paid && !b.skipped);
    const totalColour = tB > 0 ? (tE <= tB * 0.8 ? 'var(--green)' : tE <= tB ? 'var(--amber)' : 'var(--red)') : 'var(--text-white)';
    container.innerHTML = `
        <div class="mbh-scroll"><table class="mbh-table" style="width:100%;">
            <thead><tr><th class="mbh-cat-header">${monthLabel(now.getFullYear(), now.getMonth())}</th><th>Budget</th><th title="Everyday spending plus routine payments due this month">Expected</th><th>Spent</th><th title="Routine payments this month not paid yet">Bills to come</th></tr></thead>
            <tbody>${rows}
            <tr class="mbh-total-row"><td class="mbh-cat-name" style="color:var(--text-white);font-weight:700;">Total</td><td>${rMoney(tB)}</td><td style="color:${totalColour};font-weight:700;">${rMoney(tE)}</td><td>${rMoney(tS)}</td><td>${tD ? rMoney(tD) : '–'}</td></tr>
            ${est.partner ? `<tr><td class="mbh-cat-name">Partner pays</td><td></td><td>-${rMoney(est.partner)}</td><td></td><td></td></tr>` : ''}
            </tbody>
        </table></div>
        <div class="rt-muted" style="margin-top:6px;">${billsLeft.length ? `Still due: ${billsLeft.map(b => `${escapeHtml(b.name)} ${rShortDate(b.date)}`).join(', ')}. ` : ''}${everyday.months.length ? `Everyday spending averaged over ${everyday.months.length} month${everyday.months.length === 1 ? '' : 's'}.` : 'No full month yet, so everyday spending comes from your budgets.'}</div>
    `;
}

// The next 12 months, past 30 June: bills due, everyday and expected total
function renderComingUp() {
    const container = document.getElementById('comingUp');
    if (!container) return;
    const now = new Date();
    const everyday = getEverydayEstimate();
    const everydayTotal = Object.values(everyday.byCat).reduce((s, v) => s + v, 0);
    let rows = '', sum = 0;
    for (let i = 0; i < 12; i++) {
        const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
        const est = getMonthEstimate(d.getFullYear(), d.getMonth(), everyday);
        const bills = est.bills.filter(b => !b.skipped);
        const billTotal = Object.values(est.routinePart).reduce((s, v) => s + v, 0);
        const expected = est.total - est.partner;
        sum += expected;
        const newFY = d.getMonth() === 6 && i > 0;
        rows += `${newFY ? `<tr class="rt-fy-row"><td colspan="5">${d.getFullYear()}–${String(d.getFullYear() + 1).slice(-2)} financial year</td></tr>` : ''}
            <tr><td class="mbh-cat-name">${monthLabel(d.getFullYear(), d.getMonth())}${i === 0 ? ' ⬅️' : ''}</td>
            <td style="text-align:left;" class="rt-bills">${bills.map(b => `${escapeHtml(b.name)} <span class="rt-muted">${rShortDate(b.date)}</span>`).join(', ') || '<span class="rt-muted">–</span>'}</td>
            <td>${billTotal ? rMoney(billTotal) : '–'}</td><td>${rMoney(i === 0 ? est.total - billTotal : everydayTotal)}</td>
            <td style="font-weight:700;color:var(--text-white);">${rMoney(expected)}</td></tr>`;
    }
    container.innerHTML = `
        <div class="mbh-scroll"><table class="mbh-table" style="width:100%;">
            <thead><tr><th class="mbh-cat-header">Month</th><th style="text-align:left;">Bills due</th><th>Bills</th><th>Everyday</th><th>Expected</th></tr></thead>
            <tbody>${rows}<tr class="mbh-total-row"><td class="mbh-cat-name" style="color:var(--text-white);font-weight:700;">12 months</td><td></td><td></td><td></td><td style="font-weight:700;color:var(--text-white);">${rMoney(sum)}</td></tr></tbody>
        </table></div>
        <div class="rt-muted" style="margin-top:6px;">Bills count in the month they're due.${everyday.partner ? ' Expected is after what your partner pays.' : ''}</div>
    `;
}

// Spending by category for each financial year (this one so far)
function getYearComparison() {
    const years = {};
    const addYear = (fy, expenses) => {
        const { start, end } = getFinancialYearRange(fy);
        const y = years[fy] = years[fy] || { byCat: {}, byMonth: {}, total: 0 };
        (expenses || []).forEach(e => {
            if (!e || !e.date || e.excludeFromTotals) return;
            const d = parseLocalDate(e.date);
            if (d < start || d > end) return;
            const c = e.category || 'Other', amt = myAmount(e);
            y.byCat[c] = (y.byCat[c] || 0) + amt;
            y.byMonth[d.getMonth()] = (y.byMonth[d.getMonth()] || 0) + amt;
            y.total += amt;
        });
        y.months = Object.keys(y.byMonth).length;
    };
    Object.keys(otherYears).forEach(fy => addYear(Number(fy), otherYears[fy].expenses));
    addYear(appData.financialYear, appData.expenses);
    return years;
}

function renderYearCompare() {
    const container = document.getElementById('yearCompare');
    if (!container) return;
    const years = getYearComparison();
    const fys = Object.keys(years).map(Number).sort();
    const thisFY = getCurrentFinancialYear().start.getFullYear();
    if (fys.length < 2) {
        container.innerHTML = `<div class="empty-state"><div class="icon">📆</div><div class="message">Shows once there's more than one financial year</div></div>`;
        return;
    }
    const label = fy => `${fy}–${String(fy + 1).slice(-2)}${fy === thisFY ? ' so far' : ''}`;
    const cats = [...new Set(fys.flatMap(fy => Object.keys(years[fy].byCat)))].sort((a, b) => {
        const ia = (appData.categories || []).indexOf(a), ib = (appData.categories || []).indexOf(b);
        return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b);
    });
    const perMonth = (fy, v) => years[fy].months ? v / years[fy].months : 0;
    // Change in the average month, latest year against the one before
    const last = fys[fys.length - 1], prev = fys[fys.length - 2];
    const change = (a, b) => {
        if (!b) return '<td>–</td>';
        const pct = (a - b) / b * 100;
        const colour = pct > 5 ? 'var(--red)' : pct < -5 ? 'var(--green)' : 'var(--text-primary)';
        return `<td style="color:${colour};font-weight:600;">${pct > 0 ? '+' : ''}${pct.toFixed(0)}%</td>`;
    };
    const row = (name, get, strong) => `<tr class="${strong ? 'mbh-total-row' : ''}"><td class="mbh-cat-name"${strong ? ' style="color:var(--text-white);font-weight:700;"' : ''}>${escapeHtml(name)}</td>
        ${fys.map(fy => `<td title="${rMoney(get(fy))} total">${rMoney(perMonth(fy, get(fy)))}</td>`).join('')}
        ${change(perMonth(last, get(last)), perMonth(prev, get(prev)))}</tr>`;
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const order = [6, 7, 8, 9, 10, 11, 0, 1, 2, 3, 4, 5];
    container.innerHTML = `
        <div class="mbh-scroll"><table class="mbh-table" style="width:100%;">
            <thead><tr><th class="mbh-cat-header">Average month</th>${fys.map(fy => `<th>${label(fy)}</th>`).join('')}<th title="${label(last)} against ${label(prev)}">Change</th></tr></thead>
            <tbody>${cats.map(c => row(c, fy => years[fy].byCat[c] || 0)).join('')}${row('Total', fy => years[fy].total, true)}</tbody>
        </table></div>
        <div class="mbh-scroll" style="margin-top:10px;"><table class="mbh-table" style="width:100%;">
            <thead><tr><th class="mbh-cat-header">Each month</th>${order.map(m => `<th>${monthNames[m]}</th>`).join('')}<th>Total</th></tr></thead>
            <tbody>${fys.map(fy => `<tr><td class="mbh-cat-name">${label(fy)}</td>${order.map(m => `<td>${years[fy].byMonth[m] ? rMoney(years[fy].byMonth[m]) : '–'}</td>`).join('')}<td style="font-weight:700;color:var(--text-white);">${rMoney(years[fy].total)}</td></tr>`).join('')}</tbody>
        </table></div>
        <div class="rt-muted" style="margin-top:6px;">Average month is each year's spending over the months it has data. Hover a figure for the year's total.</div>
    `;
}

// ---------- other years ----------

// Read the other saved years' spending (never changed from here)
async function loadOtherYears() {
    if (typeof cloudStore === 'undefined' || !cloudStore) return;
    const store = ys();
    const open = appData.financialYear;
    const out = {};
    try {
        const list = await store.listYears();
        for (const { year } of list) {
            if (year === open) continue;
            const doc = await store.getYear(year);
            if (!doc) continue;
            try {
                const d = JSON.parse(doc.json);
                const num = v => { const n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : 0; };
                out[year] = {
                    expenses: (d.expenses || []).map(e => ({ ...e, amount: num(e.amount), myShare: e.split && e.myShare !== null && e.myShare !== undefined && e.myShare !== '' ? num(e.myShare) : null })),
                    partnerPayments: (d.partnerPayments || []).map(p => ({ date: p.date, amount: num(p.amount) }))
                };
            } catch (e) { console.warn(`Year ${year} could not be read:`, e); }
        }
    } catch (e) { console.warn('Could not load other years:', e); return; }
    if (appData.financialYear !== open || store !== ys()) return;   // another year, or someone else's, opened meanwhile
    otherYears = out;
    otherYearsStamp++;
    renderRoutineCards();
    try { renderCashFlowProjection(); } catch (e) { console.warn('renderCashFlowProjection failed:', e); }
}
