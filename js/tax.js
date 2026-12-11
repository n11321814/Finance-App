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
    if (!container) return;
    const brackets = getTaxBrackets();
    container.innerHTML = `
        <div class="tax-bracket-head"><span>From</span><span>To</span><span>Rate %</span></div>
        ${brackets.map((b, idx) => `
            <div class="tax-bracket-row">
                <input class="bracket-input" type="number" step="100" value="${b.min}" onchange="updateTaxBracketMin(${idx}, this.value)">
                ${idx === brackets.length - 1 ? '<span class="tax-dim">and up</span>'
                    : `<input class="bracket-input" type="number" step="100" value="${b.max}" onchange="updateTaxBracketMax(${idx}, this.value)">`}
                <input class="bracket-input" type="number" step="0.1" value="${(b.rate * 100).toFixed(1)}" onchange="updateTaxBracketRate(${idx}, this.value)">
            </div>`).join('')}
        <div class="tax-empty">Medicare levy and the low income offset are added automatically.</div>`;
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
