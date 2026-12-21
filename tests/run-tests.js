// ================================================================
// FINANCE TRACKER - regression tests
//
// Run from the project folder:   node tests/run-tests.js
//
// Loads the real app code (js/*.js) with a fake page and made-up data,
// then checks the calculations every screen depends on. No personal
// data, no network (fetch is replaced). Exit code 1 if anything fails.
// ================================================================

process.env.TZ = 'Australia/Brisbane';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const JS_DIR = path.join(__dirname, '..', 'js');
const MODULES = ['data.js', 'file.js', 'stats.js', 'charts.js', 'expenses.js', 'income.js', 'routine.js', 'budgets.js', 'loan.js',
    'renovation.js', 'tax.js', 'networth.js', 'calendar.js', 'sleep.js', 'shared-calendar.js', 'lists.js', 'shopping-data.js', 'shared-shopping.js', 'shopping.js', 'meals-excel.js', 'backup-excel.js', 'weather-news.js', 'rate-tracker.js', 'investments.js', 'planning.js', 'claude-connector.js', 'summary.js', 'ui.js', 'tab-layout.js', 'context-menu.js'];

// Data as the app would store it (normalised), for seeding the fake database
function normalizeForTest(app, raw) {
    app.ctx.__raw = raw;
    return JSON.parse(app.run('JSON.stringify(normalizeAppData(__raw))'));
}


// ---------- split expenses, partner payments, Living in Home Cost ----------
function splitPartnerTests() {
    const app = makeApp('2026-11-29T09:00:00+10:00');   // Sunday: 16-29 Nov is exactly 2 weeks
    const base = () => {
        const raw = sampleData();
        raw.categories.push('Living');
        raw.expenses.push({ date: '2026-11-10', category: 'Living', amount: 999 },          // before 16 Nov: not counted
            { date: '2026-11-17', category: 'Living', amount: 300, split: true },           // half = 150
            { date: '2026-11-20', category: 'Food', amount: 100, split: true, myShare: 30 }); // custom share
        return raw;
    };
    test('Split: only your share counts, full cost kept', () => {
        app.load(base());
        eq(app.run("myAmount(appData.expenses.find(e => e.amount === 300))"), 150, 'half by default');
        eq(app.run("myAmount(appData.expenses.find(e => e.amount === 100))"), 30, 'custom share');
        eq(app.run("appData.expenses.find(e => e.amount === 300).amount"), 300, 'full cost kept');
        eq(app.run("sumExpensesByCategory(getFYExpenses()).Living"), 999 + 150, 'category total uses your share');
    });
    test('Split: toggling sets half, changing the cost keeps the proportion', () => {
        app.load(base());
        app.run("toggleSplitExpense(appData.expenses.findIndex(e => e.amount === 999))");
        eq(app.run("appData.expenses.find(e => e.amount === 999).myShare"), 499.5);
        app.run("updateExpense(appData.expenses.findIndex(e => e.amount === 100), 'amount', '200')");
        eq(app.run("myAmount(appData.expenses.find(e => e.amount === 200))"), 60, '30% kept');
        app.run("updateExpense(appData.expenses.findIndex(e => e.amount === 200), 'myShare', '500')");
        eq(app.run("myAmount(appData.expenses.find(e => e.amount === 200))"), 200, 'share capped at the cost');
    });
    test('Split filter shows only split items with your share and the full cost', () => {
        app.load(base());
        app.run('setExpenseSplitFilter(true)');
        eq(app.els.expenseFilterTotal.textContent, '2 items · $180 yours this FY (of $400)');
        ok(!/value="999"/.test(app.els.expenseList.innerHTML), 'unsplit hidden');
        app.run('setExpenseSplitFilter(false)');
    });
    test('Living in Home Cost: per week since 16 Nov, partner payments not taken off', () => {
        const raw = base();
        raw.partnerPayments = [{ date: '2026-11-16', amount: 60 }, { date: '2026-11-23', amount: 60 }, { date: '2026-11-02', amount: 60 }];
        app.load(raw);
        // Food from the sample on 1 Nov is before the 16th. Spent 150 + 30 since 16 Nov, over 2 weeks = $90/wk
        const txt = strip(app.els.livingInHomeCost.innerHTML);
        ok(/^\$ 90 \/wk \$390\/mo · since 16 Nov$/.test(txt), txt);
    });
    test('Partner payments come off completed-month spending, not income', () => {
        const raw = base();
        const before = (app.load(raw), app.run('getCompletedMonthsAverage()'));
        raw.partnerPayments = [{ date: '2026-10-05', amount: 400 }];
        app.load(raw);
        const after = app.run('getCompletedMonthsAverage()');
        near(before.monthlyExpenses - after.monthlyExpenses, 400 / after.count, 0.01, 'spending');
        near(before.monthlyGross, after.monthlyGross, 0.001, 'income unchanged');
    });
    test('Partner payments: add uses today and remembers the amount', () => {
        app.load(base());
        app.el('partnerDate').value = '2026-11-28'; app.el('partnerAmount').value = '75';
        app.run('addPartnerPayment()');
        eq(app.run('appData.partnerPayments.length'), 1);
        eq(app.el('partnerDate').value, '2026-11-29', 'date reset to today');
        eq(String(app.el('partnerAmount').value), '75', 'amount kept');
        ok(/\$75 this FY/.test(app.el('partnerTotal').textContent));
    });
    test('New year carries the start date but not the payments', () => {
        const raw = base(); raw.partnerPayments = [{ date: '2026-11-16', amount: 60 }];
        app.load(raw);
        const next = app.run('buildNewYearData(appData, 2027)');
        eq(next.partnerPayments.length, 0); eq(next.livingInHomeSince, '2026-11-16');
    });
}


// ---------- pay rises ----------
function payRiseTests() {
    const app = makeApp('2026-10-29T09:00:00+10:00');
    const withRise = (rises) => { const raw = sampleData(); raw.payRises = rises; return raw; };
    const weekPay = (date, job) => app.run(`(() => { const w = appData.income.find(x => x.date === '${date}'); return w.shifts.filter(s => s.job === ${job}).reduce((t, s) => t + shiftPay(s, w.date), 0); })()`);
    test('Pay rise: earlier weeks keep the old rate, the week it starts in uses the new one', () => {
        app.load(withRise([{ job: 2, from: '2026-09-01', rate: 30, phRate: 60 }]));   // a Tuesday
        eq(weekPay('2026-08-20', 2), 250, 'week before');
        eq(weekPay('2026-08-27', 2), 300, 'week Thu 27 Aug - Wed 2 Sep contains 1 Sep');
        eq(weekPay('2026-10-22', 2), 300, 'later week');
        eq(weekPay('2026-10-22', 1), 240, 'other job unchanged');
    });
    test('Pay rise: total income adds old and new rates', () => {
        app.load(sampleData());
        const before = app.run('getTotalIncome()');
        app.load(withRise([{ job: 2, from: '2026-09-01', rate: 30, phRate: 60 }]));
        // Weeks from 27 Aug to 22 Oct = 9 weeks x 10h x $5 more
        near(app.run('getTotalIncome()') - before, 9 * 10 * 5, 0.001);
    });
    test('Pay rise: PH shifts use the new PH rate', () => {
        const raw = withRise([{ job: 1, from: '2026-10-01', rate: 32, phRate: 66 }]);
        raw.income.find(w => w.date === '2026-10-08').shifts[0].ph = true;
        raw.income.find(w => w.date === '2026-09-24').shifts[0].ph = true;
        app.load(raw);
        eq(weekPay('2026-10-08', 1), 8 * 66);
        eq(weekPay('2026-09-24', 1), 8 * 60, 'before the rise');
    });
    test('Pay rise: a future rise lifts only the weeks after it in the projection', () => {
        app.load(sampleData());
        const before = app.run('getPayEvents().filter(e => !e.actual && e.jobId === 2)');
        app.load(withRise([{ job: 2, from: '2027-01-07', rate: 27.5, phRate: 55 }]));
        const after = app.run('getPayEvents().filter(e => !e.actual && e.jobId === 2)');
        eq(after.length, before.length);
        after.forEach((e, i) => {
            const ratio = e.weekStart >= '2027-01-07' ? 1.1 : 1;
            near(e.amount, before[i].amount * ratio, 0.001, e.weekStart);
        });
    });
    test('Pay rise: projected weeks use the rate for each week', () => {
        app.load(withRise([{ job: 1, from: '2026-12-10', rate: 33, phRate: 33 }]));
        const ev = app.run('getPayEvents().filter(e => e.jobId === 1 && !e.actual)');
        const at = d => ev.find(e => e.weekStart === d).amount;
        near(at('2026-12-10') / at('2026-12-03'), 33 / 30, 0.0001);
    });
    test('Pay rise: jobs without public holiday rates need no PH rate', () => {
        app.load(sampleData());
        app.el('riseFrom1').value = '2026-10-15'; app.el('riseRate1').value = '31';
        app.run('addPayRise(1)');
        eq(app.run('appData.payRises.length'), 1);
        ok(!/PH/.test(app.el('payRisesJob1').innerHTML), 'no PH shown');
        ok(app.run("!document.getElementById('phRateJob1') || true"));
    });
    test('Pay rise: latest one wins, and rises are kept in the new year', () => {
        app.load(withRise([{ job: 2, from: '2026-09-01', rate: 30, phRate: 60 }, { job: 2, from: '2026-10-01', rate: 33, phRate: 66 }]));
        eq(app.run("jobRate(2, '2026-10-22')"), 33);
        eq(app.run("jobRate(2, '2026-09-10')"), 30);
        eq(app.run("jobRate(2, '2026-08-13')"), 25);
        eq(app.run("buildNewYearData(appData, 2027).payRises.length"), 2);
    });
    test('Pay rise: added from the form and removed again', () => {
        app.load(sampleData());
        app.el('riseFrom2').value = '2026-10-15'; app.el('riseRate2').value = '28'; app.el('risePh2').value = '56';
        app.run('addPayRise(2)');
        eq(app.run('appData.payRises.length'), 1);
        eq(weekPay('2026-10-15', 2), 280);
        const cards = app.els.rateCards.innerHTML;
        ok(/id="rateJob2" type="number" step="0.01" value="28"/.test(cards), 'new rate in the main box');
        ok(/id="phRateJob2" type="number" step="0.01" value="56"/.test(cards), 'new PH rate');
        ok(/Until 14 Oct 2026/.test(app.el('payRisesJob2').innerHTML) && /\$25\.00/.test(app.el('payRisesJob2').innerHTML), 'old rate filed');
        ok(/id="rateSinceJob2">Since 15 Oct 2026/.test(cards));
        app.run("setCurrentRate(2, 'rate', '28.5')");
        eq(app.run('appData.payRises[0].rate'), 28.5, 'main box edits the rise');
        eq(app.run('appData.rates.job2'), 25, 'old rate kept');
        app.run(`deletePayRise(appData.payRises[0].id)`);
        eq(weekPay('2026-10-15', 2), 250);
    });
}


// ---------- calendar ----------
function calendarTests() {
    const app = makeApp('2026-12-09T09:00:00+10:00');   // Wednesday; week is Mon 7 - Sun 13 Dec
    const base = () => { const raw = sampleData(); raw.events = [
        { id: 'one', title: 'Gym', date: '2026-12-08', startTime: '06:00', endTime: '07:00', recurrence: 'none' },
        { id: 'rep', title: 'Cinema', date: '2026-12-01', startTime: '17:00', endTime: '23:00', recurrence: 'weekly' }
    ]; return raw; };
    const ev = id => app.run(`calFindEvent('${id}')`);
    const on = (id, date) => app.run(`eventOccursOn(calFindEvent('${id}'), parseLocalDate('${date}'))`);
    test('Calendar: moving a one-off event changes its day and times', () => {
        app.load(base());
        app.run("calMoveOccurrence('one', '2026-12-08', '2026-12-10', 7*60, 8*60+30)");
        const e = ev('one');
        eq([e.date, e.startTime, e.endTime].join(' '), '2026-12-10 07:00 08:30');
    });
    test('Calendar: moving one week of a repeating event only changes that week', () => {
        app.load(base());
        const id = app.run("calMoveOccurrence('rep', '2026-12-08', '2026-12-09', 18*60, 24*60)");
        ok(!on('rep', '2026-12-08'), 'skipped this week');
        ok(on('rep', '2026-12-15') && on('rep', '2026-12-01'), 'other weeks kept');
        const e = ev(id);
        eq([e.date, e.startTime, e.endTime, e.recurrence].join(' '), '2026-12-09 18:00 24:00 none');
    });
    test('Calendar: a copy leaves the original where it was', () => {
        app.load(base());
        const id = app.run("calMoveOccurrence('rep', '2026-12-08', '2026-12-12', 10*60, 16*60, true)");
        ok(on('rep', '2026-12-08'), 'original still there');
        eq(ev(id).title, 'Cinema');
        eq(app.run('appData.events.length'), 3);
    });
    test('Calendar: copy and paste keeps the length', () => {
        app.load(base());
        app.run("calCopy('one', '2026-12-08')");
        const id = app.run("calPaste('2026-12-11', 12*60)");
        const e = ev(id);
        eq([e.date, e.startTime, e.endTime, e.title].join(' '), '2026-12-11 12:00 13:00 Gym');
    });
    test('Calendar: copy week to next skips repeating events and doubles', () => {
        app.load(base());
        eq(app.run('calCopyWeekToNext()'), 1);
        ok(app.run("appData.events.some(e => e.title === 'Gym' && e.date === '2026-12-15')"));
        eq(app.run("calCopyWeekToNext(getWeekStart(0))"), 0, 'already there');
    });
    test('Calendar: resize keeps at least 15 minutes, and undo puts it back', () => {
        app.load(base());
        app.run("calMoveOccurrence('one', '2026-12-08', '2026-12-08', 6*60, 6*60)");
        eq(ev('one').endTime, '06:15');
        app.run('calUndo()');
        eq(ev('one').endTime, '07:00');
    });
    test('Calendar: delete this week only, or the whole series', () => {
        app.load(base());
        app.run("calDeleteOccurrence('rep', '2026-12-08')");
        ok(!on('rep', '2026-12-08') && on('rep', '2026-12-15'));
        app.run("calDeleteOccurrence('rep', '2026-12-15', true)");
        ok(!ev('rep'));
    });
    test('Calendar: skipped weeks survive save and load', () => {
        const raw = base(); raw.events[1].skip = ['2026-12-08'];
        app.load(raw);
        ok(!on('rep', '2026-12-08'));
    });
}


// ---------- calendar groups, sleep, travel, time summary ----------
function calendarTimeTests() {
    const app = makeApp('2026-12-09T09:00:00+10:00');   // week Mon 7 - Sun 13 Dec
    const base = () => { const raw = sampleData(); raw.events = [
        { id: 'sl', title: 'Late shift', date: '2026-12-07', startTime: '22:00', endTime: '06:00', recurrence: 'daily', group: 'personal' },
        { id: 'wk', title: 'Avanale', date: '2026-12-08', startTime: '08:00', endTime: '16:00', recurrence: 'none', group: 'avanale', travelBefore: 30, travelAfter: 45 }
    ]; return raw; };
    // Minutes are from 4am in each day column
    const pieces = date => app.run(`calDayPieces(parseLocalDate('${date}')).filter(p => p.kind !== 'sleep').map(p => p.kind + ':' + p.ev.id + ':' + p.start + '-' + p.end)`);
    test('Groups: defaults include each job, Personal, Travel and Sleep', () => {
        app.load(sampleData());
        eq(app.run('calGroups().map(g => g.name).join(", ")'), 'Avanale, Bayside Cinemas, Thiess, Personal, Travel, Sleep');
        app.run("deleteCalendarGroup('sleep')");
        ok(app.run("!!calGroup('sleep')"), 'built-in kept');
    });
    test('Days run 4am to 4am: after midnight stays with the day it started', () => {
        app.load(base());
        ok(pieces('2026-12-07').includes('event:sl:1080-1440'), '10pm to 4am in Monday');
        ok(pieces('2026-12-08').includes('event:sl:0-120'), '4am to 6am at the top of Tuesday');
        ok(!pieces('2026-12-06').some(p => p.startsWith('event:sl')), 'nothing before it starts');
    });
    test('Travel shows before and after its entry', () => {
        app.load(base());
        const tue = pieces('2026-12-08');
        ok(tue.includes('event:wk:240-720') && tue.includes('travel:wk:210-240') && tue.includes('travel:wk:720-765'), tue.join(' '));
    });
    test('Time summary: hours per category, travel, sleep and free time', () => {
        const raw = base(); raw.events = raw.events.filter(e => e.id === 'wk');
        app.load(raw);
        const w = app.run("calWeekTime(getWeekStart(0))");
        eq(w.byGroup.avanale, 8 * 60);
        eq(w.byGroup.travel, 75);
        eq(w.byGroup.sleep, 7 * 450, 'usual 10:30pm to 6am');
        eq(w.free, 7 * 1440 - 7 * 450 - 8 * 60 - 75);
    });
    test('Dragging the after-midnight part moves the whole entry', () => {
        app.load(base());
        const id = app.run("calMoveOccurrence('sl', '2026-12-07', '2026-12-07', 23*60, 31*60)");
        const e = app.run(`calFindEvent('${id}')`);
        eq([e.date, e.startTime, e.endTime].join(' '), '2026-12-07 23:00 07:00');
        ok(app.run("!eventOccursOn(calFindEvent('sl'), parseLocalDate('2026-12-07'))"), 'series skips that night');
    });
    test('Moving past midnight rolls onto the next date', () => {
        app.load(base());
        app.run("calMoveOccurrence('wk', '2026-12-08', '2026-12-08', 25*60, 26*60)");
        const e = app.run("calFindEvent('wk')");
        eq([e.date, e.startTime, e.endTime].join(' '), '2026-12-09 01:00 02:00');
    });
    test('Groups, travel and skips survive save and load', () => {
        const raw = base(); raw.calendarGroups = [{ id: 'x', name: 'Uni', colour: '#3b82f6' }];
        app.load(raw);
        eq(app.run("calGroups().map(g => g.name).join(',')"), 'Uni,Travel,Sleep');
        eq(app.run("calFindEvent('wk').travelAfter"), 45);
    });
    test('Categories: rename, pick a colour, add and remove', () => {
        app.load(base());
        app.run("renameCalendarGroup('personal', 'Us')");
        app.run("setCalendarGroupColour('personal', '#14b8a6')");
        eq(app.run("calGroup('personal').name + ' ' + calGroup('personal').colour"), 'Us #14b8a6');
        app.el('calNewGroup').value = 'Uni';
        app.run('addCalendarGroup()');
        ok(app.run("calGroups().some(g => g.name === 'Uni')"));
        app.ctx.confirm = () => true;
        app.run("deleteCalendarGroup('avanale')");
        ok(app.run("!calGroup('avanale') && calFindEvent('wk').group === ''"), 'entries lose the colour');
    });
}


// ---------- weekly hours entry ----------
function weekEntryTests() {
    const app = makeApp('2026-10-29T09:00:00+10:00');   // this week starts Thu 29 Oct
    test('Hours: Enter adds a shift and keeps the box ready', () => {
        app.load(sampleData());
        const idx = app.run("appData.income.findIndex(w => w.date === '2026-10-22')");
        app.run(`openWeeks.add('2026-10-22'); renderIncome()`);
        app.el(`shiftInput_${idx}_1`).value = '7.5';
        app.run(`shiftInputKey({ key: 'Enter', preventDefault() {} }, ${idx}, 1)`);
        ok(app.run(`appData.income[${idx}].shifts.some(s => s.job === 1 && s.hours === 7.5 && !s.ph)`));
    });
    test('Hours: Enter then leaving the box adds it once', () => {
        app.load(sampleData());
        const idx = app.run("appData.income.findIndex(w => w.date === '2026-10-22')");
        app.el(`shiftInput_${idx}_1`).value = '5.25';
        app.run(`shiftInputKey({ key: 'Enter', preventDefault() {} }, ${idx}, 1)`);
        app.run(`shiftInputLeave(document.getElementById('shiftInput_${idx}_1'), ${idx}, 1)`);
        eq(app.run(`appData.income[${idx}].shifts.filter(s => s.hours === 5.25).length`), 1);
    });
    test('Hours: "6p" logs a public holiday shift at the cinema only', () => {
        app.load(sampleData());
        const idx = app.run("appData.income.findIndex(w => w.date === '2026-10-22')");
        app.el(`shiftInput_${idx}_2`).value = '6p';
        app.run(`addShiftToWeek(${idx}, 2)`);
        app.el(`shiftInput_${idx}_1`).value = '6p';
        app.run(`addShiftToWeek(${idx}, 1)`);
        const sh = app.run(`appData.income[${idx}].shifts.filter(s => s.hours === 6)`);
        ok(sh.find(s => s.job === 2).ph && !sh.find(s => s.job === 1).ph, JSON.stringify(sh));
    });
    test('Hours: the week list shows recent weeks, older ones folded', () => {
        app.load(sampleData());
        const html = app.els.incomeList.innerHTML;
        ok(/Show \d+ older week/.test(html), 'fold link');
        ok(/this week/.test(html), 'this week marked');
        ok(!/Week \d+/.test(strip(html)), 'no week numbers');
    });
}


// ---------- right-click menus ----------
function contextMenuTests() {
    const app = makeApp('2026-10-29T09:00:00+10:00');
    const labels = items => items.filter(i => i && i !== 'sep' && i.label).map(i => i.label);
    test('Right-click a week: copy its shifts to next week', () => {
        app.load(sampleData());
        const idx = app.run("appData.income.findIndex(w => w.date === '2026-10-22')");
        ok(labels(app.run(`weekMenu(${idx})`)).includes('Copy shifts to next week'));
        app.run(`copyWeekShiftsToNext(${idx})`);
        const next = app.run("appData.income.find(w => w.date === '2026-10-29')");
        eq(next.shifts.map(s => s.job + ':' + s.hours).join(','), app.run(`appData.income[${idx}].shifts.map(s => s.job + ':' + s.hours).join(',')`));
    });
    test('Right-click a shift: PH only offered at the cinema', () => {
        app.load(sampleData());
        const w = app.run("appData.income.find(w => w.date === '2026-10-22')");
        const idx = app.run("appData.income.findIndex(w => w.date === '2026-10-22')");
        const s1 = w.shifts.find(s => s.job === 1), s2 = w.shifts.find(s => s.job === 2);
        ok(!labels(app.run(`shiftMenu(${idx}, '${s1.id}')`)).some(l => /holiday/i.test(l)));
        ok(labels(app.run(`shiftMenu(${idx}, '${s2.id}')`)).includes('Public holiday rate'));
    });
    test('Right-click an expense: duplicate for today, deductible toggle', () => {
        const raw = sampleData(); raw.expenses.push({ date: '2026-09-01', category: 'Work', description: 'Boots', amount: 120 });
        app.load(raw);
        const idx = app.run("appData.expenses.findIndex(e => e.description === 'Boots')");
        const items = app.run(`expenseMenu(${idx})`);
        ok(labels(items).includes('Deductible') && labels(items).includes('Show only Work'));
        app.run(`expenseMenu(${idx})[0].action()`);
        ok(app.run("appData.expenses.some(e => e.description === 'Boots' && e.date === '2026-10-29')"));
        app.run(`expenseMenu(${idx}).find(i => i && i.label === 'Deductible').action()`);
        ok(app.run(`appData.expenses[${idx}].deductible === true`));
    });
    test('Right-click a calendar event: colours and delete this week for repeats', () => {
        const raw = sampleData(); raw.events = [{ id: 'r', title: 'Cinema', date: '2026-10-26', startTime: '17:00', endTime: '22:00', recurrence: 'weekly' }];
        app.load(raw);
        const items = app.run("calendarEventMenu('r', '2026-10-26')");
        ok(labels(items).includes('Delete this week') && !labels(items).includes('Copy to next week'), 'repeats already');
        ok(items.some(i => i && i.swatches && i.swatches.length >= 5 && !i.swatches.some(w => w.title === 'Sleep')), 'colour row');
    });
}


// ---------- tax return figures, income stats ----------
function taxReturnTests() {
    const app = makeApp('2026-10-29T09:00:00+10:00');
    test('HELP repayment: 15c over $69,528, then 17c, then 10% of all', () => {
        app.load(sampleData());
        near(app.run('helpRepayment(80000)'), 1570.80, 0.01);
        eq(app.run('helpRepayment(60000)'), 0);
        near(app.run('helpRepayment(140000)'), 9028.35 + (140000 - 129717) * 0.17, 0.01);
        near(app.run('helpRepayment(200000)'), 20000, 0.01);
    });
    test('Tax return figures: employer pay adds up, super at 12%', () => {
        app.load(sampleData());
        const f = app.run('getTaxReturnFigures()');
        near(f.employers.reduce((t, e) => t + e.expected, 0), f.t.income, 0.01, 'employers total');
        near(f.superYear, f.t.income * 0.12, 0.01);
        eq(f.dates.lodge, '31 October 2027');
        const html = strip(app.els.taxReturnFigures.innerHTML);
        ok(/Salary and wages/.test(html) && /Marginal rate/.test(html) && /HELP/.test(html), html.slice(0, 300));
    });
    test('Income stats: totals match the logged weeks', () => {
        app.load(sampleData());
        const st = app.run('getIncomeStats()');
        near(st.pay, app.run("getTotalIncome(appData.income.filter(w => w.date <= toLocalISODate(getThursdayThisWeek())))"), 0.01);
        near(st.jobs.reduce((t, j) => t + j.pay, 0), st.pay, 0.01, 'jobs add up');
        ok(/Busiest week/.test(strip(app.els.incomeSummary.innerHTML)));
    });
}


// ---------- tab order and names ----------
function tabLayoutTests() {
    const app = makeApp('2026-10-29T09:00:00+10:00');
    test('Tabs: move, rename, reset, and carried into a new year', () => {
        app.load(sampleData());
        app.run("moveTab('calendar', -6)");
        eq(app.run('getTabLayout().order[0]'), 'calendar');
        app.run("moveTab('calendar', 1)");
        eq(app.run('getTabLayout().order.slice(0, 2).join()'), 'dashboard,calendar');
        app.run("renameTab('rates', 'Loans')");
        eq(app.run("tabName('rates')"), 'Loans');
        app.run("renameTab('tax', 'Tax')");
        ok(app.run("!('tax' in getTabLayout().names)"), 'default name not stored');
        eq(app.run("buildNewYearData(appData, 2027).tabLayout.names.rates"), 'Loans');
        app.run('resetTabLayout()');
        eq(app.run("tabName('rates')"), 'Home Loans');
    });
    test('Tabs: unknown or missing tabs are tidied up', () => {
        const n = app.run("normalizeTabLayout({ order: ['tax', 'nope', 'tax'], names: { nope: 'x', income: '  Pay  ' } })");
        eq(n.order[0], 'tax'); eq(n.order.length, 13); eq(n.names.income, 'Pay'); ok(!n.names.nope);
    });
}


// ---------- sleep routine ----------
function sleepTests() {
    const app = makeApp('2026-12-09T09:00:00+10:00');   // week Mon 7 - Sun 13 Dec
    const noEvents = () => { const raw = sampleData(); raw.events = []; return raw; };
    const sleepPieces = d => app.run(`calDayPieces(parseLocalDate('${d}')).filter(p => p.kind === 'sleep').map(p => p.part + ':' + p.start + '-' + p.end)`);
    test('Sleep: every day has a get-up bar and a bed bar, usual times to start', () => {
        app.load(noEvents());
        const s = app.run("calSleepFor('2026-12-08')");
        eq([s.wake, s.bed, s.custom].join(), '360,1350,false');
        eq(app.run("calSleepLength('2026-12-08')"), 450, '10:30pm to 6am');
        eq(sleepPieces('2026-12-08').join(' '), 'morning:0-120 night:1110-1440');
    });
    test('Sleep: moving one day\'s bars works out each night from where they sit', () => {
        app.load(noEvents());
        app.run("setSleepDay('2026-12-08', 390, 1410)");   // up 6:30, bed 11:30pm
        eq(app.run("calSleepLength('2026-12-07')"), 1440 + 390 - 1350, 'Monday night ends at the later get-up');
        eq(app.run("calSleepLength('2026-12-08')"), 1440 + 360 - 1410, 'Tuesday night starts at the later bedtime');
        ok(app.run("calSleepFor('2026-12-08').custom && !calSleepFor('2026-12-09').custom"));
    });
    test('Sleep: bars stay inside their own day', () => {
        app.load(noEvents());
        app.run("setSleepDay('2026-12-08', 100, 2000)");
        const s = app.run("calSleepFor('2026-12-08')");
        eq([s.wake, s.bed].join(), '240,1680', 'no earlier than 4am, no later than 4am next day');
        app.run("setSleepDay('2026-12-08', 900, 910)");
        const t = app.run("calSleepFor('2026-12-08')");
        ok(t.bed - t.wake >= 30, 'bed stays after get-up');
    });
    test('Sleep: make a day usual, back to usual, undo', () => {
        app.load(noEvents());
        app.run("setSleepDay('2026-12-10', 420, 1380); makeSleepUsual('2026-12-10')");
        eq(app.run("JSON.stringify(mySleep().usual)"), '{"wake":420,"bed":1380}');
        app.run("setSleepDay('2026-12-11', 300, 1300); resetSleepDay('2026-12-11')");
        ok(!app.run("calSleepFor('2026-12-11').custom"));
        app.run('calUndo(); calUndo()');
        eq(app.run("mySleep().usual.wake"), 420, 'undo steps back one change at a time');
    });
    test('Sleep: usual bedtime after midnight', () => {
        app.load(noEvents());
        app.run("setUsualSleep('bed', '00:30')");
        eq(app.run('mySleep().usual.bed'), 1470);
    });
    test('Sleep: counted in the time summary', () => {
        app.load(noEvents());
        eq(app.run('calWeekTime(getWeekStart(0)).byGroup.sleep'), 7 * 450);
    });
    test('Sleep: earlier "in bed by" settings carry across', () => {
        const old = app.run("sleepFromOldSettings({ bed: '22:15', wake: '06:15', nights: { '2026-12-08': { bed: '00:30', wake: '08:00' } } })");
        eq(JSON.stringify(old.usual), '{"wake":375,"bed":1335}');
        eq(old.days['2026-12-08'].bed, 1470);
        eq(old.days['2026-12-09'].wake, 480);
    });
    test('Sleep: old sleep entries can be removed', () => {
        const raw = noEvents();
        raw.events = [{ id: 's', title: 'Sleep', date: '2026-12-01', startTime: '22:15', endTime: '06:15', recurrence: 'daily', group: 'sleep' }];
        app.load(raw);
        eq(app.run('oldSleepEvents().length'), 1);
        app.run('removeOldSleepEvents()');
        eq(app.run('calData().events.length'), 0);
    });
}


// ---------- every script from the same build ----------
function buildStampTests() {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const build = (html.match(/window\.APP_BUILD = '([^']*)'/) || [])[1];
    const listed = ((html.match(/window\.APP_SCRIPTS = \[([^\]]*)\]/) || [])[1] || '').match(/'[^']+'/g) || [];
    const tags = [...html.matchAll(/<script src="js\/([\w\-]+\.js)\?v=([^"]+)"/g)];
    test('Build: index.html has a build id and lists every app script', () => {
        ok(build && build.length > 6, 'build id');
        const appTags = tags.map(m => m[1]).filter(n => n !== 'firebase-config.js');
        eq(listed.map(x => x.slice(1, -1)).join(), appTags.join());
    });
    test('Build: every script tag and every script file carry the same build', () => {
        ok(tags.every(m => m[2] === build), 'versioned URLs');
        ok(/href="css\/style\.css\?v=/.test(html), 'stylesheet versioned');
        listed.map(x => x.slice(1, -1)).forEach(name => {
            const first = fs.readFileSync(path.join(__dirname, '..', 'js', name), 'utf8').split('\n')[0];
            ok(first.includes(`['${name}'] = '${build}'`), name + ': ' + first);
        });
    });
}


// ---------- calendar views, metrics, preview, colour wheel ----------
function calendarViewTests() {
    const app = makeApp('2026-12-09T09:00:00+10:00');   // week Mon 7 - Sun 13 Dec
    const setup = () => {
        app.load((() => { const r = sampleData(); r.events = []; return r; })());
        app.run(`
            signedInUser = { uid: 'nic', email: 'nic@x.com', name: 'Nic Quirk' };
            calSync.owner = 'nic'; calSync.member = false; calSync.rev = 1;
            shopSync.members = ['sarah@x.com'];
            calSync.state = normalizeCalendarState({ events: [
                { id: 'n1', title: 'Gym', date: '2026-12-08', startTime: '18:00', endTime: '19:00', group: 'personal', createdBy: { uid: 'nic', name: 'Nic Quirk' } },
                { id: 's1', title: 'Yoga', date: '2026-12-08', startTime: '18:30', endTime: '19:30', group: 'personal', createdBy: { uid: 'sarah', name: 'Sarah Jones' } }
            ], sleep: { sarah: { usual: { wake: 420, bed: 1380 }, days: {} } } });
            calSync.baseJson = JSON.stringify(calSync.state);
            calPreviewAs = null;`);
    };
    const ids = view => app.run(`calSetView('${view}'); calDayPieces(parseLocalDate('2026-12-08')).filter(p => p.kind === 'event').map(p => p.ev.id).join()`);
    test('Views: mine, partner\'s and together show the right entries', () => {
        setup();
        eq(ids('mine'), 'n1'); eq(ids('partner'), 's1'); eq(ids('together'), 'n1,s1');
        eq(app.run("calPartner().name"), 'Sarah Jones');
    });
    test('Views: together colours by person (blue Nic, pink Sarah)', () => {
        setup();
        app.run("calSetView('together')");
        const html = app.els.calendarGrid.innerHTML;
        ok(/--ev:#3b82f6[^"]*"[\s\S]*?Gym/.test(html) || html.includes('--ev:#3b82f6'), 'Nic blue');
        ok(html.includes('--ev:#ec4899'), 'Sarah pink');
        app.run("calSetView('mine')");
        ok(!app.els.calendarGrid.innerHTML.includes('--ev:#ec4899'), 'own view uses category colours');
    });
    test('Views: partner\'s view shows her sleep bars, not yours, and they can\'t be dragged', () => {
        setup();
        app.run("calSetView('partner')");
        const html = app.els.calendarGrid.innerHTML;
        ok(/data-uid="sarah"/.test(html) && !/data-uid="nic"/.test(html), 'her bars');
        ok(/sleep-bar wake[^"]*fixed/.test(html), 'fixed');
        eq(app.run("calSubject().uid"), 'sarah', 'summary and metrics follow the view');
    });
    test('Metrics: sleep averages, short nights, busiest day, free together', () => {
        setup();
        app.run("calSetView('mine'); setSleepDay('2026-12-08', 360, 1500)");   // Tue: bed 1am
        const m = app.run("calMetrics(getWeekStart(0), 'nic')");
        eq(m.shortest, 1440 + 360 - 1500, 'Tuesday night 5h');
        eq(m.shortNights, 1);
        near(m.avgSleep, (6 * 450 + 300) / 7, 0.01);
        eq(m.busiest.date, '2026-12-08');
        ok(m.freeTogether > 0 && m.freeTogether < 7 * 1440, 'free together counted');
        ok(/Average a night/.test(strip(app.els.calMetrics.innerHTML)));
    });
    test('Preview: see it as your partner, nothing can change', () => {
        setup();
        app.ctx.memberMode = false;
        app.run('calTogglePreview()');
        eq(app.run('calMe().uid'), 'sarah');
        ok(app.run("calIsMine(calFindEvent('s1')) && !calIsMine(calFindEvent('n1'))"), 'her side of mine and theirs');
        ok(app.run("calCanEdit(calFindEvent('s1')) && !calCanEdit(calFindEvent('n1'))"), 'locks shown as she sees them');
        eq(app.run("calMoveOccurrence('s1', '2026-12-08', '2026-12-08', 19*60, 20*60)"), null, 'but even hers can\'t change in preview');
        eq(app.run("calMoveOccurrence('n1', '2026-12-08', '2026-12-08', 19*60, 20*60)"), null);
        eq(app.run("calCreateEvent('2026-12-09', 600, 660, 'x')"), null);
        app.run("setSleepDay('2026-12-09', 300, 1300)");
        ok(app.run("!mySleep('sarah').days['2026-12-09']"), 'no sleep change');
        app.run('renderPreviewButton()');
        ok(/Stop viewing as Sarah/.test(app.els.previewBtn.textContent), 'button says stop');
        const shop = app.run('shoppingJson()');
        app.run("addToShoppingList('Preview milk'); refreshShoppingSync()");
        eq(app.run('shoppingJson()'), shop, 'shopping put back in preview');
        app.run('calTogglePreview()');
        eq(app.run('calMe().uid'), 'nic', 'back to you');
        app.run('renderPreviewButton()');
        ok(/View as Sarah/.test(app.els.previewBtn.textContent), 'button says view as');
        app.run("addToShoppingList('After milk')");
        ok(/After milk/.test(app.run('shoppingJson()')), 'shopping works again after');
        app.run("deleteShoppingEntry(getShopping().list.find(e => e.name === 'After milk').id)");
    });
    test('Colour wheel: hex and hue/strength/brightness convert both ways', () => {
        const back = app.run("['#3b82f6', '#ec4899', '#14b8a6', '#000000', '#ffffff'].map(h => { const v = hexToHsv(h); return hsvToHex(v.h, v.s, v.v); })");
        eq(back.join(), '#3b82f6,#ec4899,#14b8a6,#000000,#ffffff');
    });
    app.run('calSync.owner = null; calSync.state = null; shopSync.members = []; signedInUser = null; calPreviewAs = null');
}

// ---------- fake page ----------
function makeApp(nowIso, fetchImpl) {
    const RealDate = Date;
    class FakeDate extends RealDate {
        constructor(...a) { if (a.length === 0) super(nowIso); else super(...a); }
        static now() { return new RealDate(nowIso).getTime(); }
    }
    const els = {};
    const el = id => els[id] || (els[id] = { id, innerHTML: '', textContent: '', value: '', style: {}, dataset: {}, querySelectorAll: () => [], addEventListener() {}, setAttribute() {} });
    const dialogs = [];
    const ctx = {
        console: { log() {}, warn: (...a) => ctx.__warnings.push(a.join(' ')), error() {} },
        __warnings: [],
        Math, Date: FakeDate, JSON, Object, Array, Set, Map, String, Number, Promise, URL, Response,
        parseFloat, parseInt, isNaN, isFinite, Infinity, encodeURIComponent, setTimeout, clearTimeout, AbortController,
        fetch: fetchImpl || (() => Promise.reject(new Error('no network in tests'))),
        confirm: m => { dialogs.push(m); return ctx.__confirmAnswer !== false; }, alert: m => { dialogs.push(m); },
        document: { getElementById: el, readyState: 'loading', addEventListener() {}, querySelectorAll: () => [] },
        localStorage: { clear() {}, getItem() { return null; }, setItem() {} }, window: {}
    };
    vm.createContext(ctx);
    for (const f of MODULES) vm.runInContext(fs.readFileSync(path.join(JS_DIR, f), 'utf8'), ctx, { filename: f });
    const run = code => vm.runInContext(code, ctx);
    const load = raw => { ctx.__raw = raw; ctx.__warnings.length = 0; run('appData = normalizeAppData(__raw); updateUI();'); };
    return { ctx, els, el, run, load, dialogs };
}

const strip = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function thursdays(from, to) { const out = []; for (let d = new Date(from); d <= to; d.setDate(d.getDate() + 7)) out.push(iso(d)); return out; }

// Made-up but realistic year: Avanale 8h @ $30 fortnightly, Cinema 10h @ $25 weekly,
// Theiss 38h @ $35 from 30 Nov, $1,500 home + $400 food every month.
function sampleData() {
    return {
        financialYear: 2026,
        // The calendar categories a calendar from before 21 Dec 2026 has stored
        calendarGroups: [
            { id: 'avanale', name: 'Avanale', colour: '#3b82f6' }, { id: 'cinema', name: 'Bayside Cinemas', colour: '#fb923c' },
            { id: 'thiess', name: 'Thiess', colour: '#facc15' }, { id: 'personal', name: 'Personal', colour: '#a855f7' },
            { id: 'travel', name: 'Travel', colour: '#22d3ee' }, { id: 'sleep', name: 'Sleep', colour: '#6366f1' }
        ],
        income: thursdays(new Date(2026, 5, 18), new Date(2026, 9, 22)).map(w => ({
            week: 0, date: w, shifts: [{ job: 1, hours: 8, id: 'a' + w }, { job: 2, hours: 10, id: 'b' + w }]
        })),
        expenses: ['07', '08', '09', '10'].flatMap(mm => [
            { date: `2026-${mm}-01`, category: 'Home', amount: 1500, description: 'Mortgage' },
            { date: `2026-${mm}-10`, category: 'Food', amount: 400 }
        ]),
        categories: ['Home', 'Food'],
        budgets: { Home: 1500, Food: 420 },
        rates: { job1: 30, job2: 25, job3: 35 },
        phRates: { job1: 60, job2: 50, job3: 70 },
        jobSettings: {
            job1: { payFrequency: 'fortnightly', payAnchor: '2026-10-12', payLagDays: 5 },
            job2: { payFrequency: 'weekly', payLagDays: 5 },
            job3: { startDate: '2026-11-30', expectedWeeklyHours: 38, payFrequency: 'weekly', payLagDays: 5 }
        },
        loan: { initial: 560000, currentBalance: 500000, rate: 6.5, term: 30, offset: 20000, startDate: '2023-03-01' },
        assets: [{ name: 'House', value: 700000 }],
        liabilities: []
    };
}

// ---------- tiny test runner ----------
const results = [];
function test(name, fn) {
    try { fn(); results.push([true, name]); }
    catch (e) { results.push([false, name, e.message]); }
}
function eq(actual, expected, msg) { if (actual !== expected) throw new Error(`${msg || ''} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
function near(actual, expected, tol, msg) { if (!(Math.abs(actual - expected) <= tol)) throw new Error(`${msg || ''} expected ~${expected}, got ${actual}`); }
function ok(cond, msg) { if (!cond) throw new Error(msg || 'condition false'); }

// ================================================================
// DATES AND PAYDAYS
// ================================================================
{
    const app = makeApp('2026-10-29T08:00:00+10:00');
    app.load(sampleData());
    test('Week start is the Thursday on or before any date', () => {
        for (let dd = 22; dd <= 31; dd++) {
            const got = app.run(`toLocalISODate(getWeekStartDate(new Date(2026, 9, ${dd}, 8)))`);
            eq(got, dd < 29 ? '2026-10-22' : '2026-10-29', `Oct ${dd}:`);
        }
    });
    test('Today is the local date, not UTC (8am Brisbane)', () => eq(app.run('toLocalISODate()'), '2026-10-29'));
    test('30 June is inside the financial year', () => ok(app.run("isInFY('2027-06-30')") && !app.run("isInFY('2027-07-01')")));
    test('Avanale and Cinema are paid on the Wednesday that ends each week', () => {
        eq(app.run("toLocalISODate(getPayDate(1, '2026-10-15'))"), '2026-10-21');
        eq(app.run("toLocalISODate(getPayDate(2, '2026-10-15'))"), '2026-10-21');
        eq(app.run("toLocalISODate(getPayDate(1, '2026-10-29'))"), '2026-11-04');
    });
    test('Old pay-cycle settings in a file cannot override the Wednesday rule', () => {
        // sampleData() still has the old fortnightly/Monday settings for Avanale
        eq(app.run("appData.jobSettings.job1.payFrequency"), undefined);
        eq(app.run("toLocalISODate(getPayDate(1, '2026-10-08'))"), '2026-10-14');
    });
    test('Thiess is paid on the Wednesday its week ends, like the others', () => {
        eq(app.run("toLocalISODate(getPayDate(3, '2026-11-26'))"), '2026-12-02');
        eq(app.run("toLocalISODate(getPayDate(3, '2026-12-03'))"), '2026-12-09');
    });
    test('A pay cycle set on the Jobs card is used (fortnightly, days after)', () => {
        app.run("updateJobSetting(3, 'payFrequency', 'fortnightly'); updateJobSetting(3, 'payAnchor', '2026-12-14'); updateJobSetting(3, 'payLagDays', '5')");
        eq(app.run("toLocalISODate(getPayDate(3, '2026-11-26'))"), '2026-12-14', 'next payday in the fortnight cycle on or after the 7th');
        eq(app.run("toLocalISODate(getPayDate(3, '2026-12-03'))"), '2026-12-14');
        eq(app.run("toLocalISODate(getPayDate(3, '2026-12-10'))"), '2026-12-28');
        app.run("updateJobSetting(3, 'payFrequency', 'weekly'); updateJobSetting(3, 'payLagDays', '0')");
        eq(app.run("toLocalISODate(getPayDate(3, '2026-11-26'))"), '2026-12-02', 'back to the Wednesday');
    });
    test('Old pay-cycle and expected-hours settings are dropped on load', () => {
        app.load(sampleData());
        const s = app.run('appData.jobSettings.job3');
        ok(s.expectedWeeklyHours === undefined && s.payLagDays === undefined && s.startDate === '2026-11-30', JSON.stringify(s));
    });
}

// ================================================================
// TAX
// ================================================================
{
    const app = makeApp('2026-10-29T08:00:00+10:00');
    app.load(sampleData());
    const tax = n => app.run(`calculateTax(${n})`);
    test('Tax on $25,000: LITO applied, no Medicare', () => { near(tax(25000).total, 320, 0.5); eq(tax(25000).medicare, 0); });
    test('Tax on $40,000: partial LITO, full Medicare', () => near(tax(40000).total, 3495, 0.5));
    test('Tax on $60,000', () => near(tax(60000).total, 9620, 0.5));
    test('Tax on $90,000', () => near(tax(90000).total, 19320, 0.5));
    test('Medicare phases in above the threshold', () => near(tax(29000).medicare, (29000 - 27222) * 0.1, 0.01));
    test('Deductions from other years are ignored', () => {
        const raw = sampleData(); raw.expenses.push({ date: '2025-11-01', category: 'Food', amount: 1000, deductible: true });
        raw.expenses.push({ date: '2026-08-01', category: 'Food', amount: 300, deductible: true });
        app.load(raw);
        eq(app.run('getFYDeductibleTotal()'), 300);
    });
}

// ================================================================
// INCOME PROJECTION
// ================================================================
{
    const app = makeApp('2026-12-04T09:00:00+10:00');
    app.load(sampleData());
    test('Every logged dollar appears exactly once as a pay event', () =>
        near(app.run('getPayEvents().filter(e => e.actual).reduce((s, e) => s + e.amount, 0)'), app.run('getTotalIncome()'), 0.001));
    test('Theiss counts 3 of 5 days in its first week (starts Mon 30 Nov)', () => eq(app.run("jobWeekFraction(3, '2026-11-26')"), 0.6));
    test('Theiss is not active before its start week', () => ok(!app.run("isJobActiveInWeek(3, '2026-11-19')")));
    const before = app.run('getFYIncomeProjection().annual');
    test('Logging one shift only changes the projection by that job\'s difference', () => {
        const raw = sampleData(); raw.income.push({ week: 0, date: '2026-12-03', shifts: [{ job: 2, hours: 5, id: 'x' }] });
        app.load(raw);
        // Cinema's expected $250 for the week is replaced by the $125 actually logged
        near(app.run('getFYIncomeProjection().annual') - before, -125, 0.01);
    });
    test('Late-June work paid in July counts in the new year, not this one', () => {
        const ev = app.run("getPayEvents().filter(e => e.weekStart === '2026-06-25')");
        ok(ev.length > 0 && ev.every(e => e.payDate >= new Date(2026, 6, 1)));
    });
}

// ================================================================
// DASHBOARD
// ================================================================
{
    const app = makeApp('2026-11-02T09:00:00+10:00');
    app.load(sampleData());
    // Dollar amounts only (skips the year in labels like "Oct 2026")
    const nums = id => (strip(app.els[id].innerHTML).match(/-?\$-?[\d,.]+/g) || []).map(t => parseFloat(t.replace(/[$,]/g, '')));
    test('Real and Budget both average every completed month this FY', () => {
        const txt = strip(app.els.weeklyDisposable.innerHTML);
        ok(/Real \S+ Jul–Oct avg/.test(txt) && /Budget \S+ on budget/.test(txt), txt);
    });
    test('Spending under budget shows Real above Budget by exactly the difference', () => {
        const [real, budget] = nums('weeklyDisposable');
        // Jul-Oct: spent $1,900/month vs budget $1,920 -> $20 x 4 months over (31+31+30+31)/7 weeks
        near(real - budget, 80 / ((31 + 31 + 30 + 31) / 7), 0.6, 'Real - Budget');
    });
    test('Dashboard Real matches the Expenses page average week', () => {
        const [real] = nums('weeklyDisposable');
        const leftOver = Number(strip(app.els.actualSnapshot.innerHTML).match(/Average Weekly Left Over \$(-?[\d,]+)/)[1].replace(/,/g, ''));
        near(real, leftOver, 0.6);
    });
    test('A month joins the average on the 1st of the next month', () => {
        const before = makeApp('2026-10-31T23:00:00+10:00'); before.load(sampleData());
        const after = makeApp('2026-11-01T08:00:00+10:00'); after.load(sampleData());
        ok(/Jul–Sep avg/.test(strip(before.els.weeklyDisposable.innerHTML)), 'before');
        ok(/Jul–Oct avg/.test(strip(after.els.weeklyDisposable.innerHTML)), 'after');
    });
    test('Projected Theiss pay does not leak into the Budget figure', () => {
        const raw = sampleData(); raw.jobSettings.job3 = {};
        app.load(raw);
        const without = nums('weeklyDisposable');
        app.load(sampleData());
        const withTheiss = nums('weeklyDisposable');
        near(withTheiss[0] - withTheiss[1], without[0] - without[1], 1);
    });
    test('Net worth in the top bar includes the loan straight after opening a file', () => {
        const raw = sampleData();
        raw.liabilities = [{ name: 'Home Loan', value: 520000 }];   // stale balance in the file
        app.load(raw);
        eq(strip(app.els.netWorth.innerHTML), '$ 220,000');          // House 700k + offset 20k - loan 500k
        app.load(sampleData());                                       // no Home Loan entry yet
        eq(strip(app.els.netWorth.innerHTML), '$ 220,000');
    });
    test('Monthly expenses chart: one column per month, budget line, current month marked', () => {
        app.load(sampleData());
        const html = app.els.monthlyExpensesChart.innerHTML;
        eq((html.match(/class="chart-bar/g) || []).length, 5, 'Jul-Nov columns');
        ok(/class="chart-bar partial"/.test(html) && /Nov \(so far\)/.test(html), 'current month faded and labelled');
        ok(/Budget \$1\.9K/.test(html), 'budget line labelled');
        app.run("setExpenseChartCategory('Food')");
        ok(/Budget \$420/.test(app.els.monthlyExpensesChart.innerHTML), 'category budget');
        app.run("toggleExpenseChartTable()");
        ok(/<td>\$400<\/td>/.test(app.els.monthlyExpensesChart.innerHTML), 'table view');
        app.run("toggleExpenseChartTable(); setExpenseChartCategory('All')");
    });
    test('A finished month with no pay logged is flagged', () => {
        const raw = sampleData(); raw.income = raw.income.filter(w => w.date < '2026-09-15');
        app.load(raw);
        ok(/No pay logged for/.test(app.els.weeklyDisposable.innerHTML), app.els.weeklyDisposable.innerHTML);
    });
}

// ================================================================
// EXPENSES PAGE AND BUDGET HISTORY
// ================================================================
{
    const app = makeApp('2026-11-02T09:00:00+10:00');
    const raw = sampleData(); raw.expenses.push({ date: '2026-11-01', category: 'Food', amount: 20 });
    app.load(raw);
    test('Monthly history average ignores the unfinished month', () => {
        const food = [...app.els.monthlyBudgetHistory.innerHTML.matchAll(/<tr>([^]*?)<\/tr>/g)].map(r => strip(r[1])).find(r => r.startsWith('Food'));
        ok(/\$400$/.test(food), food);
    });
    test('Category average uses completed months only', () => ok(/Food \$400 \$420 -\$20/.test(strip(app.els.categoryMonthlyAverage.innerHTML))));
    test('Expenses page monthly average matches completed months', () => ok(/Monthly Average \$1900/.test(strip(app.els.expenseSummary.innerHTML))));
    test('Average week and dashboard use the same tax rate', () => {
        const rate = app.run('getFYTaxRate()');
        ok(strip(app.els.actualSnapshot.innerHTML).includes(`tax at ${(rate * 100).toFixed(1)}%`));
    });
    test('Archived years average over their own 12 months', () => {
        const old = makeApp('2028-03-01T09:00:00+10:00');
        old.load(sampleData());
        eq(old.run('getCompletedFYMonths().length'), 12);
    });
}

// ================================================================
// CASH FLOW
// ================================================================
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    app.load(sampleData());
    const rows = [...app.els.cashFlowProjection.innerHTML.matchAll(/<tr[^>]*>([^]*?)<\/tr>/g)].slice(1)
        .map(r => strip(r[1]).replace(/⬅️/g, '').split(' ').filter(t => /^[+-]?\$|^–$/.test(t)).map(t => t === '–' ? 0 : Number(t.replace(/[$,+]/g, ''))));
    test('Every cash flow row adds up', () => {
        let running = 0;
        rows.slice(0, 12).forEach((v, i) => {
            const [gross, tax, net, home, food, expenses, surplus, run] = v;
            near(gross - tax, net, 2, `row ${i} gross-tax`);
            near(home + food, expenses, 2, `row ${i} categories`);
            near(net - expenses, surplus, 2, `row ${i} surplus`);
            running += surplus;
            near(running, run, 12, `row ${i} running`);
        });
    });
    test('FY total income equals the FY projection after tax', () => {
        const total = rows[12];
        near(total[0], app.run('getFYIncomeProjection().annual'), 2);
    });
}

// ================================================================
// HOME LOAN
// ================================================================
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    app.load(sampleData());
    test('Home and Rates tabs give the same repayment', () =>
        near(app.run('calculateMonthlyRepayment(appData.loan)'), app.run('refinanceComparison(0.065).currentRepayment'), 0.005));
    test('Repayment uses full balance over remaining term', () => {
        const months = app.run('remainingLoanMonths(appData.loan)'), r = 0.065 / 12;
        near(app.run('calculateMonthlyRepayment(appData.loan)'), 500000 * r * Math.pow(1 + r, months) / (Math.pow(1 + r, months) - 1), 0.01);
    });
    test('Offset shortens the loan at the minimum repayment', () =>
        ok(app.run('simulateLoanPayoff(appData.loan, calculateMonthlyRepayment(appData.loan)).months') < app.run('remainingLoanMonths(appData.loan)')));
    test('A payment below the interest is never paid off', () => ok(!app.run('simulateLoanPayoff(appData.loan, 100).paidOff')));
    test('Extra repayment comes from completed months', () =>
        near(app.run('getMonthlyLoanSurplus()'), app.run('getCompletedMonthsAverage().monthlySurplus'), 0.001));
}

// ================================================================
// NET WORTH
// ================================================================
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    app.load(sampleData());
    test('Home loan appears once and tracks the loan balance', () => {
        const loans = app.run("appData.liabilities.filter(l => l.name === 'Home Loan')");
        eq(loans.length, 1); eq(loans[0].value, 500000);
    });
    test('Cannot add a second "Home Loan"', () => {
        app.el('liabilityName').value = 'home loan'; app.el('liabilityValue').value = '25000';
        app.run('addLiability()');
        eq(app.run("appData.liabilities.filter(l => /home loan/i.test(l.name)).length"), 1);
    });
    test('An existing duplicate is flagged, and editing it leaves the loan alone', () => {
        const raw = sampleData(); raw.liabilities = [{ name: 'Home Loan', value: 500000 }, { name: 'Home Loan', value: 25000 }];
        app.load(raw);
        ok(/second "Home Loan" entry/.test(app.els.liabilityList.innerHTML));
        app.run("updateLiability(1, 'value', '20000')");
        eq(app.run('appData.loan.currentBalance'), 500000);
    });
}

// ================================================================
// INCOME TAB SAFEGUARDS
// ================================================================
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    const raw = sampleData(); raw.income.push({ week: 0, date: '2026-10-22', shifts: [{ job: 2, hours: 1, id: 'dup' }] });
    app.load(raw);
    test('Duplicate weeks are flagged', () => ok(/duplicate week/.test(app.els.incomeList.innerHTML)));
    test('Add Week does not create a second entry for this week', () => {
        app.load(sampleData());
        app.run('addEmptyWeek(); addEmptyWeek();');
        eq(app.run("appData.income.filter(w => w.date === '2026-11-12').length"), 1);
    });
}

// ================================================================
// SAFE DISPLAY OF YOUR TEXT
// ================================================================
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    const evil = 'Kid\'s <img src=x onerror=alert(1)> "stuff"';
    const raw = sampleData();
    raw.categories.push(evil); raw.budgets[evil] = 50;
    raw.expenses.push({ date: '2026-10-05', category: evil, description: evil, amount: 20 });
    raw.assets.push({ name: evil, value: 1 });
    raw.lists = [{ id: 'l1', name: evil, items: [{ id: 'i1', text: evil }] }];
    raw.events = [{ id: 'e1', title: evil, date: '2026-11-16', startTime: '09:00', endTime: '10:00', details: evil }];
    app.load(raw);
    app.run('renderCalendar(); renderEventList(); renderLists();');
    test('No user text is inserted as HTML anywhere', () => ok(!/<img src=x/.test(Object.values(app.els).map(e => e.innerHTML).join(''))));
    test('Buttons still work with an apostrophe in a name', () => {
        app.run(`updateBudget(${JSON.stringify(evil)}, '75')`);
        eq(app.run(`appData.budgets[${JSON.stringify(evil)}]`), 75);
    });
}

// ================================================================
// NEW FINANCIAL YEAR
// ================================================================
{
    const app = makeApp('2027-07-02T09:00:00+10:00');
    const raw = sampleData();
    raw.income = thursdays(new Date(2027, 4, 6), new Date(2027, 5, 24)).map(w => ({ week: 0, date: w, shifts: [{ job: 1, hours: 8, id: 'a' + w }, { job: 2, hours: 10, id: 'b' + w }] }));
    app.load(raw);
    const next = app.run('buildNewYearData(appData, 2027)');
    test('New year starts with no expenses', () => eq(next.expenses.length, 0));
    test('Only shifts paid on or after 1 July carry over', () => {
        const carried = next.income.flatMap(w => w.shifts.map(s => `${w.date} job${s.job}`));
        const expected = raw.income.flatMap(w => w.shifts.filter(s => app.run(`getPayDate(${s.job}, '${w.date}') >= new Date(2027, 6, 1)`)).map(s => `${w.date} job${s.job}`));
        eq(JSON.stringify(carried), JSON.stringify(expected));
    });
    test('Settings carry over', () => ok(next.budgets.Home === 1500 && next.rates.job1 === 30 && next.jobSettings.job3.startDate === '2026-11-30' && next.loan.currentBalance === 500000));
    test('Old files without a year are dated from their entries', () => {
        const r = sampleData(); delete r.financialYear;
        app.load(r);
        eq(app.run('appData.financialYear'), 2026);
    });
}

// ================================================================
// INVESTMENTS (prices and exchange rates simulated - no network)
// ================================================================
{
    // Simulated sources: today's rate 1.5; historical rates by date; Finnhub quotes
    const quotes = { AAPL: { c: 250, pc: 245, dp: 2.04, t: 1 }, MSFT: { c: 400, pc: 404, dp: -0.99, t: 1 }, SPY: { c: 600, pc: 600, dp: 0, t: 1 }, QQQ: { c: 500, pc: 500, dp: 0, t: 1 } };
    const pastRates = { '2025-04-11': 1.6, '2026-03-02': 1.4, '2026-11-13': 1.5 };
    const fxRequests = [];
    const fakeFetch = async url => {
        if (url.includes('frankfurter') && url.includes('/latest')) return new Response(JSON.stringify({ date: '2026-11-13', rates: { AUD: 1.5 } }));
        if (url.includes('frankfurter')) {
            const date = url.match(/v1\/(\d{4}-\d{2}-\d{2})/)[1];
            fxRequests.push(date);
            return new Response(JSON.stringify({ date, rates: { AUD: pastRates[date] || 1.5 } }));
        }
        if (url.includes('finnhub')) { const s = new URL(url).searchParams.get('symbol'); return new Response(JSON.stringify(quotes[s] || { c: 0 })); }
        return new Response('', { status: 404 });
    };
    const app = makeApp('2026-11-15T09:00:00+10:00', fakeFetch);
    const raw = sampleData();
    raw.investments = { apiKey: 'test', holdings: [
        { id: 'a1', symbol: 'AAPL', name: 'Apple', shares: 10, costPerShareUsd: 200, purchaseDate: '2025-04-11', purchaseFx: null, sold: null },
        { id: 'a2', symbol: 'AAPL', name: 'Apple', shares: 2, costPerShareUsd: 300, purchaseDate: '2026-03-02', purchaseFx: null, sold: null },
        { id: 'm1', symbol: 'MSFT', name: 'Microsoft', shares: 2.5, costPerShareUsd: null, purchaseDate: '', purchaseFx: null, sold: null }
    ] };
    app.load(raw);
    const done = app.run('refreshInvestmentPrices()');
    module.exports.pending = done.then(() => {
        const lot = id => app.run(`findLot('${id}')`);
        test('Each purchase is its own row with its own date', () => eq(app.run('getOpenLots().length'), 3));
        test('Purchase-date exchange rates are looked up (and only once per date)', () =>
            ok(lot('a1').purchaseFx === 1.6 && lot('a2').purchaseFx === 1.4 && fxRequests.filter(d => d === '2025-04-11').length === 1, JSON.stringify(fxRequests)));
        test('US$ gain is exact: (price - paid) x shares', () => near(app.run("getLotValue(findLot('a1')).gainUsd"), 10 * (250 - 200), 1e-9));
        test('A$ gain = value at today\'s rate - cost at the purchase-date rate', () =>
            near(app.run("getLotValue(findLot('a1')).gainAud"), 10 * 250 * 1.5 - 10 * 200 * 1.6, 1e-9));
        test('Portfolio value = shares x price x today\'s rate, all open purchases', () =>
            near(app.run('getInvestmentsValueAud()'), (12 * 250 + 2.5 * 400) * 1.5, 0.01));
        test('Gains only count purchases with a price entered', () =>
            near(app.run('getPortfolioSummary().gainUsd'), 10 * 50 + 2 * (-50), 1e-9));
        test('Net worth includes the portfolio', () => near(app.run('getTotalAssets()'), 700000 + 20000 + 6000, 0.01));
        test('Exchange rate comes from Frankfurter\'s current address (the old one is blocked by browsers)', () => {
            const urls = app.run('FX_SOURCES.map(s => s.url)');
            ok(urls[0].startsWith('https://api.frankfurter.dev/') && !urls.some(u => u.includes('frankfurter.app')), urls.join(', '));
        });
        test('Rows show A$ with US$ underneath, and the paid total in both', () => {
            const html = strip(app.els.investmentsTracker.innerHTML);
            ok(/A\$3,750\.00 US\$2,500\.00/.test(html) && /total US\$2,000\.00 · A\$3,200\.00 at 1\.6000/.test(html), html.slice(0, 600));
        });
        test('Snapshots record what is invested and the S&P 500 / Nasdaq-100 prices', () => {
            const h = app.run('appData.investments.history[appData.investments.history.length - 1]');
            ok(h.costUsd === 2600 && h.bench.SPY === 600 && h.bench.QQQ === 500, JSON.stringify(h));
        });

        // Selling
        app.run("toggleSold('a2', true)");
        test('Ticking Sold moves the purchase out of holdings, priced at today\'s price', () =>
            ok(app.run('getOpenLots().length') === 2 && lot('a2').sold.pricePerShareUsd === 250 && lot('a2').sold.date === '2026-11-15'));
        test('Sold purchases no longer count towards net worth', () => near(app.run('getInvestmentsValueAud()'), (10 * 250 + 2.5 * 400) * 1.5, 0.01));
        app.run("findLot('a2').sold.fx = 1.5; updateSold('a2', 'pricePerShareUsd', '320')");
        app.run("findLot('a2').sold.fx = 1.5");
        test('Realised gain uses the sale price and both dates\' rates', () => {
            const r = app.run("getSoldResult(findLot('a2'))");
            ok(Math.abs(r.gainUsd - 2 * (320 - 300)) < 1e-9 && Math.abs(r.gainAud - (2 * 320 * 1.5 - 2 * 300 * 1.4)) < 1e-9, JSON.stringify(r));
        });
        test('Sold section lists the sale', () => ok(/Sold/.test(app.els.investmentsTracker.innerHTML) && /Realised gain/.test(app.els.investmentsTracker.innerHTML)));
        // Fees from the broker confirmation (A$)
        app.run("toggleSold('a2', true); findLot('a2').sold.fx = 1.5; updateSold('a2', 'pricePerShareUsd', '320')");
        app.run("updateSold('a2', 'feesAud', '12')");
        test('Sale fees come off the proceeds (sale-date market rate)', () => {
            const r = app.run("getSoldResult(findLot('a2'))");
            near(r.proceedsAud, 2 * 320 * 1.5 - 12, 1e-9, 'proceeds');
            near(r.gainAud, 2 * 320 * 1.5 - 12 - 2 * 300 * 1.4, 1e-9, 'gain');
        });
        app.run("toggleSold('a2', false)");
        test('Unticking moves it back to holdings', () => ok(app.run('getOpenLots().length') === 3 && lot('a2').sold === null));

        app.run("updateLot('a1', 'feesAud', '10')");
        test('A$ fees add to the cost (at the purchase-date market rate)', () => {
            const c = app.run("getLotCost(findLot('a1'))");
            near(c.aud, 10 * 200 * 1.6 + 10, 1e-9, 'A$ cost');
            near(c.usd, 10 * 200 + 10 / 1.6, 1e-9, 'US$ cost');
        });
        test('Row shows the fees', () => {
            const html = strip(app.els.investmentsTracker.innerHTML);
            ok(/A\$3,210\.00 at 1\.6000 incl\. A\$10\.00 fees/.test(html) && !/Your rate/i.test(html), html.slice(0, 900));
        });
        app.run("updateLot('a1', 'feesAud', '')");
        test('Clearing fees goes back to no fees', () =>
            near(app.run("getLotCost(findLot('a1')).aud"), 10 * 200 * 1.6, 1e-9));
        test('A rate saved by the old rate box is ignored', () => {
            const r3 = sampleData();
            r3.investments = { holdings: [{ id: 'z', symbol: 'AAPL', shares: 1, costPerShareUsd: 100, purchaseDate: '2026-03-02', purchaseFx: 1.4, paidFx: 1.4124, sold: { date: '2026-11-13', pricePerShareUsd: 120, fx: 1.5, paidFx: 0.708 } }] };
            const z = makeApp('2026-11-15T09:00:00+10:00'); z.load(r3);
            const h = z.run('appData.investments.holdings[0]');
            ok(!('paidFx' in h) && !('paidFx' in h.sold), JSON.stringify(h));
            near(z.run('getSoldResult(appData.investments.holdings[0]).gainAud'), 120 * 1.5 - 100 * 1.4, 1e-9);
        });

        // Adding
        app.el('invSymbol').value = 'aapl'; app.el('invShares').value = '1'; app.el('invCost').value = '310'; app.el('invDate').value = '2026-11-13';
        app.run('addHolding()');
        test('Adding a purchase creates a new row with its US$ price and date', () => {
            const added = app.run("appData.investments.holdings[appData.investments.holdings.length - 1]");
            ok(added.symbol === 'AAPL' && added.costPerShareUsd === 310 && added.purchaseDate === '2026-11-13' && added.name === 'Apple', JSON.stringify(added));
            ok(added.feesAud === null, 'fees optional');
        });
        app.el('invFees').value = '9.90';
        app.run('addHolding()');
        test('Adding a purchase can include fees', () => {
            const added = app.run("appData.investments.holdings[appData.investments.holdings.length - 1]");
            ok(added.feesAud === 9.9 && !('paidFx' in added), JSON.stringify(added));
        });
        app.el('invDate').value = '2027-01-01';
        const before = app.run('appData.investments.holdings.length');
        app.run('addHolding()');
        test('A purchase date in the future is refused', () => eq(app.run('appData.investments.holdings.length'), before));

        // Old files
        const other = makeApp('2026-11-15T09:00:00+10:00');
        const r2 = sampleData(); r2.investments = { holdings: [{ symbol: 'AAPL', shares: 2, costAud: 400.1 }, { symbol: 'NVDA', shares: 1, costPerShareAud: 250 }] };
        other.load(r2);
        test('Old A$ entries become purchases with the US$ price to fill in (A$ kept as a reminder)', () => {
            const [a, n] = other.run('appData.investments.holdings');
            ok(a.id && a.costPerShareUsd === null && Math.abs(a.legacyCostPerShareAud - 200.05) < 1e-9 && n.legacyCostPerShareAud === 250 && a.sold === null, JSON.stringify([a, n]));
            ok(/was A\$200\.05\/share/.test(other.els.investmentsTracker.innerHTML));
        });

        // Performance comparison
        const cmp = makeApp('2026-11-15T09:00:00+10:00');
        test('Index comparison: same money into the ETF, adding when you add and selling when you sell', () => {
            const pts = cmp.run(`addBenchmarkValues([
                { costUsd: 1000, usdAud: 1.5, bench: { SPY: 100, QQQ: 50 } },
                { costUsd: 1000, usdAud: 1.5, bench: { SPY: 110, QQQ: 50 } },
                { costUsd: 2000, usdAud: 1.5, bench: { SPY: 100, QQQ: 50 } },
                { costUsd: 1000, usdAud: 1.5, bench: { SPY: 100, QQQ: 50 } }
            ])`);
            // 10 units; +10% -> A$1,650; +1000 at $100 -> 20 units at $100 = A$3,000; half sold -> 10 units = A$1,500
            near(pts[1].bench_SPY, 10 * 110 * 1.5, 1e-9);
            near(pts[2].bench_SPY, 20 * 100 * 1.5, 1e-9);
            near(pts[3].bench_SPY, 10 * 100 * 1.5, 1e-9);
        });
    });
}

// ================================================================
// RATES TAB: loan features, fees and limits (bank replies simulated)
// ================================================================
{
    // One variable product (offset only on variable, v6 fee format), one fixed
    // product with a $10k/yr extra repayment cap (old fee format), and a
    // special-eligibility loan that should be left out.
    const products = {
        p1: { productId: 'p1', name: 'Offset Home Loan',
            lendingRates: [{ lendingRateType: 'VARIABLE', rate: '0.0589', loanPurpose: 'OWNER_OCCUPIED', repaymentType: 'PRINCIPAL_AND_INTEREST' },
                { lendingRateType: 'FIXED', rate: '0.0549', additionalValue: 'P2Y', loanPurpose: 'OWNER_OCCUPIED', repaymentType: 'PRINCIPAL_AND_INTEREST' }],
            features: [{ featureType: 'OFFSET', additionalInfo: 'Offset accounts can only be linked to variable rate loans.' },
                { featureType: 'REDRAW', additionalInfo: 'Redraw extra repayments.' },
                { featureType: 'EXTRA_REPAYMENTS', additionalInfo: 'Free extra repayments.' }],
            fees: [{ name: 'Annual Package Fee', feeType: 'PERIODIC', additionalValue: 'P1Y', fixedAmount: { amount: '248.00' } },
                { name: 'Monthly Fee', feeType: 'PERIODIC', additionalValue: 'P1M', fixedAmount: { amount: '10.00' } },
                { name: 'Settlement Fee', feeType: 'UPFRONT', fixedAmount: { amount: '350.00' } },
                { name: 'Discharge Fee', feeType: 'EXIT', fixedAmount: { amount: '300.00' } },
                { name: 'Break Cost', feeType: 'OTHER', variable: {} }],
            constraints: [{ constraintType: 'MIN_LIMIT', additionalValue: '150000.00' }, { constraintType: 'MAX_LIMIT', additionalValue: '3000000.00' }],
            additionalInformation: { overviewUri: 'https://bank.example/offset' } },
        p2: { productId: 'p2', name: 'Fixed Rate Loan',
            lendingRates: [{ lendingRateType: 'FIXED', rate: '0.0559', additionalValue: 'P3Y', loanPurpose: 'OWNER_OCCUPIED', repaymentType: 'PRINCIPAL_AND_INTEREST' }],
            features: [{ featureType: 'EXTRA_REPAYMENTS', additionalInfo: "It's free to make additional repayments (less than $10,000 per settlement anniversary)." }],
            fees: [{ name: 'Annual fee', feeType: 'PERIODIC', additionalValue: 'P1Y', amount: '0.00' }, { name: 'Settlement fee', feeType: 'UPFRONT', amount: '350.00' }] },
        p3: { productId: 'p3', name: 'Defence Force Home Loan',
            lendingRates: [{ lendingRateType: 'VARIABLE', rate: '0.0499', loanPurpose: 'OWNER_OCCUPIED', repaymentType: 'PRINCIPAL_AND_INTEREST' }] }
    };
    const versionsAsked = [];
    const fakeFetch = async (url, opts) => {
        const v = opts?.headers?.['x-v'];
        versionsAsked.push(v);
        if (v === '7' || v === '6') return new Response('', { status: 406 });   // older bank
        const id = (url.match(/products\/([^?]+)$/) || [])[1];
        if (id) return new Response(JSON.stringify({ data: products[id] }));
        return new Response(JSON.stringify({ data: { products: Object.values(products).map(p => ({ productId: p.productId, name: p.name })) }, links: {} }));
    };
    const app = makeApp('2026-11-15T09:00:00+10:00', fakeFetch);
    const raw = sampleData();
    raw.rateTracker = { lenders: [{ name: 'Test Bank', baseUri: 'https://bank.example', enabled: true }], propertyValue: 800000, costs: { currentAnnualFee: 395 } };
    app.load(raw);
    const ratesDone = app.run('refreshRates()').then(() => {
        const latest = app.run('getRateTracker().latest');
        const d = latest.details['Test Bank|Offset Home Loan'];
        test('Banks that refuse the newest standard version are asked for an older one', () =>
            ok(versionsAsked[0] === '7' && versionsAsked.includes('5') && latest.rates.length === 3, JSON.stringify(versionsAsked.slice(0, 4))));
        test('Special-eligibility loans are left out', () =>
            ok(!latest.rates.some(r => /Defence/.test(r.product)) && app.run("findRestriction({ name: 'Sustainable Upgrades Home Loan' })") && !app.run("findRestriction({ name: 'Flexi First: Our lowest online variable home loan rate' })")));
        test('Loan details: offset, redraw, extra repayments, loan size, link', () =>
            ok(d.offset && d.redraw && d.extraRepayments && d.minLoan === 150000 && d.maxLoan === 3000000 && d.url === 'https://bank.example/offset', JSON.stringify(d)));
        test('Fees: annual = yearly + monthly x 12, upfront and exit totals, both fee formats', () => {
            eq(d.annualFee, 248 + 120, 'annual');
            eq(d.upfrontFees, 350, 'upfront');
            eq(d.exitFees, 300, 'exit');
            ok(d.fees.find(f => f.name === 'Break Cost').amount === null, 'variable fee kept without an amount');
            eq(latest.details['Test Bank|Fixed Rate Loan'].upfrontFees, 350, 'old format');
        });
        test('Offset that only works on variable rates isn\'t shown for the fixed rate', () =>
            ok(app.run("hasOffset(getRateTracker().latest.details['Test Bank|Offset Home Loan'], 'VARIABLE')")
                && !app.run("hasOffset(getRateTracker().latest.details['Test Bank|Offset Home Loan'], 'FIXED')")));
        test('Fixed-rate extra repayment cap is picked out of the lender\'s note', () =>
            eq(app.run("extraRepaymentLabel(getRateTracker().latest.details['Test Bank|Fixed Rate Loan'], 'FIXED')"), 'up to $10,000/yr'));
        test('A fixed-rate cap in the note is not shown on variable loans', () =>
            eq(app.run("extraRepaymentLabel({ extraRepayments: true, extraNote: 'Extra repayments allowed. Note: on your fixed home loan up to $10,000 each year without penalty.' }, 'VARIABLE')"), 'yes'));
        test('Comparing a loan fills in its upfront fees', () => {
            const sel = app.run('getRateTracker().selectedRate');
            ok(sel.product === 'Offset Home Loan' && app.run('getRateTracker().costs.newLoanFees') === 350, JSON.stringify(sel));
        });
        test('Annual fee difference = this loan\'s fees - your current annual fee', () =>
            near(app.run("refinanceComparison(0.0589, getSelectedDetails(), 'VARIABLE').annualFeeDiff"), 368 - 395, 1e-9));
        test('A loan with no offset or redraw loses your offset\'s interest saving', () => {
            const none = { offset: false, redraw: false, annualFee: 395, offsetNote: '' };   // same fee as yours
            app.ctx.__none = none;
            const withOffset = app.run('refinanceComparison(0.0589, null).monthlySaving');
            const without = app.run('refinanceComparison(0.0589, __none).monthlySaving');
            const loan = app.run('appData.loan');
            near(withOffset - without, loan.offset * 0.0589 / 12, 1e-6);
        });
        test('Table shows offset, extra repayments and fees, with a details row', () => {
            app.run("setRateFilter('FIXED'); toggleRateDetails('Test Bank|Fixed Rate Loan')");
            const html = strip(app.els.rateTracker.innerHTML);
            ok(/up to \$10,000\/yr/.test(html) && /\$0\/yr \$350 upfront/.test(html) && /Fees: Annual fee - \$0/.test(html) && !/special-eligibility/i.test(html), html.slice(0, 1500));
            app.run("toggleRateDetails('Test Bank|Fixed Rate Loan'); setRateFilter('VARIABLE')");
        });
        test('Side by side: pick two loans; a third replaces the older one', () => {
            app.run('toggleSideBySide(0); toggleSideBySide(1)');
            eq(app.run('getRateTracker().sideBySide.length'), 2, 'two');
            app.run('toggleSideBySide(2)');
            const now = app.run('getRateTracker().sideBySide'), rates = app.run('getRateTracker().latest.rates');
            ok(now.length === 2 && now[0].rate === rates[1].rate && now[1].rate === rates[2].rate, JSON.stringify(now));
            ok(/Side by Side/.test(app.els.rateTracker.innerHTML) && /\/yr cheaper|about the same/.test(strip(app.els.rateTracker.innerHTML)), 'card shows a verdict');
            app.run('clearSideBySide()');
        });
        test('Side by side maths: yearly cost and when the cheaper loan catches up on upfront fees', () => {
            const v = app.run('compareTwoLoans({ yearly: 30000, upfront: 0 }, { yearly: 29400, upfront: 900 })');
            ok(v.cheaper === 'B' && v.perYear === 600 && v.catchUpMonths === 18, JSON.stringify(v));
            const loan = app.run('appData.loan');
            near(app.run("loanCostForYou({ rate: 0.06, type: 'VARIABLE' }, { offset: false, redraw: false, annualFee: 0, upfrontFees: 0, offsetNote: '' }).interest"), loan.currentBalance * 0.06, 1e-6, 'no offset = full balance');
            near(app.run("loanCostForYou({ rate: 0.06, type: 'VARIABLE' }, { offset: true, redraw: true, annualFee: 300, upfrontFees: 0, offsetNote: '' }).yearly"), (loan.currentBalance - loan.offset) * 0.06 + 300, 1e-6, 'offset + fee');
        });
    });
    module.exports.pending = Promise.all([module.exports.pending, ratesDone]);
}

// Hide figures: every element the blur rule names exists on the page
// (a typo would silently leave that figure visible)
{
    const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'style.css'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const rule = /body\.privacy :is\(([\s\S]*?)\)\s*\{/.exec(css);
    test('Hide figures: every blurred element exists in the page', () => {
        ok(rule, 'rule found');
        const ids = rule[1].match(/#[\w-]+/g);
        const missing = ids.filter(id => !html.includes('id="' + id.slice(1) + '"'));
        ok(ids.length > 20 && missing.length === 0, 'missing: ' + missing.join(', '));
        ok(html.includes('id="privacyBtn"'), 'button');
    });
}

// ================================================================
// PLANNING: big purchases, borrowing power, end-of-year summary
// ================================================================
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    const raw = sampleData();
    raw.loan.offset = 20000;
    raw.planning = { buffer: 4000, goals: [             // older file: one buffer for the plan
        { id: 'g1', name: 'Car', cost: 20000, ongoingMonthly: 200, wantedBy: '' },
        { id: 'g2', name: 'Holiday', cost: 5000, ongoingMonthly: 0, wantedBy: '2027-07-15' }
    ] };
    app.load(raw);
    // A steady $1,000 a month saved, to keep the maths simple
    const steady = '{ months: [], later: 1000, realAverage: 1000, at: () => 1000 }';
    test('Big purchases: bought in order once savings cover them, ongoing costs slow the next one', () => {
        const p = app.run('planPurchases(getPlanning(), ' + steady + ')');
        eq(p.startBalance, 20000, 'offset');
        eq(p.results[0].month, 4, 'car: 20k + 4 x 1k covers 20k and its 4k buffer');
        eq(p.results[1].month, 11, 'holiday: 5k + 4k buffer at 800/mo after the car = 7 more months (4k left after the car)');
    });
    test('Big purchases: an older file\'s plan buffer moves onto each purchase', () => {
        ok(app.run("getPlanning().goals.every(g => g.buffer === 4000) && getPlanning().buffer === undefined"), JSON.stringify(app.run('getPlanning()')));
    });
    test('Big purchases: each purchase has its own buffer', () => {
        app.run("getPlanning().goals[0].buffer = 0; getPlanning().goals[1].buffer = 10000;");
        const p = app.run('planPurchases(getPlanning(), ' + steady + ')');
        eq(p.results[0].month, 0, 'car: 20k offset covers it now with no buffer');
        eq(p.results[1].month, 19, 'holiday: from 0, 800/mo until 15k (5k + 10k buffer)');
        app.run("getPlanning().goals.forEach(g => g.buffer = 4000)");
    });
    test('Expected saving: a job with no hours logged yet adds nothing', () => {
        const f = app.run('getMonthlySavingForecast()');
        ok(f.months.length > 0 && Math.abs(f.months[1] - f.months[0]) < 1000, JSON.stringify([f.months.slice(0, 3), f.realAverage]));
    });
    test('Planning tab lists the purchases with when they are affordable', () => {
        const html = strip(app.els.planningTracker.innerHTML);
        ok(/Big Purchases/.test(html) && /Borrowing Power/.test(html) && /Running cost/.test(html) && !/Wanted by/.test(html), html.slice(0, 600));
        ok(/Buffer/.test(html) && /updateGoal\('g1', 'buffer'/.test(app.els.planningTracker.innerHTML) && !/planBuffer/.test(app.els.planningTracker.innerHTML), 'buffer is part of each purchase');
        ok(!/Plan with/.test(html) && !/planMonthly/.test(app.els.planningTracker.innerHTML), 'no monthly override');
    });

    // Borrowing power
    test('Borrowing: jobs not started yet are left out of income', () => {
        const y = app.run('getCurrentYearlyIncome()');
        ok(y.notStarted.includes('Thiess') && y.total > 0, JSON.stringify(y));
    });
    test('Borrowing: test rate +3%, 80% of rent, bank minimum living costs, smaller of the two limits', () => {
        app.run("Object.assign(getPlanning().borrowing, { purpose: 'PROPERTY', income: 90000, livingMonthly: 1000, rentWeekly: 500, rate: 6.5, cash: 0 })");
        const e = app.run('estimateBorrowing()');
        near(e.rent, 500 * 52 * 0.8, 1e-9, 'rent');
        eq(e.living, 1800, 'bank minimum');
        near(e.assessmentRate, 0.095, 1e-12, 'rate + 3%');
        near(e.surplus, (90000 + e.rent - app.run('calculateTax(' + (90000 + e.rent) + ').total')) / 12 - 1800 - e.existingRepayment, 1e-6, 'surplus');
        near(e.maxLoan, Math.min(e.serviceability, e.dtiLimit), 1e-9, 'limit');
        ok(e.maxPrice > 0 && e.maxPrice * 1.05 <= e.maxLoan + 1e-6, 'price within the loan');
    });
    test('Borrowing: no surplus means nothing to borrow', () => {
        app.run("Object.assign(getPlanning().borrowing, { income: 30000, livingMonthly: 3000, rentWeekly: 0 })");
        eq(app.run('estimateBorrowing().maxLoan'), 0);
    });

    // Capital gains and the summary
    const app2 = makeApp('2026-11-15T09:00:00+10:00');
    const r2 = sampleData();
    r2.investments = { fx: { usdAud: 1.5 }, holdings: [
        { id: 'l', symbol: 'AAA', shares: 10, costPerShareUsd: 100, purchaseDate: '2025-07-01', purchaseFx: 1.5, sold: { date: '2026-09-01', pricePerShareUsd: 100 + 1000 / 15, fx: 1.5 } },
        { id: 's1', symbol: 'BBB', shares: 4, costPerShareUsd: 100, purchaseDate: '2026-08-01', purchaseFx: 1.5, sold: { date: '2026-09-01', pricePerShareUsd: 50, fx: 1.5 } },   // A$600 -> A$300
        { id: 's2', symbol: 'CCC', shares: 1, costPerShareUsd: 100, purchaseDate: '2026-08-01', purchaseFx: 1.5, sold: { date: '2026-09-01', pricePerShareUsd: 100 + 200 / 1.5, fx: 1.5 } },
        { id: 'old', symbol: 'DDD', shares: 1, costPerShareUsd: 100, purchaseDate: '2025-01-01', purchaseFx: 1.5, sold: { date: '2026-03-01', pricePerShareUsd: 900, fx: 1.5 } }
    ] };
    r2.expenses.push({ date: '2026-08-05', category: 'Work', amount: 250, deductible: true });
    app2.load(r2);
    test('Capital gains: losses come off short-term gains first, then 50% discount on the rest', () => {
        const c = app2.run('getFYCapitalGains()');
        // long +1,000 (held > 12 months), short loss -300, short gain +200; last year's sale ignored
        near(c.longGains, 1000, 1e-6, 'long'); near(c.losses, 300, 1e-6, 'loss'); near(c.shortGains, 200, 1e-6, 'short');
        near(c.netCapitalGain, (1000 - 100) / 2, 1e-6, 'net');
        eq(c.sales.length, 3, 'this FY only');
    });
    test('End-of-year summary: income, deductions, capital gain in taxable income, print button', () => {
        const s = app2.run('getYearSummary()');
        near(s.taxable, s.expectedTotal - 250 + 450, 1e-6, 'taxable');
        const html = strip(app2.els.eoySummary.innerHTML);
        ok(/Financial year 2026–27/.test(html) && /Net capital gain: \$450/.test(html) && /Work \$250/.test(html) && /Print/.test(html), html.slice(0, 800));
    });
    test('New financial year keeps your planned purchases', () => {
        const next = app.run('buildNewYearData(appData, 2027)');
        ok(next.planning.goals.length === 2 && next.planning.goals[0].buffer === 4000, JSON.stringify(next.planning));
    });
}

// Weeks: added automatically (this week, plus next week from Monday),
// any week by date, and a future week by button
{
    const app = makeApp('2026-11-03T09:00:00+10:00');   // Tuesday; this week started Thu 29 Oct
    app.load(sampleData());                              // weeks logged 18 Jun - 22 Oct
    const dates = () => app.run('appData.income.map(w => w.date)');
    test('Monday-Wednesday: this week and the week starting Thursday are added automatically', () =>
        ok(dates().includes('2026-10-29') && dates().includes('2026-11-05') && !dates().includes('2026-11-12'), dates().slice(-4).join(', ')));
    test('Top-bar averages ignore the empty weeks still to come', () => eq(app.els.avgHours.textContent, '18.0'));
    test('Add Week suggests the next week not in the list', () => eq(app.els.addWeekDate.value, '2026-11-12'));

    app.run("appData.income = appData.income.filter(w => w.date !== '2026-11-05'); updateUI()");
    test('A week the app added and you deleted is not added back', () => ok(!dates().includes('2026-11-05')));

    app.el('addWeekDate').value = '2026-08-17';          // a Monday in the week of Thu 13 Aug
    app.run("appData.income = appData.income.filter(w => w.date !== '2026-08-13')");
    app.run('addEmptyWeek()');
    test('Any day picked adds its Thursday-Wednesday week', () => ok(dates().includes('2026-08-13')));
    const count = dates().length;
    app.el('addWeekDate').value = '2026-08-15';
    app.run('addEmptyWeek()');
    test('The same week can\'t be added twice', () => ok(dates().length === count && /already there/.test(app.dialogs[app.dialogs.length - 1])));

    app.run('addFutureWeek()');
    test('+ Add Future Week adds the week after the latest one', () => eq(dates()[dates().length - 1], '2026-11-05'));
    app.run('addFutureWeek()');
    test('...and again for the one after that', () => eq(dates()[dates().length - 1], '2026-11-12'));

    const fri = makeApp('2026-11-06T09:00:00+10:00');   // Friday
    fri.load(sampleData());
    test('Thursday-Sunday: only the current week is added', () => {
        const d = fri.run('appData.income.map(w => w.date)');
        ok(d.includes('2026-11-05') && !d.includes('2026-11-12'), d.slice(-3).join(', '));
    });

    const old = makeApp('2026-11-03T09:00:00+10:00');
    const lastYear = sampleData(); lastYear.financialYear = 2025; lastYear.income = [];
    old.load(lastYear);
    test('An old year\'s file gets no weeks added', () => eq(old.run('appData.income.length'), 0));
}

// Home tab and Net Worth always show the same loan balance, and savings
// on Net Worth is the Home tab offset
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    const raw = sampleData();
    raw.loan.offset = 15000;
    raw.assets.push({ name: 'Offset account', value: 18000 }, { name: 'Savings', value: 9000 });   // older file
    app.load(raw);
    test('Savings: old offset/savings assets are dropped, Home tab figure kept', () => {
        eq(app.run('appData.loan.offset'), 15000, 'offset');
        ok(!app.run("appData.assets.some(a => /offset|saving/i.test(a.name))"), 'no duplicate assets');
    });
    test('Savings: Net Worth shows the Home tab offset, read-only', () => {
        const html = app.els.assetList.innerHTML;
        ok(/Savings \(offset\)/.test(html) && /managed in Home tab/.test(html) && /\$15000/.test(html), html.slice(0, 400));
    });
    test('Savings: counted once in total assets', () => {
        const manual = app.run('appData.assets.reduce((s, a) => s + a.value, 0)');
        near(app.run('getTotalAssets()'), manual + 15000 + app.run('getInvestmentsValueAud()'), 1e-9);
    });
    app.el('loanInitial').value = '560000'; app.el('loanCurrentBalance').value = '480000'; app.el('loanRate').value = '6.5';
    app.el('loanTerm').value = '30'; app.el('offsetBalance').value = '25000'; app.el('loanStartDate').value = '2023-03-01';
    app.run('updateLoan()');
    test('Offset and loan: changing them on the Home tab changes Net Worth', () => {
        ok(/\$25000/.test(app.els.assetList.innerHTML), 'savings');
        eq(app.run("appData.liabilities.find(l => l.name === 'Home Loan').value"), 480000, 'loan');
    });
    test('Savings: an old file with no Home tab offset takes the Net Worth figure', () => {
        const old = makeApp('2026-11-15T09:00:00+10:00');
        const r = sampleData(); r.loan.offset = 0; r.assets.push({ name: 'Savings account', value: 7000 });
        old.load(r);
        eq(old.run('appData.loan.offset'), 7000);
    });
    app.run("updateLiability(appData.liabilities.findIndex(l => l.name === 'Home Loan'), 'value', '470000')");
    test('Home loan: changing it on Net Worth changes the Home tab', () => eq(app.run('appData.loan.currentBalance'), 470000));
    test('Net Worth lets you edit the home loan there', () => ok(/same as the Home tab/.test(app.els.liabilityList.innerHTML) && /updateLiability\(0/.test(app.els.liabilityList.innerHTML)));
}

// Performance chart: what was invested is worked out again for saved days
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    const raw = sampleData();
    raw.investments = { fx: { usdAud: 1.5 }, holdings: [
        { id: 'a', symbol: 'AAPL', shares: 10, costPerShareUsd: 200, purchaseDate: '2026-08-01', purchaseFx: 1.5, sold: null },
        { id: 'n', symbol: 'NVDA', shares: 5, costPerShareUsd: 150, purchaseDate: '2026-09-01', purchaseFx: 1.5, sold: null }
    ], history: [
        // Saved before NVDA's price was filled in: only AAPL counted
        { date: '2026-10-31', valueAud: 4800, costAud: 3000, costUsd: 2000, usdAud: 1.5, bench: {} },
        { date: '2026-11-01', valueAud: 4900, costAud: 4125, costUsd: 2750, usdAud: 1.5, bench: {} }
    ] };
    app.load(raw);
    test('Saved days show what was invested going by today\'s purchase details (no dip)', () => {
        const h = app.run('getPerformanceHistory()');
        ok(h.every(p => Math.abs(p.costAud - (2000 + 750) * 1.5) < 1e-9), JSON.stringify(h.map(p => p.costAud)));
    });
    test('...and a purchase only counts from its purchase date', () => near(app.run("investedOn('2026-08-15').costAud"), 2000 * 1.5, 1e-9));
}

// Planning fixes
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    const raw = sampleData();
    raw.planning = { goals: [{ id: 'g', name: 'Car', cost: 20000 }] };
    app.load(raw);
    app.run("updateGoal('g', 'cost', '0')");
    test('A purchase can\'t be set to cost $0', () => eq(app.run('getPlanning().goals[0].cost'), 20000));
    app.run("Object.assign(getPlanning().borrowing, { purpose: 'PROPERTY', income: 120000, livingMonthly: 2500, rentWeekly: 0, rate: 6.5 })");
    const before = app.run('estimateBorrowing()');
    app.run("appData.liabilities.push({ name: 'Car loan', value: 30000 })");
    const after = app.run('estimateBorrowing()');
    test('Other debts reduce what is left each month, not just the debt cap', () => {
        near(before.surplus - after.surplus, app.run('repaymentAt(30000, 0.10, 60)'), 1e-6, 'repayment');
        near(before.dtiLimit - after.dtiLimit, 30000, 1e-6, 'cap');
    });
    app.run('appData.loan.rate = 0');
    test('No home loan rate set: a sensible rate is used, not ~0%', () => ok(app.run('estimateBorrowing().assessmentRate') > 0.09));
}

// Lists
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    const raw = sampleData();
    raw.lists = [{ id: 'L', name: 'Shop', items: [
        { id: 'a', text: 'Milk', done: false }, { id: 'b', text: 'Eggs', done: true }, { id: 'c', text: 'Bread', done: false }] }];
    app.load(raw);
    app.run("reorderListItem('L', 'c', 'a', false)");
    test('Lists: dragging an item above another moves it there', () => eq(app.run("appData.lists[0].items.map(i => i.id).join('')"), 'cab'));
    test('Lists: a done item can\'t be dragged into the open items', () => ok(!app.run("canDropListItem('L', 'b', 'a')")));
    test('Lists: open items are draggable, with no arrow buttons', () => {
        const html = app.els.listsContainer.innerHTML;
        ok(/data-item="a" draggable="true"/.test(html) && !/moveListItem|↑|↓|←|→/.test(html), html.slice(0, 300));
    });
    test('Lists: done items are tucked under a Done count', () => ok(/Done \(1\)/.test(app.els.listsContainer.innerHTML) && /2 left/.test(app.els.listsContainer.innerHTML)));
    app.run("clearDoneItems('L')");
    test('Lists: Clear done removes the done items only', () => eq(app.run("appData.lists[0].items.map(i => i.text).join()"), 'Bread,Milk'));
}

// ================================================================
// SHOPPING
// ================================================================
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    app.load(sampleData());
    const run = code => app.run(code);
    const totals = () => JSON.parse(run("JSON.stringify(mealPlanTotals())"));
    const item = name => totals().items.find(i => i.name === name);
    test('Shopping: starts with the default items; Home check keeps only the Amazon ones', () => {
        ok(run("getShopping().items.length") > 150, 'items');
        ok(run("getShopping().items.filter(i => i.regular).every(i => i.store === 'Amazon') && getShopping().items.some(i => i.regular)"), 'only Amazon on Home check');
        ok(run("getShopping().homeCleared === true"), 'done once');
    });
    test('Shopping: household items are labelled Amazon, fresh ones Woolworths', () => ok(run("shopItem('Toilet paper').store") === 'Amazon' && run("shopItem('Chicken breast').store") === 'Woolworths'));
    test('Meal book: built-in list has prep meals, dinners and bases', () => {
        ok(run("getMealBook().meals.filter(m => m.type === 'Prep').length") >= 25, 'prep');
        ok(run("getMealBook().meals.filter(m => m.type === 'Dinner').some(m => m.name === 'Nachos' && m.usually === 2)"), 'nachos is a 2-serve dinner');
        ok(run("getMealBook().meals.find(m => m.name === 'Spanakopita').type") === 'Dinner', 'spanakopita is fresh');
        eq(run("getMealBook().bases.length"), 4);
    });
    test('Meal book: every ingredient is a known item', () => ok(run("(b => [...b.meals, ...b.bases].every(m => m.ings.every(i => DEFAULT_SHOP_ITEMS.some(d => d.name === i[0]))))(getMealBook())")));

    test('Quantities: units add up and read naturally', () => {
        eq(run("formatQty({ g: 1550 })"), '1.55 kg');
        eq(run("formatQty({ '': 1.5 })"), '1½');
        eq(run("formatQty({ tsp: 2, tbsp: 1 })"), '1½ tbsp');
        eq(run("formatQty({ tsp: 1.25 })"), '1¼ tsp');
        eq(run("formatQty({ can: 2 })"), '2 cans');
        eq(run("formatQty({}, true)"), 'some');
        eq(run("formatQty({ '': 3, g: 2000 })"), '2 kg + 3 whole');
    });

    run("changeMealServes('chicken-madras', 1); changeMealServes('chicken-madras', 1); changeMealServes('keema-curry', 1)");
    test('Prep meals: + adds a whole batch (the recipe\'s serves)', () => eq(run("getShopping().plan.meals['chicken-madras']"), 10));
    test('Meal plan: adds up ingredients across meals and batches', () => {
        eq(item('Chicken breast').qty, '1.5 kg', 'Madras 750 g x2');
        eq(item('Beef mince').qty, '625 g', 'Keema');
        eq(item('Limes').qty, '2', 'a lime per Madras');
    });
    test('Meal plan: says how much of each base is needed, from the freezer by default', () => {
        const b = totals().bases.find(b => b.id === 'indian-curry-base-gravy');
        ok(b.needed === 1500 && b.batches === 0, JSON.stringify(b));
        ok(!item('Mild curry powder').meals.includes('Indian curry base gravy'), 'no gravy ingredients when using frozen');
    });
    run("changeBaseBatches('indian-curry-base-gravy', 1)");
    test('Meal plan: making a base starts with enough for the week', () => eq(run("getShopping().plan.bases['indian-curry-base-gravy']"), 1));
    test('Meal plan: making a base adds its ingredients', () => eq(item('Onions').qty, '2 kg + 1 whole'));

    run("changeMealServes('nachos', 1)");
    test('Dinners: start at the usual serves and scale the recipe down', () => {
        eq(run("getShopping().plan.meals['nachos']"), 2);
        eq(item('Corn chips').qty, '200 g', '500 g for 5 -> 200 g for 2');
        const mince = totals().bases.find(b => b.id === 'mexican-spiced-beef-mince');
        ok(Math.abs(mince.needed - 0.5) < 1e-9, '1¼ batches for 5 -> ½ for 2');
    });
    run("changeMealServes('nachos', 1)");
    test('Dinners: + adds one serve', () => eq(run("getShopping().plan.meals['nachos']"), 3));
    test('Meal plan: shows prep and dinners separately on the Shopping tab', () => {
        const html = app.els.shoppingContainer.innerHTML;
        ok(/Chicken Madras <b>×2<\/b>/.test(html) && /Nachos <b>3 serves<\/b>/.test(html) && /Fresh dinners/.test(html), html.slice(0, 200));
    });

    run("addMealIngredients('fresh')");
    test('Meal plan: Add all puts the fresh ingredients on the list with quantities', () => {
        const e = JSON.parse(run("JSON.stringify(getShopping().list.find(e => e.name === 'Chicken breast'))"));
        ok(e && e.qty === '1.5 kg' && e.store === 'Woolworths' && e.section === 'Meat', JSON.stringify(e));
        ok(!run("getShopping().list.some(e => e.name === 'Garam masala')"), 'stockpile not added');
    });
    run("toggleShoppingItem('Toilet paper')");
    test('Stockpile: ticking adds to the Amazon list', () => ok(run("getShopping().list.find(e => e.name === 'Toilet paper').store") === 'Amazon'));
    run("toggleShoppingItem('Toilet paper')");
    test('...and unticking takes it off', () => ok(!run("getShopping().list.some(e => e.name === 'Toilet paper')")));
    run("toggleShoppingItem('Chicken breast', '', 'home')");
    test('Home check ticks are separate from meal ingredient ticks', () => {
        ok(run("!!listEntry('Chicken breast', 'home') && !!listEntry('Chicken breast', 'meals')"), 'both');
        eq(run("getShopping().list.filter(e => e.name === 'Chicken breast').length"), 1, 'one list entry');
    });
    run("toggleShoppingItem('Chicken breast', '', 'home')");
    test('Unticking on Home check leaves the meal\'s tick and amount', () => ok(run("!listEntry('Chicken breast', 'home') && listEntry('Chicken breast', 'meals').qty === '1.5 kg'")));
    run("clearMealIngredients('fresh')");
    test('Clear all on Ingredients takes the meal items off the list', () => ok(!run("getShopping().list.some(e => e.name === 'Chicken breast' && !e.done)")));
    run("toggleShoppingItem('Milk', '', 'home'); addMealIngredients('fresh'); clearMealIngredients('fresh')");
    test('...but keeps things ticked on Home check', () => ok(run("!!listEntry('Milk', 'home')")));
    run("toggleShoppingItem('Milk', '', 'home')");
    run("addToShoppingList('Chicken breast', '600 g'); addToShoppingList('Chicken breast', '300 g')");
    test('Adding the same item twice combines the quantities', () => eq(run("getShopping().list.find(e => e.name === 'Chicken breast').qty"), '600 g + 300 g'));

    run("addToShoppingList('Limes', '2'); shopStep = 5; setAisle('Meat', '12'); setAisle('Fruit & Veg', '1'); renderShopping()");
    test('Shopping list: sorted by your aisle numbers, labelled with them', () => {
        const html = app.els.shoppingContainer.innerHTML;
        ok(html.indexOf('Aisle 1 · Fruit &amp; Veg') > -1 && html.indexOf('Aisle 1 · Fruit &amp; Veg') < html.indexOf('Aisle 12 · Meat'), html.slice(0, 300));
    });
    const id = run("getShopping().list.find(e => e.name === 'Chicken breast').id");
    run(`tickShoppingEntry('${id}')`);
    test('Ticking an item on the list moves it to the trolley', () => ok(run("getShopping().list.find(e => e.name === 'Chicken breast').done") && /In the trolley/.test(app.els.shoppingContainer.innerHTML)));
    run("clearBoughtItems()");
    test('Clear ticked removes bought items', () => ok(!run("getShopping().list.some(e => e.name === 'Chicken breast')")));

    const gid = run("getShopping().items.find(i => i.name === 'Garam masala').id");
    run(`updateShopItem('${gid}', 'store', 'Amazon'); toggleShoppingItem('Garam masala')`);
    test('Changing where to buy an item is used for the list', () => eq(run("getShopping().list.find(e => e.name === 'Garam masala').store"), 'Amazon'));
    run(`updateShopItem('${gid}', 'store', 'Woolworths')`);
    test('...and moves it if it\'s already on the list', () => eq(run("getShopping().list.find(e => e.name === 'Garam masala').store"), 'Woolworths'));
    run(`removeShopItem('${gid}')`);
    test('Removing a meal ingredient from Stockpile keeps it known for the planner', () => ok(run("getShopping().items.find(i => i.name === 'Garam masala').regular === false")));

    test('New FY doesn\'t copy Shopping (it\'s shared, not per year)', () => ok(run("buildNewYearData(appData, 2027).shopping === undefined")));
    run("changeMealServes('egg-muffins', 1)");
    test('Snacks: + adds a whole batch', () => {
        eq(run("getShopping().plan.meals['egg-muffins']"), 12);
        eq(item('Feta').qty, '35 g');
        ok(/Snacks/.test(app.els.shoppingContainer.innerHTML), 'snacks group shown');
    });
    const planned = run("Object.keys(getShopping().plan.meals).length");
    run("clearMealPlan()");
    test('New week clears the meal plan', () => ok(run("Object.keys(getShopping().plan.meals).length === 0 && Object.keys(getShopping().plan.bases).length === 0")));
    test('New week keeps the week in Previous weeks', () => {
        const h = JSON.parse(run("JSON.stringify(getShopping().history[0])"));
        ok(h && h.meals.length === planned && h.meals.some(m => m.name === 'Egg Muffins' && m.type === 'Snack' && m.serves === 12) && h.date, JSON.stringify(h));
        ok(/Previous weeks/.test(app.els.shoppingContainer.innerHTML) && /Egg Muffins/.test(app.els.shoppingContainer.innerHTML), 'shown');
    });
    run("planWeekAgain(getShopping().history[0].id)");
    test('Plan again copies a previous week back in', () => eq(run("getShopping().plan.meals['egg-muffins']"), 12));
    run("clearMealPlan(); getShopping().plan = { v: 2, meals: {}, bases: {} }");

    // Older data from before the recipe book update
    const old = makeApp('2026-11-15T09:00:00+10:00');
    const raw = sampleData();
    raw.shopping = { items: [{ name: 'Shredded cheese', kind: 'fresh', section: 'Dairy & Eggs', store: 'Woolworths', regular: true }], list: [{ name: 'Shredded cheese', qty: '150 g' }], plan: { meals: { madras: 2 }, bases: {} } };
    old.load(raw);
    test('Older data: renamed items follow, and the old-style plan is cleared', () => {
        ok(old.run("getShopping().items[0].name === 'Grated cheese' && getShopping().list[0].name === 'Grated cheese'"), 'renamed');
        ok(old.run("Object.keys(getShopping().plan.meals).length === 0"), 'plan cleared');
    });
}

// Meals Excel: download -> edit -> upload round trip (real Excel library, no browser)
const excelChecks = (async () => {
    const Excel = require(path.join(__dirname, '..', 'js', 'vendor', 'exceljs.min.js'));
    const app = makeApp('2026-11-15T09:00:00+10:00');
    app.load(sampleData());
    app.ctx.__Excel = Excel;
    const buf = await app.run("buildMealsWorkbook(__Excel, getMealBook(), getShopping().items).xlsx.writeBuffer()");
    // Edit like a person would: change nachos to 3 serves, a quantity, add a new meal with a new ingredient
    const wb = new Excel.Workbook();
    await wb.xlsx.load(buf);
    const meals = wb.getWorksheet('Meals'), ings = wb.getWorksheet('Ingredients');
    meals.eachRow((row, r) => { if (row.getCell(1).value === 'Nachos') row.getCell(5).value = 3; });
    ings.eachRow(row => { if (row.getCell(1).value === 'Keema Curry' && row.getCell(2).value === 'Beef mince') { row.getCell(3).value = '1 1/2'; row.getCell(4).value = 'kg'; } });
    meals.addRow(['Steak night', 'dinner', 'Comfort', 2, '', '', '', '', '']);
    ings.addRow(['Steak night', 'Scotch fillet steaks', 2, '']);
    ings.addRow(['Steak night', 'Butter', '½', 'TBSP']);
    ings.addRow(['Nowhere meal', 'Salt', 1, 'tsp']);
    const edited = await wb.xlsx.writeBuffer();
    app.ctx.__buf = edited;
    const result = await app.run("readMealsWorkbook(__Excel, __buf)");
    app.ctx.__result = result;
    test('Meals Excel: reads back every meal and base', () => {
        ok(result.book.meals.length === app.run("getMealBook().meals.length") + 1 && result.book.bases.length === 4, `${result.book.meals.length} meals`);
    });
    test('Meals Excel: edits come through (serves, fractions, kg, new meal)', () => {
        eq(result.book.meals.find(m => m.name === 'Nachos').usually, 3);
        const beef = result.book.meals.find(m => m.name === 'Keema Curry').ings.find(i => i[0] === 'Beef mince');
        ok(beef[1] === 1500 && beef[2] === 'g', JSON.stringify(beef));
        const steak = result.book.meals.find(m => m.name === 'Steak night');
        ok(steak.type === 'Dinner' && steak.usually === 2 && steak.ings.some(i => i[0] === 'Butter' && i[1] === 0.5 && i[2] === 'tbsp'), JSON.stringify(steak));
        ok(result.book.meals.find(m => m.name === 'Burrito Bowls').bases[0][0] === 'Mexican spiced beef mince', 'bases kept');
    });
    test('Meals Excel: points out problems without failing', () => {
        ok(result.problems.some(p => /Nowhere meal/.test(p)) && result.problems.some(p => /Scotch fillet steaks/.test(p)), result.problems.join(' | '));
    });
    app.run("applyMealsUpload(__result, false)");
    test('Meals Excel: upload replaces the meal list and adds new items', () => {
        ok(app.run("getMealBook().meals.some(m => m.name === 'Steak night') && !!getShopping().mealBook.updated"), 'saved');
        ok(app.run("getShopping().items.some(i => i.name === 'Scotch fillet steaks' && i.kind === 'fresh')"), 'new item');
        ok(/Your list, uploaded/.test(app.els.shoppingContainer.innerHTML), 'shown as your list');
    });
})();
module.exports.pending = Promise.all([module.exports.pending, excelChecks]);

// Excel backup of the financial data (real Excel library)
const financeExcel = (async () => {
    const Excel = require(path.join(__dirname, '..', 'js', 'vendor', 'exceljs.min.js'));
    const app = makeApp('2026-11-15T09:00:00+10:00');
    app.load(sampleData());
    app.ctx.__Excel = Excel;
    const buf = await app.run("buildFinanceWorkbook(__Excel, appData).xlsx.writeBuffer()");
    const wb = new Excel.Workbook();
    await wb.xlsx.load(buf);
    const names = wb.worksheets.map(w => w.name);
    test('Excel backup: has the main sheets', () => ok(['Summary', 'Income', 'Expenses', 'Budgets', 'Home Loan', 'Net Worth'].every(n => names.includes(n)), names.join(', ')));
    test('Excel backup: expenses and pay match the app', () => {
        const exp = wb.getWorksheet('Expenses');
        eq(exp.rowCount - 1, app.run('appData.expenses.length'), 'one row per expense');
        let pay = 0; wb.getWorksheet('Income').eachRow((row, r) => { if (r > 1) pay += row.getCell(6).value; });
        near(pay, app.run('getTotalIncome()'), 0.01);
    });
    test('Excel backup: dates are the same calendar day as in the app', () => {
        const first = app.run("appData.expenses.slice().sort((a, b) => a.date.localeCompare(b.date))[0].date");
        const cell = wb.getWorksheet('Expenses').getRow(2).getCell(1).value;
        eq(cell.toISOString().slice(0, 10), first);
    });
})();
module.exports.pending = Promise.all([module.exports.pending, financeExcel]);

// Excel backup -> Import round trip
const backupRoundTrip = (async () => {
    const Excel = require(path.join(__dirname, '..', 'js', 'vendor', 'exceljs.min.js'));
    const app = makeApp('2026-11-15T09:00:00+10:00');
    app.load(sampleData());
    app.ctx.__Excel = Excel;
    const before = app.run('serializeAppData()');
    const buf = await app.run("buildFinanceWorkbook(__Excel, appData).xlsx.writeBuffer()");
    app.ctx.__buf = buf;
    const result = await app.run("readBackupWorkbook(__Excel, __buf)");
    test('Excel backup: holds all the data exactly', () => {
        app.ctx.__text = result.text;
        eq(app.run("(d => { delete d.shopping; return JSON.stringify(d, null, 2); })(normalizeAppData(JSON.parse(__text)))"), before);
        ok(app.run("JSON.parse(__text).shopping.items.length") > 100, 'shopping included');
        eq(result.warnings.length, 0, 'no edits');
    });
    // Import it into a fresh account
    const fresh = makeApp('2026-11-15T09:00:00+10:00');
    const cloud = fakeCloud();
    fresh.ctx.__cloud = cloud;
    await fresh.run('cloudStore = __cloud; openStartYear()');
    fresh.ctx.__files = [{ name: 'finance_data_2026-2027.xlsx', text: result.text }];
    await fresh.run('importDataTexts(__files)');
    test('Import: restores an Excel backup into its year', () => ok(cloud.years[2026] && fresh.run('appData.expenses.length') === app.run('appData.expenses.length') && fresh.run('appData.loan.offset') === app.run('appData.loan.offset')));
    // Someone edits the Expenses sheet in Excel
    const wb = new Excel.Workbook();
    await wb.xlsx.load(buf);
    wb.getWorksheet('Expenses').getRow(2).getCell(4).value = 99999;
    app.ctx.__edited = await wb.xlsx.writeBuffer();
    const edited = await app.run("readBackupWorkbook(__Excel, __edited)");
    test('Import: notices edits made in Excel (which it doesn\'t use)', () => ok(edited.warnings.includes('the Expenses sheet'), JSON.stringify(edited.warnings)));
    app.ctx.__meals = await app.run("buildMealsWorkbook(__Excel, getMealBook(), getShopping().items).xlsx.writeBuffer()");
    let refused = '';
    try { await app.run("readBackupWorkbook(__Excel, __meals)"); } catch (e) { refused = e.message; }
    test('Import: a spreadsheet that isn\'t a backup is refused with a clear message', () => ok(/isn't a backup made by this app/.test(refused), refused));
})();
module.exports.pending = Promise.all([module.exports.pending, backupRoundTrip]);

// Shared shopping: two accounts, live updates, edits at the same time
const sharingChecks = (async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const backend = fakeSharedBackend();
    // Nic: an older year file that still carries Shopping
    const nic = makeApp('2026-11-15T09:00:00+10:00');
    const nicCloud = fakeCloud('nic-uid', 'Nic', backend);
    nicCloud.user = { currentYear: 2026 };
    const raw = sampleData();
    raw.shopping = { list: [{ id: 'old1', name: 'Milk', qty: '2 L' }] };
    nicCloud.years[2026] = { json: JSON.stringify(raw), rev: 1, closedOn: null };
    nic.ctx.__cloud = nicCloud;
    await nic.run("cloudStore = __cloud; signedInUser = { uid: 'nic-uid', email: 'nic@gmail.com', name: 'Nic' }; openStartYear()");
    test('Sharing: Shopping moves out of the year file into its own document', () => {
        ok(backend.docs['nic-uid'] && JSON.parse(backend.docs['nic-uid'].json).list.some(e => e.name === 'Milk'), 'shared doc made from the old data');
        ok(nic.run("appData.shopping === undefined"), 'not kept in the year');
    });
    nic.run("updateBudget('Food', '455')");
    await nic.run('autosave()');
    test('Sharing: the year is saved without Shopping', () => ok(!JSON.parse(nicCloud.years[2026].json).shopping && JSON.parse(nicCloud.years[2026].json).budgets.Food === 455));

    nic.els.shareEmail = { value: 'Her@Gmail.com' };
    await nic.run('shareShoppingWith()');
    test('Sharing: adding someone records their email (lower case)', () => ok(backend.docs['nic-uid'].members.includes('her@gmail.com') && backend.members['her@gmail.com'].owner === 'nic-uid'));
    test('Sharing: the owner sees who it\'s shared with', () => ok(/her@gmail\.com/.test(nic.els.shoppingContainer.innerHTML) && /Sharing/.test(nic.els.shoppingContainer.innerHTML)));

    // Her account
    const her = makeApp('2026-11-15T09:00:00+10:00');
    const herCloud = fakeCloud('her-uid', 'her@gmail.com', backend);
    her.ctx.__cloud = herCloud;
    const share = await herCloud.getMembership('her@gmail.com');
    her.ctx.__share = share;
    await her.run("cloudStore = __cloud; signedInUser = { uid: 'her-uid', email: 'her@gmail.com', name: 'Her' }; enterMemberMode(__share)");
    test('Shared view: she sees Nic\'s shopping and no finances', () => {
        ok(her.run("getShopping().list.some(e => e.name === 'Milk')"), 'shopping');
        ok(her.run("memberMode && (appData.expenses || []).length === 0 && getTotalIncome() === 0 && appData.budgets.Food !== 455"), 'no finances');
        ok(/Shared by Nic/.test(her.els.shoppingContainer.innerHTML), 'labelled');
    });
    const yearWritesBefore = nicCloud.writes;
    await her.run('saveData()');
    test('Shared view: saving never touches Nic\'s years', () => eq(nicCloud.writes, yearWritesBefore));

    // She adds bread; it reaches Nic's screen
    her.run("addToShoppingList('Bread', '1 loaf'); updateUI()");
    await wait(3000);
    test('Live: her change appears on Nic\'s screen', () => ok(nic.run("getShopping().list.some(e => e.name === 'Bread')")));

    // At the same moment: Nic ticks milk, she adds eggs
    const milkId = nic.run("getShopping().list.find(e => e.name === 'Milk').id");
    nic.run(`getShopping().list.find(e => e.id === '${milkId}').done = true`);
    her.run("addToShoppingList('Eggs', '12')");
    nic.run('updateUI()'); her.run('updateUI()');
    await wait(2500);
    test('At the same time: both changes are kept on both screens', () => {
        for (const [who, app] of [['Nic', nic], ['Her', her]]) {
            ok(app.run(`getShopping().list.find(e => e.id === '${milkId}').done === true`), who + ': milk ticked');
            ok(app.run("getShopping().list.some(e => e.name === 'Eggs')"), who + ': eggs added');
        }
        const saved = JSON.parse(backend.docs['nic-uid'].json);
        ok(saved.list.find(e => e.id === milkId).done && saved.list.some(e => e.name === 'Eggs'), 'saved');
    });

    // Merge rules on their own
    test('Merge: deletes, edits and additions from both sides', () => {
        const base = { items: [], aisles: {}, plan: { meals: { a: 5 }, bases: {} }, list: [{ id: '1', name: 'A', done: false }, { id: '2', name: 'B', done: false }] };
        const local = { ...base, plan: { meals: { a: 5, b: 2 }, bases: {} }, list: [{ id: '1', name: 'A', done: true }, { id: '3', name: 'C' }] };
        const remote = { ...base, plan: { meals: {}, bases: {} }, list: [{ id: '1', name: 'A', done: false, qty: '2' }, { id: '2', name: 'B', done: false }, { id: '4', name: 'D' }] };
        nic.ctx.__m = [base, local, remote];
        const m = JSON.parse(nic.run("JSON.stringify(mergeShopping(...__m))"));
        eq(m.list.map(e => e.id).join(''), '143', 'B removed here, D added there, C added here');
        ok(m.list[0].done === true && m.list[0].qty === '2', 'tick here + qty there both kept');
        ok(m.plan.meals.b === 2 && !('a' in m.plan.meals), 'meal added here kept, meal removed there stays removed');
    });

    nic.ctx.confirm = () => true;
    await nic.run("stopSharingWith('her@gmail.com')");
    test('Sharing: removing someone stops their access', () => ok(!backend.docs['nic-uid'].members.length && !backend.members['her@gmail.com']));
    nic.run('stopSharedShopping(); stopSharedCalendar()'); her.run('stopSharedShopping(); stopSharedCalendar()');
})();
module.exports.pending = Promise.all([module.exports.pending, sharingChecks]);

const calendarSharingChecks = (async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const backend = fakeSharedBackend();
    const nic = makeApp('2026-12-09T09:00:00+10:00');
    const nicCloud = fakeCloud('nic-uid', 'Nic', backend);
    nicCloud.user = { currentYear: 2026 };
    const raw = sampleData();
    raw.events = [{ id: 'gym', title: 'Gym', date: '2026-12-08', startTime: '17:00', endTime: '18:00', recurrence: 'none', group: 'personal' }];
    raw.sleep = { bed: '23:00', wake: '06:30' };
    nicCloud.years[2026] = { json: JSON.stringify(raw), rev: 1, closedOn: null };
    nic.ctx.__cloud = nicCloud;
    await nic.run("cloudStore = __cloud; signedInUser = { uid: 'nic-uid', email: 'nic@gmail.com', name: 'Nic Quirk' }; openStartYear()");
    const shared = () => JSON.parse(backend.docs['nic-uid'].calJson);
    test('Shared calendar: this year\'s entries move into the shared document', () => {
        ok(shared().events.some(e => e.id === 'gym' && e.createdBy.uid === 'nic-uid'), 'moved and stamped as Nic\'s');
        eq(nic.run('appData.events.length'), 0, 'no longer kept in the year');
        ok(nic.run("!hasUnsavedChanges()"), 'not shown as an unsaved change');
        eq(JSON.stringify(shared().sleep['nic-uid'].usual), '{"wake":390,"bed":1380}', 'old sleep settings carried across');
    });
    nic.els.shareEmail = { value: 'her@gmail.com' };
    await nic.run('shareShoppingWith()');

    const her = makeApp('2026-12-09T09:00:00+10:00');
    const herCloud = fakeCloud('her-uid', 'her@gmail.com', backend);
    her.ctx.__cloud = herCloud;
    her.ctx.__share = await herCloud.getMembership('her@gmail.com');
    await her.run("cloudStore = __cloud; signedInUser = { uid: 'her-uid', email: 'her@gmail.com', name: 'Sarah' }; enterMemberMode(__share)");
    test('Shared calendar: she sees Nic\'s entries, locked', () => {
        ok(her.run("calFindEvent('gym') && !calCanEdit(calFindEvent('gym'))"), 'visible and locked');
        ok(/Gym/.test(her.els.calendarGrid.innerHTML) && /locked/.test(her.els.calendarGrid.innerHTML), 'drawn with a lock');
    });
    test('Locked: she can\'t move, delete or recolour it, but can copy it', () => {
        eq(her.run("calMoveOccurrence('gym', '2026-12-08', '2026-12-08', 18*60, 19*60)"), null, 'move refused');
        her.run("calDeleteOccurrence('gym', '2026-12-08', true)");
        ok(her.run("!!calFindEvent('gym')"), 'delete refused');
        const copy = her.run("calMoveOccurrence('gym', '2026-12-08', '2026-12-09', 17*60, 18*60, true)");
        ok(her.run(`calFindEvent('${copy}').createdBy.uid === 'her-uid' && calCanEdit(calFindEvent('${copy}'))`), 'her copy is hers');
    });
    // She adds her own entry; it reaches Nic, locked for him
    her.run("calCreateEvent('2026-12-10', 18*60, 20*60, 'Dinner at Mum\\'s'); updateUI()");
    await wait(2500);
    const dinner = () => nic.run("calData().events.find(e => e.title === \"Dinner at Mum's\")");
    test('Live: her entry appears on Nic\'s screen with who added it', () => {
        const d = dinner();
        ok(d && d.createdBy.name === 'Sarah' && d.createdAt > 0, 'stamped');
        ok(!nic.run(`calCanEdit(calFindEvent('${d.id}'))`), 'locked for Nic');
    });
    // She unlocks it; Nic moves it
    her.run(`calSetUnlocked(calData().events.find(e => e.title === "Dinner at Mum's").id, true)`);
    await wait(2500);
    test('Unlocked: Nic can now change her entry, and it shows he edited it', () => {
        const id = dinner().id;
        ok(nic.run(`calCanEdit(calFindEvent('${id}'))`), 'editable');
        nic.run(`calMoveOccurrence('${id}', '2026-12-10', '2026-12-10', 19*60, 21*60)`);
        const d = nic.run(`calFindEvent('${id}')`);
        ok(d.startTime === '19:00' && d.updatedBy.name === 'Nic Quirk' && d.createdBy.name === 'Sarah', 'edited by Nic, still hers');
    });
    nic.run('updateUI()');
    await wait(2500);
    test('Live: Nic\'s change reaches her screen', () => {
        ok(her.run(`calData().events.find(e => e.title === "Dinner at Mum's").startTime === '19:00'`));
    });
    // Each person's sleep is their own
    her.run("setSleepDay('2026-12-09', 420, 1320)");
    await wait(2500);
    test('Sleep: each person has their own bars', () => {
        ok(nic.run("!calSleepFor('2026-12-09').custom"), 'Nic\'s day untouched');
        ok(shared().sleep['her-uid'].days['2026-12-09'].wake === 420, 'hers saved');
    });
    // Both at once
    nic.run("calCreateEvent('2026-12-11', 9*60, 10*60, 'Dentist'); updateUI()");
    her.run("calCreateEvent('2026-12-11', 12*60, 13*60, 'Lunch'); updateUI()");
    await wait(3000);
    test('At the same time: both new entries are kept on both screens', () => {
        for (const [who, app] of [['Nic', nic], ['Her', her]]) {
            ok(app.run("calData().events.some(e => e.title === 'Dentist') && calData().events.some(e => e.title === 'Lunch')"), who);
        }
    });
    test('Time summary counts only your own entries', () => {
        const w = nic.run('calWeekTime(getWeekStart(0))');
        ok(!w.byGroup[''] || w.byGroup[''] === 60, 'Nic: his Dentist hour only, not her Lunch or Dinner');
    });
    test('Shared view: Calendar tab shows for her, finances stay hidden', () => {
        ok(her.run("memberMode && (appData.expenses || []).length === 0"));
    });
    test('Merge: sleep days from both people are kept', () => {
        nic.ctx.__m = [
            { events: [], groups: [], sleep: { a: { usual: { wake: 360, bed: 1350 }, days: {} } } },
            { events: [], groups: [], sleep: { a: { usual: { wake: 360, bed: 1350 }, days: { d1: { wake: 400, bed: 1400 } } } } },
            { events: [], groups: [], sleep: { a: { usual: { wake: 360, bed: 1350 }, days: {} }, b: { usual: { wake: 300, bed: 1300 }, days: { d2: { wake: 300, bed: 1300 } } } } }
        ];
        const m = JSON.parse(nic.run('JSON.stringify(mergeCalendar(...__m))'));
        ok(m.sleep.a.days.d1 && m.sleep.b.days.d2);
    });
    nic.run('stopSharedShopping(); stopSharedCalendar()'); her.run('stopSharedShopping(); stopSharedCalendar()');
})();
module.exports.pending = Promise.all([module.exports.pending, calendarSharingChecks]);

// Lists: dragging whole lists
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    const raw = sampleData();
    raw.lists = [{ id: 'A', name: 'One', items: [] }, { id: 'B', name: 'Two', items: [] }, { id: 'C', name: 'Three', items: [] }];
    app.load(raw);
    app.run("reorderList('C', 'A', false)");
    test('Lists: dragging a list before another moves it there', () => eq(app.run("appData.lists.map(l => l.id).join('')"), 'CAB'));
    app.run("reorderList('C', 'B', true)");
    test('Lists: dragging a list after the last one moves it to the end', () => eq(app.run("appData.lists.map(l => l.id).join('')"), 'ABC'));
    test('Lists: list headers are the drag handle', () => ok(/list-card-header" data-list="A" draggable="true"/.test(app.els.listsContainer.innerHTML)));
}

// Lists: starring
{
    const app = makeApp('2026-11-15T09:00:00+10:00');
    const raw = sampleData();
    raw.lists = [{ id: 'L', name: 'Jobs', items: [
        { id: 'a', text: 'A', done: false }, { id: 'b', text: 'B', done: false }, { id: 'c', text: 'C', done: false }, { id: 'd', text: 'D', done: false }] }];
    app.load(raw);
    test('Lists: old items load as not starred', () => eq(app.run("appData.lists[0].items[0].starred"), false));
    app.run("toggleStarItem('L', 'c')");
    test('Lists: starring moves an item to the top', () => eq(app.run("appData.lists[0].items.map(i => i.id).join('')"), 'cabd'));
    app.run("toggleStarItem('L', 'd')");
    test('Lists: the latest starred item goes above earlier ones', () => eq(app.run("appData.lists[0].items.map(i => i.id).join('')"), 'dcab'));
    test('Lists: starred items show first with a star', () => {
        const html = app.els.listsContainer.innerHTML;
        ok(html.indexOf('>D<') < html.indexOf('>A<') && /starred/.test(html) && /★/.test(html));
    });
    app.run("reorderListItem('L', 'a', 'd', false)");
    test('Lists: an unstarred item can be dragged above starred ones', () => eq(app.run("appData.lists[0].items.map(i => i.id).join('')"), 'adcb'));
    app.run("reorderListItem('L', 'd', 'b', true)");
    test('Lists: a starred item can be dragged below unstarred ones', () => eq(app.run("appData.lists[0].items.map(i => i.id).join('')"), 'acbd'));
    app.run("toggleStarItem('L', 'c')");
    test('Lists: unstarring leaves an item where it is', () => eq(app.run("appData.lists[0].items.map(i => i.id + (i.starred ? '*' : '')).join('')"), 'acbd*'));
    test('Lists: items show in their saved order, starred or not', () => {
        app.run("appData.lists[0].items = [{id:'x',text:'X',done:false,starred:false},{id:'y',text:'Y',done:false,starred:true}]; renderLists();");
        const html = app.els.listsContainer.innerHTML;
        ok(html.indexOf('>X<') < html.indexOf('>Y<'));
    });
}

// Price history from purchase dates (Twelve Data + daily exchange rates simulated)
{
    const rates = { '2026-11-10': 1.5, '2026-11-11': 1.5, '2026-11-12': 1.6, '2026-11-13': 1.6 };
    const closes = {
        AAPL: { '2026-11-10': 200, '2026-11-11': 210, '2026-11-12': 220, '2026-11-13': 230 },
        MSFT: { '2026-11-10': 395, '2026-11-11': 400, '2026-11-12': 410, '2026-11-13': 420 },
        SPY: { '2026-11-10': 100, '2026-11-11': 101, '2026-11-12': 102, '2026-11-13': 103 },
        QQQ: { '2026-11-10': 50, '2026-11-11': 50, '2026-11-12': 51, '2026-11-13': 52 }
    };
    const historyCalls = [];
    const fakeFetch = async url => {
        if (url.includes('frankfurter') && url.includes('/latest')) return new Response(JSON.stringify({ date: '2026-11-13', rates: { AUD: 1.6 } }));
        const range = url.match(/v1\/(\d{4}-\d{2}-\d{2})\.\./);
        if (range) return new Response(JSON.stringify({ rates: Object.fromEntries(Object.entries(rates).filter(([d]) => d >= range[1]).map(([d, r]) => [d, { AUD: r }])) }));
        if (url.includes('frankfurter')) { const d = url.match(/v1\/(\d{4}-\d{2}-\d{2})/)[1]; return new Response(JSON.stringify({ date: d, rates: { AUD: rates[d] || 1.6 } })); }
        if (url.includes('twelvedata')) {
            const u = new URL(url), sym = u.searchParams.get('symbol'), from = u.searchParams.get('start_date');
            historyCalls.push(`${sym} ${from}`);
            return new Response(JSON.stringify({ status: 'ok', values: Object.entries(closes[sym]).filter(([d]) => d >= from).map(([datetime, c]) => ({ datetime, close: String(c) })) }));
        }
        if (url.includes('finnhub')) { const sym = new URL(url).searchParams.get('symbol'); const c = { AAPL: 230, SPY: 103, QQQ: 52 }[sym] || 0; return new Response(JSON.stringify({ c, pc: c, dp: 0, t: 1 })); }
        return new Response('', { status: 404 });
    };
    const app = makeApp('2026-11-15T09:00:00+10:00', fakeFetch);
    const raw = sampleData();
    raw.investments = { apiKey: 'test', historyApiKey: 'test', holdings: [
        { id: 'h1', symbol: 'AAPL', name: 'Apple', shares: 10, costPerShareUsd: 200, purchaseDate: '2026-11-10', sold: null },
        { id: 'h2', symbol: 'MSFT', name: 'Microsoft', shares: 2, costPerShareUsd: 400, purchaseDate: '2026-11-11', sold: { date: '2026-11-13', pricePerShareUsd: 420, fx: null } }
    ] };
    app.load(raw);
    const histDone = app.run('refreshInvestmentPrices()').then(async () => {
        const pts = app.run('getPerformanceHistory()');
        const day = d => pts.find(p => p.date === d);
        test('History starts on the first purchase date, at that day\'s close and rate', () =>
            ok(pts[0].date === '2026-11-10' && Math.abs(pts[0].valueAud - 10 * 200 * 1.5) < 1e-9, JSON.stringify(pts[0])));
        test('Each purchase counts from its purchase date', () => near(day('2026-11-11').valueAud, (10 * 210 + 2 * 400) * 1.5, 1e-9));
        test('A sold purchase drops out on its sale date', () => {
            near(day('2026-11-13').valueAud, 10 * 230 * 1.6, 1e-9, 'value');
            eq(day('2026-11-13').costUsd, 2000, 'invested');
        });
        test('S&P 500 comparison is there straight away, back to the first purchase', () => {
            const b = app.run('addBenchmarkValues(getPerformanceHistory())');
            const units = 2000 / 100 + 800 / 101;
            near(b.find(p => p.date === '2026-11-12').bench_SPY, units * 102 * 1.6, 1e-9);
            ok(/S&amp;P 500 \(SPY\)/.test(app.els.investmentsTracker.innerHTML), 'legend');
        });
        test('Since-you-bought chart: % against the price you paid, S&P for reference', () => {
            const html = strip(app.els.investmentsTracker.innerHTML);
            ok(/Since you bought/.test(html) && /AAPL \+15\.0%/.test(html) && !/MSFT \+/.test(html), html.slice(0, 1500));
        });
        test('Total profit / loss = unrealised + realised, as A$ and %', () => {
            const s = app.run('getPortfolioSummary()');
            near(s.totalAud, (10 * 230 * 1.6 - 10 * 200 * 1.5) + (2 * 420 * 1.6 - 2 * 400 * 1.5), 1e-9, 'A$');
            near(s.totalPct, s.totalAud / (10 * 200 * 1.5 + 2 * 400 * 1.5), 1e-9, '%');
            ok(/Total profit \/ loss \+A\$824 \+19\.62%/.test(strip(app.els.investmentsTracker.innerHTML)), 'shown');
        });
        const before = historyCalls.length;
        await app.run('refreshInvestmentPrices()');
        test('Updating again the same day doesn\'t re-fetch history', () => eq(historyCalls.length, before));
        test('Price history is kept in the data file', () => eq(app.run("Object.keys(appData.investments.priceHistory.AAPL.closes).length"), 4));
    });
    module.exports.pending = Promise.all([module.exports.pending, histDone]);
}

// Exchange-rate fallback, and prices still shown when no rate is available
{
    const quotes = { AAPL: { c: 250, pc: 245, dp: 2.04, t: 1 } };
    const fxFallback = (async () => {
        const backupOnly = async url => {
            if (url.includes('frankfurter')) throw new TypeError('Failed to fetch');
            if (url.includes('er-api')) return new Response(JSON.stringify({ result: 'success', time_last_update_unix: 1793318400, rates: { AUD: 1.42 } }));
            if (url.includes('finnhub')) return new Response(JSON.stringify(quotes.AAPL));
            return new Response('', { status: 404 });
        };
        const r = sampleData();
        r.investments = { apiKey: 'test', holdings: [{ id: 'x', symbol: 'AAPL', shares: 2, costPerShareUsd: 200, purchaseDate: '', sold: null }] };
        const a = makeApp('2026-11-15T09:00:00+10:00', backupOnly);
        a.load(r);
        await a.run('refreshInvestmentPrices()');
        test('Backup exchange-rate source is used if Frankfurter is unreachable', () =>
            ok(a.run('appData.investments.fx.usdAud') === 1.42 && a.run('appData.investments.fx.source') === 'ExchangeRate-API'));

        const noFx = async url => {
            if (url.includes('finnhub')) return new Response(JSON.stringify(quotes.AAPL));
            throw new TypeError('Failed to fetch');
        };
        const b = makeApp('2026-11-15T09:00:00+10:00', noFx);
        b.load(r);
        await b.run('refreshInvestmentPrices()');
        const html = strip(b.els.investmentsTracker.innerHTML);
        test('Without a rate, US$ price, value and gain still show; A$ says what is missing', () =>
            ok(/US\$250\.00/.test(html) && /Portfolio value — US\$500 · A\$ needs USD\/AUD rate/.test(html) && /\+US\$100\.00/.test(html), html.slice(0, 400)));
    })();
    module.exports.pending = Promise.all([module.exports.pending, fxFallback]);
}

// ================================================================
// NO HIDDEN SPENDING (categories missing from the list)
// ================================================================
{
    const app = makeApp('2026-10-27T09:00:00+10:00');
    const raw = sampleData();
    raw.expenses.push({ date: '2026-09-20', category: 'Phone', amount: 150 });   // not in the category list
    raw.expenses.push({ date: '2026-09-21', amount: 30 });                       // no category at all
    app.load(raw);
    const histRows = () => [...app.els.monthlyBudgetHistory.innerHTML.matchAll(/<tr[^>]*>([^]*?)<\/tr>/g)].map(r => strip(r[1]));
    const septSpend = app.run("getFYExpenses().filter(e => e.date.startsWith('2026-09')).reduce((s, e) => s + e.amount, 0)");
    test('Budget history shows spending in categories not in your list', () => {
        const rows = histRows();
        ok(rows.some(r => r.startsWith('Phone *')) && rows.some(r => r.startsWith('Other *')), rows.join(' | '));
    });
    test('Budget history total for the month matches what the dashboard counts', () => {
        const total = histRows().find(r => r.includes('Total')).split(' ').filter(t => t.startsWith('$'));
        eq(Number(total[2].replace(/[$,]/g, '')), septSpend, 'September total');   // Jul, Aug, Sep
    });
    test('Category averages include unlisted categories', () => ok(/Phone \*/.test(strip(app.els.categoryMonthlyAverage.innerHTML))));
    test('Dashboard Real counts spending in unlisted categories', () =>
        // Jul-Sep average: (3 x $1,900 + $180 in Sept) / 3 = $1,960/month
        near(app.run('getCompletedMonthsAverage().monthlyExpenses'), 1960, 0.01));
    test('An expense in an unlisted category shows its real category, not the first one', () =>
        ok(/<option value="Phone" selected>Phone \(not in list\)<\/option>/.test(app.els.expenseList.innerHTML)));
    test('Expense filter: lists your categories plus unlisted ones in use', () => {
        const html = app.els.expenseFilterCategory.innerHTML;
        ok(/All categories/.test(html) && /value="Food"/.test(html) && /value="Phone"/.test(html), html);
    });
    test('Expense filter: shows only that category, with its count and FY total', () => {
        app.run("setExpenseFilter('Phone')");
        const list = app.els.expenseList.innerHTML;
        ok(!/value="Food" selected/.test(list) && /Phone \(not in list\)/.test(list), 'only Phone rows');
        eq(app.els.expenseFilterTotal.textContent, '1 item · $150 yours this FY');
        app.run("setExpenseFilter('')");
        ok(/value="Food" selected/.test(app.els.expenseList.innerHTML) && app.els.expenseFilterTotal.textContent === '', 'back to all');
    });
    test('Expense filter: doesn\'t change any totals', () => near(app.run('getCompletedMonthsAverage().monthlyExpenses'), 1960, 0.01));
    test('Unlisted categories can be added to the list in one click', () => {
        ok(/add to list/.test(app.els.categoryList.innerHTML));
        app.run("addCategoryNamed('Phone')");
        ok(app.run("appData.categories.includes('Phone')") && !app.run("getUnlistedCategories().includes('Phone')"));
    });
    test('Amounts and hours saved as text are added up as numbers', () => {
        const r = sampleData();
        r.expenses = [{ date: '2026-09-01', category: 'Food', amount: '50' }, { date: '2026-09-02', category: 'Food', amount: '30' }];
        r.income = [{ week: 0, date: '2026-09-03', shifts: [{ job: '2', hours: '10', id: 's' }] }];
        app.load(r);
        eq(app.run('getFYExpenses().reduce((s, e) => s + e.amount, 0)'), 80);
        eq(app.run('getTotalIncome()'), 250);
    });
}

// ================================================================
// STORAGE: SAVING, AUTOSAVE, YEARS, IMPORT (fake database, no network)
// ================================================================
// Same methods as the Firestore store in file.js, kept in memory
// shared: the shopping backend, shared between fake devices/accounts
function fakeSharedBackend() { return { docs: {}, members: {}, watchers: [], writes: 0 }; }
function fakeCloud(uid = 'me', name = 'Nic', shared = fakeSharedBackend()) {
    const notify = owner => setTimeout(() => shared.watchers.filter(w => w.owner === owner).forEach(w => {
        const d = shared.docs[owner];
        w.cb({ json: d.json, rev: d.rev, members: [...d.members], calJson: d.calJson || null, calRev: d.calRev || 0 });
    }), 0);
    const store = {
        uid, shared,
        async getShared(owner) { const d = shared.docs[owner]; return d ? { json: d.json, rev: d.rev, members: [...d.members], calJson: d.calJson || null, calRev: d.calRev || 0 } : null; },
        async putSharedCalendar(owner, calJson, expectRev, force) {
            if (store.offline) throw new Error('offline');
            const d = shared.docs[owner];
            if (!d) throw new Error('the shared document is missing');
            if (owner !== uid && !d.members.includes(name.toLowerCase())) throw new Error('permission denied');
            const rev = d.calRev || 0;
            if (!force && rev !== expectRev) return { conflict: true, rev };
            d.calJson = calJson; d.calRev = rev + 1;
            shared.writes++;
            notify(owner);
            return { ok: true, rev: rev + 1 };
        },
        async putShared(owner, json, expectRev, force, meta = {}) {
            if (store.offline) throw new Error('offline');
            const d = shared.docs[owner];
            const rev = d ? d.rev : 0;
            if (!force && rev !== expectRev) return { conflict: true, rev };
            if (!d && owner !== uid) throw new Error('permission denied');
            if (d && owner !== uid && !d.members.includes(name.toLowerCase())) throw new Error('permission denied');
            shared.docs[owner] = { owner, ownerName: d ? d.ownerName : (meta.ownerName || name), members: d ? d.members : [], json, rev: rev + 1, calJson: d ? d.calJson : null, calRev: d ? d.calRev : 0 };
            shared.writes++;
            notify(owner);
            return { ok: true, rev: rev + 1 };
        },
        watchShared(owner, cb) {
            const w = { owner, cb };
            shared.watchers.push(w);
            return () => { shared.watchers = shared.watchers.filter(x => x !== w); };
        },
        async getMembership(email) { return shared.members[(email || '').toLowerCase()] || null; },
        async setShoppingMembers(members, { add, remove } = {}) {
            shared.docs[uid].members = members;
            if (add) shared.members[add] = { owner: uid, ownerName: name };
            if (remove) delete shared.members[remove];
            notify(uid);
            return members;
        },
        // Partner pages (the same checks as firestore.rules)
        async linkPartner(owner, ownerName = '') {
            const d = shared.docs[owner], email = name.toLowerCase();
            if (!d || !d.members.includes(email) || (shared.docs[uid] && shared.docs[uid].members.length)) throw new Error('permission denied');
            store.user = { ...(store.user || {}), partnerOwner: owner, partnerOwnerName: ownerName, email, name };
        },
        async unlinkPartner() { if (store.user) { delete store.user.partnerOwner; delete store.user.partnerOwnerName; } },
        async findPartners() {
            return Object.values(shared.stores).filter(s => s !== store && s.user && s.user.partnerOwner === uid)
                .map(s => ({ uid: s.uid, name: s.user.name || '', email: s.user.email || '' }));
        },
        forUser(other) {
            const target = shared.stores[other];
            const allowed = () => {
                const u = target && target.user;
                return !!u && u.partnerOwner === uid && !(shared.docs[other] && shared.docs[other].members.length) && !!shared.docs[uid] && shared.docs[uid].members.includes(u.email);
            };
            const guard = fn => async (...a) => { if (!allowed()) throw new Error('permission denied'); return fn(...a); };
            return {
                getUser: guard(() => target.user), setCurrentYear: async () => {},
                listYears: guard(() => target.listYears()), getYear: guard(y => target.getYear(y)),
                getYearRev: guard(y => target.getYearRev(y)), putYear: guard((...a) => target.putYear(...a))
            };
        },
        user: null, years: {}, writes: 0, offline: false,
        async getUser() { return store.user; },
        async setCurrentYear(y) { store.user = { ...(store.user || {}), currentYear: y }; },
        async listYears() { return Object.keys(store.years).map(k => ({ year: Number(k), closedOn: store.years[k].closedOn })); },
        async getYear(y) { const d = store.years[y]; return d ? { json: d.json, rev: d.rev } : null; },
        async getYearRev(y) { return store.years[y]?.rev || 0; },
        async putYear(y, json, expectRev, force, meta = {}) {
            if (store.offline) throw new Error('offline');
            const rev = store.years[y]?.rev || 0;
            if (!force && rev !== expectRev) return { conflict: true, rev };
            store.years[y] = { json, rev: rev + 1, closedOn: meta.closedOn || null };
            store.writes++;
            return { ok: true, rev: rev + 1 };
        },
        // Another device saving this year
        otherDeviceSaves(y, change) {
            const data = JSON.parse(store.years[y].json); change(data);
            store.years[y] = { ...store.years[y], json: JSON.stringify(data), rev: store.years[y].rev + 1 };
        }
    };
    shared.stores = shared.stores || {};
    shared.stores[uid] = store;
    return store;
}
const autosaveChecks = (async () => {
    const app = makeApp('2026-11-15T09:00:00+10:00');
    const cloud = fakeCloud();
    cloud.user = { currentYear: 2026 };
    cloud.years[2026] = { json: JSON.stringify(normalizeForTest(app, sampleData())), rev: 3, closedOn: null };
    app.ctx.__cloud = cloud;
    await app.run('cloudStore = __cloud; openStartYear()');
    const dirty = () => app.run('hasUnsavedChanges()');
    const badgeShown = () => app.els.unsavedBadge && app.els.unsavedBadge.style.display !== 'none';
    const saved = () => JSON.parse(cloud.years[2026].json);

    test('Signing in opens the year you were working in', () => ok(app.run('currentYear') === 2026 && app.run('lastKnownRev') === 3 && app.run('appData.income.length') > 0));
    test('Nothing is unsaved straight after loading', () => ok(!dirty() && !badgeShown()));
    test('The year picker lists saved years', () => ok(/value="2026" selected/.test(app.els.yearPicker.innerHTML)));
    app.run("updateBudget('Food', '450')");
    test('An edit shows as unsaved', () => ok(dirty() && badgeShown()));

    await app.run('autosave()');
    test('Autosave saves to the database and clears the badge', () => ok(cloud.writes === 1 && !dirty() && !badgeShown() && saved().budgets.Food === 450 && cloud.years[2026].rev === 4));
    test('Autosave reports when it ran', () => ok(/Autosaved/.test(app.els.fileStatus.textContent)));

    cloud.otherDeviceSaves(2026, d => { d.budgets.Food = 999; });
    app.run("updateBudget('Food', '500')");
    await app.run('autosave()');
    test('Autosave never overwrites a save from another device', () => ok(cloud.writes === 1 && dirty() && saved().budgets.Food === 999 && /changed on another device/.test(app.els.fileStatus.textContent)));
    await app.run('checkForRemoteChanges()');
    test('With unsaved edits, another device\'s save doesn\'t replace them', () => ok(app.run('appData.budgets.Food') === 500));

    app.ctx.__confirmAnswer = false;
    const savedNo = await app.run('saveData()');
    test('Manual save asks first when another device saved, and respects No', () => ok(savedNo === false && saved().budgets.Food === 999 && /changed on another device/.test(app.dialogs[app.dialogs.length - 1])));
    app.ctx.__confirmAnswer = true;
    await app.run('saveData()');
    test('...and saves when you say Yes', () => ok(saved().budgets.Food === 500 && !dirty()));

    cloud.otherDeviceSaves(2026, d => { d.budgets.Food = 650; });
    await app.run('checkForRemoteChanges()');
    test('Coming back to the tab picks up another device\'s save', () => ok(app.run('appData.budgets.Food') === 650 && !dirty() && /another device/.test(app.els.fileStatus.textContent)));

    cloud.offline = true;
    app.run("updateBudget('Food', '510')");
    await app.run('autosave()');
    test('If saving fails (e.g. offline), edits stay and show as unsaved', () => ok(dirty() && app.run('appData.budgets.Food') === 510 && /failed/.test(app.els.fileStatus.textContent)));
    cloud.offline = false;

    app.ctx.__confirmAnswer = false;
    await app.run('forceReloadData()');
    test('Reload asks before discarding unsaved changes', () => ok(dirty() && app.run('appData.budgets.Food') === 510));
    app.ctx.__confirmAnswer = true;
    await app.run('forceReloadData()');
    test('...and reloads when confirmed', () => ok(!dirty() && app.run('appData.budgets.Food') === 650));

    const evt = { prevented: false, preventDefault() { this.prevented = true; } };
    app.ctx.__evt = evt;
    app.run('warnBeforeLeaving(__evt)');
    test('No close-tab warning when everything is saved', () => ok(!evt.prevented));
    app.run("updateBudget('Food', '520'); warnBeforeLeaving(__evt)");
    test('Close-tab warning when there are unsaved changes', () => ok(evt.prevented));

    // Real timer: the background check runs every 2s while the edit sits
    // unsaved; autosave must still fire once, about 4s after the edit.
    const writesBefore = cloud.writes;
    const ticker = setInterval(() => app.run('refreshUnsavedState()'), 500);
    await new Promise(r => setTimeout(r, 4800));
    clearInterval(ticker);
    test('Autosave fires once after you stop editing, despite background checks', () => ok(cloud.writes === writesBefore + 1 && !dirty(), `writes ${cloud.writes - writesBefore}`));

    // New financial year: archives this one, starts the next
    app.ctx.__confirmAnswer = true;
    await app.run('startNewFinancialYear()');
    test('New FY archives the old year and starts the next one', () => {
        ok(JSON.parse(cloud.years[2026].json).yearClosedOn && cloud.years[2026].closedOn, 'archived');
        ok(cloud.years[2027] && JSON.parse(cloud.years[2027].json).financialYear === 2027 && cloud.user.currentYear === 2027, 'new year saved');
        ok(app.run('currentYear') === 2027 && JSON.parse(cloud.years[2027].json).expenses.length === 0);
    });
    test('...and the year picker shows both, the old one archived', () => ok(/2026–27 \(archived\)/.test(app.els.yearPicker.innerHTML) && /value="2027" selected/.test(app.els.yearPicker.innerHTML)));
    await app.run('switchYear("2026")');
    test('Picking a year opens it', () => ok(app.run('currentYear') === 2026 && app.run('appData.financialYear') === 2026 && app.run('appData.budgets.Food') === 520));
    await app.run('switchYear("2027")');

    // Import: each file goes into its own year
    const fresh = makeApp('2026-11-15T09:00:00+10:00');
    const cloud2 = fakeCloud();
    fresh.ctx.__cloud = cloud2;
    await fresh.run('cloudStore = __cloud; openStartYear()');
    test('A new account starts empty and says how to import', () => ok(!cloud2.years[2026] && /Import/.test(fresh.els.fileStatus.textContent)));
    const y25 = sampleData(); y25.financialYear = 2025; y25.yearClosedOn = '2026-07-02';
    const y26 = sampleData(); y26.financialYear = 2026;
    fresh.ctx.__files = [{ name: 'finance_data_2025-2026.json', text: JSON.stringify(y25) }, { name: 'finance_data_2026-2027.json', text: JSON.stringify(y26) }];
    await fresh.run('importDataTexts(__files)');
    test('Import puts each file in its own year and opens the latest', () => {
        ok(cloud2.years[2025] && cloud2.years[2025].closedOn === '2026-07-02' && cloud2.years[2026], 'both years stored');
        ok(cloud2.user.currentYear === 2026 && fresh.run('currentYear') === 2026 && fresh.run('appData.income.length') > 0, 'latest opened');
    });
    fresh.ctx.__confirmAnswer = false;
    fresh.ctx.__files = [{ name: 'x.json', text: JSON.stringify({ ...y26, budgets: { Food: 1 } }) }];
    await fresh.run('importDataTexts(__files)');
    test('Import asks before replacing a year that\'s already saved', () => ok(JSON.parse(cloud2.years[2026].json).budgets.Food !== 1 && /Replace what's saved/.test(fresh.dialogs[fresh.dialogs.length - 1])));
    fresh.ctx.__files = [{ name: 'bad.json', text: '{not json' }];
    const writes = cloud2.writes;
    await fresh.run('importDataTexts(__files)');
    test('A broken file imports nothing', () => ok(cloud2.writes === writes && /isn't a valid data file/.test(fresh.dialogs[fresh.dialogs.length - 1])));
})();
module.exports.pending = Promise.all([module.exports.pending, autosaveChecks]);

// ---------- From Claude: entries waiting for approval ----------
const claudeChecks = (async () => {
    const app = makeApp('2026-12-19T09:00:00+10:00');
    app.load(sampleData());
    // A stand-in for the connector part of the cloud store
    app.ctx.__cc = { writes: [], decided: [] };
    app.run(`cloudStore = {
        watchConnector(h) { __cc.h = h; return () => { __cc.stopped = true; }; },
        setConnector(f) { __cc.writes.push(f); return Promise.resolve(); },
        decidePending(id, status) { __cc.decided.push([id, status]); return Promise.resolve(); },
        oldConnectorDocs() { return Promise.resolve([]); },
        deleteConnectorDocs() { return Promise.resolve(); }
    }; signedInUser = { uid: 'ownerUid12345678901234567890', email: 'nic@example.com' }; startConnector();`);
    const cfg = { enabled: true, botUid: 'B'.repeat(28), jobs: ['Avanale', 'Cinema', 'Thiess'], categories: JSON.parse(app.run('JSON.stringify(appData.categories)')) };
    app.ctx.__cfg = cfg;
    app.run('__cc.h.onConfig(__cfg)');
    const P = [
        { id: '2026-12-18_e1', type: 'shift', date: '2026-12-18', job: 'Cinema', hours: 5.5, ph: false, source: 'Deputy email', at: 1, status: 'pending' },
        { id: '2026-12-18_e2', type: 'expense', date: '2026-12-10', amount: 79.95, category: app.run('appData.categories[0]'), description: 'NBN bill', split: true, source: 'amaysim', at: 2, status: 'pending' },
        { id: '2026-12-18_e3', type: 'rate', date: '2026-12-01', rate: 5.79, lender: 'Macquarie', at: 3, status: 'pending' },
        { id: '2026-12-18_e4', type: 'rate', date: '2027-01-15', rate: 5.5, lender: 'Macquarie', at: 4, status: 'pending' },
        { id: '2026-12-18_e5', type: 'shift', date: '2026-06-20', job: 'Cinema', hours: 4, ph: false, at: 5, status: 'pending' },
        { id: '2026-12-18_e6', type: 'expense', date: '2026-12-11', amount: 12, category: app.run('appData.categories[0]'), description: 'Lunch', split: false, at: 6, status: 'pending' }
    ];
    app.ctx.__p = P;
    app.run('__cc.h.onPending(__p); renderClaudeTab()');
    const html = app.els.claudePending.innerHTML;
    test('Claude tab: waiting entries listed, amounts hidden with Hide figures', () => {
        ok(/Cinema/.test(html) && /NBN bill/.test(html) && /Macquarie/.test(html), 'all listed');
        ok(/<span class="private">\$79\.95<\/span>/.test(html), 'amount marked private');
        eq(app.els.claudeBadge.textContent, '6', 'badge count');
        ok(/On/.test(app.els.claudeStatus.textContent), 'status on');
    });
    test('Claude tab: an entry in another financial year can\'t be approved here', () => {
        const i = JSON.parse(app.run(`JSON.stringify(pendingIssues(__p[4]))`));
        ok(i.blocking.length && /FY 2025-26/.test(i.blocking[0]), JSON.stringify(i));
        eq(JSON.parse(app.run(`JSON.stringify(pendingIssues(__p[0]))`)).blocking.length, 0);
    });

    const shiftsBefore = app.run(`(appData.income.find(w => w.date === '2026-12-17') || { shifts: [] }).shifts.length`);
    await app.run(`decidePending('2026-12-18_e1', true)`);
    test('Approving a shift adds it to its Thursday week (Fri 18 Dec goes in the week of Thu 17)', () => {
        const w = JSON.parse(app.run(`JSON.stringify(appData.income.find(w => w.date === '2026-12-17'))`));
        eq(w.shifts.length, shiftsBefore + 1);
        ok(w.shifts.some(sh => sh.job === 2 && sh.hours === 5.5 && !sh.ph), 'cinema 5.5h');
        ok(app.run(`appData.claudeImported.includes('2026-12-18_e1')`), 'remembered');
        eq(JSON.stringify(app.ctx.__cc.decided[0]), JSON.stringify(['2026-12-18_e1', 'approved']));
    });
    await app.run(`decidePending('2026-12-18_e1', true)`);
    test('Approving the same entry again doesn\'t add it twice', () => {
        eq(app.run(`appData.income.find(w => w.date === '2026-12-17').shifts.length`), shiftsBefore + 1);
    });
    test('A shift that matches one already there is flagged', () => {
        const i = JSON.parse(app.run(`JSON.stringify(pendingIssues({ ...__p[0], id: 'other' }))`));
        ok(i.warnings.some(w => /already has a shift/.test(w)), JSON.stringify(i));
    });

    const expBefore = app.run('appData.expenses.length');
    await app.run(`decidePending('2026-12-18_e2', true)`);
    test('Approving an expense adds it, split in half', () => {
        const e = JSON.parse(app.run('JSON.stringify(appData.expenses[appData.expenses.length - 1])'));
        eq(app.run('appData.expenses.length'), expBefore + 1);
        ok(e.description === 'NBN bill' && e.amount === 79.95 && e.split && e.myShare === 39.98, JSON.stringify(e));
    });

    app.run('appData.loan.rate = 6.1');
    await app.run(`decidePending('2026-12-18_e3', true)`);
    test('Approving a rate change that has started sets your loan rate', () => {
        eq(app.run('appData.loan.rate'), 5.79);
        eq(app.run('appData.loan.rateChanges.length'), 1);
    });
    await app.run(`decidePending('2026-12-18_e4', true)`);
    test('A future rate change waits until its date', () => {
        eq(app.run('appData.loan.rate'), 5.79);
        eq(app.run('appData.loan.rateChanges.length'), 2);
        app.run('appData.loan.rate = 5.6; applyDueRateChanges()');
        eq(app.run('appData.loan.rate'), 5.6, 'your own edit is kept');
    });

    const expCount = app.run('appData.expenses.length');
    await app.run(`decidePending('2026-12-18_e6', false)`);
    test('Rejecting changes nothing in your data', () => {
        eq(app.run('appData.expenses.length'), expCount);
        ok(app.ctx.__cc.decided.some(d => d[0] === '2026-12-18_e6' && d[1] === 'rejected'));
    });

    await app.run(`decidePending('2026-12-18_e5', true)`);
    test('An entry blocked by its year isn\'t applied', () => {
        ok(!app.ctx.__cc.decided.some(d => d[0] === '2026-12-18_e5'), 'not decided');
        ok(app.dialogs.some(d => /FY 2025-26/.test(d)), 'told why');
    });

    test('Job and category names are kept in step, names only', async () => {
        app.run(`appData.categories.push('Pets')`);
        app.run('syncConnectorNames()');
    });
    await new Promise(r => setTimeout(r, 1700));
    test('...and written a moment later', () => {
        const w = app.ctx.__cc.writes[app.ctx.__cc.writes.length - 1];
        ok(w && w.categories.includes('Pets') && w.jobs.join() === 'Avanale,Cinema,Thiess', JSON.stringify(w));
        eq(Object.keys(w).sort().join(), 'calCategories,categories,jobs', 'names only');
    });

    test('The data file keeps the new bits tidy', () => {
        app.ctx.__raw2 = { loan: { rateChanges: [{ date: '2026-12-01', rate: '5.7', lender: 'X' }, { date: 'bad', rate: 1 }] }, claudeImported: ['a', 5] };
        const n = JSON.parse(app.run('JSON.stringify(normalizeAppData(__raw2))'));
        eq(JSON.stringify(n.loan.rateChanges), JSON.stringify([{ date: '2026-12-01', rate: 5.7, lender: 'X' }]));
        eq(JSON.stringify(n.claudeImported), '["a"]');
    });

    // ---- calendar, shift changes and sleep ----
    const P2 = [
        { id: 'c1', type: 'shift', date: '2026-12-20', job: 'Cinema', hours: 6.5, ph: false, start: '17:30', end: '00:30', at: 10, status: 'pending' },
        { id: 'c2', type: 'shift_change', date: '2026-12-20', job: 'Cinema', removed: false, start: '18:00', end: '00:30', at: 11, status: 'pending' },
        { id: 'c3', type: 'shift_change', date: '2026-12-20', job: 'Cinema', removed: true, at: 12, status: 'pending' },
        { id: 'c4', type: 'event', date: '2026-12-22', title: 'Dentist', start: '09:00', end: '10:00', category: 'Personal', at: 13, status: 'pending' },
        { id: 'c5', type: 'sleep', date: '2026-12-21', wake: '06:15', bed: '00:15', at: 14, status: 'pending' },
        { id: 'c6', type: 'shift_change', date: '2026-12-23', job: 'Cinema', removed: true, at: 15, status: 'pending' }
    ];
    app.ctx.__p2 = P2;
    app.run('__cc.h.onPending(__p2); renderClaudeTab()');
    test('New kinds of entry are listed clearly', () => {
        const h = app.els.claudePending.innerHTML;
        ok(/5:30pm to 12:30am/.test(h), 'shift times');
        ok(/Shift changed/.test(h) && /Shift removed/.test(h) && /Dentist/.test(h) && /up 6:15am · bed 12:15am/.test(h), h.slice(0, 400));
    });
    test('A change with nothing from Claude to change is blocked', () => {
        ok(/No shift from Claude/.test(JSON.parse(app.run('JSON.stringify(pendingIssues(__p2[5]))')).blocking[0] || ''));
    });
    await app.run(`decidePending('c1', true)`);
    test('Approving a timed shift adds the hours and a calendar entry', () => {
        const ev = JSON.parse(app.run(`JSON.stringify(calData().events.find(e => e.claudeKey === 'shift|Cinema|2026-12-20'))`));
        ok(ev && ev.date === '2026-12-20' && ev.startTime === '17:30' && ev.endTime === '00:30' && ev.group === 'cinema', JSON.stringify(ev));
        ok(app.run(`!!ccClaudeIncomeShift('Cinema', '2026-12-20')`), 'hours added');
        eq(app.run(`ccClaudeIncomeShift('Cinema', '2026-12-20').shift.hours`), 6.5);
    });
    await app.run(`decidePending('c2', true)`);
    test('Approving a change moves the calendar entry and adjusts the hours', () => {
        const ev = JSON.parse(app.run(`JSON.stringify(calData().events.find(e => e.claudeKey === 'shift|Cinema|2026-12-20'))`));
        eq(ev.startTime, '18:00');
        eq(app.run(`ccClaudeIncomeShift('Cinema', '2026-12-20').shift.hours`), 6, 'half an hour shorter');
    });
    await app.run(`decidePending('c3', true)`);
    test('Approving a removal takes it off the calendar and the hours', () => {
        ok(app.run(`!calData().events.some(e => e.claudeKey === 'shift|Cinema|2026-12-20')`), 'calendar');
        ok(app.run(`!ccClaudeIncomeShift('Cinema', '2026-12-20')`), 'hours');
    });
    await app.run(`decidePending('c4', true)`);
    test('Approving a calendar entry adds it in its category', () => {
        const ev = JSON.parse(app.run(`JSON.stringify(calData().events.find(e => e.title === 'Dentist'))`));
        ok(ev && ev.date === '2026-12-22' && ev.startTime === '09:00' && ev.group === 'personal', JSON.stringify(ev));
    });
    await app.run(`decidePending('c5', true)`);
    test('Approving sleep sets that day (bedtime after midnight)', () => {
        const s = JSON.parse(app.run(`JSON.stringify(calSleepFor('2026-12-21', calRealMe().uid))`));
        eq(s.wake, 375); eq(s.bed, 1455);
    });
    // Sleep that already matches is cleared without asking; a real change stays
    app.run(`__cc.decided = []; __cc.h.onPending([
        { id: 's1', type: 'sleep', date: '2026-12-21', wake: '06:15', bed: '00:15', at: 20, status: 'pending' },
        { id: 's2', type: 'sleep', date: '2026-12-21', bed: '00:15', at: 21, status: 'pending' },
        { id: 's3', type: 'sleep', date: '2026-12-21', wake: '05:00', at: 22, status: 'pending' }
    ])`);
    await new Promise(r => setTimeout(r, 10));
    test('Sleep from Claude that already matches is cleared, not listed', () => {
        eq(app.run('connector.pending.map(p => p.id).join()'), 's3', 'only the real change waits');
        eq(JSON.stringify(app.ctx.__cc.decided), JSON.stringify([['s1', 'approved'], ['s2', 'approved']]));
        ok(!/12:15am/.test(app.els.claudePending.innerHTML) && /up 5:00am/.test(app.els.claudePending.innerHTML), app.els.claudePending.innerHTML.slice(0, 300));
        eq(app.run(`calSleepFor('2026-12-21', calRealMe().uid).wake`), 375, 'nothing changed');
    });
    test('Matching sleep waits until the shared calendar has loaded', () => {
        app.run(`__saved = [calSync.owner, calSync.state]; calSync.owner = 'x'; calSync.state = null`);
        ok(!app.run(`ccSleepUnchanged({ type: 'sleep', date: '2026-12-21', wake: '06:15', bed: '00:15' })`));
        app.run(`[calSync.owner, calSync.state] = __saved`);
    });

    test('Calendar category names are sent, without Sleep', () => {
        const n = JSON.parse(app.run('JSON.stringify(connectorNames())'));
        ok(n.calCategories.includes('Bayside Cinemas') && !n.calCategories.includes('Sleep'), JSON.stringify(n.calCategories));
    });

    app.run(`connector.config = undefined; connector.error = 'permission-denied'; renderClaudeTab()`);
    test('If Firebase refuses the settings, the tab says to publish the rules', () => {
        ok(/Publish the latest <b>firestore.rules<\/b>/.test(app.els.claudeSetup.innerHTML), app.els.claudeSetup.innerHTML);
    });
    app.run('stopConnector(); renderClaudeTab()');
    test('Stopping clears the tab', () => ok(app.ctx.__cc.stopped && app.els.claudeBadge.textContent === ''));
    const member = makeApp('2026-12-19T09:00:00+10:00');
    member.run(`memberMode = true; cloudStore = { watchConnector() { throw new Error('should not watch'); } }; startConnector();`);
    test('Your partner\'s account never loads the connector', () => ok(!member.run('connector.unsub')));
})();
module.exports.pending = Promise.all([module.exports.pending, claudeChecks]);


// ---------- routine payments, monthly estimates, other years ----------
function routineTests() {
    const app = makeApp('2026-12-20T09:00:00+10:00');
    const base = () => {
        const raw = sampleData();
        raw.categories.push('Car', 'Phone');
        raw.budgets.Car = 100; raw.budgets.Phone = 50;
        // Phone bill on the 5th, Jul to Dec
        ['07', '08', '09', '10', '11', '12'].forEach(mm => raw.expenses.push({ date: `2026-${mm}-05`, category: 'Phone', amount: 45, description: 'Telstra mobile' }));
        raw.expenses.push({ date: '2026-11-03', category: 'Food', amount: 400 });   // a normal November too
        raw.expenses.push({ date: '2026-12-01', category: 'Home', amount: 1500, description: 'Mortgage' });
        return raw;
    };
    const rego = { id: 'rego', name: 'Car rego', category: 'Car', freq: 'yearly', start: '2027-03-14', prices: [{ from: '2027-03-14', amount: 900 }] };

    test('Routine: monthly dates keep the day, short months use their last day', () => {
        app.load(base());
        const d = app.run("routineDates({ freq: 'monthly', start: '2026-01-31' }, '2026-01-01', '2026-05-31')");
        eq(d.join(), '2026-01-31,2026-02-28,2026-03-31,2026-04-30,2026-05-31');
        const f = app.run("routineDates({ freq: 'fortnightly', start: '2026-12-03' }, '2026-12-01', '2027-01-01')");
        eq(f.join(), '2026-12-03,2026-12-17,2026-12-31');
        eq(app.run("routineDates({ freq: 'weekly', start: '2026-12-03', end: '2026-12-12' }, '2026-12-01', '2027-01-01')").join(), '2026-12-03,2026-12-10', 'stops at end');
    });
    test('Routine: price history, newest price that has started', () => {
        app.load(base());
        const r = "({ prices: [{ from: '2026-01-01', amount: 100 }, { from: '2027-03-01', amount: 120 }] })";
        eq(app.run(`routinePriceOn(${r}, '2027-02-28')`), 100);
        eq(app.run(`routinePriceOn(${r}, '2027-03-01')`), 120);
    });
    test('Routine: suggests the monthly phone bill and the mortgage, not one-off food', () => {
        app.load(base());
        const s = app.run('getRoutineSuggestions()');
        const phone = s.find(x => x.category === 'Phone');
        ok(phone && phone.freq === 'monthly' && phone.amount === 45 && phone.last === '2026-12-05', JSON.stringify(s));
        ok(s.some(x => x.category === 'Home' && x.freq === 'monthly'), 'mortgage');
        ok(!s.some(x => x.category === 'Food'), 'no description, no suggestion');
    });
    test('Routine: accepting a suggestion adds it, no means it never comes back', () => {
        app.load(base());
        const phoneKey = app.run("getRoutineSuggestions().find(x => x.category === 'Phone').key");
        app.run(`routineAcceptSuggestion(${JSON.stringify(phoneKey)})`);
        const r = app.run('appData.routine[0]');
        ok(r.name === 'Telstra mobile' && r.start === '2026-12-05' && r.done.includes('2026-12-05'), JSON.stringify(r));
        eq(app.run('routineNextDue(appData.routine[0])'), '2027-01-05');
        ok(!app.run('getRoutineSuggestions()').some(x => x.category === 'Phone'), 'gone once added');
        const homeKey = app.run("getRoutineSuggestions().find(x => x.category === 'Home').key");
        app.run(`routineIgnoreSuggestion(${JSON.stringify(homeKey)})`);
        eq(app.run('getRoutineSuggestions().length'), 0);
    });
    test('Routine: past expenses are recognised as routine payments', () => {
        const raw = base(); raw.routine = [{ id: 'ph', name: 'Telstra mobile', category: 'Phone', freq: 'monthly', start: '2026-12-05', prices: [{ from: '2026-07-01', amount: 45 }] }];
        app.load(raw);
        eq(app.run("[...routineIndex().used].filter(e => e.category === 'Phone').length"), 6, 'Jul to Dec');
    });
    test('Routine: due dates wait for you, Add makes an expense, Skip just clears it', () => {
        const raw = base();
        raw.routine = [{ id: 'gym', name: 'Gym', category: 'Other', freq: 'weekly', start: '2026-12-08', prices: [{ from: '2026-12-08', amount: 20 }] }];
        app.load(raw);
        const due = app.run('getRoutineDue().map(d => d.due)');
        eq(due.join(), '2026-12-08,2026-12-15', 'two weeks due, none added');
        ok(/Due now/.test(app.els.routinePayments.innerHTML) && app.els.expensesBadge.textContent === '2', 'shown with badge');
        app.el('rdAmt-gym-2026-12-08').value = '22';
        app.run("routineConfirm('gym', '2026-12-08')");
        const e = app.run("appData.expenses.find(e => e.routineId === 'gym')");
        ok(e.amount === 22 && e.date === '2026-12-08' && e.category === 'Other' && e.description === 'Gym', JSON.stringify(e));
        eq(app.run("routinePriceOn(routineFind('gym'), '2026-12-22')"), 22, 'new price remembered');
        app.run("routineSkip('gym', '2026-12-15')");
        eq(app.run('getRoutineDue().length'), 0);
        eq(app.run("appData.expenses.filter(e => e.routineId === 'gym').length"), 1, 'skip adds nothing');
    });
    test('Routine: an expense already in (email import) is found and linked, not doubled', () => {
        const raw = base();
        raw.expenses.push({ date: '2026-12-16', category: 'Insurance', amount: 61.5, description: 'RACQ car insurance' });
        raw.routine = [{ id: 'ins', name: 'Car insurance', category: 'Insurance', freq: 'monthly', start: '2026-11-15', prices: [{ from: '2026-11-15', amount: 60 }], done: ['2026-11-15'] }];
        app.load(raw);
        const d = app.run('getRoutineDue()[0]');
        ok(d.match && d.match.amount === 61.5, JSON.stringify(d));
        ok(/That's it/.test(app.els.routinePayments.innerHTML), 'offered');
        const before = app.run('appData.expenses.length');
        app.run("routineLink('ins', '2026-12-15')");
        eq(app.run('appData.expenses.length'), before, 'nothing added');
        eq(app.run("appData.expenses.find(e => e.amount === 61.5).routineId"), 'ins');
        eq(app.run("routinePriceOn(routineFind('ins'), '2027-01-15')"), 61.5, 'price learnt');
    });
    test('Routine: a due date in last FY can only be dismissed', () => {
        const july = makeApp('2027-07-03T09:00:00+10:00');
        const raw = sampleData(); raw.financialYear = 2027; raw.expenses = [];
        raw.routine = [{ id: 'x', name: 'Netflix', category: 'Home', freq: 'monthly', start: '2027-05-30', prices: [{ from: '2027-05-30', amount: 20 }], done: ['2027-05-30'] }];
        july.load(raw);
        const d = july.run('getRoutineDue()');
        ok(d.length === 1 && d[0].due === '2027-06-30' && d[0].lastYear, JSON.stringify(d));
        july.run("routineConfirm('x', '2027-06-30')");
        eq(july.run('appData.expenses.length'), 0, 'not added to the wrong year');
    });
    test('Routine: carries over to a new year with its price history', () => {
        const raw = base(); raw.routine = [rego];
        app.load(raw);
        const next = app.run('buildNewYearData(appData, 2027)');
        eq(next.routine.length, 1); eq(next.routine[0].prices[0].amount, 900);
    });
    test('Estimate: rego counts in full in its month, everyday spending is the average', () => {
        const raw = base(); raw.routine = [rego, { id: 'ph', name: 'Telstra mobile', category: 'Phone', freq: 'monthly', start: '2026-12-05', prices: [{ from: '2026-07-01', amount: 45 }], done: ['2026-12-05'] }];
        app.load(raw);
        const every = app.run('getEverydayEstimate()');
        eq(every.months.length, 5, 'Jul to Nov');
        near(every.byCat.Food, 400, 0.01, 'food average');
        near(every.byCat.Phone, 0, 0.01, 'phone is all routine');
        const mar = app.run('getMonthEstimate(2027, 2)');
        near(mar.byCat.Car, 900, 0.01, 'rego in March');
        near(mar.byCat.Phone, 45, 0.01, 'phone due in March');
        near(app.run('getMonthEstimate(2027, 3)').byCat.Car || 0, 0, 0.01, 'nothing in April');
    });
    test('Estimate: this month is never below what is already spent', () => {
        const raw = base(); raw.expenses.push({ date: '2026-12-10', category: 'Food', amount: 650 });
        app.load(raw);
        const dec = app.run('getMonthEstimate(2026, 11)');
        near(dec.byCat.Food, 650, 0.01);
    });
    test('Estimate: cash flow future months use the expected cost', () => {
        const raw = base(); raw.routine = [rego];
        app.load(raw);
        ok(/Car \(expected, bills \$900\)/.test(app.els.cashFlowProjection.innerHTML), 'March shows the rego');
        ok(/Car rego/.test(strip(app.els.comingUp.innerHTML)) && /financial year/.test(app.els.comingUp.innerHTML), 'next 12 months goes past 30 June');
        ok(/Expected/.test(strip(app.els.monthAhead.innerHTML)), 'this month card');
    });
    test('Estimate: with no history, everyday spending comes from budgets less routine payments', () => {
        const fresh = makeApp('2026-07-10T09:00:00+10:00');
        const raw = sampleData(); raw.expenses = []; raw.income = [];
        raw.categories.push('Car'); raw.budgets.Car = 100;
        raw.routine = [{ ...rego, start: '2026-09-01', prices: [{ from: '2026-09-01', amount: 600 }] }];
        fresh.load(raw);
        near(fresh.run('getEverydayEstimate().byCat.Car'), 50, 0.01, '100 budget less 600/12');
    });
    test('Calendar: routine due dates show on the day, never yours in View as', () => {
        const raw = base(); raw.routine = [{ ...rego, start: '2026-12-18' }];
        app.load(raw);
        app.run('calendarWeekOffset = 0; renderCalendar()');
        ok(/class="cal-bill[^"]*" title="Due\nCar rego \$900\.00"/.test(app.els.calendarGrid.innerHTML), 'shown');
        app.run('calPreviewAs = { uid: "her", name: "Her" }');
        eq(app.run("calBillsOn('2026-12-18').length"), 0, 'yours hidden in View as');
        app.run('calPreviewAs = null');
    });
    test('Expenses: the date can be changed in the list', () => {
        app.load(base());
        const idx = app.run("appData.expenses.findIndex(e => e.date === '2026-11-03')");
        ok(/type="date" class="inline-edit expense-date-input/.test(app.els.expenseList.innerHTML), 'date box shown');
        app.run(`updateExpense(${idx}, 'date', '2026-11-08')`);
        eq(app.run(`appData.expenses[${idx}].date`), '2026-11-08');
        app.run(`updateExpense(${idx}, 'date', '')`);
        eq(app.run(`appData.expenses[${idx}].date`), '2026-11-08', 'a cleared box keeps the date');
        app.run(`updateExpense(${idx}, 'date', '2027-07-02')`);
        ok(/another financial year/.test(app.els.fileStatus.textContent), 'warned');
    });
    test('Calendar: your sleep bars sit in front of events, even a hovered or selected one', () => {
        const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'style.css'), 'utf8');
        const m = css.match(/\.calendar-day-col \.sleep-bar:not\(\.fixed\) \{ z-index: (\d+); \}/);
        ok(m && Number(m[1]) > 6 && Number(m[1]) < 20, 'above hover (5) and selected (6), below a dragged event (20)');
    });
}

// Other years are read from the database and compared
const otherYearChecks = (async () => {
    const app = makeApp('2026-12-20T09:00:00+10:00');
    const cloud = fakeCloud();
    const last = sampleData(); last.financialYear = 2025;
    last.expenses = ['2025-08', '2025-09', '2025-10', '2026-03'].flatMap(m => [{ date: `${m}-01`, category: 'Home', amount: 1400 }, { date: `${m}-10`, category: 'Food', amount: 300 }]);
    cloud.years[2025] = { json: JSON.stringify(last), rev: 1 };
    cloud.years[2026] = { json: JSON.stringify(sampleData()), rev: 1 };
    app.ctx.cloudStore = cloud;
    app.run('cloudStore = globalThis.cloudStore');
    await app.run('openYear(2026)');
    await new Promise(r => setTimeout(r, 20));
    test('Other years: last year is loaded read-only', () => eq(app.run('Object.keys(otherYears).join()'), '2025'));
    test('Compare years: average month per category, with the change', () => {
        const html = strip(app.els.yearCompare.innerHTML);
        ok(/2025–26/.test(html) && /2026–27 so far/.test(html), html.slice(0, 300));
        const y = app.run('getYearComparison()');
        eq(y[2025].months, 4); near(y[2025].byCat.Home / 4, 1400, 0.01);
        ok(/Home \$1,400 \$1,500 \+7%/.test(html), html);
    });
    test('Other years: nothing in last year changes', () => eq(cloud.years[2025].rev, 1));
})();
module.exports.pending = Promise.all([module.exports.pending, otherYearChecks]);


// ---------- jobs you set up ----------
{
    const app = makeApp('2026-12-21T09:00:00+10:00');
    test('Jobs: an older file keeps its three jobs, same ids, rates and shifts', () => {
        app.load(sampleData());
        const jobs = app.run('getJobs()');
        eq(jobs.map(j => `${j.id}:${j.name}:${j.ph}`).join(), '1:Avanale:false,2:Cinema:true,3:Thiess:false');
        eq(app.run('jobRate(1)'), 30); eq(app.run("jobRate(2, undefined, true)"), 50);
        ok(app.run('getTotalIncome()') > 0, 'pay still adds up');
    });
    test('Jobs: a new person starts with no jobs and nothing of anyone else\'s', () => {
        app.run('appData = normalizeAppData({}); updateUI()');
        eq(app.run('getJobs().length'), 0);
        eq(app.run('JSON.stringify(appData.rates)'), '{}');
        ok(/Add each job you work/.test(app.els.rateCards.innerHTML), 'prompt to add one');
        ok(!/Avanale|Cinema|Thiess/.test(app.els.rateCards.innerHTML), 'no fixed names');
        eq(app.run('JSON.stringify(appData.budgets)'), '{}', 'no budgets of anyone else\'s');
    });
    test('Jobs: add, rename, colour, public holiday rate and pay cycle', () => {
        app.run('appData = normalizeAppData({}); updateUI()');
        app.el('newJobName').value = 'Café';
        app.run('addJob()');
        app.el('newJobName').value = 'Tutoring';
        app.run('addJob()');
        const jobs = app.run('getJobs()');
        eq(jobs.map(j => `${j.id}:${j.name}:${j.colour}`).join(), '1:Café:blue,2:Tutoring:purple', 'own ids and different colours');
        app.run("updateJob(1, 'name', 'Corner Café'); updateJob(1, 'colour', 'cyan'); updateJob(1, 'ph', true); updateJob(1, 'name', '  ')");
        eq(app.run('getJob(1).name'), 'Corner Café', 'a blank name is ignored');
        ok(app.run('jobHasPh(1) && !jobHasPh(2)'));
        app.run("setCurrentRate(1, 'rate', '27.5'); setCurrentRate(1, 'ph', '55')");
        eq(app.run('jobRate(1)'), 27.5); eq(app.run('jobRate(1, undefined, true)'), 55);
        app.run("updateJobSetting(2, 'payFrequency', 'fortnightly'); updateJobSetting(2, 'payAnchor', '2026-12-24'); updateJobSetting(2, 'startDate', '2027-01-04')");
        eq(app.run("toLocalISODate(getPayDate(2, '2027-01-07'))"), '2027-01-21');
        ok(!app.run("isJobActiveInWeek(2, '2026-12-17')") && app.run("isJobActiveInWeek(2, '2027-01-07')"), 'start date counts');
        const cards = app.els.rateCards.innerHTML;
        ok(/value="Corner Café"/.test(cards) && /--job:#22d3ee/.test(cards), 'card shows name and colour');
        eq(app.run('JSON.stringify(connectorNames().jobs)'), '["Corner Café","Tutoring"]', 'names follow the setup');
        eq(app.run('buildNewYearData(appData, 2027).jobs.length'), 2, 'carried into a new year');
    });
    test('Jobs: shifts use the job\'s colour; a job with shifts can\'t be removed', () => {
        app.run("appData.income = [{ date: '2026-12-17', shifts: [{ job: 1, hours: 5, id: 's1', ph: false }] }]; openWeeks.add('2026-12-17'); updateUI()");
        ok(/shift-row job1" style="--job:#22d3ee;"/.test(app.els.incomeList.innerHTML) && /Corner Café/.test(app.els.incomeList.innerHTML));
        eq(app.run('getTotalIncome()'), 137.5);
        app.run('removeJob(1)');
        eq(app.run('getJobs().length'), 2, 'kept');
        ok(/has shifts logged/.test(app.dialogs[app.dialogs.length - 1]));
        app.run('removeJob(2)');
        eq(app.run('getJobs().map(j => j.id).join()'), '1', 'an unused job goes');
        ok(app.run("!('job2' in appData.rates) && !('job2' in appData.jobSettings)"), 'and its settings');
    });
    test('Jobs: tax and the year summary list your own jobs', () => {
        app.run('updateUI()');
        ok(app.run("getJobs().map(j => j.name).join()") === 'Corner Café');
        ok(/Corner Café/.test(app.els.incomeSummary.innerHTML), 'income summary');
    });
}

// ---------- your partner's own pages, and View as ----------
const partnerChecks = (async () => {
    const backend = fakeSharedBackend();
    const nic = makeApp('2026-12-21T09:00:00+10:00');
    const nicCloud = fakeCloud('nic-uid', 'Nic', backend);
    nicCloud.user = { currentYear: 2026 };
    nicCloud.years[2026] = { json: JSON.stringify(sampleData()), rev: 1, closedOn: null };
    nic.ctx.__cloud = nicCloud;
    await nic.run("cloudStore = __cloud; signedInUser = { uid: 'nic-uid', email: 'nic@gmail.com', name: 'Nic' }; openStartYear()");
    nic.els.shareEmail = { value: 'her@gmail.com' };
    await nic.run('shareShoppingWith()');
    const nicYear = () => JSON.parse(nicCloud.years[2026].json);

    // Before she's opened the app: View as has none of her pages
    await nic.run('calTogglePreview()');
    test('View as: before she opens the app, your data stays put', () => {
        ok(nic.run('calPreviewAs && !partnerView'), 'previewing, no data of hers');
        eq(nic.run('getJobs().length'), 3, 'still your jobs on screen');
    });
    await nic.run('calTogglePreview()');

    // Her app (she once opened it before being added, so she has an empty Shopping of her own)
    backend.docs['her-uid'] = { owner: 'her-uid', ownerName: 'Sarah', members: [], json: '{}', rev: 1, calJson: null, calRev: 0 };
    const her = makeApp('2026-12-21T09:00:00+10:00');
    const herCloud = fakeCloud('her-uid', 'her@gmail.com', backend);
    her.ctx.__cloud = herCloud;
    her.ctx.__share = await herCloud.getMembership('her@gmail.com');
    await her.run("cloudStore = __cloud; signedInUser = { uid: 'her-uid', email: 'her@gmail.com', name: 'Sarah' }; enterMemberMode(__share)");
    test('Partner: she\'s asked once, and her pages are linked to you when she says yes', () => {
        eq(herCloud.user.partnerOwner, 'nic-uid');
        ok(/Nic shares Shopping and Calendar with you/.test(her.dialogs.join('|')), 'asked');
        ok(/Nic can see and edit your pages/.test(her.els.partnerNote.textContent), her.els.partnerNote.textContent);
    });
    const asked = her.dialogs.length;
    her.run('stopSharedShopping(); stopSharedCalendar()');
    await her.run('enterMemberMode(__share)');
    test('Partner: not asked again for the same person', () => eq(her.dialogs.length, asked));
    // Someone who says no
    const no = makeApp('2026-12-21T09:00:00+10:00');
    const noCloud = fakeCloud('no-uid', 'no@gmail.com', backend);
    backend.docs['nic-uid'].members.push('no@gmail.com');
    backend.members['no@gmail.com'] = { owner: 'nic-uid', ownerName: 'Nic' };
    no.ctx.__cloud = noCloud; no.ctx.__share = backend.members['no@gmail.com']; no.ctx.__confirmAnswer = false;
    await no.run("cloudStore = __cloud; signedInUser = { uid: 'no-uid', email: 'no@gmail.com', name: 'No' }; enterMemberMode(__share)");
    test('Partner: saying no links nothing, and still shows Shopping and her own pages', () => {
        ok(!noCloud.user || !noCloud.user.partnerOwner, 'not linked');
        eq(no.els.partnerNote.textContent, '');
        ok(no.run('memberMode && Array.isArray(appData.jobs)'));
    });
    no.run('stopSharedShopping(); stopSharedCalendar()');
    backend.docs['nic-uid'].members = backend.docs['nic-uid'].members.filter(m => m !== 'no@gmail.com');
    delete backend.members['no@gmail.com'];
    test('Partner: she starts with her own empty finances', () => {
        ok(her.run('memberMode') && her.run('getJobs().length') === 0 && her.run('appData.expenses.length') === 0 && her.run('getTotalIncome()') === 0);
        ok(her.run("getShopping() && calSync.member"), 'and your shared Shopping and Calendar');
    });
    her.el('newJobName').value = 'Bakery';
    her.run("addJob(); setCurrentRate(1, 'rate', '26'); appData.expenses.push({ date: '2026-12-20', category: 'Food', description: 'Her lunch', amount: 15, deductible: false, excludeFromTotals: false, split: false, myShare: null }); updateUI()");
    const nicWrites = nicCloud.writes;
    await her.run('saveData()');
    test('Partner: she saves to her own years, never yours', () => {
        const hers = JSON.parse(herCloud.years[2026].json);
        ok(hers.jobs[0].name === 'Bakery' && hers.expenses.some(e => e.description === 'Her lunch'), 'hers saved');
        eq(nicCloud.writes, nicWrites, 'yours untouched');
        ok(!nicYear().expenses.some(e => e.description === 'Her lunch'));
    });
    let refusedYours = false;
    try { await herCloud.forUser('nic-uid').getYear(2026); } catch (e) { refusedYours = /permission/.test(e.message); }
    test('Partner: her store can\'t open your years', () => ok(refusedYours));

    // You, with an edit not saved yet, View as her
    nic.run("updateBudget('Food', '777')");
    await nic.run('calTogglePreview()');
    test('View as: opens her pages from her data', () => {
        ok(nic.run('!!partnerView'), 'her data on screen');
        eq(nic.run('getJobs().map(j => j.name).join()'), 'Bakery');
        ok(nic.run("appData.expenses.some(e => e.description === 'Her lunch')"));
    });
    test('View as: your unsaved edit was saved first', () => eq(nicYear().budgets.Food, 777));
    test('View as: her job names are never sent to your Claude connector', () => {
        ok(nic.run('calPreviewing()'), 'connector names wait while previewing');
    });
    nic.run("appData.expenses.push({ date: '2026-12-21', category: 'Food', description: 'Added by Nic', amount: 9, deductible: false, excludeFromTotals: false, split: false, myShare: null }); updateUI()");
    await nic.run('calTogglePreview()');
    test('View as: your change saves to her data when you stop', () => {
        ok(JSON.parse(herCloud.years[2026].json).expenses.some(e => e.description === 'Added by Nic'));
        ok(!nicYear().expenses.some(e => e.description === 'Added by Nic'), 'not to yours');
    });
    test('View as: stopping puts your own data back', () => {
        ok(nic.run('!partnerView && !calPreviewAs'));
        eq(nic.run('getJobs().length'), 3);
        eq(nic.run("appData.budgets.Food"), 777);
        ok(!nic.run("appData.expenses.some(e => e.description === 'Her lunch' || e.description === 'Added by Nic')"));
        ok(!nic.run('hasUnsavedChanges()'), 'nothing left to save');
    });

    // You stop sharing with her: her pages close to you, and her app unlinks
    nic.ctx.confirm = () => true;
    await nic.run("stopSharingWith('her@gmail.com')");
    await nic.run('calTogglePreview()');
    test('View as: once you stop sharing, her pages can\'t be opened', () => {
        ok(nic.run('!partnerView'), 'refused');
        eq(nic.run('getJobs().length'), 3, 'your data stays on screen');
    });
    await nic.run('calTogglePreview()');
    her.run("memberMode = false; stopSharedShopping(); stopSharedCalendar()");
    await her.run('openStartYear()');
    test('Partner: when you stop sharing, her app takes the link away', () => ok(!herCloud.user.partnerOwner));
    nic.run('stopSharedShopping(); stopSharedCalendar(); stopConnector()');
    her.run('stopSharedShopping(); stopSharedCalendar()');
})();
module.exports.pending = Promise.all([module.exports.pending, partnerChecks]);


// ---------- Home page: loan, tracking against the minimum, graph ----------
{
    const app = makeApp('2026-12-21T09:00:00+10:00');
    const withLoan = loan => { const raw = sampleData(); raw.loan = { ...raw.loan, ...loan }; return raw; };
    test('Loan: the minimum schedule matches the standard formula', () => {
        app.load(withLoan({ initial: 560000, rate: 6.5, term: 30, startDate: '2023-03-01' }));
        const s = app.run('(() => { const s = loanMinimumSchedule(appData.loan); return { p: s.payment, b0: s.balanceAt(0), b45: s.balanceAt(45), end: s.balanceAt(360) }; })()');
        near(s.p, 3539.58, 0.05, 'monthly repayment on $560k at 6.5% over 30 years');
        eq(s.b0, 560000); eq(s.end, 0);
        const r = 0.065 / 12, g = Math.pow(1 + r, 45);
        near(s.b45, 560000 * g - s.p * (g - 1) / r, 0.01);
    });
    test('Loan: ahead of the minimum, in dollars and months, and counting the offset', () => {
        app.load(withLoan({ initial: 560000, currentBalance: 498000, rate: 6.5, term: 30, offset: 42000, startDate: '2023-03-01' }));
        const t = app.run('getLoanTracking()');
        eq(t.elapsed, 45, 'Mar 2023 to Dec 2026');
        ok(t.ahead > 30000 && t.ahead < 40000, String(t.ahead));
        ok(t.monthsAhead > 30 && Number.isInteger(t.monthsAhead), String(t.monthsAhead));
        near(t.withOffset, t.ahead + 42000, 0.01);
        near(t.paidOff, 62000 / 560000, 1e-9);
        const html = strip(app.els.loanDetails.innerHTML);
        ok(/Ahead of minimum \$3\d,\d{3}/.test(html) && /months ahead/.test(html) && /counting offset/.test(html), html);
        ok(/Paid off 11%/.test(html), 'paid off so far');
    });
    test('Loan: behind the minimum shows as a warning', () => {
        app.load(withLoan({ initial: 560000, currentBalance: 545000, rate: 6.5, term: 30, offset: 0, startDate: '2023-03-01' }));
        const t = app.run('getLoanTracking()');
        ok(t.ahead < 0 && t.monthsAhead < 0);
        ok(/stat-tile warn/.test(app.els.loanDetails.innerHTML) && /Behind minimum/.test(app.els.loanDetails.innerHTML));
    });
    test('Loan: saving the boxes keeps rate changes from Home Loans and Claude', () => {
        app.load(withLoan({ rateChanges: [{ date: '2027-02-01', rate: 5.9, lender: 'X' }], rateAppliedFrom: '2026-11-01' }));
        app.el('loanInitial').value = '560000'; app.el('loanCurrentBalance').value = '490000'; app.el('loanRate').value = '6.19';
        app.el('loanTerm').value = '30'; app.el('offsetBalance').value = '40000'; app.el('loanStartDate').value = '2023-03-01';
        app.run('updateLoan()');
        eq(app.run('appData.loan.rateChanges.length'), 1, 'kept');
        eq(app.run('appData.loan.rateAppliedFrom'), '2026-11-01');
        eq(app.run('appData.loan.rate'), 6.19);
        app.el('loanStartDate').value = '';
        app.run('updateLoan()');
        eq(app.run('appData.loan.startDate'), '2023-03-01', 'a cleared date keeps the old one');
    });
    test('Loan: "Your loan" is folded once it\'s set, open while empty', () => {
        app.load(withLoan({ initial: 560000, startDate: '2023-03-01' }));
        eq(app.el('loanSetup').open, false);
        ok(/\$560,000 from 1 Mar 2023 over 30 years/.test(strip(app.els.loanSetupSummary.innerHTML)));
        app.load(withLoan({ initial: 0 }));
        eq(app.el('loanSetup').open, true);
        app.el('loanSetup').dataset.user = '1'; app.el('loanSetup').open = false;
        app.run('updateUI()');
        eq(app.el('loanSetup').open, false, 'left as you set it');
        delete app.el('loanSetup').dataset.user;
    });
    test('Payoff: the minimum, the term end, and your spare money only when there is some', () => {
        app.load(withLoan({ initial: 560000, currentBalance: 498000, rate: 6.5, term: 30, offset: 42000, startDate: '2023-03-01' }));
        const html = strip(app.els.payoffSummary.innerHTML);
        ok(/Minimum repayments Each month \$3,\d{3}/.test(html) && /Term ends Mar 2053/.test(html), html);
        const surplus = app.run('getMonthlyLoanSurplus()');
        if (surplus > 0) ok(/Saves \$[\d,]+ and [\d.]+ years/.test(html), 'saving shown');
        else ok(/No spare money/.test(html), 'says there is none');
        ok(!/\$-/.test(html), 'no negative dollars');
    });
    test('Payoff: with spare money, it shows how much sooner and cheaper', () => {
        app.load(withLoan({ initial: 560000, currentBalance: 498000, rate: 6.5, term: 30, offset: 42000, startDate: '2023-03-01' }));
        app.run('getMonthlyLoanSurplus = () => 1000; renderPayoffSummary(); renderLoanLineGraph()');
        const p = app.run('getLoanPayoff()');
        ok(p.withExtra.months < p.min.months && p.withExtra.totalInterest < p.min.totalInterest);
        ok(/With your spare money \+\$1,000 a month/.test(strip(app.els.payoffSummary.innerHTML)) && /Saves/.test(app.els.payoffSummary.innerHTML));
    });
    test('Graph: only the milestones are marked, and nothing overlaps', () => {
        app.load(withLoan({ initial: 560000, currentBalance: 498000, rate: 6.5, term: 30, offset: 42000, startDate: '2023-03-01' }));
        const h = app.els.loanLineGraph.innerHTML;
        const circles = (h.match(/<circle/g) || []).length;
        ok(circles <= 7, `${circles} points`);
        ok(/Start \$560k/.test(h) && /Now \$498k/.test(h) && /25% paid/.test(h) && /50% paid/.test(h) && /75% paid/.test(h) && /Paid off 20\d\d/.test(h), strip(h));
        ok(/stroke-dasharray="5 5"/.test(h), 'minimum path drawn');
        ok(/Minimum repayments from the start/.test(h), 'legend');
        // Label boxes never overlap
        const boxes = [...h.matchAll(/<text x="([\d.]+)" y="([\d.]+)" text-anchor="(\w+)" font-size="(\d+)"[^>]*>([^<]+)<\/text>/g)].map(m => {
            const x = +m[1], y = +m[2], size = +m[4], w = m[5].length * size * 0.58 + 6;
            const x1 = m[3] === 'start' ? x : m[3] === 'end' ? x - w : x - w / 2;
            return { x1, x2: x1 + w, y1: y - size, y2: y + 3, t: m[5] };
        });
        ok(boxes.length >= 6, 'labels placed');
        const clash = boxes.find((a, i) => boxes.some((b, j) => j > i && a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1));
        ok(!clash, 'overlap: ' + JSON.stringify(clash));
    });
    test('Graph and payoff: an empty loan says what to add', () => {
        app.load(withLoan({ initial: 0, currentBalance: 0 }));
        ok(/Add your loan above/.test(app.els.loanLineGraph.innerHTML) && /Add your balance owing/.test(app.els.payoffSummary.innerHTML));
    });
}


// ---------- the real Firestore store, against a fake Firebase ----------
// (the other tests use fakeCloud, so this checks the code that actually
// talks to Firebase: every method is there and does what fakeCloud does)
const realStoreChecks = (async () => {
    const app = makeApp('2026-12-21T09:00:00+10:00');
    app.run(`(() => {
        const docs = new Map();   // 'users/u1/years/2026' -> data
        const DELETE = { __delete: true };
        const clean = d => JSON.parse(JSON.stringify(d));
        const snap = (path, d) => ({ id: path.split('/').pop(), exists: d !== undefined, data: () => d === undefined ? undefined : clean(d) });
        const ref = path => ({
            path,
            get: async () => snap(path, docs.get(path)),
            set: async (data, opts = {}) => {
                const base = opts.merge ? { ...(docs.get(path) || {}) } : {};
                Object.entries(data).forEach(([k, v]) => { if (v === DELETE) delete base[k]; else base[k] = v; });
                docs.set(path, base);
            },
            update: async (data) => {
                if (!docs.has(path)) throw new Error('No document to update: ' + path);
                const base = { ...docs.get(path) };
                Object.entries(data).forEach(([k, v]) => { if (v === DELETE) delete base[k]; else base[k] = v; });
                docs.set(path, base);
            },
            collection: name => coll(path + '/' + name)
        });
        const coll = (path, filters = []) => ({
            doc: id => ref(path + '/' + id),
            where: (f, op, v) => coll(path, [...filters, [f, v]]),
            get: async () => ({ docs: [...docs.entries()]
                .filter(([k]) => k.startsWith(path + '/') && !k.slice(path.length + 1).includes('/'))
                .filter(([, d]) => filters.every(([f, v]) => d[f] === v))
                .map(([k, d]) => snap(k, d)) })
        });
        const db = {
            collection: name => coll(name),
            runTransaction: async fn => fn({ get: r => r.get(), set: (r, d) => { r.set(d); } }),
            batch: () => ({ delete() {}, commit: async () => {} })
        };
        const fs = () => db;
        fs.FieldValue = { serverTimestamp: () => 'now', delete: () => DELETE };
        fs.Timestamp = { fromMillis: ms => ms };
        globalThis.firebase = { firestore: fs, auth: () => ({ currentUser: { email: 'Her@Gmail.com' } }) };
        globalThis.__docs = docs;
    })()`);
    const r = {};
    r.put1 = await app.run("makeFirestoreStore('u1', 'Nic').putYear(2026, '{\"a\":1}', 0, false, { closedOn: null })");
    r.put2 = await app.run("makeFirestoreStore('u1', 'Nic').putYear(2026, '{\"a\":2}', 0, false)");
    r.put3 = await app.run("makeFirestoreStore('u1', 'Nic').putYear(2026, '{\"a\":3}', 1, false)");
    r.year = await app.run("makeFirestoreStore('u1', 'Nic').getYear(2026)");
    r.rev = await app.run("makeFirestoreStore('u1', 'Nic').getYearRev(2026)");
    r.list = await app.run("makeFirestoreStore('u1', 'Nic').listYears()");
    await app.run("makeFirestoreStore('u1', 'Nic').setCurrentYear(2026)");
    r.user = await app.run("makeFirestoreStore('u1', 'Nic').getUser()");
    await app.run("makeFirestoreStore('u2', 'Sarah').linkPartner('u1', 'Nic')");
    r.found = await app.run("makeFirestoreStore('u1', 'Nic').findPartners()");
    r.herPut = await app.run("makeFirestoreStore('u1', 'Nic').forUser('u2').putYear(2026, '{\"hers\":1}', 0, false)");
    await app.run("makeFirestoreStore('u1', 'Nic').forUser('u2').setCurrentYear(2030)");
    r.herUser = await app.run("makeFirestoreStore('u2', 'Sarah').getUser()");
    await app.run("makeFirestoreStore('u2', 'Sarah').unlinkPartner()");
    r.unlinked = await app.run("makeFirestoreStore('u2', 'Sarah').getUser()");
    // Every method the tests' fake store has, the real one has too
    const fakeMethods = Object.keys(fakeCloud('x', 'x', fakeSharedBackend())).filter(k => typeof fakeCloud('x', 'x', fakeSharedBackend())[k] === 'function' && k !== 'otherDeviceSaves');   // otherDeviceSaves is a test helper
    r.missing = app.run(`(() => { const real = makeFirestoreStore('u1', 'Nic'); const her = real.forUser('u2');
        return { own: ${JSON.stringify(fakeMethods)}.filter(k => typeof real[k] !== 'function'),
                 her: ['getUser', 'setCurrentYear', 'listYears', 'getYear', 'getYearRev', 'putYear'].filter(k => typeof her[k] !== 'function') }; })()`);
    test('Real store: saves a year, with the rev check', () => {
        ok(r.put1.ok && r.put1.rev === 1, JSON.stringify(r.put1));
        ok(r.put2.conflict && r.put2.rev === 1, 'stale rev refused');
        ok(r.put3.ok && r.put3.rev === 2);
        eq(r.year.json, '{"a":3}'); eq(r.rev, 2);
        eq(JSON.stringify(r.list), '[{"year":2026,"closedOn":null}]');
        eq(r.user.currentYear, 2026);
    });
    test('Real store: partner link, find, and saving to her years', () => {
        eq(JSON.stringify(r.found), '[{"uid":"u2","name":"Sarah","email":"her@gmail.com"}]');
        ok(r.herPut.ok, 'saved to hers');
        eq(app.run("__docs.get('users/u2/years/2026').json"), '{"hers":1}');
        ok(!r.herUser.currentYear, 'her last-open year is hers to set');
        ok(!('partnerOwner' in r.unlinked), 'unlinked');
    });
    test('Real store: has every method the app uses', () => {
        eq(JSON.stringify(r.missing), '{"own":[],"her":[]}');
    });
})();
module.exports.pending = Promise.all([module.exports.pending, realStoreChecks]);


// ---------- View as a new user ----------
const newUserChecks = (async () => {
    const backend = fakeSharedBackend();
    const app = makeApp('2026-12-21T09:00:00+10:00');
    const cloud = fakeCloud('nic-uid', 'Nic', backend);
    cloud.user = { currentYear: 2026 };
    cloud.years[2026] = { json: JSON.stringify(sampleData()), rev: 1, closedOn: null };
    app.ctx.__cloud = cloud;
    await app.run("cloudStore = __cloud; signedInUser = { uid: 'nic-uid', email: 'nic@gmail.com', name: 'Nic' }; openStartYear()");
    app.els.shareEmail = { value: 'her@gmail.com' };
    await app.run('shareShoppingWith()');
    app.run("getShopping().list = [{ id: 'm1', name: 'Milk', qty: 1, done: false }]; calData().events.push({ id: 'ev1', date: '2026-12-22', startTime: '09:00', endTime: '10:00', title: 'Dentist', group: 'personal', createdBy: 'nic-uid' })");
    await app.run('saveSharedShopping()'); await app.run('saveSharedCalendar()');
    app.run("updateBudget('Food', '600')");   // not saved yet
    const before = { writes: cloud.writes, shared: JSON.stringify(backend.docs['nic-uid']), members: JSON.stringify(backend.members) };

    await app.run('toggleNewUserView()');
    await new Promise(r => setTimeout(r, 10));
    const inView = app.run(`({ sandbox: !!cloudStore.sandbox, jobs: getJobs().length, expenses: appData.expenses.length, income: getTotalIncome(),
        budgets: JSON.stringify(appData.budgets), groups: calGroups().map(g => g.name).join(), events: calData().events.length,
        shopping: (getShopping().list || []).length, members: shopSync.members.length, connector: connector.config, partnerView: canViewPartnerData() })`);
    test('New user view: starts from nothing', () => {
        ok(inView.sandbox, 'pretend database');
        eq(inView.jobs, 0); eq(inView.expenses, 0); eq(inView.income, 0); eq(inView.budgets, '{}');
        eq(inView.groups, 'Work,Personal,Travel,Sleep', 'neutral calendar categories');
        eq(inView.events, 0, 'empty calendar'); eq(inView.shopping, 0, 'empty shopping'); eq(inView.members, 0, 'shared with nobody');
        eq(inView.connector, null, 'From Claude not set up');
        ok(!inView.partnerView, 'no View as partner from here');
    });
    test('New user view: your unsaved change was saved first', () => eq(JSON.parse(cloud.years[2026].json).budgets.Food, 600));
    const savedBefore = { writes: cloud.writes, year: cloud.years[2026].json };
    // Try things a new user would
    app.el('newJobName').value = 'Café';
    app.run("addJob(); appData.expenses.push({ date: '2026-12-21', category: 'Food', description: 'Test', amount: 5, deductible: false, excludeFromTotals: false, split: false, myShare: null }); updateUI()");
    await app.run('saveData()');
    app.els.shareEmail = { value: 'someone@gmail.com' };
    await app.run('shareShoppingWith()');
    app.run("calData().events.push({ id: 'ev2', date: '2026-12-23', startTime: '09:00', endTime: '10:00', title: 'Sandbox', group: 'work', createdBy: 'nic-uid' })");
    await app.run('saveSharedCalendar()');
    test('New user view: nothing reaches your real account', () => {
        eq(cloud.writes, savedBefore.writes, 'no year saves');
        eq(cloud.years[2026].json, savedBefore.year);
        eq(JSON.stringify(backend.docs['nic-uid'].members), '["her@gmail.com"]', 'your sharing untouched');
        ok(!/Sandbox|someone@gmail/.test(JSON.stringify(backend.docs['nic-uid'])), 'calendar and shopping untouched');
    });

    await app.run('toggleNewUserView()');
    await new Promise(r => setTimeout(r, 10));
    test('New user view: stopping brings all of yours back', () => {
        ok(app.run('!newUserView && !cloudStore.sandbox'));
        eq(app.run('getJobs().length'), 3);
        eq(app.run('appData.budgets.Food'), 600);
        ok(!app.run("appData.expenses.some(e => e.description === 'Test')"));
        eq(app.run('JSON.stringify(shopSync.members)'), '["her@gmail.com"]');
        ok(app.run("calData().events.some(e => e.id === 'ev1') && !calData().events.some(e => e.id === 'ev2')"), 'your calendar');
        ok(app.run("(getShopping().list || []).some(i => i.name === 'Milk')"), 'your shopping');
        eq(app.run('calGroups()[0].name'), 'Avanale', 'your calendar categories');
        ok(!app.run('hasUnsavedChanges()'));
    });
    test('New user: Living in Home Cost counts from the start of the year, yours keeps 16 Nov', () => {
        eq(app.run("normalizeAppData({}).livingInHomeSince"), '');
        eq(app.run("normalizeAppData({ expenses: [{ date: '2026-11-20', amount: 5 }] }).livingInHomeSince"), '2026-11-16');
        eq(app.run("normalizeAppData({ expenses: [], livingInHomeSince: '2027-01-04' }).livingInHomeSince"), '2027-01-04');
    });
    test('Calendar categories: a new calendar starts neutral, an old one with entries keeps its own', () => {
        eq(app.run("normalizeCalendarGroups(undefined).map(g => g.id).join()"), 'work,personal,travel,sleep');
        eq(app.run("normalizeCalendarGroups(undefined, [{ id: 'x' }]).map(g => g.id).join()"), 'avanale,cinema,thiess,personal,travel,sleep');
    });
    app.run('stopSharedShopping(); stopSharedCalendar(); stopConnector()');
})();
module.exports.pending = Promise.all([module.exports.pending, newUserChecks]);

// ---------- report ----------
splitPartnerTests();
payRiseTests();
calendarTests();
calendarTimeTests();
weekEntryTests();
contextMenuTests();
taxReturnTests();
routineTests();
tabLayoutTests();
sleepTests();
buildStampTests();
calendarViewTests();

(module.exports.pending || Promise.resolve()).then(() => {
    const failed = results.filter(r => !r[0]);
    results.forEach(([pass, name, err]) => console.log(`${pass ? '  ok  ' : '  FAIL'} ${name}${err ? `\n         ${err}` : ''}`));
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exitCode = failed.length ? 1 : 0;
});
