// ================================================================
// INCOME - Hours, rates, shifts, public holiday support
// ================================================================

// ================================================================
// HELPERS - Thursday week start
// ================================================================

function getWeekNumber(date) {
    const d = typeof date === 'string' ? parseLocalDate(date) : new Date(date);
    d.setHours(0, 0, 0, 0);
    const fyStart = new Date(FY_START.getFullYear(), 6, 1);
    const diffDays = Math.round((d - fyStart) / (1000 * 60 * 60 * 24));
    const weekNum = Math.floor(diffDays / 7) + 1;
    return weekNum > 0 ? weekNum : 1;
}

// Weeks run Thursday - Wednesday: step back to the most recent Thursday
// (or stay put if the date already is one).
function getWeekStartDate(date) {
    const d = typeof date === 'string' ? parseLocalDate(date) : new Date(date);
    d.setHours(0, 0, 0, 0);
    const daysSinceThursday = (d.getDay() - 4 + 7) % 7;
    d.setDate(d.getDate() - daysSinceThursday);
    return d;
}

function getThursdayThisWeek() {
    const today = new Date();
    return getWeekStartDate(today);
}

// ================================================================
// JOBS
// Names and colours live here; rates and projection settings travel
// with the data file (appData.rates / phRates / jobSettings).
// ================================================================

// fixedPay: a job's pay day is a fixed rule rather than a setting.
// Avanale and Cinema both pay weekly on the Wednesday that ends each
// Thursday-Wednesday week.
const WEDNESDAY_WEEKLY = { payFrequency: 'weekly', payLagDays: 0 };
const JOBS = [
    { id: 1, name: 'Avanale', btnClass: 'avanale', chipClass: 'chip-job1', fixedPay: WEDNESDAY_WEEKLY },
    { id: 2, name: 'Cinema', btnClass: 'cinema', chipClass: 'chip-job2', fixedPay: WEDNESDAY_WEEKLY, ph: true },
    { id: 3, name: 'Thiess', btnClass: 'theiss', chipClass: 'chip-job3', fixedPay: WEDNESDAY_WEEKLY }
];

function getJobSettings(jobId) {
    return appData.jobSettings?.['job' + jobId] || { startDate: '', endDate: '' };
}

// Only the cinema pays public holiday rates
function jobHasPh(jobId) {
    return !!JOBS.find(j => j.id === Number(jobId))?.ph;
}

// A week runs Thursday - Wednesday; the job counts for that week if any
// day of it falls between the job's start and end dates.
function isJobActiveInWeek(jobId, weekStart) {
    const { startDate, endDate } = getJobSettings(jobId);
    const thursday = typeof weekStart === 'string' ? parseLocalDate(weekStart) : weekStart;
    const wednesday = new Date(thursday.getFullYear(), thursday.getMonth(), thursday.getDate() + 6);
    if (startDate && wednesday < parseLocalDate(startDate)) return false;
    if (endDate && thursday > parseLocalDate(endDate)) return false;
    return true;
}

// ================================================================
// RATES (including public holiday rates)
// ================================================================

// The rate for a job in a given week (Thursday start). A pay rise counts
// from the week its start date falls in. No week given = this week.
function jobRate(jobId, weekStart, ph, data = appData) {
    const key = 'job' + jobId;
    let rate = (ph ? data.phRates?.[key] : data.rates?.[key]) || 0;
    const thursday = weekStart === undefined ? getThursdayThisWeek()
        : typeof weekStart === 'string' ? parseLocalDate(weekStart) : weekStart;
    const weekEnd = toLocalISODate(new Date(thursday.getFullYear(), thursday.getMonth(), thursday.getDate() + 6));
    let latest = '';
    (data.payRises || []).forEach(r => {
        if (Number(r.job) === Number(jobId) && r.from <= weekEnd && r.from >= latest) {
            latest = r.from;
            rate = (ph ? r.phRate : r.rate) || 0;
        }
    });
    return rate;
}

// Pay for a single shift in the week it was worked, using the PH rate
// when the shift is flagged. Shared by income.js, stats.js and budgets.js.
function shiftPay(s, weekStart, data = appData) {
    return jobRate(s.job, weekStart, s.ph, data) * (s.hours || 0);
}

// Logged hours and pay for one job, averaged over the finished logged
// weeks in which that job was active. This week and later are left out,
// so a partly logged week doesn't drag down every future week's estimate.
function getJobAverages(jobId) {
    const thisWeek = toLocalISODate(getThursdayThisWeek());
    const weeks = (appData.income || []).filter(w => w.date < thisWeek && isJobActiveInWeek(jobId, w.date));
    let hours = 0, phHours = 0, pay = 0;
    weeks.forEach(w => (w.shifts || []).forEach(sh => {
        if (sh.job !== jobId) return;
        hours += sh.hours;
        if (sh.ph) phHours += sh.hours;
        pay += shiftPay(sh, w.date);
    }));
    const n = Math.max(1, weeks.length);
    return { weeklyHours: hours / n, weeklyPhHours: phHours / n, weeklyPay: pay / n, weeksLogged: weeks.length };
}

// Expected pay for one job in a future week: the job's logged average
// hours at the rates for that week (so a pay rise lifts the weeks after it).
function expectedWeeklyPay(jobId, weekStart, avg = getJobAverages(jobId)) {
    return (avg.weeklyHours - avg.weeklyPhHours) * jobRate(jobId, weekStart, false)
        + avg.weeklyPhHours * jobRate(jobId, weekStart, true);
}

// Share of a week's working days (Mon-Fri) that fall inside the job's
// dates, so a job starting or ending mid-week only counts part of it.
function jobWeekFraction(jobId, weekStart) {
    const { startDate, endDate } = getJobSettings(jobId);
    if (!startDate && !endDate) return 1;
    const thursday = typeof weekStart === 'string' ? parseLocalDate(weekStart) : weekStart;
    const start = startDate ? parseLocalDate(startDate) : null;
    const end = endDate ? parseLocalDate(endDate) : null;
    let workdays = 0;
    for (let i = 0; i < 7; i++) {
        const d = new Date(thursday.getFullYear(), thursday.getMonth(), thursday.getDate() + i);
        if (d.getDay() === 0 || d.getDay() === 6) continue;
        if ((!start || d >= start) && (!end || d <= end)) workdays++;
    }
    return workdays / 5;
}

// Every week-start Thursday in the current financial year.
function getFYThursdays() {
    const thursdays = [];
    const d = new Date(FY_START);
    d.setDate(d.getDate() + (4 - d.getDay() + 7) % 7);
    for (; d <= FY_END; d.setDate(d.getDate() + 7)) thursdays.push(new Date(d));
    return thursdays;
}

// ================================================================
// PAYDAYS
// Income counts on the day it lands in your account, not the week it
// was worked. Each job has a pay cycle: weekly or fortnightly, paid a
// set number of days after the pay period ends (the Wednesday).
// ================================================================

const DAY_MS = 24 * 60 * 60 * 1000;

function getPayDate(jobId, weekStart) {
    const job = JOBS.find(j => j.id === Number(jobId));
    const s = job && job.fixedPay ? job.fixedPay : getJobSettings(jobId);
    const thursday = typeof weekStart === 'string' ? parseLocalDate(weekStart) : weekStart;
    const lag = s.payLagDays === undefined || s.payLagDays === null ? 0 : s.payLagDays;
    const earliest = new Date(thursday.getFullYear(), thursday.getMonth(), thursday.getDate() + 6 + lag);
    // Fortnightly: the first payday in the cycle on or after `earliest`.
    // Without a known payday to anchor the cycle, fall back to weekly.
    if (s.payFrequency === 'fortnightly' && s.payAnchor) {
        const anchor = parseLocalDate(s.payAnchor);
        const fortnights = Math.ceil(Math.round((earliest - anchor) / DAY_MS) / 14);
        return new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + fortnights * 14);
    }
    return earliest;
}

// One entry per job per week: logged shifts (actual: true) plus expected
// pay for each job in each week from this week onwards where that job has
// no shifts logged yet, through to the end of the FY. Logging one job's
// shift doesn't stop the other jobs being projected for that week. Past
// weeks with nothing logged for a job count as $0 for it.
function getPayEvents() {
    const events = [];
    const loggedJobWeeks = new Set();
    (appData.income || []).forEach(w => {
        const byJob = {};
        (w.shifts || []).forEach(sh => { byJob[sh.job] = (byJob[sh.job] || 0) + shiftPay(sh, w.date); });
        Object.entries(byJob).forEach(([job, amount]) => {
            loggedJobWeeks.add(`${w.date}|${job}`);
            events.push({ jobId: Number(job), weekStart: w.date, payDate: getPayDate(Number(job), w.date), amount, actual: true });
        });
    });

    const averages = {};
    JOBS.forEach(job => { averages[job.id] = getJobAverages(job.id); });
    const thisWeek = getThursdayThisWeek();
    getFYThursdays().forEach(thursday => {
        if (thursday < thisWeek) return;
        const weekKey = toLocalISODate(thursday);
        JOBS.forEach(job => {
            if (loggedJobWeeks.has(`${weekKey}|${job.id}`)) return;
            const amount = expectedWeeklyPay(job.id, thursday, averages[job.id]) * jobWeekFraction(job.id, thursday);
            if (amount > 0) {
                events.push({ jobId: job.id, weekStart: toLocalISODate(thursday), payDate: getPayDate(job.id, thursday), amount, actual: false });
            }
        });
    });
    return events;
}

function sumPaidInMonth(events, year, month) {
    return events
        .filter(e => e.payDate.getFullYear() === year && e.payDate.getMonth() === month)
        .reduce((s, e) => s + e.amount, 0);
}

// Gross income paid to you this FY: logged pay plus expected pay for the
// weeks still to come. Like the ATO, it counts pay in the year it lands,
// so late-June work paid in July belongs to next year.
function getFYIncomeProjection() {
    const fyEvents = getPayEvents().filter(e => e.payDate >= FY_START && e.payDate <= FY_END);
    const byJob = {};
    JOBS.forEach(job => { byJob[job.id] = 0; });
    let actualToDate = 0, projectedRemaining = 0;
    fyEvents.forEach(e => {
        byJob[e.jobId] = (byJob[e.jobId] || 0) + e.amount;
        if (e.actual) actualToDate += e.amount; else projectedRemaining += e.amount;
    });
    return { annual: actualToDate + projectedRemaining, actualToDate, projectedRemaining, byJob };
}

// A job's pay rates over time, oldest first: the starting rate, then
// each pay rise. `current` is the one in force this week.
function getRatePeriods(jobId) {
    const key = 'job' + jobId;
    const periods = [{ id: 'base', from: '', rate: appData.rates?.[key] || 0, phRate: appData.phRates?.[key] || 0 }];
    (appData.payRises || []).filter(r => r.job === jobId).sort((a, b) => a.from.localeCompare(b.from))
        .forEach(r => periods.push({ id: r.id, from: r.from, rate: r.rate, phRate: r.phRate }));
    const thu = getThursdayThisWeek();
    const weekEnd = toLocalISODate(new Date(thu.getFullYear(), thu.getMonth(), thu.getDate() + 6));
    let current = 0;
    periods.forEach((p, i) => { if (!p.from || p.from <= weekEnd) current = i; });
    return { periods, current };
}

function renderRates() {
    const projection = getFYIncomeProjection();
    JOBS.forEach(job => {
        const key = 'job' + job.id;
        const avg = getJobAverages(job.id);
        const { periods, current } = getRatePeriods(job.id);
        const cur = periods[current];
        document.getElementById('rateJob' + job.id).value = cur.rate || 0;
        const ph = document.getElementById('phRateJob' + job.id);
        if (ph) ph.value = cur.phRate || 0;
        const since = document.getElementById('rateSinceJob' + job.id);
        if (since) since.innerHTML = cur.from
            ? `Since ${calShortDate(cur.from)} <button class="link-btn" onclick="deletePayRise('${escapeHtml(cur.id)}')" title="Remove this pay rise">undo</button>` : '';
        document.getElementById(key + 'Stats').textContent =
            `${avg.weeklyHours.toFixed(1)} h/wk avg · $${Math.round(projection.byJob[job.id] || 0).toLocaleString('en-AU')} this FY`;
        renderPayRises(job.id);
    });
    const thiess = getJobSettings(3);
    document.getElementById('job3Start').value = thiess.startDate || '';
    document.getElementById('job3End').value = thiess.endDate || '';
}

function calShortDate(iso) {
    return parseLocalDate(iso).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
}

// ================================================================
// PAY RISES - each one has a start date. The week it starts in and
// every week after use the new rates, earlier weeks keep the old ones.
// The rate in force shows in the main box; older and upcoming rates are
// listed underneath.
// ================================================================

function renderPayRises(jobId) {
    const box = document.getElementById('payRisesJob' + jobId);
    if (!box) return;
    const { periods, current } = getRatePeriods(jobId);
    const ph = jobHasPh(jobId);
    const rows = periods.map((p, i) => {
        if (i === current) return '';
        const upcoming = i > current;
        const label = upcoming ? `From ${calShortDate(p.from)}`
            : `Until ${calShortDate(calAddDays(periods[i + 1].from, -1))}`;
        return `
        <div class="pay-rise-row${upcoming ? ' future' : ''}">
            <span>${label}</span>
            <span class="private">$${(p.rate || 0).toFixed(2)}${ph ? ` · PH $${(p.phRate || 0).toFixed(2)}` : ''}</span>
            ${p.id === 'base' ? '<span class="pay-rise-spacer"></span>' : `<button class="delete-btn" onclick="deletePayRise('${escapeHtml(p.id)}')" title="Remove">✕</button>`}
        </div>`;
    }).reverse().join('');
    box.innerHTML = rows + `
        <details class="pay-rise-add">
            <summary>+ Pay rise</summary>
            <div class="pay-rise-form" onkeydown="if(event.key==='Enter'){event.preventDefault();addPayRise(${jobId});}">
                <input type="date" id="riseFrom${jobId}" title="Starts from" value="${toLocalISODate(new Date())}" />
                <input type="number" step="0.01" id="riseRate${jobId}" placeholder="New rate" />
                ${ph ? `<input type="number" step="0.01" id="risePh${jobId}" placeholder="New PH rate" />` : ''}
                <button class="btn btn-primary btn-sm" onclick="addPayRise(${jobId})">Add</button>
            </div>
        </details>`;
}

function addPayRise(jobId) {
    const from = document.getElementById('riseFrom' + jobId).value;
    const rate = parseFloat(document.getElementById('riseRate' + jobId).value);
    const phEl = document.getElementById('risePh' + jobId);
    if (!from) return alert('Pick the date it starts');
    if (!(rate > 0)) return alert('Enter the new rate');
    let phRate;
    if (jobHasPh(jobId)) {
        phRate = parseFloat(phEl && phEl.value);
        if (!(phRate > 0)) return alert('Enter the new PH rate');
    } else {
        phRate = rate;   // no public holiday rate at this job
    }
    appData.payRises = (appData.payRises || []).filter(r => !(r.job === jobId && r.from === from));
    appData.payRises.push({ id: genId(), job: jobId, from, rate, phRate });
    updateUI();
}

function deletePayRise(id) {
    appData.payRises = (appData.payRises || []).filter(r => r.id !== id);
    updateUI();
}

// The main box edits the rate in force this week (the starting rate, or
// the latest pay rise)
function setCurrentRate(jobId, field, value) {
    const n = parseFloat(value) || 0;
    const { periods, current } = getRatePeriods(jobId);
    const cur = periods[current];
    if (cur.id === 'base') {
        appData[field === 'ph' ? 'phRates' : 'rates']['job' + jobId] = n;
    } else {
        const r = appData.payRises.find(x => x.id === cur.id);
        if (field === 'ph') r.phRate = n; else { r.rate = n; if (!jobHasPh(jobId)) r.phRate = n; }
    }
    updateUI();
}

function updateJobDates() {
    appData.jobSettings.job3 = {
        ...appData.jobSettings.job3,
        startDate: document.getElementById('job3Start').value || '',
        endDate: document.getElementById('job3End').value || ''
    };
    updateUI();
}

// Older name kept for anything still calling it
function updateRates() { updateJobDates(); }

// ================================================================
// ADD EMPTY WEEK
// ================================================================

// The week the Add Week picker suggests: this week if it isn't there yet,
// otherwise the latest gap since your first logged week (weeks before you
// started tracking don't count), otherwise next week.
function suggestWeekToAdd() {
    const have = new Set((appData.income || []).map(w => w.date));
    const thisWeek = getThursdayThisWeek();
    const firstLogged = [...have].sort()[0];
    const firstWeek = firstLogged ? parseLocalDate(firstLogged) : thisWeek;
    for (let d = new Date(thisWeek); d >= firstWeek; d.setDate(d.getDate() - 7)) {
        if (!have.has(toLocalISODate(d))) return toLocalISODate(d);
    }
    const next = new Date(thisWeek);
    next.setDate(next.getDate() + 7);
    while (have.has(toLocalISODate(next))) next.setDate(next.getDate() + 7);
    return toLocalISODate(next);
}

// Weeks are added for you: the current week, and from Monday the week
// starting that Thursday. Each date is only ever added once, so a week
// you delete stays deleted. Nothing is added outside this file's year.
function autoAddWeeks(today = new Date()) {
    if (today < FY_START || today > FY_END) return false;
    const thisWeek = getWeekStartDate(today);
    const due = [thisWeek];
    if (today.getDay() >= 1 && today.getDay() <= 3) {   // Monday to Wednesday
        const next = new Date(thisWeek);
        next.setDate(next.getDate() + 7);
        due.push(next);
    }
    // New lists rather than edits, so the built-in default data is never changed
    const done = [...(appData.incomeAutoAdded || [])];
    const weeks = [...(appData.income || [])];
    let added = false;
    due.filter(d => d <= FY_END).map(toLocalISODate).forEach(date => {
        if (done.includes(date)) return;
        done.push(date);
        if (weeks.some(w => w.date === date)) return;
        weeks.push({ week: getWeekNumber(date), date, shifts: [] });
        added = true;
    });
    // Only recent dates matter for "already added"
    const keepFrom = new Date(thisWeek);
    keepFrom.setDate(keepFrom.getDate() - 28);
    const recent = done.filter(d => d >= toLocalISODate(keepFrom));
    if (recent.join() !== (appData.incomeAutoAdded || []).join()) appData.incomeAutoAdded = recent;
    if (added) appData.income = weeks.sort((a, b) => a.date.localeCompare(b.date));
    return added;
}

// The week after the latest one in the list (or next week)
function addFutureWeek() {
    const latest = [...(appData.income || []).map(w => w.date), toLocalISODate(getThursdayThisWeek())].sort().pop();
    const next = parseLocalDate(latest);
    next.setDate(next.getDate() + 7);
    const date = toLocalISODate(next);
    appData.income.push({ week: getWeekNumber(date), date, shifts: [] });
    appData.income.sort((a, b) => a.date.localeCompare(b.date));
    updateUI();
}

// Adds the Thursday-Wednesday week containing the picked date
function addEmptyWeek() {
    const picked = document.getElementById('addWeekDate')?.value || suggestWeekToAdd();
    const date = toLocalISODate(getWeekStartDate(picked));
    const week = getWeekNumber(date);

    const existing = appData.income.find(i => i.date === date);
    if (existing) {
        alert(`The week starting ${parseLocalDate(date).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })} is already there - click it in the list to add shifts.`);
        return;
    }

    appData.income.push({ week, date, shifts: [] });
    appData.income.sort((a, b) => a.date.localeCompare(b.date));
    updateUI();
}

// ================================================================
// WEEK OPERATIONS
// ================================================================

function deleteWeek(idx) {
    if (!confirm('Delete this entire week?')) return;
    appData.income.splice(idx, 1);
    updateUI();
}

function updateWeekDate(weekIdx, newDate) {
    const week = appData.income[weekIdx];
    if (!newDate) return;
    if (appData.income.some((w, i) => i !== weekIdx && w.date === newDate)
        && !confirm(`There's already a week starting ${newDate}. Both would be counted, doubling that week's pay. Use this date anyway?`)) {
        updateUI();
        return;
    }
    week.date = newDate;
    week.week = getWeekNumber(newDate);
    appData.income.sort((a, b) => a.date.localeCompare(b.date));
    updateUI();
}

// Weeks that are open, by start date. This week starts open.
const openWeeks = new Set();
let openWeeksSeeded = false;
const WEEKS_SHOWN = 6;      // older weeks fold away
let showOlderWeeks = false;

function toggleWeekExpanded(weekIdx) {
    const w = appData.income[weekIdx];
    if (!w) return;
    if (openWeeks.has(w.date)) openWeeks.delete(w.date); else openWeeks.add(w.date);
    renderIncome();
}

// ================================================================
// SHIFT OPERATIONS
// ================================================================

// Type hours and press Enter. At the cinema, "6p" (or ticking PH) logs a
// public holiday shift. The box stays ready for the next shift.
function addShiftToWeek(weekIdx, job) {
    const input = document.getElementById('shiftInput_' + weekIdx + '_' + job);
    const phCheck = document.getElementById('shiftPH_' + weekIdx + '_' + job);
    if (!input) return;
    const raw = String(input.value).trim().toLowerCase();
    const hours = parseFloat(raw);
    if (!hours || hours <= 0) {
        input.classList.add('bad');
        setTimeout(() => input.classList.remove('bad'), 1200);
        return;
    }
    const week = appData.income[weekIdx];
    if (!week.shifts) week.shifts = [];
    const isPH = jobHasPh(job) && ((phCheck && phCheck.checked) || /p/.test(raw));
    week.shifts.push({ job, hours, id: genId(), ph: isPH });
    openWeeks.add(week.date);
    updateUI();
    const again = document.getElementById('shiftInput_' + weekIdx + '_' + job);
    if (again && again.focus) again.focus();
}

function shiftInputKey(e, weekIdx, job) {
    if (e.key === 'Enter') { e.preventDefault(); addShiftToWeek(weekIdx, job); }
}

function updateWeekShift(weekIdx, shiftId, newHours) {
    const week = appData.income[weekIdx];
    const shift = week.shifts.find(s => s.id === shiftId);
    if (shift) {
        shift.hours = parseFloat(newHours) || 0;
        if (shift.hours === 0) week.shifts = week.shifts.filter(s => s.id !== shiftId);
        updateUI();
    }
}

function toggleShiftPH(weekIdx, shiftId, checked) {
    const week = appData.income[weekIdx];
    const shift = week.shifts.find(s => s.id === shiftId);
    if (shift) {
        shift.ph = checked === undefined ? !shift.ph : checked;
        updateUI();
    }
}

function deleteWeekShift(weekIdx, shiftId) {
    const week = appData.income[weekIdx];
    week.shifts = week.shifts.filter(s => s.id !== shiftId);
    updateUI();
}

// ================================================================
// RENDER INCOME LIST - one row per job: shifts, then a box to add more
// ================================================================

function shiftChipHtml(s, weekIdx, job) {
    const ph = jobHasPh(job.id);
    return `
        <span class="shift-chip ${s.ph ? 'ph' : ''}" data-week="${weekIdx}" data-shift="${escapeHtml(s.id)}">
            <input type="number" step="0.25" min="0" value="${s.hours}" aria-label="${job.name} hours"
                   onchange="updateWeekShift(${weekIdx}, '${s.id}', this.value)" onkeydown="if(event.key==='Enter')this.blur()" />
            ${ph ? `<button class="shift-ph ${s.ph ? 'on' : ''}" onclick="toggleShiftPH(${weekIdx}, '${s.id}')" title="Public holiday rate">PH</button>` : ''}
            <button class="shift-x" onclick="deleteWeekShift(${weekIdx}, '${s.id}')" title="Remove">✕</button>
        </span>`;
}

function weekRange(date) {
    const thu = parseLocalDate(date);
    const wed = new Date(thu.getFullYear(), thu.getMonth(), thu.getDate() + 6);
    const f = d => d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
    return `${f(thu)} – ${f(wed)}`;
}

function renderIncome() {
    const list = document.getElementById('incomeList');
    // Suggest the next week worth adding (unless you're picking one right now)
    const picker = document.getElementById('addWeekDate');
    if (picker && document.activeElement !== picker) picker.value = suggestWeekToAdd();
    if (!openWeeksSeeded) { openWeeks.add(toLocalISODate(getThursdayThisWeek())); openWeeksSeeded = true; }
    if (!appData.income || appData.income.length === 0) {
        list.innerHTML = `<div class="empty-state"><div class="icon">📋</div><div class="message">No weeks yet</div></div>`;
        return;
    }
    const thisWeek = toLocalISODate(getThursdayThisWeek());
    const sorted = [...appData.income].sort((a, b) => b.date.localeCompare(a.date));
    // Future weeks, this week and the last few; older ones on request
    const cut = sorted.findIndex(w => w.date <= thisWeek);
    const keep = (cut === -1 ? sorted.length : cut) + WEEKS_SHOWN;
    const hidden = showOlderWeeks ? 0 : Math.max(0, sorted.length - keep);
    const shown = hidden ? sorted.slice(0, keep) : sorted;

    list.innerHTML = shown.map(w => {
        const idx = appData.income.indexOf(w);
        const shifts = w.shifts || [];
        const total = getTotalIncome([w]);
        const hours = shifts.reduce((t, sh) => t + sh.hours, 0);
        const open = openWeeks.has(w.date);
        const dup = appData.income.filter(o => o.date === w.date).length > 1;
        const notThu = parseLocalDate(w.date).getDay() !== 4;

        // A job shows if it was active that week, or already has shifts
        const rows = JOBS.map(job => {
            const js = shifts.filter(sh => sh.job === job.id);
            return { job, js, hours: js.reduce((t, sh) => t + sh.hours, 0), pay: js.reduce((t, sh) => t + shiftPay(sh, w.date), 0) };
        }).filter(({ job, js }) => js.length || isJobActiveInWeek(job.id, w.date));

        const rowHtml = ({ job, js, hours, pay }) => `
            <div class="shift-row job${job.id}">
                <div class="shift-row-name">${job.name}</div>
                <div class="shift-row-chips">
                    ${js.map(sh => shiftChipHtml(sh, idx, job)).join('')}
                    <input class="shift-add" type="text" inputmode="decimal" id="shiftInput_${idx}_${job.id}" placeholder="+ hrs"
                           onkeydown="shiftInputKey(event, ${idx}, ${job.id})" title="Type hours and press Enter${jobHasPh(job.id) ? '. Add p for a public holiday, e.g. 6p' : ''}" />
                </div>
                <div class="shift-row-total">${hours ? `${+hours.toFixed(2)}h · <span class="private">$${Math.round(pay).toLocaleString('en-AU')}</span>` : ''}</div>
            </div>`;

        return `
            <div class="week-card ${open ? 'open' : ''} ${w.date === thisWeek ? 'current' : ''}" data-week="${idx}">
                <div class="week-header" onclick="toggleWeekExpanded(${idx})">
                    <span class="week-range">${weekRange(w.date)}${w.date === thisWeek ? ' <span class="week-now">this week</span>' : ''}</span>
                    ${dup ? '<span class="week-warn" title="Another week has the same start date, so both are counted">⚠ duplicate week</span>' : ''}
                    ${notThu ? '<span class="week-warn" title="Weeks run Thursday to Wednesday">⚠ not a Thursday</span>' : ''}
                    <span class="week-hours">${hours ? +hours.toFixed(2) + 'h' : '—'}</span>
                    <span class="week-income-display private">$${total.toFixed(0)}</span>
                    <span class="week-toggle-arrow">${open ? '▾' : '▸'}</span>
                </div>
                ${open ? `
                <div class="week-content">
                    ${rows.map(rowHtml).join('')}
                    ${dup || notThu ? `<div class="week-date-row">Week starts <input class="inline-edit week-date-input" type="date" value="${w.date}" onchange="updateWeekDate(${idx}, this.value)" /></div>` : ''}
                </div>` : ''}
            </div>`;
    }).join('') + (hidden ? `<button class="link-btn weeks-more" onclick="showOlderWeeks=true;renderIncome()">Show ${hidden} older week${hidden === 1 ? '' : 's'}</button>`
        : showOlderWeeks && sorted.length > keep ? `<button class="link-btn weeks-more" onclick="showOlderWeeks=false;renderIncome()">Hide older weeks</button>` : '');
}

// Right-click helper: pick a new start date for a week
function changeWeekDatePrompt(weekIdx) {
    const w = appData.income[weekIdx];
    const v = prompt('Week starts (YYYY-MM-DD, a Thursday)', w.date);
    if (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) updateWeekDate(weekIdx, v);
}

// ================================================================
// INCOME SUMMARY
// ================================================================

function renderIncomeSummary() {
    const container = document.getElementById('incomeSummary');
    const weeks = getWeeksLogged();

    const totalHours = (appData.income || []).reduce((sum, w) => sum + (w.shifts || []).reduce((s, sh) => s + sh.hours, 0), 0);
    const totalIncome = getTotalIncome();
    const projection = getFYIncomeProjection();
    const avgHours = totalHours / weeks;
    const avgWeeklyIncome = totalIncome / weeks;

    container.innerHTML = `
        <div class="income-summary-item">
            <div class="label">Total Hours Worked</div>
            <div class="value">${totalHours.toFixed(1)}</div>
        </div>
        <div class="income-summary-item">
            <div class="label">Average Weekly Hours</div>
            <div class="value">${avgHours.toFixed(1)}</div>
        </div>
        <div class="income-summary-item">
            <div class="label">Average Weekly Income</div>
            <div class="value" style="color:var(--green);">$${avgWeeklyIncome.toFixed(0)}</div>
        </div>
        <div class="income-summary-item" style="grid-column: span 1;">
            <div class="label">Projected EOFY Income</div>
            <div class="value" style="color:var(--blue);font-size:22px;">$${projection.annual.toFixed(0)}</div>
            <div class="label" style="margin-top:4px;">$${projection.actualToDate.toFixed(0)} logged + $${projection.projectedRemaining.toFixed(0)} expected (by payday)</div>
        </div>
    `;
}