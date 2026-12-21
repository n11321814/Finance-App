(globalThis.APP_FILES = globalThis.APP_FILES || {})['loan.js'] = '20261221-235539';
// ================================================================
// LOAN - Home loan details, how you're tracking against the minimum
// repayments, payoff, and the balance graph (Home page)
//
// appData.loan: initial, startDate and term describe the loan and don't
// change. currentBalance, offset and rate are what they are now (the rate
// is just today's rate: no history is kept here, so the minimum schedule
// below is worked out at today's rate).
// ================================================================

const loanMoney = n => '$' + Math.round(n || 0).toLocaleString('en-AU');
const loanK = n => '$' + Math.round((n || 0) / 1000).toLocaleString('en-AU') + 'k';
const loanMonthYear = d => d.toLocaleDateString('en-AU', { month: 'short', year: 'numeric' });

// Whole months since the loan started (0 before it starts)
function loanMonthsElapsed(l, now = new Date()) {
    if (!l.startDate) return 0;
    const s = parseLocalDate(l.startDate);
    let m = (now.getFullYear() - s.getFullYear()) * 12 + (now.getMonth() - s.getMonth());
    if (now.getDate() < s.getDate()) m--;
    return Math.max(0, m);
}

// The minimum repayment schedule from the start: what you'd owe after m
// months if you'd only ever paid the minimum, at today's rate
function loanMinimumSchedule(l) {
    const P = l.initial || 0;
    const n = Math.round((l.term || 30) * 12);
    const r = (l.rate || 0) / 1200;
    const payment = repaymentAt(P, r * 12, n);
    const balanceAt = m => {
        if (m <= 0) return P;
        if (m >= n) return 0;
        if (r === 0) return Math.max(0, P - payment * m);
        const g = Math.pow(1 + r, m);
        return Math.max(0, P * g - payment * (g - 1) / r);
    };
    return { payment, months: n, balanceAt };
}

// How far ahead of (or behind) the minimum schedule you are today.
// monthsAhead: how many months of minimum repayments your balance is
// ahead by. withOffset also counts the offset as money against the loan.
function getLoanTracking(l = appData.loan || {}) {
    if (!(l.initial > 0) || !l.startDate || !(l.currentBalance >= 0)) return null;
    const s = loanMinimumSchedule(l);
    const elapsed = loanMonthsElapsed(l);
    const scheduled = s.balanceAt(elapsed);
    const balance = l.currentBalance || 0;
    // The first month the schedule gets down to your balance
    let k = 0;
    while (k < s.months && s.balanceAt(k) > balance + 0.5) k++;
    return {
        scheduled, balance, elapsed,
        ahead: scheduled - balance,
        monthsAhead: k - elapsed,
        withOffset: scheduled - balance + (l.offset || 0),
        paidOff: Math.max(0, (l.initial - balance) / l.initial)
    };
}

// When a month count from now lands
function loanDateIn(months) {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth() + months, 1);
}

// Payoff on the minimum, and with your spare money each month on top
function getLoanPayoff(l = appData.loan || {}) {
    const minimum = calculateMonthlyRepayment(l);
    const surplus = getMonthlyLoanSurplus();
    const min = simulateLoanPayoff(l, minimum);
    const withExtra = surplus > 0 ? simulateLoanPayoff(l, minimum + surplus) : null;
    return { minimum, surplus, min, withExtra };
}

// ================================================================
// THE LOAN CARD
// ================================================================

function renderLoan() {
    const l = appData.loan || DEFAULT_DATA.loan;
    const set = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v; };
    set('loanInitial', l.initial || '');
    set('loanStartDate', l.startDate || '');
    set('loanTerm', l.term || 30);
    set('loanCurrentBalance', l.currentBalance || '');
    set('offsetBalance', l.offset || '');
    set('loanRate', l.rate || '');

    // The loan itself, folded away once it's set
    const summary = document.getElementById('loanSetupSummary');
    if (summary) {
        const end = l.startDate ? parseLocalDate(l.startDate) : null;
        if (end) end.setMonth(end.getMonth() + Math.round((l.term || 30) * 12));
        summary.innerHTML = l.initial > 0 && l.startDate
            ? `<span class="private">${loanMoney(l.initial)}</span> from ${parseLocalDate(l.startDate).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })} over ${l.term || 30} years <span class="loan-muted">(ends ${loanMonthYear(end)})</span>`
            : 'Add what you borrowed, when, and the term';
    }
    const setup = document.getElementById('loanSetup');
    // Open while it's empty, folded once it's set (unless you opened it)
    if (setup && !setup.dataset.user) setup.open = !(l.initial > 0 && l.startDate);

    const t = getLoanTracking(l);
    const minimum = calculateMonthlyRepayment(l);
    const tile = (label, value, sub, cls = '') => `
        <div class="stat-tile ${cls}"><div class="label">${label}</div><div class="value private">${value}</div>${sub ? `<div class="sub private">${sub}</div>` : ''}</div>`;
    let tracking = '';
    if (t) {
        const months = Math.abs(t.monthsAhead);
        const monthsText = months >= 1 ? `${months} month${months === 1 ? '' : 's'} ${t.ahead >= 0 ? 'ahead' : 'behind'}` : 'right on it';
        tracking = t.ahead >= -50
            ? tile('Ahead of minimum', loanMoney(Math.max(0, t.ahead)), `${monthsText} · ${loanMoney(t.withOffset)} counting offset`, 'good')
            : tile('Behind minimum', loanMoney(-t.ahead), `${monthsText} · ${loanMoney(t.withOffset)} counting offset`, 'warn');
    }
    document.getElementById('loanDetails').innerHTML = `
        <div class="stat-tiles loan-tiles">
            ${tile('Minimum repayment', loanMoney(minimum), 'a month, for the term left')}
            ${tracking || tile('Ahead of minimum', '–', 'add your loan above')}
            ${t ? tile('Paid off', `${Math.round(t.paidOff * 100)}%`, `${loanMoney(l.initial - t.balance)} of ${loanMoney(l.initial)}`) : ''}
        </div>`;
}

// Saves as you change any box. Other loan fields (rate changes from Home
// Loans or Claude, and so on) are kept.
function updateLoan() {
    const num = id => { const v = parseFloat((document.getElementById(id) || {}).value); return isFinite(v) ? v : 0; };
    const old = appData.loan || {};
    const start = (document.getElementById('loanStartDate') || {}).value;
    appData.loan = {
        ...old,
        initial: num('loanInitial'),
        currentBalance: num('loanCurrentBalance'),
        rate: num('loanRate'),
        term: Math.max(1, Math.round(num('loanTerm')) || 30),
        offset: num('offsetBalance'),
        startDate: /^\d{4}-\d{2}-\d{2}$/.test(start || '') ? start : (old.startDate || toLocalISODate())
    };

    // The same loan balance on the Net Worth page (savings there read the offset)
    const loanLiability = appData.liabilities.find(l => l.name === 'Home Loan');
    if (loanLiability) {
        loanLiability.value = appData.loan.currentBalance;
    }

    updateUI();
}

// ================================================================
// PAYOFF: on the minimum, and with your spare money on top
// ================================================================

function renderPayoffSummary() {
    const l = appData.loan || DEFAULT_DATA.loan;
    const el = document.getElementById('payoffSummary');
    if (!(l.currentBalance > 0)) {
        el.innerHTML = '<div class="empty-state"><div class="message">Add your balance owing above</div></div>';
        return;
    }
    const p = getLoanPayoff(l);
    const when = sim => sim.paidOff ? loanMonthYear(loanDateIn(sim.months)) : 'Not paid off';
    const years = sim => sim.paidOff ? `${(sim.months / 12).toFixed(1)} years` : '';
    const termEnd = l.startDate ? parseLocalDate(l.startDate) : null;
    if (termEnd) termEnd.setMonth(termEnd.getMonth() + Math.round((l.term || 30) * 12));
    const col = (title, pay, sim, extra = '') => `
        <div class="payoff-col">
            <div class="payoff-col-title">${title}</div>
            <div class="payoff-row"><span>Each month</span><span class="private">${loanMoney(pay)}</span></div>
            <div class="payoff-row"><span>Paid off</span><span class="private">${when(sim)}${sim.paidOff ? ` <span class="loan-muted">(${years(sim)})</span>` : ''}</span></div>
            <div class="payoff-row"><span>Interest left</span><span class="private">${loanMoney(sim.totalInterest)}</span></div>
            ${extra}
        </div>`;
    const ex = p.withExtra;
    const saved = ex && ex.paidOff && p.min.paidOff ? p.min.months - ex.months : 0;
    el.innerHTML = `
        <div class="payoff-cols">
            ${col('Minimum repayments', p.minimum, p.min, termEnd ? `<div class="payoff-row"><span>Term ends</span><span>${loanMonthYear(termEnd)}</span></div>` : '')}
            ${ex ? col(`With your spare money <span class="loan-muted private">+${loanMoney(p.surplus)} a month</span>`, p.minimum + p.surplus, ex,
                `<div class="payoff-row good"><span>Saves</span><span class="private">${loanMoney(p.min.totalInterest - ex.totalInterest)} and ${(saved / 12).toFixed(1)} years</span></div>`)
            : `<div class="payoff-col payoff-none"><div class="payoff-col-title">With your spare money</div>
                <div class="loan-muted">No spare money on average this year after expenses (which include the repayments), so this is the same as the minimum.</div></div>`}
        </div>
        <div class="loan-muted" style="margin-top:8px;">Your offset stays at ${loanMoney(l.offset)} in both, which keeps cutting the interest.</div>`;
}

// ================================================================
// GRAPH: your balance from the start to now, where it's heading, and the
// minimum repayment path (dashed). Marked only at the big milestones.
// ================================================================

// Puts labels above their point, or below if that's taken, and leaves out
// any that would still overlap (the important ones go first)
function placeGraphLabels(items, left, right, top, bottom) {
    const placed = [];
    const overlaps = b => placed.some(p => b.x1 < p.x2 + 4 && b.x2 > p.x1 - 4 && b.y1 < p.y2 + 2 && b.y2 > p.y1 - 2);
    return items.sort((a, b) => a.priority - b.priority).map(it => {
        const w = it.text.length * it.size * 0.58 + 6, h = it.size + 3;
        let x = it.x, anchor = 'middle';
        if (x - w / 2 < left) { anchor = 'start'; x = Math.max(left, x - 6); }
        else if (x + w / 2 > right) { anchor = 'end'; x = Math.min(right, x + 6); }
        const x1 = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
        for (const dy of it.offsets || [-12, 18]) {
            const y = it.y + dy;
            const box = { x1, x2: x1 + w, y1: y - h + 3, y2: y + 3 };
            if (box.y1 < top || box.y2 > bottom || overlaps(box)) continue;
            placed.push(box);
            return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${it.size}" class="${it.cls}"${it.fill ? ` fill="${it.fill}"` : ''}${it.weight ? ` font-weight="${it.weight}"` : ''}>${it.text}</text>`;
        }
        return '';
    }).join('');
}

function renderLoanLineGraph() {
    const container = document.getElementById('loanLineGraph');
    const l = appData.loan || DEFAULT_DATA.loan;
    const balance = l.currentBalance || 0;
    const initial = l.initial || balance;
    if (!(initial > 0)) {
        container.innerHTML = '<div class="empty-state"><div class="message">Add your loan above to see the graph</div></div>';
        return;
    }
    const now = new Date();
    const yearOf = d => d.getFullYear() + (d.getMonth() + (d.getDate() - 1) / 31) / 12;
    const start = l.startDate ? parseLocalDate(l.startDate) : now;
    const startYear = yearOf(start);
    const nowYear = Math.max(startYear, yearOf(now));

    // Where it's heading: the minimum plus your spare money each month
    const p = getLoanPayoff(l);
    const ahead = p.withExtra || p.min;
    const proj = [{ year: nowYear, balance }];
    ahead.balances.forEach((b, i) => proj.push({ year: nowYear + (i + 1) / 12, balance: b }));
    const willPayOff = ahead.paidOff;

    // The minimum repayment path from the start (at today's rate)
    const s = loanMinimumSchedule(l);
    const minPath = [];
    for (let m = 0; m <= s.months; m += 3) minPath.push({ year: startYear + m / 12, balance: s.balanceAt(m) });
    minPath.push({ year: startYear + s.months / 12, balance: 0 });
    const t = getLoanTracking(l);

    // Size and scales
    const containerWidth = container.clientWidth || 900;
    const graphWidth = Math.max(containerWidth, window.innerWidth <= 600 ? 280 : 600);
    const narrow = graphWidth < 500;
    const graphHeight = narrow ? 260 : 320;
    const margin = { top: 24, right: narrow ? 12 : 24, bottom: 30, left: narrow ? 46 : 62 };
    const innerWidth = graphWidth - margin.left - margin.right;
    const innerHeight = graphHeight - margin.top - margin.bottom;
    const lastYear = Math.max(proj[proj.length - 1].year, minPath[minPath.length - 1].year, nowYear + 1);
    const minYear = startYear, maxYear = lastYear + (lastYear - startYear) * 0.02;
    const niceStep = rough => {
        const mag = Math.pow(10, Math.floor(Math.log10(rough)));
        const f = rough / mag;
        return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
    };
    const tickSpacing = niceStep(initial * 1.05 / 4);
    const yMax = Math.ceil(initial * 1.05 / tickSpacing) * tickSpacing;
    const X = y => margin.left + ((y - minYear) / (maxYear - minYear)) * innerWidth;
    const Y = b => margin.top + innerHeight - (b / yMax) * innerHeight;
    const path = pts => pts.map((pt, i) => `${i ? 'L' : 'M'}${X(pt.year).toFixed(1)},${Y(pt.balance).toFixed(1)}`).join(' ');

    // Grid and axes: years spaced so the labels never touch
    let grid = '', yLabels = '', xLabels = '';
    for (let v = 0; v <= yMax + 0.5; v += tickSpacing) {
        grid += `<line x1="${margin.left}" y1="${Y(v)}" x2="${margin.left + innerWidth}" y2="${Y(v)}" class="grid-line"/>`;
        yLabels += `<text x="${margin.left - 8}" y="${Y(v) + 4}" class="axis-label-left" font-size="11">${loanK(v)}</text>`;
    }
    const pxPerYear = innerWidth / (maxYear - minYear);
    const yearStep = [1, 2, 5, 10].find(st => st * pxPerYear >= (narrow ? 44 : 52)) || 10;
    for (let y = Math.ceil(minYear / yearStep) * yearStep; y <= maxYear; y += yearStep) {
        xLabels += `<text x="${X(y)}" y="${margin.top + innerHeight + 20}" class="axis-label" font-size="11" text-anchor="middle">${y}</text>`;
    }

    // Milestones: start, now, a quarter, half and three quarters paid, paid off
    const lineColour = willPayOff ? 'var(--green)' : 'var(--blue)';
    const marks = [];
    const labels = [];
    const left = margin.left, right = margin.left + innerWidth, top = 2, bottom = margin.top + innerHeight - 2;
    const mark = (year, bal, text, priority, opts = {}) => {
        marks.push(`<circle cx="${X(year)}" cy="${Y(bal)}" r="${opts.r || 4}" fill="${opts.fill || lineColour}"${opts.stroke ? ` stroke="${opts.stroke}" stroke-width="2"` : ''}/>`);
        labels.push({ x: X(year), y: Y(bal), text, priority, size: opts.size || 10, cls: 'data-label', fill: opts.labelFill || 'var(--text-secondary)', weight: opts.weight, offsets: opts.offsets });
    };
    mark(startYear, initial, `Start ${loanK(initial)}`, 2);
    [0.25, 0.5, 0.75].forEach((q, i) => {
        if (balance <= initial * (1 - q)) return;   // already past it
        const hit = proj.find(pt => pt.balance <= initial * (1 - q));
        if (hit) mark(hit.year, hit.balance, `${q * 100}% paid ${Math.floor(hit.year)}`, 4 + i);
    });
    if (willPayOff) {
        const end = proj[proj.length - 1];
        mark(end.year, 0, `Paid off ${Math.floor(end.year)}`, 1, { r: 5, fill: 'var(--green)', labelFill: 'var(--green)', weight: 700, offsets: [-12, -26] });
    }
    const minEnd = minPath[minPath.length - 1];
    labels.push({ x: X(minEnd.year), y: Y(0), text: `Minimum ends ${Math.floor(minEnd.year)}`, priority: 7, size: 10, cls: 'data-label', fill: 'var(--text-muted)', offsets: [-12, -30, -44] });
    // Now goes on top of everything
    labels.push({ x: X(nowYear), y: Y(balance), text: `Now ${loanK(balance)}`, priority: 0, size: 11, cls: 'current-label', fill: 'var(--ink)', weight: 700, offsets: [-14, 22] });

    const area = `${path([{ year: startYear, balance: initial }, ...proj])} L${X(proj[proj.length - 1].year)},${Y(0)} L${X(startYear)},${Y(0)} Z`;
    const months = t ? Math.abs(t.monthsAhead) : 0;
    const headline = willPayOff
        ? `<span style="color:var(--green);font-weight:600;">✓ Paid off in ${((proj[proj.length - 1].year) - nowYear).toFixed(1)} years (${Math.floor(proj[proj.length - 1].year)})</span>`
        : `<span style="color:var(--red);font-weight:600;">⚠️ Not paid off at this rate within 50 years</span>`;
    const trackingNote = t ? (t.ahead >= -50
        ? ` · <span class="private">${loanMoney(t.ahead)} ahead of the minimum${months >= 1 ? ` (${months} month${months === 1 ? '' : 's'})` : ''}</span>`
        : ` · <span class="private" style="color:var(--amber);">${loanMoney(-t.ahead)} behind the minimum</span>`) : '';

    container.innerHTML = `
        <div class="loan-graph-head">
            <div>${headline}<span class="loan-muted">${trackingNote}</span></div>
            <div class="loan-legend"><span><i class="lg-solid" style="background:${lineColour};"></i>Your balance</span><span><i class="lg-dash"></i>Minimum repayments from the start</span></div>
        </div>
        <div class="line-graph" style="width:100%;">
            <svg width="${graphWidth}" height="${graphHeight}" style="display:block;width:100%;height:${graphHeight}px;overflow:visible;">
                ${grid}
                <path d="${area}" fill="rgba(16,185,129,0.05)" stroke="none"/>
                <path d="${path(minPath)}" fill="none" stroke="var(--ink-4)" stroke-width="1.5" stroke-dasharray="5 5"/>
                <path d="${path([{ year: startYear, balance: initial }, { year: nowYear, balance }])}" fill="none" stroke="${lineColour}" stroke-width="2.5" stroke-linecap="round" opacity="0.6"/>
                <path d="${path(proj)}" fill="none" stroke="${lineColour}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
                ${marks.join('')}
                <circle cx="${X(nowYear)}" cy="${Y(balance)}" r="6.5" fill="var(--bg)" stroke="var(--ink)" stroke-width="2.5"/>
                ${placeGraphLabels(labels, left, right, top, bottom)}
                ${xLabels}
                ${yLabels}
            </svg>
        </div>`;
}
