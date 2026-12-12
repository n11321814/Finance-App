(globalThis.APP_FILES = globalThis.APP_FILES || {})['sleep.js'] = '20261212-102839';
// ================================================================
// SLEEP - two bars on every day of the calendar: when you get up and
// when you go to bed. Drag either one up or down (it stays in its own
// day) and the night's sleep is worked out from where they sit:
// bedtime tonight to get-up time tomorrow.
//
// Kept per person in the shared calendar, so each of you has your own:
//   sleep: { [uid]: { usual: { wake, bed }, days: { 'YYYY-MM-DD': { wake, bed } } } }
// Times are minutes from midnight at the start of that date. A bedtime
// after midnight is past 1440 (1:00am = 1500); the day ends at 4am (1680).
// Days you haven't moved use your usual times.
// ================================================================

let calSleepPreview = null;   // { date, wake, bed } while dragging
const SLEEP_DEFAULT = { wake: 6 * 60, bed: 22 * 60 + 30 };
const SLEEP_MIN_WAKE = 4 * 60, SLEEP_MAX_BED = 28 * 60, SLEEP_GAP = 30;

function clampSleep(wake, bed) {
    wake = Math.round(Number(wake));
    bed = Math.round(Number(bed));
    if (!isFinite(wake)) wake = SLEEP_DEFAULT.wake;
    if (!isFinite(bed)) bed = SLEEP_DEFAULT.bed;
    wake = Math.max(SLEEP_MIN_WAKE, Math.min(wake, SLEEP_MAX_BED - SLEEP_GAP));
    bed = Math.max(wake + SLEEP_GAP, Math.min(bed, SLEEP_MAX_BED));
    return { wake, bed };
}

function normalizeSleepState(s) {
    const out = {};
    Object.entries(s && typeof s === 'object' ? s : {}).forEach(([uid, p]) => {
        if (!p || typeof p !== 'object') return;
        const days = {};
        Object.entries(p.days || {}).forEach(([d, v]) => {
            if (/^\d{4}-\d{2}-\d{2}$/.test(d) && v) days[d] = clampSleep(v.wake, v.bed);
        });
        out[uid] = { usual: clampSleep(p.usual?.wake ?? SLEEP_DEFAULT.wake, p.usual?.bed ?? SLEEP_DEFAULT.bed), days };
    });
    return out;
}

// The earlier "in bed by / wake up" settings, as the new format
function sleepFromOldSettings(old) {
    if (!old || typeof old !== 'object' || (!old.bed && !old.wake)) return null;
    const bedMin = t => { const m = timeToMinutes(t); return m < 12 * 60 ? m + DAY_MIN : m; };
    const usual = clampSleep(old.wake ? timeToMinutes(old.wake) : SLEEP_DEFAULT.wake, old.bed ? bedMin(old.bed) : SLEEP_DEFAULT.bed);
    const days = {};
    Object.entries(old.nights || {}).forEach(([night, n]) => {
        if (!n || n.off || !n.bed || !n.wake) return;
        const next = calAddDays(night, 1);
        days[night] = clampSleep((days[night] || usual).wake, bedMin(n.bed));
        days[next] = clampSleep(timeToMinutes(n.wake), (days[next] || usual).bed);
    });
    return { usual, days };
}

// Your sleep (read only; nothing is created until you change something)
function mySleep() {
    const all = calData().sleep || {};
    return all[calMe().uid] || { usual: { ...SLEEP_DEFAULT }, days: {} };
}

function mySleepForWrite() {
    const d = calData();
    if (!d.sleep || typeof d.sleep !== 'object') d.sleep = {};
    const uid = calMe().uid;
    if (!d.sleep[uid]) d.sleep[uid] = { usual: { ...SLEEP_DEFAULT }, days: {} };
    return d.sleep[uid];
}

// Get-up and bedtime for one day
function calSleepFor(date) {
    if (calSleepPreview && calSleepPreview.date === date) return { ...calSleepPreview, custom: true };
    const s = mySleep();
    const own = s.days[date];
    return own ? { wake: own.wake, bed: own.bed, custom: true } : { wake: s.usual.wake, bed: s.usual.bed, custom: false };
}

// That night's sleep: bedtime on `date` to get-up time the next day
function calSleepLength(date) {
    return DAY_MIN + calSleepFor(calAddDays(date, 1)).wake - calSleepFor(date).bed;
}

function setSleepDay(date, wake, bed) {
    calPushUndo();
    const s = mySleepForWrite();
    const v = clampSleep(wake, bed);
    if (v.wake === s.usual.wake && v.bed === s.usual.bed) delete s.days[date];
    else s.days[date] = v;
    updateUI();
}

function resetSleepDay(date) {
    calPushUndo();
    delete mySleepForWrite().days[date];
    calCloseSleepEditor();
    updateUI();
}

// Make one day's times the usual for every day
function makeSleepUsual(date) {
    calPushUndo();
    const s = mySleepForWrite();
    s.usual = clampSleep(calSleepFor(date).wake, calSleepFor(date).bed);
    delete s.days[date];
    calCloseSleepEditor();
    updateUI();
}

// From the Sleep card: 'HH:MM'
function setUsualSleep(field, value) {
    if (!value) return;
    calPushUndo();
    const s = mySleepForWrite();
    let m = timeToMinutes(value);
    if (field === 'bed' && m < 12 * 60) m += DAY_MIN;   // after midnight
    s.usual = clampSleep(field === 'wake' ? m : s.usual.wake, field === 'bed' ? m : s.usual.bed);
    updateUI();
}

// Sleep entries made in an earlier version (the Sleep category)
function oldSleepEvents() {
    return calData().events.filter(e => e.group === 'sleep' && calIsMine(e));
}

function removeOldSleepEvents() {
    const old = oldSleepEvents();
    if (!old.length) return;
    calPushUndo();
    calData().events = calData().events.filter(e => !(e.group === 'sleep' && calIsMine(e)));
    updateUI();
}

// ----------------------------------------------------------------
// The Sleep card (usual times)
// ----------------------------------------------------------------

function renderSleepCard() {
    const box = document.getElementById('calSleepCard');
    if (!box) return;
    const u = mySleep().usual;
    const t = m => minutesToTime(m % DAY_MIN);
    const old = oldSleepEvents();
    box.innerHTML = `
        <div class="sleep-usual">
            <label>Get up <input type="time" step="900" value="${t(u.wake)}" onchange="setUsualSleep('wake', this.value)" /></label>
            <label>Bed <input type="time" step="900" value="${t(u.bed)}" onchange="setUsualSleep('bed', this.value)" /></label>
            <span class="sleep-len">${calDuration(DAY_MIN + u.wake - u.bed)}</span>
        </div>
        <div class="cal-time-note">Usual times. Drag the bars on any day to change that day.</div>
        ${old.length ? `<div class="sleep-old">${old.length} sleep entr${old.length === 1 ? 'y' : 'ies'} from before.
            <button class="link-btn" onclick="removeOldSleepEvents()">Remove</button></div>` : ''}`;
}

// ----------------------------------------------------------------
// Click a bar: type an exact time, reset, or make it usual
// ----------------------------------------------------------------

function calOpenSleepEditor(date, kind, x, y) {
    calCloseEditor(true);
    let ed = document.getElementById('sleepEditor');
    if (!ed) {
        ed = document.createElement('div');
        ed.id = 'sleepEditor';
        ed.className = 'cal-editor sleep-editor';
        document.body.appendChild(ed);
        document.addEventListener('pointerdown', e => {
            if (ed.style.display === 'block' && !e.target.closest('#sleepEditor')) calCloseSleepEditor();
        });
    }
    const sl = calSleepFor(date);
    const day = parseLocalDate(date).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
    ed.innerHTML = `
        <div class="sleep-ed-title">${day}</div>
        <div class="cal-ed-row">
            <label class="sleep-ed-field">Get up<input type="time" step="900" id="sleepEdWake" value="${minutesToTime(sl.wake % DAY_MIN)}" /></label>
            <label class="sleep-ed-field">Bed<input type="time" step="900" id="sleepEdBed" value="${minutesToTime(sl.bed % DAY_MIN)}" /></label>
        </div>
        <div class="cal-ed-next">${calDuration(calSleepLength(date))} sleep that night</div>
        <div class="cal-ed-actions">
            ${sl.custom ? `<button class="btn btn-outline btn-sm" onclick="resetSleepDay('${date}')">Back to usual</button>` : ''}
            <button class="btn btn-outline btn-sm" onclick="makeSleepUsual('${date}')">Make usual</button>
            <button class="btn btn-primary btn-sm" onclick="calCloseSleepEditor()">Done</button>
        </div>`;
    ed.style.display = 'block';
    const apply = () => {
        const w = document.getElementById('sleepEdWake').value, b = document.getElementById('sleepEdBed').value;
        if (!w || !b) return;
        let bed = timeToMinutes(b);
        if (bed < 12 * 60) bed += DAY_MIN;
        setSleepDay(date, timeToMinutes(w), bed);
        const len = ed.querySelector('.cal-ed-next');
        if (len) len.textContent = `${calDuration(calSleepLength(date))} sleep that night`;
    };
    ['sleepEdWake', 'sleepEdBed'].forEach(id => {
        const el = document.getElementById(id);
        el.addEventListener('change', apply);
        el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); calCloseSleepEditor(); } });
    });
    const focus = document.getElementById(kind === 'bed' ? 'sleepEdBed' : 'sleepEdWake');
    if (focus) focus.focus();
    if (window.innerWidth <= 600) { ed.classList.add('sheet'); return; }
    ed.classList.remove('sheet');
    const w = 280, h = ed.offsetHeight || 180;
    ed.style.left = Math.max(8, Math.min((x || window.innerWidth / 2) + 10, window.innerWidth - w - 8)) + 'px';
    ed.style.top = Math.max(8, Math.min((y || 120) - 20, window.innerHeight - h - 8)) + 'px';
}

function calCloseSleepEditor() {
    const ed = typeof document !== 'undefined' && document.getElementById ? document.getElementById('sleepEditor') : null;
    if (ed) ed.style.display = 'none';
}
