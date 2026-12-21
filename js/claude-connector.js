(globalThis.APP_FILES = globalThis.APP_FILES || {})['claude-connector.js'] = '20261221-212507';
// ================================================================
// FROM CLAUDE - entries a Claude scheduled task sent through the
// connector (see connector/README.md). They wait in your Firebase under
// connector/{you}/pending until you approve or reject them here; nothing
// reaches your data before that. This tab also has the on/off switch,
// "Sign Claude out", and the log of every request the connector got.
//
// The connector itself can only add to that waiting list. It never sees
// your data. The app keeps it supplied with your job and expense
// category names so it can check what Claude sends.
// ================================================================

const connector = {
    config: undefined,      // undefined = not loaded yet, null = not set up
    pending: [],
    log: [],
    unsub: null,
    busy: new Set(),        // entries being approved or rejected right now
    namesTimer: null,
    cleaned: false,
    error: null             // Firebase refused the settings (rules not published?)
};

function connectorAvailable() {
    return !!(typeof cloudStore !== 'undefined' && cloudStore && cloudStore.watchConnector
        && !(typeof memberMode !== 'undefined' && memberMode));
}

function startConnector() {
    stopConnector();
    if (!connectorAvailable()) return;
    connector.unsub = cloudStore.watchConnector({
        onConfig: cfg => { connector.config = cfg; syncConnectorNames(); renderClaudeTab(); },
        onPending: list => { connector.pending = list; clearSameSleep(); renderClaudeTab(); },
        onLog: list => { connector.log = list; renderClaudeTab(); cleanOldConnectorDocs(); },
        onError: e => { connector.error = (e && e.code) || 'error'; renderClaudeTab(); }
    });
}

function stopConnector() {
    if (connector.unsub) { try { connector.unsub(); } catch (e) { } }
    connector.unsub = null;
    connector.config = undefined;
    connector.pending = [];
    connector.log = [];
    connector.cleaned = false;
    connector.error = null;
}

// Job and category names the connector may use. Names only.
function connectorNames() {
    return {
        jobs: getJobs().map(j => j.name),
        categories: [...(appData.categories || DEFAULT_CATEGORIES)],
        calCategories: (calData().groups || []).filter(g => g.id !== 'sleep').map(g => g.name)
    };
}

// Keep the connector's copy of the names up to date (a moment after
// a change, so typing a new category doesn't write on every key)
function syncConnectorNames() {
    if (!connectorAvailable() || !connector.config || calPreviewing()) return;
    const want = connectorNames();
    const same = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);
    if (same(want.jobs, connector.config.jobs) && same(want.categories, connector.config.categories)
        && same(want.calCategories, connector.config.calCategories)) return;
    clearTimeout(connector.namesTimer);
    connector.namesTimer = setTimeout(() => {
        cloudStore.setConnector(connectorNames()).catch(e => console.warn('Connector names not saved:', e));
    }, 1500);
}

function calPreviewing() {
    return typeof calPreviewAs !== 'undefined' && !!calPreviewAs;
}

// ---- settings ------------------------------------------------------------

async function setupConnector() {
    if (!connectorAvailable()) return;
    await cloudStore.setConnector({ enabled: false, botUid: '', revokedBefore: 0, ...connectorNames() });
    setStatus('Connector set up. Follow connector/README.md to finish.', 'success');
}

async function setConnectorEnabled(on) {
    if (!connectorAvailable() || !connector.config) return;
    if (on && !connector.config.botUid) {
        renderClaudeTab();
        return alert('Add the connector account ID first (under Setup).');
    }
    try {
        await cloudStore.setConnector({ enabled: !!on });
        setStatus(on ? 'Claude connector on' : 'Claude connector off', 'success');
    } catch (e) {
        setStatus('Couldn\'t change the connector: ' + e.message, 'error');
        renderClaudeTab();
    }
}

async function saveConnectorBot() {
    const input = document.getElementById('claudeBotUid');
    const value = String(input?.value || '').trim();
    if (value && !/^[A-Za-z0-9]{20,40}$/.test(value)) return alert('That doesn\'t look like a Firebase user ID (letters and numbers, about 28 long).');
    await cloudStore.setConnector({ botUid: value });
    setStatus(value ? 'Connector account saved' : 'Connector account removed', 'success');
}

async function signClaudeOut() {
    if (!confirm('Sign Claude out of the connector? Claude will need to connect again (Settings > Connectors) before it can add anything.')) return;
    await cloudStore.setConnector({ revokedBefore: Date.now() });
    setStatus('Claude signed out of the connector', 'success');
}

function copyConnectorText(text) {
    try { navigator.clipboard.writeText(text); setStatus('Copied', 'success'); }
    catch (e) { prompt('Copy this:', text); }
}

// ---- calendar helpers ---------------------------------------------------------

function ccMin(hhmm) {
    const m = /^(\d{2}):(\d{2})$/.exec(hhmm || '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
// Start and end in minutes from the day's midnight (end past midnight > 1440)
function ccSpan(start, end) {
    const s = ccMin(start), e = ccMin(end);
    if (s === null || e === null) return null;
    return { s, e: e > s ? e : e + 1440 };
}
// The calendar category for a job (Cinema goes in "Bayside Cinemas")
function ccJobGroup(jobName) {
    const groups = calData().groups || [];
    const n = String(jobName).toLowerCase();
    const g = groups.find(x => x.id === n) || groups.find(x => x.name.toLowerCase().includes(n));
    return g ? g.id : '';
}
function ccShiftKey(job, date) { return `shift|${job}|${date}`; }
function ccClaudeEvents(key) {
    return (calData().events || []).filter(ev => ev.claudeKey === key);
}
// The income shift Claude added for this job and day (this year's file)
function ccClaudeIncomeShift(job, date) {
    const j = getJobs().find(x => x.name === job);
    if (!j) return null;
    for (const w of appData.income || []) {
        const sh = (w.shifts || []).find(x => x.claudeKey === ccShiftKey(job, date));
        if (sh) return { week: w, shift: sh };
    }
    return null;
}
function ccRealUid() { return calRealMe().uid; }
function ccFmtMin(min) {
    const m = ((min % 1440) + 1440) % 1440;
    const h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0');
    return `${((h + 11) % 12) + 1}:${mm}${h < 12 ? 'am' : 'pm'}`;
}
function ccFmtTime(hhmm) { const m = ccMin(hhmm); return m === null ? '' : ccFmtMin(m); }

// ---- checking an entry ----------------------------------------------------

function connectorFyLabel(start) { return `${start}-${String((start + 1) % 100).padStart(2, '0')}`; }

// What stops an entry being approved here, and what's worth a second look
function pendingIssues(p) {
    const blocking = [], warnings = [];
    if (!p || !p.type || !p.date || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) return { blocking: ['This entry is incomplete'], warnings };
    const openFy = appData.financialYear;
    const imported = appData.claudeImported || [];
    if (imported.includes(p.id)) warnings.push('Already approved on another device');

    if (p.type === 'shift' || p.type === 'expense') {
        const fy = fyStartYearOf(parseLocalDate(p.date));
        if (fy !== openFy) blocking.push(`This is in FY ${connectorFyLabel(fy)}. Open that year to approve it.`);
    }
    if (p.type === 'shift') {
        const job = getJobs().find(j => j.name === p.job);
        if (!job) blocking.push(`No job called "${p.job}"`);
        else {
            const week = toLocalISODate(getWeekStartDate(p.date));
            const w = (appData.income || []).find(x => x.date === week);
            if (w && (w.shifts || []).some(s => s.job === job.id && Math.abs(s.hours - p.hours) < 0.01)) {
                warnings.push('That week already has a shift with these hours');
            }
            if (!isJobActiveInWeek(job.id, week)) warnings.push(`${job.name} isn't set as active that week`);
        }
        if (p.date > toLocalISODate()) warnings.push('This shift is in the future');
        if (p.start && ccClaudeEvents(ccShiftKey(p.job, p.date)).length) warnings.push('There\'s already a shift from Claude on the calendar that day');
    } else if (p.type === 'shift_change') {
        const inc = ccClaudeIncomeShift(p.job, p.date);
        const evs = ccClaudeEvents(ccShiftKey(p.job, p.date));
        if (!inc && !evs.length) blocking.push('No shift from Claude that day to change. Change it yourself if it was entered by hand.');
        else {
            if (!inc) warnings.push('Hours aren\'t in this year\'s file, so only the calendar changes');
            if (!evs.length && !p.removed && p.start) warnings.push('That shift isn\'t on the calendar, so only the hours change');
        }
    } else if (p.type === 'event') {
        if ((calData().events || []).some(ev => ev.date === p.date && ev.startTime === p.start && ev.title.toLowerCase() === String(p.title).toLowerCase())) {
            warnings.push('Already on the calendar at that time');
        }
        if (p.category && !(calData().groups || []).some(g => g.name === p.category)) warnings.push(`"${p.category}" isn't a calendar category any more`);
    } else if (p.type === 'sleep') {
        const cur = calSleepFor(p.date, ccRealUid());
        const wake = p.wake ? ccMin(p.wake) : cur.wake;
        let bed = p.bed ? ccMin(p.bed) : cur.bed;
        if (p.bed && bed < 240) bed += 1440;
        if (bed - wake < 30) blocking.push('Bedtime would be before getting up');
        if (wake === cur.wake && bed === cur.bed) warnings.push('Your sleep is already set to this');
    } else if (p.type === 'expense') {
        if ((appData.expenses || []).some(e => e.date === p.date && Math.abs(Number(e.amount) - p.amount) < 0.005)) {
            warnings.push('There\'s already an expense for this amount on this day');
        }
        const cats = appData.categories || DEFAULT_CATEGORIES;
        if (!cats.includes(p.category)) warnings.push(`"${p.category}" isn't one of your categories any more`);
    } else if (p.type === 'rate') {
        if ((appData.loan?.rateChanges || []).some(r => r.date === p.date && Math.abs(r.rate - p.rate) < 0.001)) {
            warnings.push('This rate change is already recorded');
        }
    } else blocking.push('Unknown kind of entry');
    return { blocking, warnings };
}

// Put an approved entry into your data. Returns a short message.
function applyPending(p) {
    if (p.type === 'shift') {
        const job = getJobs().find(j => j.name === p.job);
        const week = toLocalISODate(getWeekStartDate(p.date));
        let w = appData.income.find(x => x.date === week);
        if (!w) { w = { week: getWeekNumber(week), date: week, shifts: [] }; appData.income.push(w); }
        if (!w.shifts) w.shifts = [];
        w.shifts.push({ job: job.id, hours: Number(p.hours), id: genId(), ph: !!p.ph && jobHasPh(job.id),
            date: p.date, claudeKey: ccShiftKey(p.job, p.date) });
        if (typeof openWeeks !== 'undefined') openWeeks.add(week);
        const span = p.start ? ccSpan(p.start, p.end) : null;
        if (span) {
            calCreateEvent(p.date, span.s, span.e, job.name, { group: ccJobGroup(job.name), claudeKey: ccShiftKey(p.job, p.date) });
            return `Added ${p.hours}h at ${job.name} and put it on the calendar`;
        }
        return `Added ${p.hours}h at ${job.name}`;
    }
    if (p.type === 'shift_change') {
        const key = ccShiftKey(p.job, p.date);
        const inc = ccClaudeIncomeShift(p.job, p.date);
        const evs = ccClaudeEvents(key);
        if (p.removed) {
            if (inc) inc.week.shifts = inc.week.shifts.filter(x => x !== inc.shift);
            if (evs.length) calData().events = calData().events.filter(ev => ev.claudeKey !== key);
            return `Removed the ${p.job} shift on ${fmtConnectorDate(p.date)}`;
        }
        const span = p.start ? ccSpan(p.start, p.end) : null;
        // Hours: as sent, or moved by the same amount as the shift's length
        if (inc) {
            if (p.hours !== undefined) inc.shift.hours = Number(p.hours);
            else if (span && evs[0]) {
                const old = calSpan(evs[0]);
                inc.shift.hours = Math.max(0.25, Math.round((inc.shift.hours + ((span.e - span.s) - (old.e - old.s)) / 60) * 100) / 100);
            }
        }
        if (span) evs.forEach(ev => { Object.assign(ev, calPlace(p.date, span.s, span.e)); calStamp(ev); });
        return `Changed the ${p.job} shift on ${fmtConnectorDate(p.date)}`;
    }
    if (p.type === 'event') {
        const span = ccSpan(p.start, p.end);
        const group = p.category ? ((calData().groups || []).find(g => g.name === p.category)?.id || '') : '';
        calCreateEvent(p.date, span.s, span.e, p.title, { group, claudeKey: `event|${p.id}` });
        return `Added "${p.title}" to the calendar`;
    }
    if (p.type === 'sleep') {
        const cur = calSleepFor(p.date, ccRealUid());
        let bed = p.bed ? ccMin(p.bed) : cur.bed;
        if (p.bed && bed < 240) bed += 1440;
        setSleepDay(p.date, p.wake ? ccMin(p.wake) : cur.wake, bed);
        return `Sleep set for ${fmtConnectorDate(p.date)}`;
    }
    if (p.type === 'expense') {
        const amount = Math.round(Number(p.amount) * 100) / 100;
        appData.expenses.push({
            date: p.date, category: p.category, description: p.description || p.category, amount,
            deductible: false, excludeFromTotals: false,
            split: !!p.split, myShare: p.split ? Math.round(amount / 2 * 100) / 100 : null
        });
        return `Added expense: ${p.description}`;
    }
    if (p.type === 'rate') {
        appData.loan.rateChanges = [...(appData.loan.rateChanges || []), { date: p.date, rate: Number(p.rate), lender: p.lender || '' }]
            .sort((a, b) => a.date.localeCompare(b.date));
        applyDueRateChanges();
        return p.date <= toLocalISODate()
            ? `Home loan rate set to ${p.rate}%`
            : `Home loan rate will change to ${p.rate}% on ${fmtConnectorDate(p.date)}`;
    }
    throw new Error('Unknown kind of entry');
}

// The newest rate change that has started becomes your loan rate (once,
// so a rate you type in yourself afterwards isn't overwritten)
function applyDueRateChanges() {
    const loan = appData.loan;
    if (!loan || !Array.isArray(loan.rateChanges)) return;
    const today = toLocalISODate();
    const due = loan.rateChanges.filter(r => r.date <= today).sort((a, b) => a.date.localeCompare(b.date)).pop();
    if (due && loan.rateAppliedFrom !== due.date) {
        loan.rate = due.rate;
        loan.rateAppliedFrom = due.date;
    }
}

function rememberImported(id) {
    appData.claudeImported = [...(appData.claudeImported || []).filter(x => x !== id), id].slice(-300);
}

async function decidePending(id, approve) {
    const p = connector.pending.find(x => x.id === id);
    if (!p || connector.busy.has(id) || calPreviewing()) return;
    let message = 'Rejected';
    if (approve) {
        const { blocking, warnings } = pendingIssues(p);
        if (blocking.length) return alert(blocking.join('\n'));
        const already = (appData.claudeImported || []).includes(id);
        if (!already) {
            message = applyPending(p);
            rememberImported(id);
        } else message = 'Already added';
        if (warnings.length && !already) message += ' (check it)';
    }
    connector.busy.add(id);
    updateUI();   // shows the change and saves your data
    try {
        await cloudStore.decidePending(id, approve ? 'approved' : 'rejected');
        setStatus(message, 'success');
    } catch (e) {
        setStatus('Saved in your data, but couldn\'t update the waiting list: ' + e.message, 'error');
    } finally {
        connector.busy.delete(id);
        renderClaudeTab();
    }
}

// A sleep item that matches what's already set for that day changes
// nothing, so it's cleared without asking (once the calendar has loaded,
// so it's compared with your real sleep times).
function ccSleepUnchanged(p) {
    if (p.type !== 'sleep') return false;
    if (typeof calSync !== 'undefined' && calSync.owner && !calSync.state) return false;
    const cur = calSleepFor(p.date, ccRealUid());
    const wake = p.wake ? ccMin(p.wake) : cur.wake;
    let bed = p.bed ? ccMin(p.bed) : cur.bed;
    if (p.bed && bed < 240) bed += 1440;
    return wake === cur.wake && bed === cur.bed;
}

function clearSameSleep() {
    if (calPreviewing() || !connector.pending.length) return;
    const same = connector.pending.filter(p => !connector.busy.has(p.id) && ccSleepUnchanged(p));
    if (!same.length) return;
    connector.pending = connector.pending.filter(p => !same.includes(p));
    same.forEach(p => {
        connector.busy.add(p.id);
        cloudStore.decidePending(p.id, 'approved')
            .catch(e => console.warn('Couldn\'t clear a sleep item that matched:', e))
            .finally(() => connector.busy.delete(p.id));
    });
    setStatus(`${same.length} sleep item${same.length === 1 ? '' : 's'} from Claude already matched, so cleared`, 'success');
}

async function approveAllPending() {
    const ready = connector.pending.filter(p => !connector.busy.has(p.id) && !pendingIssues(p).blocking.length);
    if (!ready.length) return;
    if (!confirm(`Approve ${ready.length} entr${ready.length === 1 ? 'y' : 'ies'}?`)) return;
    for (const p of ready) await decidePending(p.id, true);
}

// Logs over 90 days old, and decided entries over 180 days old, are removed
async function cleanOldConnectorDocs() {
    if (connector.cleaned || !cloudStore?.oldConnectorDocs) return;
    connector.cleaned = true;
    try {
        const day = 86400000;
        const logs = await cloudStore.oldConnectorDocs('log', Date.now() - 90 * day);
        const decided = (await cloudStore.oldConnectorDocs('pending', Date.now() - 180 * day)).filter(d => d.status !== 'pending');
        if (logs.length) await cloudStore.deleteConnectorDocs('log', logs.map(d => d.id));
        if (decided.length) await cloudStore.deleteConnectorDocs('pending', decided.map(d => d.id));
    } catch (e) { console.warn('Connector tidy-up skipped:', e); }
}

// ---- the tab ----------------------------------------------------------------

function fmtConnectorDate(iso) {
    return parseLocalDate(iso).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
}
function fmtConnectorTime(ms) {
    if (!ms) return '';
    return new Date(ms).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

function pendingSummary(p) {
    const e = escapeHtml;
    if (p.type === 'shift') {
        const times = p.start ? ` · ${e(ccFmtTime(p.start))} to ${e(ccFmtTime(p.end))}` : '';
        return { kind: 'Shift', main: `${e(p.job)} · ${e(fmtConnectorDate(p.date))}${times} · ${e(String(p.hours))}h${p.ph ? ' · public holiday' : ''}`, note: p.note };
    }
    if (p.type === 'shift_change') {
        const what = p.removed ? 'removed'
            : [p.start ? `now ${ccFmtTime(p.start)} to ${ccFmtTime(p.end)}` : '', p.hours !== undefined ? `${p.hours}h` : ''].filter(Boolean).join(' · ');
        return { kind: p.removed ? 'Shift removed' : 'Shift changed', main: `${e(p.job)} · ${e(fmtConnectorDate(p.date))} · ${e(what)}` };
    }
    if (p.type === 'event') {
        return { kind: 'Calendar', main: `${e(p.title)} · ${e(fmtConnectorDate(p.date))} · ${e(ccFmtTime(p.start))} to ${e(ccFmtTime(p.end))}${p.category ? ' · ' + e(p.category) : ''}` };
    }
    if (p.type === 'sleep') {
        const parts = [p.wake ? `up ${ccFmtTime(p.wake)}` : '', p.bed ? `bed ${ccFmtTime(p.bed)}` : ''].filter(Boolean).join(' · ');
        return { kind: 'Sleep', main: `${e(fmtConnectorDate(p.date))} · ${e(parts)}` };
    }
    if (p.type === 'expense') {
        return { kind: 'Expense', main: `${e(p.description)} · <span class="private">$${Number(p.amount).toFixed(2)}</span> · ${e(p.category)} · ${e(fmtConnectorDate(p.date))}${p.split ? ' · split' : ''}` };
    }
    if (p.type === 'rate') {
        return { kind: 'Rate change', main: `${e(p.lender)} · <span class="private">${e(String(p.rate))}%</span> from ${e(fmtConnectorDate(p.date))}` };
    }
    return { kind: 'Unknown', main: e(p.type || '') };
}

function renderClaudeTab() {
    clearSameSleep();
    const badge = document.getElementById('claudeBadge');
    const waiting = connector.pending.length;
    if (badge) { badge.textContent = waiting ? String(waiting) : ''; badge.style.display = waiting ? '' : 'none'; }

    const setup = document.getElementById('claudeSetup');
    if (!setup) return;
    const status = document.getElementById('claudeStatus');
    const pendingEl = document.getElementById('claudePending');
    const logEl = document.getElementById('claudeLog');
    const bulk = document.getElementById('claudeBulk');
    const uid = (typeof signedInUser !== 'undefined' && signedInUser?.uid) || '';

    if (!connectorAvailable()) {
        setup.innerHTML = '<p class="muted">Sign in to use the Claude connector.</p>';
        if (status) status.textContent = '';
        pendingEl.innerHTML = ''; logEl.innerHTML = ''; if (bulk) bulk.innerHTML = '';
        return;
    }
    if (connector.error && connector.config === undefined) {
        if (status) status.textContent = '';
        setup.innerHTML = connector.error === 'permission-denied'
            ? '<p class="cc-warn bad">Firebase refused access to the connector settings. Publish the latest <b>firestore.rules</b> (Firebase console > Firestore > Rules), then reload the app.</p>'
            : '<p class="cc-warn bad">Couldn\'t load the connector settings. Check your connection and reload the app.</p>';
        return;
    }
    if (connector.config === undefined) {
        setup.innerHTML = '<p class="muted">Loading…</p>';
        return;
    }
    const cfg = connector.config;
    if (!cfg) {
        if (status) status.textContent = 'Not set up';
        setup.innerHTML = `
            <p>Lets a Claude scheduled task add shifts, expenses and home loan rate changes from your email.
            Each one waits here for you to approve. Claude can't see anything in your app.</p>
            <button class="btn btn-primary" onclick="setupConnector()">Set up</button>
            <p class="muted" style="margin-top:10px;">Then follow <b>connector/README.md</b>.</p>`;
        pendingEl.innerHTML = ''; logEl.innerHTML = ''; if (bulk) bulk.innerHTML = '';
        return;
    }

    const on = cfg.enabled === true;
    if (status) {
        status.textContent = on ? `On${waiting ? ` · ${waiting} waiting` : ''}` : 'Off';
        status.className = 'cc-status ' + (on ? 'on' : 'off');
    }
    setup.innerHTML = `
        <div class="cc-row">
            <label class="cc-switch" title="Turn the connector on or off. Off works straight away.">
                <input type="checkbox" ${on ? 'checked' : ''} ${calPreviewing() ? 'disabled' : ''} onchange="setConnectorEnabled(this.checked)">
                <span class="cc-slider"></span>
            </label>
            <span class="cc-switch-label">${on ? 'On: Claude can add entries for you to approve' : 'Off: nothing can be added'}</span>
        </div>
        <div class="cc-row cc-actions">
            <button class="btn btn-outline btn-sm" onclick="signClaudeOut()" ${calPreviewing() ? 'disabled' : ''}>Sign Claude out</button>
        </div>
        <details class="cc-setup" ${cfg.botUid ? '' : 'open'}>
            <summary>Setup</summary>
            <div class="cc-field"><span>Your Firebase user ID (OWNER_UID)</span>
                <code>${escapeHtml(uid)}</code> <button class="link-btn" onclick="copyConnectorText('${escapeHtml(uid)}')">Copy</button></div>
            <div class="cc-field"><span>Connector account ID</span>
                <input id="claudeBotUid" type="text" value="${escapeHtml(cfg.botUid || '')}" placeholder="From Firebase > Authentication" maxlength="40">
                <button class="btn btn-outline btn-sm" onclick="saveConnectorBot()">Save</button></div>
            <div class="cc-field muted">Job names sent: ${escapeHtml((cfg.jobs || []).join(', ') || 'none yet')}<br>
                Categories sent: ${escapeHtml((cfg.categories || []).join(', ') || 'none yet')}<br>
                Calendar categories sent: ${escapeHtml((cfg.calCategories || []).join(', ') || 'none yet')}</div>
        </details>`;

    // Waiting list, oldest first
    const list = [...connector.pending].sort((a, b) => (a.at || 0) - (b.at || 0));
    const ready = list.filter(p => !pendingIssues(p).blocking.length);
    if (bulk) bulk.innerHTML = ready.length > 1 ? `<button class="btn btn-outline btn-sm" onclick="approveAllPending()">Approve all (${ready.length})</button>` : '';
    pendingEl.innerHTML = list.length ? list.map(p => {
        const s = pendingSummary(p);
        const { blocking, warnings } = pendingIssues(p);
        const busy = connector.busy.has(p.id) || calPreviewing();
        return `<div class="cc-item cc-${escapeHtml(p.type)}" data-pending="${escapeHtml(p.id)}">
            <div class="cc-item-main">
                <span class="cc-kind">${s.kind}</span>
                <div class="cc-text">${s.main}${s.note ? `<div class="muted">${escapeHtml(s.note)}</div>` : ''}
                    <div class="cc-meta">${p.source ? 'From ' + escapeHtml(p.source) + ' · ' : ''}${escapeHtml(fmtConnectorTime(p.at))}</div>
                    ${blocking.map(w => `<div class="cc-warn bad">${escapeHtml(w)}</div>`).join('')}
                    ${warnings.map(w => `<div class="cc-warn">${escapeHtml(w)}</div>`).join('')}
                </div>
            </div>
            <div class="cc-buttons">
                <button class="btn btn-primary btn-sm" onclick="decidePending('${escapeHtml(p.id)}', true)" ${busy || blocking.length ? 'disabled' : ''}>Approve</button>
                <button class="btn btn-outline btn-sm" onclick="decidePending('${escapeHtml(p.id)}', false)" ${busy ? 'disabled' : ''}>Reject</button>
            </div>
        </div>`;
    }).join('') : '<p class="muted">Nothing waiting.</p>';

    // Log, newest first
    const resultLabel = { ok: 'Read names', queued: 'Queued', duplicate: 'Duplicate', rejected: 'Rejected', off: 'Switched off', limit: 'Daily limit' };
    logEl.innerHTML = connector.log.length ? `<table class="cc-log"><thead><tr><th>When</th><th>Tool</th><th>Result</th><th>Sent</th></tr></thead><tbody>${
        connector.log.map(l => `<tr>
            <td>${escapeHtml(fmtConnectorTime(l.at))}</td>
            <td>${escapeHtml(l.tool || '')}</td>
            <td><span class="cc-result ${escapeHtml(l.result || '')}">${escapeHtml(resultLabel[l.result] || l.result || '')}</span>${l.reason ? `<div class="muted">${escapeHtml(l.reason)}</div>` : ''}</td>
            <td><code class="private">${escapeHtml(l.data || '')}</code></td>
        </tr>`).join('')}</tbody></table><p class="muted">Kept for 90 days.</p>` : '<p class="muted">No requests yet.</p>';
}
