(globalThis.APP_FILES = globalThis.APP_FILES || {})['data.js'] = '20261221-235539';
// ================================================================
// DATA MODEL
// ================================================================

// Australian financial year runs 1 July - 30 June, named by the year it
// starts in (2026 = 2026-27).
function getFinancialYearRange(startYear) {
    return {
        start: new Date(startYear, 6, 1),
        // End of day, so anything dated 30 June still falls inside the FY
        end: new Date(startYear + 1, 5, 30, 23, 59, 59, 999)
    };
}

function getCurrentFinancialYear(referenceDate = new Date()) {
    const year = referenceDate.getMonth() >= 6 ? referenceDate.getFullYear() : referenceDate.getFullYear() - 1;
    return getFinancialYearRange(year);
}

function fyStartYearOf(date) {
    return date.getMonth() >= 6 ? date.getFullYear() : date.getFullYear() - 1;
}

// ================================================================
// LOCAL DATE HELPERS
// toISOString() converts to UTC first, which in Brisbane (UTC+10)
// gives yesterday's date before 10am, and new Date('YYYY-MM-DD')
// parses as UTC midnight. Use these wherever a calendar date is meant.
// ================================================================

function toLocalISODate(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseLocalDate(str) {
    const [y, m, d] = String(str || '').slice(0, 10).split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
}

// e.g. "Oct 2026"
function monthLabel(year, month) {
    return new Date(year, month, 1).toLocaleDateString('en-AU', { month: 'short', year: 'numeric' });
}

// Zero-padded so keys sort correctly as strings ('2026-10' after '2026-09')
function monthKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// The FY being viewed comes from the loaded file (appData.financialYear),
// so an archived year's file still shows that year. syncFinancialYear()
// updates these whenever data is loaded.
let { start: FY_START, end: FY_END } = getCurrentFinancialYear();

function syncFinancialYear() {
    ({ start: FY_START, end: FY_END } = getFinancialYearRange(appData.financialYear));
    const isPast = appData.financialYear < getCurrentFinancialYear().start.getFullYear();
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    set('fyYear', `${FY_START.getFullYear()}–${FY_END.getFullYear()}${appData.yearClosedOn ? ' (archived)' : isPast ? ' (past year)' : ''}`);
    set('fyStartYear', FY_START.getFullYear());
    set('fyEndYear', FY_END.getFullYear());
}

// Files saved before the year was stored: use the FY most of their
// income and expense dates fall in, or the current FY if they're empty.
function inferFinancialYear(data) {
    const counts = {};
    [...(data.income || []), ...(data.expenses || [])].forEach(item => {
        if (!item.date) return;
        const y = fyStartYearOf(parseLocalDate(item.date));
        if (!isNaN(y)) counts[y] = (counts[y] || 0) + 1;
    });
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return best ? Number(best[0]) : getCurrentFinancialYear().start.getFullYear();
}

// e.g. "finance_data_2026-2027.json" - derived from today's date so the
// suggested filename is always correct without ever needing a code change.
function getDefaultFileName() {
    return `finance_data_${FY_START.getFullYear()}-${FY_END.getFullYear()}.json`;
}

const DEFAULT_CATEGORIES = ['Food', 'Petrol', 'Home', 'Car', 'Subscriptions', 'Medical', 'Insurance', 'Utilities', 'Other'];

// Default Australian tax brackets (resident individual rates). These are
// app configuration, not personal data - they're editable per-file via the
// Tax tab and travel with whatever JSON file is loaded, same as everything
// else below.
const DEFAULT_TAX_BRACKETS = [
    { min: 0, max: 18200, rate: 0, description: 'Tax-free' },
    { min: 18201, max: 45000, rate: 0.15, description: '15% bracket' },
    { min: 45001, max: 135000, rate: 0.30, description: '30% bracket' },
    { min: 135001, max: 190000, rate: 0.37, description: '37% bracket' },
    { min: 190001, max: Infinity, rate: 0.45, description: '45% bracket' }
];

// ================================================================
// DEFAULT_DATA - fallback template ONLY, used the very first time the
// app is opened before any JSON file has been loaded (see normalizeAppData()/
// normalizeAppData() below). This must never contain real personal data -
// everything you actually enter lives exclusively in the JSON file you
// save/load (File > Save / Open), so the app itself stays a blank,
// reusable template from year to year.
// ================================================================
const DEFAULT_DATA = {
    financialYear: null,
    income: [],
    // Weeks the app has added for you (so a deleted one isn't added back)
    incomeAutoAdded: [],
    expenses: [],
    // Routine payments (see routine.js) and suggestions you said no to
    routine: [],
    routineIgnored: [],
    // What your partner pays you towards food, power, water and internet.
    // Taken off your costs, never counted as taxable income.
    partnerPayments: [],
    // Living in Home Cost counts from this date (blank: the start of the FY)
    livingInHomeSince: '',
    categories: DEFAULT_CATEGORIES,
    // Monthly budget per category, set on the Expenses page (none to start)
    budgets: {},
    // Jobs you work, set up on the Income page: [{ id, name, colour, ph }]
    jobs: [],
    rates: {},
    phRates: {},
    // Pay rises: { id, job: 1, from: 'YYYY-MM-DD', rate, phRate }. The week
    // containing `from` and every week after use the new rates.
    payRises: [],
    // Per-job settings, by 'job' + id. Blank dates = no limit. Pay cycle:
    // weekly (default) or fortnightly, paid payLagDays after the Thu-Wed
    // week ends (0 = the Wednesday itself); fortnightly cycles are lined up
    // from payAnchor (any past payday).
    jobSettings: {},
    // Investments tab: holdings (symbol, shares, total paid in AUD), last
    // fetched prices and exchange rate, and daily portfolio value history
    investments: {
        apiKey: '',
        holdings: [],
        prices: {},
        fx: null,
        fxHistory: {},
        lastRefresh: null,
        history: [],
        // Daily closes for the charts (Twelve Data), per symbol
        historyApiKey: '',
        priceHistory: {},
        fxRange: null
    },
    // Planning tab: things you're saving for (bought in this order) and
    // the borrowing estimate's settings (blank = worked out for you)
    planning: {
        goals: [],
        borrowing: { purpose: 'PROPERTY', income: null, livingMonthly: null, rentWeekly: 0, rate: null, cash: 0 }
    },
    // Rates tab: settings, latest check, and history of checks
    rateTracker: {
        propertyValue: 0,
        loanPurpose: 'OWNER_OCCUPIED',
        filter: 'VARIABLE',
        lenders: [],
        costs: { discharge: 350, govtFees: 0, newLoanFees: 0, cashback: 0, currentAnnualFee: 0 },
        latest: null,
        selectedRate: null,
        sideBySide: [],
        history: []
    },
    loan: { 
        initial: 0, 
        currentBalance: 0, 
        rate: 6.0, 
        term: 30, 
        offset: 0,
        startDate: toLocalISODate()
    },
    taxBrackets: DEFAULT_TAX_BRACKETS,
    renovation: [],
    assets: [],
    liabilities: [],
    events: [],
    // Calendar colour groups. Travel and Sleep are built in.
    calendarGroups: null,
    // Usual bedtime and wake time, plus nights changed one at a time
    sleep: null,
    lists: [],
    pendingShifts: { job1: [], job2: [] },
    homeOfficeLog: []
};

// ================================================================
// SHARED HELPERS
// ================================================================

function getWeeksLogged() {
    return Math.max(1, (appData.income || []).length);
}

// Gross pay across all logged weeks (or a given subset), PH rates included.
// Every screen should use this rather than hours x base rate.
function getTotalIncome(weeks = appData.income || []) {
    return weeks.reduce((sum, w) => sum + (w.shifts || []).reduce((s, sh) => s + shiftPay(sh, w.date), 0), 0);
}

// Sum of budgets for categories that currently exist - ignores budget
// entries left behind by removed or renamed categories.
// Everything you own: assets entered on the Net Worth tab, your savings
// (the Home tab offset) and the share portfolio's latest value.
// Net Worth assets that are really the offset / savings account
function isSavingsAssetName(name) {
    return /offset|saving/i.test(name || '');
}

function getTotalAssets() {
    const manual = (appData.assets || []).reduce((s, a) => s + (a.value || 0), 0);
    return manual + (appData.loan?.offset || 0)
        + (typeof getInvestmentsValueAud === 'function' ? getInvestmentsValueAud() : 0);
}

function getTotalMonthlyBudget() {
    const budgets = appData.budgets || {};
    return (appData.categories || DEFAULT_CATEGORIES).reduce((s, cat) => s + (budgets[cat] || 0), 0);
}

// Totals per category for a list of expenses, e.g. { Food: 380, Home: 2100 }.
function sumExpensesByCategory(expenses) {
    const totals = {};
    expenses.forEach(e => {
        const cat = e.category || 'Other';
        totals[cat] = (totals[cat] || 0) + myAmount(e);
    });
    return totals;
}

// Calendar colour groups a new calendar starts with. Travel and Sleep
// always exist so travel time and sleep can be counted in the time summary.
const DEFAULT_CALENDAR_GROUPS = [
    { id: 'work', name: 'Work', colour: '#3b82f6' },
    { id: 'personal', name: 'Personal', colour: '#a855f7' },
    { id: 'travel', name: 'Travel', colour: '#22d3ee' },
    { id: 'sleep', name: 'Sleep', colour: '#6366f1' }
];
// What every calendar started with before that. A calendar that already
// has entries but no stored groups keeps these, so its colours stay.
const LEGACY_CALENDAR_GROUPS = [
    { id: 'avanale', name: 'Avanale', colour: '#3b82f6' },
    { id: 'cinema', name: 'Bayside Cinemas', colour: '#fb923c' },
    { id: 'thiess', name: 'Thiess', colour: '#facc15' },
    { id: 'personal', name: 'Personal', colour: '#a855f7' },
    { id: 'travel', name: 'Travel', colour: '#22d3ee' },
    { id: 'sleep', name: 'Sleep', colour: '#6366f1' }
];

function normalizeCalendarGroups(groups, events = []) {
    if (!Array.isArray(groups)) return ((events && events.length) ? LEGACY_CALENDAR_GROUPS : DEFAULT_CALENDAR_GROUPS).map(g => ({ ...g }));
    const out = groups.filter(g => g && g.id).map(g => ({
        id: String(g.id), name: String(g.name || 'Group'), colour: /^#[0-9a-f]{6}$/i.test(g.colour || '') ? g.colour : '#00d9a3'
    }));
    ['travel', 'sleep'].forEach(id => {
        if (!out.some(g => g.id === id)) out.push({ ...DEFAULT_CALENDAR_GROUPS.find(g => g.id === id) });
    });
    return out;
}

// The part of an expense you pay. A split expense keeps its full cost
// (and category) but only your share counts in your figures.
function myAmount(e) {
    const amount = e.amount || 0;
    if (!e.split) return amount;
    const share = typeof e.myShare === 'number' && isFinite(e.myShare) ? e.myShare : amount / 2;
    return Math.min(Math.max(share, 0), Math.max(amount, 0));
}

// Partner payments dated from..to (inclusive, 'YYYY-MM-DD' strings)
function partnerPaidBetween(from, to) {
    return (appData.partnerPayments || [])
        .filter(p => p.date && p.date >= from && p.date <= to)
        .reduce((s, p) => s + (p.amount || 0), 0);
}

// ================================================================
// SHARED DEFINITIONS
// Every screen uses these so the same question always gets the same
// answer: one tax rate, one meaning of "this FY", and averages taken
// over the same completed months.
// ================================================================

function isInFY(dateStr) {
    const d = parseLocalDate(dateStr);
    return d >= FY_START && d <= FY_END;
}

// Expenses counted in totals (not excluded) and dated in this FY
function getFYExpenses() {
    return getFilteredExpenses().filter(e => isInFY(e.date));
}

// Categories that have spending this FY but aren't in your category list
// (blank, old, renamed or differently spelt). They're always shown and
// counted, so no spending is ever hidden from the budget tables.
function getUnlistedCategories() {
    const listed = new Set(appData.categories || DEFAULT_CATEGORIES);
    return [...new Set(getFYExpenses().map(e => e.category || 'Other'))].filter(c => !listed.has(c)).sort();
}

// Your categories followed by any unlisted ones with spending
function getSpendingCategories() {
    return [...(appData.categories || DEFAULT_CATEGORIES), ...getUnlistedCategories()];
}

// Deductible expenses dated in this FY (excluded-from-totals ones still
// count - excluding only affects budgets, not tax)
function getFYDeductibleTotal() {
    return (appData.expenses || []).filter(e => e.deductible && isInFY(e.date)).reduce((s, e) => s + myAmount(e), 0);
}

// The one tax rate used everywhere: projected tax for the year (after
// this year's deductions) as a share of projected gross pay.
function getFYTaxRate() {
    const gross = getFYIncomeProjection().annual;
    if (gross <= 0) return 0;
    return calculateTax(Math.max(0, gross - getFYDeductibleTotal())).total / gross;
}

// Logged pay that has landed in each month of this FY, keyed 'YYYY-MM'
function getPaidIncomeByMonth() {
    const byMonth = {};
    getPayEvents().filter(e => e.actual && e.payDate >= FY_START && e.payDate <= FY_END).forEach(e => {
        const key = monthKey(e.payDate);
        byMonth[key] = (byMonth[key] || 0) + e.amount;
    });
    return byMonth;
}

// Finished months of this FY that have any data (logged pay or expenses),
// starting from the first such month - so months before you started
// tracking don't count as $0 and drag averages down. Never includes the
// current month, and stops at 30 June for past years.
function getCompletedFYMonths() {
    const now = new Date();
    const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const withData = new Set([...Object.keys(getPaidIncomeByMonth()), ...getFYExpenses().map(e => monthKey(parseLocalDate(e.date)))]);
    const months = [];
    let started = false;
    for (let d = new Date(FY_START); d <= FY_END && d < currentMonthStart; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
        const key = monthKey(d);
        if (!started && !withData.has(key)) continue;
        started = true;
        months.push({ key, year: d.getFullYear(), month: d.getMonth(), weeks: new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() / 7 });
    }
    return months;
}

// Average month over the completed months: pay received, tax, expenses
// and what was left. Null until a month has finished.
function getCompletedMonthsAverage() {
    const months = getCompletedFYMonths();
    if (months.length === 0) return null;
    const keys = new Set(months.map(m => m.key));
    const paid = getPaidIncomeByMonth();
    const gross = months.reduce((s, m) => s + (paid[m.key] || 0), 0);
    // Your share of spending, less what your partner paid in those months
    const partner = (appData.partnerPayments || []).filter(p => p.date && keys.has(monthKey(parseLocalDate(p.date)))).reduce((s, p) => s + (p.amount || 0), 0);
    const expenses = getFYExpenses().filter(e => keys.has(monthKey(parseLocalDate(e.date)))).reduce((s, e) => s + myAmount(e), 0) - partner;
    const net = gross * (1 - getFYTaxRate());
    const n = months.length;
    const weeks = months.reduce((s, m) => s + m.weeks, 0);
    // Finished months with no pay logged usually mean shifts weren't entered
    const monthsWithoutPay = months.filter(m => !paid[m.key]).map(m => monthLabel(m.year, m.month));
    return {
        months, count: n, weeks, monthsWithoutPay,
        monthlyGross: gross / n, monthlyNet: net / n, monthlyExpenses: expenses / n,
        monthlySurplus: (net - expenses) / n, monthlyPartner: partner / n,
        label: n === 1 ? months[0].key : `${months[0].key} to ${months[n - 1].key}`
    };
}

// ================================================================
// HOME LOAN MATHS - shared by the Home and Rates tabs
// ================================================================

function remainingLoanMonths(loan) {
    const start = loan.startDate ? parseLocalDate(loan.startDate) : new Date();
    const now = new Date();
    const elapsed = (now.getFullYear() - start.getFullYear()) * 12 + (now.getMonth() - start.getMonth());
    return Math.max(12, (loan.term || 30) * 12 - Math.max(0, elapsed));
}

// Banks calculate repayments on the full balance (the offset only
// reduces interest), over the term you have left.
function repaymentAt(balance, annualRate, months) {
    const r = annualRate / 12;
    if (balance <= 0) return 0;
    if (r === 0) return balance / months;
    return balance * r * Math.pow(1 + r, months) / (Math.pow(1 + r, months) - 1);
}

// Minimum monthly repayment the way banks work it out: full balance
// over the term you have left. The offset doesn't lower the required
// repayment - it lowers the interest, so more of each payment goes to
// principal and the loan finishes early.
function calculateMonthlyRepayment(loan) {
    return repaymentAt(loan.currentBalance || 0, (loan.rate || 0) / 100, remainingLoanMonths(loan));
}

// Month-by-month payoff at a fixed monthly payment. Interest is charged
// on the balance minus the offset (offset assumed to stay the same).
// Returns the balance after each month and the total interest paid.
function simulateLoanPayoff(loan, monthlyPayment, maxMonths = 600) {
    const r = (loan.rate || 0) / 100 / 12;
    const offset = loan.offset || 0;
    let balance = loan.currentBalance || 0;
    let totalInterest = 0;
    const balances = [];
    while (balance > 0.005 && balances.length < maxMonths) {
        const interest = Math.max(0, balance - offset) * r;
        // Payment doesn't cover the interest: it never gets paid off
        if (monthlyPayment <= interest) return { balances, totalInterest, months: maxMonths, paidOff: false };
        totalInterest += interest;
        balance = Math.max(0, balance - (monthlyPayment - interest));
        balances.push(balance);
    }
    return { balances, totalInterest, months: balances.length, paidOff: balance <= 0.005 };
}

// Spare cash per month that could go to the loan on top of the required
// repayment: the average completed month's after-tax pay less expenses
// (which already include your mortgage repayments). 0 until a month of
// this FY has finished.
function getMonthlyLoanSurplus() {
    const avg = getCompletedMonthsAverage();
    return avg ? avg.monthlySurplus : 0;
}

// Dot-free unique ID (Math.random().toString(36) alone can contain a
// literal '.', which is harmless for getElementById but breaks anything
// that later treats the ID as a CSS selector).
function genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// Escape text before putting it into innerHTML
function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function getTaxBrackets() {
    return appData.taxBrackets || DEFAULT_TAX_BRACKETS;
}

// Medicare levy low-income threshold (singles). No levy below it, then
// it phases in at 10c per dollar over the threshold until it reaches the
// full 2%. This is the 2024-25 figure - check ato.gov.au each year.
const MEDICARE_LOW_INCOME_THRESHOLD = 27222;

// Low Income Tax Offset: $700, reduced by 5c/$ from $37,500 to $45,000,
// then by 1.5c/$ until it runs out at $66,667.
function lowIncomeTaxOffset(income) {
    if (income <= 37500) return 700;
    if (income <= 45000) return 700 - (income - 37500) * 0.05;
    if (income <= 66667) return 325 - (income - 45000) * 0.015;
    return 0;
}

// Brackets are inclusive whole-dollar ranges (0-18200, 18201-45000...),
// so each bracket taxes the dollars above the previous bracket's max.
function calculateTax(income) {
    income = Math.max(0, income || 0);
    const breakdown = [];
    let grossTax = 0;
    for (const bracket of getTaxBrackets()) {
        const lower = bracket.min > 0 ? bracket.min - 1 : 0;
        const taxable = Math.max(0, Math.min(income, bracket.max) - lower);
        if (taxable <= 0) continue;
        const amount = taxable * bracket.rate;
        breakdown.push({ bracket, taxable, amount });
        grossTax += amount;
    }
    const lito = Math.min(grossTax, lowIncomeTaxOffset(income));
    const tax = grossTax - lito;
    const medicare = Math.max(0, Math.min(income * 0.02, (income - MEDICARE_LOW_INCOME_THRESHOLD) * 0.10));
    return { tax, grossTax, lito, medicare, total: tax + medicare, breakdown };
}


// ================================================================
// NEW FINANCIAL YEAR
// Settings and running records carry over; the year's transactions
// don't. Income work done in late June but paid in July belongs to the
// new year (pay counts when it lands), so those shifts come across too.
// ================================================================

function buildNewYearData(old, newYear) {
    const copy = value => JSON.parse(JSON.stringify(value ?? null));
    const newStart = getFinancialYearRange(newYear).start;
    const carriedIncome = (old.income || [])
        .map(w => ({ ...copy(w), shifts: (w.shifts || []).filter(sh => getPayDate(sh.job, w.date) >= newStart).map(copy) }))
        .filter(w => w.shifts.length > 0);

    return {
        financialYear: newYear,
        income: carriedIncome,
        expenses: [],
        partnerPayments: [],
        livingInHomeSince: old.livingInHomeSince,
        homeOfficeLog: [],
        categories: copy(old.categories),
        budgets: copy(old.budgets),
        routine: copy(old.routine || []),
        routineIgnored: copy(old.routineIgnored || []),
        jobs: copy(old.jobs || []),
        rates: copy(old.rates),
        phRates: copy(old.phRates),
        payRises: copy(old.payRises || []),
        jobSettings: copy(old.jobSettings),
        loan: copy(old.loan),
        taxBrackets: copy(old.taxBrackets),
        rateTracker: copy(old.rateTracker),
        investments: copy(old.investments),
        planning: copy(old.planning),
        assets: copy(old.assets),
        liabilities: copy(old.liabilities),
        renovation: copy(old.renovation),
        events: copy(old.events),
        calendarGroups: copy(old.calendarGroups),
        tabLayout: copy(old.tabLayout),
        sleep: copy(old.sleep),
        lists: copy(old.lists)
    };
}

// ================================================================
// DATA NORMALIZATION
// ================================================================

function deepMergeDefaults(defaults, data) {
    if (Array.isArray(defaults)) {
        return (data !== undefined && data !== null && Array.isArray(data))
            ? data
            : JSON.parse(JSON.stringify(defaults));
    }
    if (defaults !== null && typeof defaults === 'object') {
        const result = {};
        const dataIsObject = data !== null && typeof data === 'object' && !Array.isArray(data);
        const keys = new Set([
            ...Object.keys(defaults),
            ...(dataIsObject ? Object.keys(data) : [])
        ]);
        keys.forEach(key => {
            result[key] = deepMergeDefaults(defaults[key], dataIsObject ? data[key] : undefined);
        });
        return result;
    }
    return (data !== undefined && data !== null) ? data : defaults;
}

// The three jobs every file had before jobs could be set up (only used to
// bring those older files across, see normalizeAppData)
const LEGACY_JOBS = [
    { id: 1, name: 'Avanale', colour: 'blue', ph: false },
    { id: 2, name: 'Cinema', colour: 'purple', ph: true },
    { id: 3, name: 'Thiess', colour: 'mint', ph: false }
];

function normalizeJobs(list) {
    const seen = new Set();
    return (Array.isArray(list) ? list : []).filter(j => j && Number.isInteger(Number(j.id)) && Number(j.id) > 0).map(j => ({
        id: Number(j.id),
        name: String(j.name || '').trim() || `Job ${j.id}`,
        colour: String(j.colour || 'blue'),
        ph: !!j.ph
    })).filter(j => !seen.has(j.id) && seen.add(j.id));
}

function normalizeAppData(rawData) {
    const normalized = deepMergeDefaults(DEFAULT_DATA, (rawData && typeof rawData === 'object') ? rawData : {});

    normalized.financialYear = Number.isInteger(rawData?.financialYear)
        ? rawData.financialYear
        : inferFinancialYear(normalized);

    // Budgets are user data, not structure: if the file has its own
    // budgets, use exactly those rather than merging the template's
    // example budgets back in for any category the file doesn't have.
    if (rawData && rawData !== DEFAULT_DATA && rawData.budgets && typeof rawData.budgets === 'object') {
        normalized.budgets = { ...rawData.budgets };
    }

    // Jobs. Files from before jobs could be set up had three fixed ones,
    // all paid weekly on the Wednesday: they become normal jobs with the
    // same ids, so every shift, rate and pay rise stays with its job. Their
    // old pay-cycle settings were never used, so they're dropped.
    if (!Array.isArray(rawData?.jobs)) {
        const r = rawData || {};
        const hadJobs = (Array.isArray(r.income) && r.income.length)
            || Object.values(r.rates || {}).some(v => Number(v) > 0)
            || (Array.isArray(r.payRises) && r.payRises.length);
        normalized.jobs = hadJobs ? LEGACY_JOBS.map(j => ({ ...j })) : [];
        if (hadJobs) {
            ['job1', 'job2', 'job3'].forEach(key => {
                const st = normalized.jobSettings?.[key];
                if (st) { delete st.payFrequency; delete st.payLagDays; delete st.payAnchor; delete st.expectedWeeklyHours; }
            });
        }
    }
    normalized.jobs = normalizeJobs(normalized.jobs);
    ['rates', 'phRates', 'jobSettings'].forEach(k => {
        if (!normalized[k] || typeof normalized[k] !== 'object' || Array.isArray(normalized[k])) normalized[k] = {};
    });

    // Holdings are purchases ("lots") with a US$ price paid per share and a
    // purchase date. Older files stored an A$ figure instead (a total as
    // costAud, or per share as costPerShareAud) and no date; there's no way
    // to know the US$ price from that, so it's kept only as a reminder.
    if (normalized.investments && Array.isArray(normalized.investments.holdings)) {
        normalized.investments.holdings = normalized.investments.holdings.map(h => {
            if (h.id && 'costPerShareUsd' in h) {
                // Own exchange rates (a removed feature) are dropped; the market rate is used
                const { paidFx, ...lot } = h;
                const sold = h.sold ? (({ paidFx: _, ...rest }) => rest)(h.sold) : null;
                return { ...lot, sold };
            }
            const legacy = h.costPerShareAud !== undefined ? parseFloat(h.costPerShareAud) || 0
                : h.costAud !== undefined && h.shares > 0 ? (parseFloat(h.costAud) || 0) / h.shares : 0;
            const { costAud, costPerShareAud, ...rest } = h;
            return {
                ...rest, id: h.id || genId(), costPerShareUsd: h.costPerShareUsd ?? null,
                purchaseDate: h.purchaseDate || '', purchaseFx: h.purchaseFx || null, sold: h.sold || null,
                ...(legacy > 0 ? { legacyCostPerShareAud: legacy } : {})
            };
        });
    }

    // Amounts stored as text (older files, hand edits) would be joined like
    // text instead of added ("50" + "30" = "5030"), so make them numbers.
    const toNumber = v => { const n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : 0; };

    // Expenses: ensure each has excludeFromTotals (default false)
    normalized.expenses = (normalized.expenses || []).map(e => ({
        ...e,
        amount: toNumber(e.amount),
        deductible: e.deductible || false,
        excludeFromTotals: e.excludeFromTotals || false,
        split: !!e.split,
        myShare: e.split && e.myShare !== null && e.myShare !== undefined && e.myShare !== '' ? toNumber(e.myShare) : null
    }));
    normalized.routine = normalizeRoutine(normalized.routine);
    normalized.routineIgnored = (Array.isArray(normalized.routineIgnored) ? normalized.routineIgnored : []).filter(k => typeof k === 'string');
    normalized.payRises = (Array.isArray(normalized.payRises) ? normalized.payRises : [])
        .filter(r => r && r.from && /^\d{4}-\d{2}-\d{2}$/.test(String(r.from)))
        .map(r => ({ id: r.id || genId(), job: Number(r.job) || 1, from: String(r.from), rate: toNumber(r.rate), phRate: toNumber(r.phRate) }));
    normalized.partnerPayments = (normalized.partnerPayments || [])
        .filter(p => p && p.date)
        .map(p => ({ id: p.id || genId(), date: String(p.date), amount: toNumber(p.amount) }));
    // Files from before this setting could be blank counted from 16 Nov 2026
    if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized.livingInHomeSince || '')) {
        const r = rawData || {};
        const hadData = (Array.isArray(r.income) && r.income.length) || (Array.isArray(r.expenses) && r.expenses.length);
        normalized.livingInHomeSince = hadData && !('livingInHomeSince' in r) ? '2026-11-16' : '';
    }

    normalized.assets = (normalized.assets || []).map(a => ({
        ...a,
        value: toNumber(a.value),
        lastUpdated: a.lastUpdated || null
    }));
    // Savings are the Home tab offset. Older files kept them as a Net Worth
    // asset too: drop those, keeping their figure if the Home tab has none.
    const savingsAssets = normalized.assets.filter(a => isSavingsAssetName(a.name));
    if (savingsAssets.length) {
        normalized.loan = normalized.loan || {};
        if (!toNumber(normalized.loan.offset)) normalized.loan.offset = savingsAssets[0].value;
        normalized.assets = normalized.assets.filter(a => !isSavingsAssetName(a.name));
    }
    // Each purchase has its own buffer (what must still be left in the
    // offset after buying it). Older files had one buffer for the plan.
    if (normalized.planning) {
        const oldBuffer = toNumber(normalized.planning.buffer);
        normalized.planning.goals = (normalized.planning.goals || []).map(g => ({
            ...g, buffer: g.buffer !== undefined ? toNumber(g.buffer) : oldBuffer
        }));
        delete normalized.planning.buffer;
        delete normalized.planning.monthlySaving;
    }

    normalized.liabilities = (normalized.liabilities || []).map(l => ({ ...l, value: toNumber(l.value) }));

    Object.keys(normalized.budgets || {}).forEach(cat => { normalized.budgets[cat] = toNumber(normalized.budgets[cat]); });

    normalized.events = (normalized.events || []).map(normalizeCalendarEvent);
    normalized.calendarGroups = normalizeCalendarGroups(normalized.calendarGroups, normalized.events);
    if (normalized.tabLayout) normalized.tabLayout = normalizeTabLayout(normalized.tabLayout);
    // Older 'in bed by / wake up' settings stay as they are until moved to the shared calendar
    if (normalized.calSleep) normalized.calSleep = normalizeSleepState(normalized.calSleep);

    normalized.lists = (normalized.lists || []).map(l => ({
        id: l.id || genId(),
        name: l.name || 'Untitled list',
        items: (l.items || []).map(it => ({
            id: it.id || genId(),
            text: it.text || '',
            done: it.done || false,
            starred: it.starred || false
        }))
    }));

    // Shopping now lives in its own shared document; older files carried it here
    if (normalized.shopping) normalized.shopping = normalizeShopping(normalized.shopping);
    else delete normalized.shopping;

    // Income: convert old format (hours1/hours2) to shifts if needed
    normalized.income = (normalized.income || []).map(week => {
        if (week.shifts && week.shifts.length > 0) {
            return { ...week, shifts: week.shifts.map(sh => ({ ...sh, job: toNumber(sh.job), hours: toNumber(sh.hours) })) };
        }
        // Old format: convert hours1/hours2 to shifts
        const shifts = [];
        if (week.hours1 > 0) {
            shifts.push({ job: 1, hours: week.hours1, id: genId() });
        }
        if (week.hours2 > 0) {
            shifts.push({ job: 2, hours: week.hours2, id: genId() });
        }
        return {
            ...week,
            shifts: shifts,
            hours1: undefined,
            hours2: undefined
        };
    });

    // Claude connector: entries already approved (so none goes in twice),
    // and home loan rate changes with the date each starts
    normalized.claudeImported = Array.isArray(normalized.claudeImported)
        ? normalized.claudeImported.filter(x => typeof x === 'string').slice(-300) : [];
    normalized.loan.rateChanges = Array.isArray(normalized.loan.rateChanges)
        ? normalized.loan.rateChanges.filter(r => r && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && Number.isFinite(Number(r.rate)))
            .map(r => ({ date: r.date, rate: Number(r.rate), lender: String(r.lender || '') })) : [];
    normalized.pendingShifts = {
        job1: Array.isArray(normalized.pendingShifts?.job1) ? normalized.pendingShifts.job1.filter(h => typeof h === 'number' && h > 0) : [],
        job2: Array.isArray(normalized.pendingShifts?.job2) ? normalized.pendingShifts.job2.filter(h => typeof h === 'number' && h > 0) : []
    };

    normalized.homeOfficeLog = (normalized.homeOfficeLog || []).map(e => ({
        id: e.id || genId(),
        date: e.date || toLocalISODate(),
        hours: typeof e.hours === 'number' ? e.hours : (parseFloat(e.hours) || 0),
        notes: e.notes || ''
    }));

    // JSON has no Infinity, so the top tax bracket's `max` is saved as
    // null and restored to Infinity here.
    normalized.taxBrackets = (normalized.taxBrackets || []).map((b, i, arr) => {
        if (b.max === null || b.max === undefined) {
            return { ...b, max: i === arr.length - 1 ? Infinity : b.max };
        }
        return b;
    });

    return normalized;
}