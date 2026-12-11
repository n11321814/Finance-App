(globalThis.APP_FILES = globalThis.APP_FILES || {})['sleep.js'] = '20261211-233852';
// ================================================================
// SLEEP - your usual "in bed by" and "wake up" times, shown on the
// calendar every night. Change one night by dragging the top (bedtime)
// or bottom (wake) edge, or click its label. Saved as
// appData.sleep = { bed: '22:30', wake: '06:30',
//                   nights: { 'YYYY-MM-DD': { bed, wake } | { off: true } } }
// where a night is keyed by the date of the evening.
// ================================================================

let calSleepPreview = null;   // { night, bed, wake } while dragging

function normalizeSleep(s) {
    const t = v => (typeof v === 'string' && /^\d{2}:\d{2}$/.test(v) ? v : '');
    const out = { bed: t(s?.bed), wake: t(s?.wake), nights: {} };
    Object.entries(s?.nights || {}).forEach(([d, n]) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !n) return;
        if (n.off) out.nights[d] = { off: true };
        else if (t(n.bed) && t(n.wake)) out.nights[d] = { bed: n.bed, wake: n.wake };
    });
    return out;
}

function getSleep() {
    if (!appData.sleep || typeof appData.sleep !== 'object' || !('nights' in appData.sleep)) appData.sleep = normalizeSleep(appData.sleep);
    return appData.sleep;
}

// Bed and wake as minutes from the start of the evening's date. A bedtime
// before noon is after midnight; waking is always the next morning.
function sleepMinutes(bed, wake) {
    let b = timeToMinutes(bed);
    if (b < 12 * 60) b += DAY_MIN;
    let w = timeToMinutes(wake) + DAY_MIN;
    if (w <= b) w += DAY_MIN;
    return { bedMin: b, wakeMin: w };
}

// The plan for one night, or null if there isn't one
function calSleepNight(night) {
    if (calSleepPreview && calSleepPreview.night === night) {
        return { night, bed: calSleepPreview.bed, wake: calSleepPreview.wake, custom: true, ...sleepMinutes(calSleepPreview.bed, calSleepPreview.wake) };
    }
    const s = getSleep();
    const own = s.nights[night];
    if (own && own.off) return null;
    const bed = own ? own.bed : s.bed, wake = own ? own.wake : s.wake;
    if (!bed || !wake) return null;
    return { night, bed, wake, custom: !!own, ...sleepMinutes(bed, wake) };
}

function setUsualSleep(field, value) {
    const s = getSleep();
    s[field] = value || '';
    updateUI();
}

function setNightSleep(night, bed, wake) {
    calPushUndo();
    const s = getSleep();
    if (bed === s.bed && wake === s.wake) delete s.nights[night];
    else s.nights[night] = { bed, wake };
    updateUI();
}

function resetNightSleep(night) {
    calPushUndo();
    delete getSleep().nights[night];
    calCloseSleepEditor();
    updateUI();
}

function skipNightSleep(night) {
    calPushUndo();
    getSleep().nights[night] = { off: true };
    calCloseSleepEditor();
    updateUI();
}

// Make one night's times the usual for every night
function useNightAsUsual(night) {
    const n = calSleepNight(night);
    if (!n) return;
    calPushUndo();
    const s = getSleep();
    s.bed = n.bed;
    s.wake = n.wake;
    delete s.nights[night];
    calCloseSleepEditor();
    updateUI();
}

// Only recent nights need keeping
function pruneSleepNights(keepFrom) {
    const s = getSleep();
    Object.keys(s.nights).forEach(d => { if (d < keepFrom) delete s.nights[d]; });
}

// Sleep events from the earlier version (events in the Sleep group)
function oldSleepEvents() {
    return (appData.events || []).filter(e => e.group === 'sleep');
}

function removeOldSleepEvents() {
    const old = oldSleepEvents();
    if (!old.length) return;
    calPushUndo();
    const s = getSleep();
    // Take the usual times from a repeating one if none are set yet
    const rep = old.find(e => isRecurring(e));
    if (rep && (!s.bed || !s.wake)) { s.bed = rep.startTime; s.wake = rep.endTime; }
    appData.events = appData.events.filter(e => e.group !== 'sleep');
    updateUI();
}

// ----------------------------------------------------------------
// The Sleep card (usual times)
// ----------------------------------------------------------------

function renderSleepCard() {
    const box = document.getElementById('calSleepCard');
    if (!box) return;
    const s = getSleep();
    const len = s.bed && s.wake ? (({ bedMin, wakeMin }) => wakeMin - bedMin)(sleepMinutes(s.bed, s.wake)) : 0;
    const old = oldSleepEvents();
    box.innerHTML = `
        <div class="sleep-usual">
            <label>In bed by <input type="time" step="900" value="${s.bed}" onchange="setUsualSleep('bed', this.value)" /></label>
            <label>Wake up <input type="time" step="900" value="${s.wake}" onchange="setUsualSleep('wake', this.value)" /></label>
            <span class="sleep-len">${len ? calDuration(len) + ' a night' : ''}</span>
        </div>
        <div class="cal-time-note">${s.bed && s.wake
            ? 'Shown every night. Drag a night’s top or bottom edge on the calendar to change just that night, or click its label.'
            : 'Set your usual times and they show on the calendar every night.'}</div>
        ${old.length ? `<div class="sleep-old">You have ${old.length} sleep event${old.length === 1 ? '' : 's'} from before.
            <button class="link-btn" onclick="removeOldSleepEvents()">Remove ${old.length === 1 ? 'it' : 'them'}</button></div>` : ''}`;
}

// ----------------------------------------------------------------
// One night's editor
// ----------------------------------------------------------------

function calOpenSleepEditor(night, x, y) {
    calCloseEditor(true);
    const n = calSleepNight(night) || { bed: getSleep().bed || '22:00', wake: getSleep().wake || '06:00', custom: false };
    let ed = document.getElementById('sleepEditor');
    if (!ed) {
        ed = document.createElement('div');
        ed.id = 'sleepEditor';
        ed.className = 'cal-editor sleep-editor';
        document.body.appendChild(ed);
        document.addEventListener('pointerdown', e => {
            if (ed.style.display === 'block' && !e.target.closest('#sleepEditor') && !e.target.closest('.sleep-label')) calCloseSleepEditor();
        });
    }
    const d = parseLocalDate(night);
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    const day = x => x.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
    ed.innerHTML = `
        <div class="sleep-ed-title">Night of ${day(d)}</div>
        <div class="cal-ed-row">
            <label class="sleep-ed-field">In bed by<input type="time" step="900" id="sleepEdBed" value="${n.bed}" /></label>
            <label class="sleep-ed-field">Wake ${day(next)}<input type="time" step="900" id="sleepEdWake" value="${n.wake}" /></label>
        </div>
        <div class="cal-ed-next" id="sleepEdLen"></div>
        <div class="cal-ed-actions">
            ${n.custom ? `<button class="btn btn-outline btn-sm" onclick="resetNightSleep('${night}')">Back to usual</button>` : ''}
            <button class="btn btn-outline btn-sm" onclick="useNightAsUsual('${night}')" title="Use these times every night">Make usual</button>
            <button class="btn btn-outline btn-sm cal-del" onclick="skipNightSleep('${night}')">No plan this night</button>
            <button class="btn btn-primary btn-sm" onclick="calCloseSleepEditor()">Done</button>
        </div>`;
    ed.style.display = 'block';
    const apply = () => {
        const bed = document.getElementById('sleepEdBed').value, wake = document.getElementById('sleepEdWake').value;
        if (!bed || !wake) return;
        const { bedMin, wakeMin } = sleepMinutes(bed, wake);
        document.getElementById('sleepEdLen').textContent = calDuration(wakeMin - bedMin) + ' asleep';
        setNightSleep(night, bed, wake);
    };
    ['sleepEdBed', 'sleepEdWake'].forEach(id => {
        const el = document.getElementById(id);
        el.addEventListener('change', apply);
        el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); calCloseSleepEditor(); } });
    });
    const { bedMin, wakeMin } = sleepMinutes(n.bed, n.wake);
    document.getElementById('sleepEdLen').textContent = calDuration(wakeMin - bedMin) + ' asleep';
    if (window.innerWidth <= 600) { ed.classList.add('sheet'); return; }
    ed.classList.remove('sheet');
    const w = 300, h = ed.offsetHeight || 200;
    ed.style.left = Math.max(8, Math.min((x || window.innerWidth / 2) + 10, window.innerWidth - w - 8)) + 'px';
    ed.style.top = Math.max(8, Math.min((y || 120) - 20, window.innerHeight - h - 8)) + 'px';
}

function calCloseSleepEditor() {
    const ed = document.getElementById('sleepEditor');
    if (ed) ed.style.display = 'none';
}
