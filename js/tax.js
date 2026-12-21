(globalThis.APP_FILES = globalThis.APP_FILES || {})['tax.js'] = '20261221-235539';
// ================================================================
// TAX - Tax calculations, bracket editor
// ================================================================

// ================================================================
// TAX PAGE - headline figures, how the tax is worked out, deductions,
// shares sold. The full end-of-year report (summary.js) is print only.
// ================================================================

// All the tax figures for this financial year in one place
function getTaxPicture() {
    const projection = getFYIncomeProjection();
    const income = projection.annual;
    const deductions = getFYDeductibleTotal();
    const cgt = getFYCapitalGains();
    const taxable = Math.max(0, income - deductions + cgt.netCapitalGain);
    const tax = calculateTax(taxable);
    // Take-home pay is worked out on pay alone (share gains aside)
    const payTax = cgt.netCapitalGain ? calculateTax(Math.max(0, income - deductions)).total : tax.total;
    const takeHome = income - payTax;
    return {
        income, paid: projection.actualToDate, expected: projection.projectedRemaining,
        deductions, cgt, taxable, tax, takeHome,
        effectiveRate: income + cgt.netCapitalGain > 0 ? tax.total / (income + cgt.netCapitalGain) : 0,
        yearOver: new Date() > FY_END
    };
}

function renderTaxPage() {
    const el = document.getElementById('taxPage');
    if (!el) return;
    const t = getTaxPicture();
    const $ = n => (n < 0 ? '-$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-AU');
    const fy = `${FY_START.getFullYear()}–${String(FY_END.getFullYear()).slice(-2)}`;
    const kpi = (label, value, sub, cls = '') => `
        <div class="tax-kpi ${cls}">
            <div class="label">${label}</div>
            <div class="value private">${value}</div>
            <div class="sub private">${sub}</div>
        </div>`;

    // How it's worked out
    const row = (label, value, cls = '') => `<tr class="${cls}"><td>${label}</td><td class="private">${value}</td></tr>`;
    const range = b => b.max === Infinity ? `over ${$(b.min - 1)}` : `${$(b.min)} – ${$(b.max)}`;
    const brackets = t.tax.breakdown.filter(x => x.amount > 0).map(({ bracket, taxable, amount }) =>
        row(`${(bracket.rate * 100).toFixed(bracket.rate * 100 % 1 ? 1 : 0)}% on ${range(bracket)} <span class="tax-dim">(${$(taxable)})</span>`, $(amount), 'indent')).join('');
    const workings = `
        <table class="tax-workings">
            <tbody>
                ${t.yearOver ? row('Pay', $(t.income)) : row('Pay so far', $(t.paid)) + row('Still expected to 30 June', $(t.expected))}
                ${t.deductions ? row('Less deductions', '-' + $(t.deductions)) : ''}
                ${t.cgt.netCapitalGain ? row('Plus share gains', $(t.cgt.netCapitalGain)) : ''}
                ${row('Taxable income', $(t.taxable), 'total')}
                ${brackets || row('No tax below the tax-free threshold', '$0', 'indent')}
                ${t.tax.lito ? row('Less low income offset', '-' + $(t.tax.lito), 'indent') : ''}
                ${row('Medicare levy', $(t.tax.medicare), 'indent')}
                ${row('Total tax', $(t.tax.total), 'total')}
            </tbody>
        </table>`;

    // Deductions by category, with the items folded away
    const dedItems = (appData.expenses || []).filter(e => e.deductible && isInFY(e.date))
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const byCat = sumExpensesByCategory(dedItems);
    const deductionsHtml = dedItems.length ? `
        <table class="tax-workings">
            <tbody>
                ${Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => row(escapeHtml(c), $(v))).join('')}
                ${row('Total', $(t.deductions), 'total')}
            </tbody>
        </table>
        <details class="tax-items">
            <summary>${dedItems.length} item${dedItems.length === 1 ? '' : 's'}</summary>
            ${dedItems.map(e => `
                <div class="tax-item-row">
                    <span class="tax-dim">${escapeHtml(e.date || '')}</span>
                    <span>${escapeHtml(e.description || e.category || 'Expense')}</span>
                    <span class="private">$${myAmount(e).toFixed(2)}</span>
                </div>`).join('')}
        </details>`
        : '<div class="tax-empty">Tick Deductible when adding an expense and it shows here.</div>';

    const cgt = t.cgt;
    const sharesHtml = cgt.sales.length ? `
        <div class="card">
            <div class="card-header"><div class="card-title">Shares Sold</div><span class="tax-card-total private">${$(cgt.netCapitalGain)} taxable</span></div>
            <table class="tax-workings"><tbody>
                ${cgt.sales.map(({ lot, result }) => row(`${escapeHtml(lot.symbol)} <span class="tax-dim">${escapeHtml(lot.sold.date)}${result.heldDays > 365 ? ' · 50% discount' : ''}</span>`, $(result.gainAud))).join('')}
            </tbody></table>
            ${cgt.lossCarriedForward ? `<div class="tax-empty">Loss carried forward: <span class="private">${$(cgt.lossCarriedForward)}</span></div>` : ''}
            ${cgt.unpriced ? `<div class="tax-empty">${cgt.unpriced} sale(s) missing a purchase price, not counted</div>` : ''}
        </div>` : '';

    el.innerHTML = `
        <div class="tax-head">
            <div>
                <div class="tax-title">${fy} tax estimate</div>
                <div class="tax-dim">${t.yearOver ? 'Full year' : 'Pay so far plus what’s expected to 30 June'}</div>
            </div>
            <button class="btn btn-outline btn-sm" onclick="printEoySummary()">Print year summary</button>
        </div>
        <div class="tax-kpis">
            ${kpi('Income', $(t.income), t.yearOver ? 'this year' : `${$(t.paid)} paid so far`)}
            ${kpi('Taxable income', $(t.taxable), t.deductions ? `after ${$(t.deductions)} deductions` : 'no deductions yet')}
            ${kpi('Estimated tax', $(t.tax.total), `${(t.effectiveRate * 100).toFixed(1)}% of income`, 'tax')}
            ${kpi('Take-home', $(t.takeHome / 52) + '<span class="per">/wk</span>', `${$(t.takeHome / 12)}/mo · ${$(t.takeHome)}/yr`, 'home')}
        </div>
        <div class="grid-2 tax-cards">
            <div class="card">
                <div class="card-header"><div class="card-title">How It's Worked Out</div></div>
                ${workings}
            </div>
            <div>
                <div class="card">
                    <div class="card-header"><div class="card-title">Deductions</div><span class="tax-card-total private">${$(t.deductions)}</span></div>
                    ${deductionsHtml}
                </div>
                ${sharesHtml}
            </div>
        </div>`;
}

// Old names, kept so other code can still call them
function renderTaxSummary() { renderTaxPage(); }
function renderTaxProjection() {}
function renderDeductibleList() {}

// ================================================================
// TAX BRACKET EDITOR
// ================================================================

function renderTaxBracketEditor() {
    const container = document.getElementById('taxBracketEditor');
    const brackets = getTaxBrackets();
    
    const rateClasses = ['rate-0', 'rate-1', 'rate-2', 'rate-3', 'rate-4'];
    
    container.innerHTML = `
        ${brackets.map((b, idx) => {
            const isLast = idx === brackets.length - 1;
            return `
                <div class="tax-bracket-row">
                    <span style="color:var(--text-muted);font-size:11px;min-width:30px;">From</span>
                    <input class="bracket-input" type="number" step="100" value="${b.min}" 
                           onchange="updateTaxBracketMin(${idx}, this.value)" style="width:80px;min-width:70px;">
                    <span class="bracket-arrow">→</span>
                    ${isLast ? 
                        `<span style="display:inline-flex;align-items:center;justify-content:center;color:var(--text-secondary);font-size:13px;width:80px;min-width:70px;">∞</span>` :
                        `<input class="bracket-input" type="number" step="100" value="${b.max}" 
                                onchange="updateTaxBracketMax(${idx}, this.value)" style="width:80px;min-width:70px;">
                        `
                    }
                    <span style="color:var(--text-muted);font-size:11px;margin-left:4px;">Rate:</span>
                    <input class="bracket-input rate-input ${rateClasses[idx % rateClasses.length]}" 
                           type="number" step="0.1" value="${(b.rate * 100).toFixed(1)}" 
                           onchange="updateTaxBracketRate(${idx}, this.value)">
                    <span style="color:var(--text-secondary);font-size:12px;">%</span>
                    <span class="bracket-desc">${escapeHtml(b.description || '')}</span>
                </div>
            `;
        }).join('')}
        <div style="margin-top:12px;font-size:11px;color:var(--text-muted);">
            💡 Medicare (2%, none below ~$27k, phased in above that) and the low income tax offset are applied separately. The last bracket extends to infinity.
        </div>
    `;
}

function updateTaxBracketMin(index, value) {
    const newMin = parseFloat(value);
    if (isNaN(newMin) || newMin < 0) return;
    appData.taxBrackets[index].min = newMin;
    updateUI();
}

function updateTaxBracketMax(index, value) {
    const newMax = parseFloat(value);
    if (isNaN(newMax) || newMax < 0) return;
    appData.taxBrackets[index].max = newMax;
    updateUI();
}

function updateTaxBracketRate(index, value) {
    const rate = parseFloat(value) / 100;
    if (isNaN(rate) || rate < 0) return;
    appData.taxBrackets[index].rate = rate;
    updateUI();
}

// ================================================================
// TAX RETURN FIGURES - reference numbers for lodging, folded away.
// Estimates from what's logged here, not a substitute for your
// income statements in myGov.
// ================================================================

// 2026–27 figures (ATO). Other years use these with a note.
const TAX_YEAR_FIGURES = {
    2027: {
        superRate: 0.12, concessionalCap: 32500,
        // HELP compulsory repayment (marginal from 2025–26)
        help: { min: 69528, mid: 129717, midBase: 9028.35, top: 186050 }
    }
};

function taxYearFigures() {
    const year = FY_END.getFullYear();
    return { ...(TAX_YEAR_FIGURES[year] || TAX_YEAR_FIGURES[2027]), exact: !!TAX_YEAR_FIGURES[year] };
}

// Estimated compulsory HELP repayment on a repayment income
function helpRepayment(income) {
    const h = taxYearFigures().help;
    if (income <= h.min) return 0;
    if (income <= h.mid) return (income - h.min) * 0.15;
    if (income <= h.top) return h.midBase + (income - h.mid) * 0.17;
    return income * 0.10;
}

function getTaxReturnFigures() {
    const t = getTaxPicture();
    const fig = taxYearFigures();
    // Pay by employer, counted by payday like income statements
    const paid = {}, expected = {};
    getPayEvents().filter(e => e.payDate >= FY_START && e.payDate <= FY_END).forEach(e => {
        const into = e.actual ? paid : expected;
        into[e.jobId] = (into[e.jobId] || 0) + e.amount;
    });
    const employers = getJobs().map(j => ({ name: j.name, paid: paid[j.id] || 0, expected: (paid[j.id] || 0) + (expected[j.id] || 0) }))
        .filter(e => e.expected > 0);
    // Marginal rate and room left in the bracket
    const brackets = getTaxBrackets();
    const bracket = brackets.find(b => t.taxable <= b.max) || brackets[brackets.length - 1];
    const toNext = bracket.max === Infinity ? null : bracket.max - t.taxable;
    const nextRate = brackets[brackets.indexOf(bracket) + 1]?.rate;
    // Deductions
    const items = (appData.expenses || []).filter(e => e.deductible && isInFY(e.date));
    const largest = items.reduce((m, e) => (!m || myAmount(e) > myAmount(m) ? e : m), null);
    const wfhHours = (appData.homeOfficeLog || []).filter(e => isInFY(e.date)).reduce((s, e) => s + (e.hours || 0), 0);
    const superPaid = t.paid * fig.superRate, superYear = t.income * fig.superRate;
    const endYear = FY_END.getFullYear();
    return {
        t, fig, employers, bracket, toNext, nextRate,
        deductionItems: items.length, largest, wfhHours,
        superPaid, superYear, capLeft: Math.max(0, fig.concessionalCap - superYear),
        help: helpRepayment(t.taxable),
        dates: { fyEnd: `30 June ${endYear}`, taxReady: `14 July ${endYear}`, lodge: `31 October ${endYear}` }
    };
}

function renderTaxReturnFigures() {
    const el = document.getElementById('taxReturnFigures');
    if (!el) return;
    const f = getTaxReturnFigures();
    const t = f.t;
    const $ = n => (n < 0 ? '-$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-AU');
    const pct = r => (r * 100).toFixed(r * 100 % 1 ? 1 : 0) + '%';
    const row = (label, value, note = '') => `<div class="stat-row"><span>${label}${note ? ` <span class="tax-dim">${note}</span>` : ''}</span><span class="private">${value}</span></div>`;
    const section = (title, body) => body ? `<section class="trf-section"><h4>${title}</h4>${body}</section>` : '';
    const yearNote = f.fig.exact ? '' : ' (2026–27 figures)';
    const cgt = t.cgt;

    el.innerHTML = `
        <div class="trf-grid">
            ${section('Salary and wages', f.employers.map(e => row(escapeHtml(e.name), t.yearOver ? $(e.paid) : `${$(e.paid)} <span class="tax-dim">/ ${$(e.expected)}</span>`)).join('')
                + row('Total', t.yearOver ? $(t.income) : `${$(t.paid)} <span class="tax-dim">/ ${$(t.income)}</span>`)
                + (t.yearOver ? '' : '<div class="tax-dim trf-note">Paid so far / expected for the year, by payday. Check against your income statements.</div>'))}
            ${section('Tax', [
                row('Taxable income', $(t.taxable)),
                row('Tax before offsets', $(t.tax.grossTax)),
                t.tax.lito ? row('Low income tax offset', '-' + $(t.tax.lito)) : '',
                row('Medicare levy', $(t.tax.medicare), '2%'),
                row('Total tax', $(t.tax.total)),
                row('Average per week', $(t.tax.total / 52)),
                row('Effective rate', pct(t.effectiveRate)),
                row('Marginal rate', pct(f.bracket.rate), 'on your next dollar'),
                f.toNext !== null && f.nextRate !== undefined ? row(`Until the ${pct(f.nextRate)} bracket`, $(f.toNext)) : ''
            ].join(''))}
            ${section('Deductions', t.deductions
                ? row('Total claimed', $(t.deductions)) + row('Items', String(f.deductionItems))
                  + (f.largest ? row('Largest', `${$(myAmount(f.largest))}`, escapeHtml(f.largest.description || f.largest.category || '')) : '')
                  + row('Tax saved', $(t.deductions * f.bracket.rate), 'roughly, at your marginal rate')
                  + (f.wfhHours ? row('Work from home hours', `${f.wfhHours}h · ${$(f.wfhHours * 0.70)}`, '70c an hour') : '')
                : '<div class="tax-dim">None marked deductible yet</div>')}
            ${section('Super' + yearNote, [
                row('Employer super so far', $(f.superPaid), pct(f.fig.superRate) + ' of pay'),
                row('Expected for the year', $(f.superYear)),
                row('Concessional cap', $(f.fig.concessionalCap)),
                row('Room under the cap', $(f.capLeft), 'for extra pre-tax contributions')
            ].join(''))}
            ${cgt.sales.length || cgt.lossCarriedForward ? section('Capital gains', [
                cgt.shortGains ? row('Gains, held under 12 months', $(cgt.shortGains)) : '',
                cgt.longGains ? row('Gains, held over 12 months', $(cgt.longGains)) : '',
                cgt.losses ? row('Losses', '-' + $(cgt.losses)) : '',
                row('Net capital gain', $(cgt.netCapitalGain), cgt.longGains ? 'after the 50% discount' : ''),
                cgt.lossCarriedForward ? row('Loss to carry forward', $(cgt.lossCarriedForward)) : ''
            ].join('')) : ''}
            ${section('HELP debt' + yearNote, row('Compulsory repayment', $(f.help), 'if you have a HELP debt')
                + `<div class="tax-dim trf-note">${f.help ? '15c per dollar over ' + $(f.fig.help.min) + ', worked out on taxable income' : 'Nothing to repay below ' + $(f.fig.help.min)}</div>`)}
            ${section('Key dates', row('Financial year ends', f.dates.fyEnd)
                + row('Income statements ready', f.dates.taxReady, 'usually')
                + row('Lodge yourself by', f.dates.lodge))}
        </div>
        <div class="tax-dim trf-note">Estimates from what's logged here. Your income statements in myGov are the real figures.</div>`;
}
