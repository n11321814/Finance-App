(globalThis.APP_FILES = globalThis.APP_FILES || {})['calendar.js'] = '20261221-235539';
// ================================================================
// CALENDAR - a shared week view you set up by dragging.
//   Drag on empty space      create an event (then type its title)
//   Click an event           edit it (colour, travel, repeat, lock)
//   Drag an event            move it to another day or time
//   Drag its top or bottom   change its length
//   Alt + drag               drop a copy
//   Ctrl+C / Ctrl+V          copy, then paste where the mouse is
//   Ctrl+Z                   undo
// Each day runs 4am to 4am, so a late night stays in its own day.
// Everything snaps to 15 minutes. Dragging or resizing one week of a
// repeating event changes only that week.
//
// The calendar is shared with the people Shopping is shared with
// (see shared-calendar.js). Everyone can see every entry; an entry
// someone else made is locked until they unlock it.
// ================================================================

let calendarWeekOffset = 0;

const DAY_MIN = 24 * 60;
const CAL_DAY_OFFSET = 4 * 60;     // each day column starts at 4am
const CAL_SNAP = 15;
const CAL_MAX_LANES_ONE = 3, CAL_MAX_LANES_TOGETHER = 4;
function calMaxLanes() { return calTogether() ? CAL_MAX_LANES_TOGETHER : CAL_MAX_LANES_ONE; }
let calPx = 0.9;                   // pixels per minute, set to fit the screen

// Colours offered for categories (no pinks; green/amber/red are for status)
const CAL_PALETTE = ['#3b82f6', '#0ea5e9', '#22d3ee', '#14b8a6', '#00d9a3', '#6366f1',
    '#8b5cf6', '#a855f7', '#facc15', '#fb923c', '#64748b', '#b45309'];

// Selected occurrence { id, date }, copied event, last spot pointed at
// in the grid { date, min } (min from the start of date, may pass 24:00),
// and the undo history.
let calSelected = null;
let calClipboard = null;
let calTarget = null;
let calUndoStack = [];
let calEditing = null;   // { id, date, isNew }
let calScrolledOnce = false;
// Which calendar you're looking at when it's shared: 'mine', 'partner'
// or 'together'. Remembered on this device.
let calView = (() => { try { return localStorage.getItem('calView') || 'together'; } catch (e) { return 'together'; } })();
// While previewing the app as your partner sees it: { uid, name }
let calPreviewAs = null;
// In the together view each person has one colour on everything
const CAL_OWNER_COLOUR = '#3b82f6', CAL_PARTNER_COLOUR = '#ec4899';

// ----------------------------------------------------------------
// Where the calendar lives: the shared document when it's syncing,
// otherwise this year's data (before sign-in, and in tests).
// ----------------------------------------------------------------

const calLocal = {
    get events() { return appData.events || (appData.events = []); },
    set events(v) { appData.events = v; },
    get groups() {
        if (!Array.isArray(appData.calendarGroups)) appData.calendarGroups = normalizeCalendarGroups(null, appData.events);
        return appData.calendarGroups;
    },
    set groups(v) { appData.calendarGroups = v; },
    get sleep() { return appData.calSleep || (appData.calSleep = {}); },
    set sleep(v) { appData.calSleep = v; }
};

function calData() {
    return (typeof calSync !== 'undefined' && calSync.state) ? calSync.state : calLocal;
}

// Who's signed in
function calRealMe() {
    const u = typeof signedInUser !== 'undefined' ? signedInUser : null;
    return u ? { uid: u.uid, name: u.name || u.email || 'You' } : { uid: 'me', name: 'You' };
}

// Who the calendar is being shown for (your partner while previewing)
function calMe() {
    return calPreviewAs || calRealMe();
}

// The owner of the shared calendar (entries with no maker are theirs)
function calOwnerUid() {
    return (typeof calSync !== 'undefined' && calSync.owner) || calRealMe().uid;
}

function calPersonOf(ev) {
    return ev?.createdBy?.uid || calOwnerUid();
}

// Everyone with entries or sleep in the calendar
function calPeople() {
    const map = new Map();
    const add = (uid, name) => {
        if (!uid) return;
        const p = map.get(uid);
        if (!p) map.set(uid, { uid, name: name || '' });
        else if (name && !p.name) p.name = name;
    };
    const owner = calOwnerUid(), real = calRealMe();
    add(owner, owner === real.uid ? real.name : (typeof shopSync !== 'undefined' ? shopSync.ownerName : ''));
    add(real.uid, real.name);
    calData().events.forEach(e => e.createdBy && add(e.createdBy.uid, e.createdBy.name));
    Object.keys(calData().sleep || {}).forEach(u => add(u, ''));
    return [...map.values()];
}

// The other person, from the point of view of whoever it's shown for
function calPartner() {
    const me = calMe().uid;
    const other = calPeople().find(p => p.uid !== me);
    const email = typeof shopSync !== 'undefined' && !calSync.member ? (shopSync.members[0] || '') : '';
    const fallback = email ? email.split('@')[0] : 'Partner';
    return other ? { uid: other.uid, name: other.name || fallback } : { uid: 'partner', name: fallback };
}

function calFirstName(name) {
    return String(name || '').trim().split(/[\s@]+/)[0] || 'Partner';
}

function calPersonColour(uid) {
    return uid === calOwnerUid() ? CAL_OWNER_COLOUR : CAL_PARTNER_COLOUR;
}

// The view in use (always everything when nothing's shared)
function calViewNow() {
    return calIsShared() ? calView : 'mine';
}

function calTogether() {
    return calViewNow() === 'together';
}

// Is this entry in the current view?
function calShows(ev) {
    if (!calIsShared()) return true;
    const v = calViewNow();
    return v === 'together' || (v === 'mine' ? calIsMine(ev) : !calIsMine(ev));
}

// Whose sleep bars the current view shows
function calViewSleepUids() {
    const v = calViewNow();
    if (v === 'mine') return [calMe().uid];
    if (v === 'partner') return [calPartner().uid];
    return [calMe().uid, calPartner().uid];
}

// Whose numbers the summary and metrics show
function calSubject() {
    return calViewNow() === 'partner' ? calPartner() : calMe();
}

function calSetView(v) {
    calView = v;
    try { localStorage.setItem('calView', v); } catch (e) {}
    calCloseEditor(true);
    renderCalendar();
    renderTimeSummary();
    renderCalMetrics();
}

// Nothing can be changed while previewing as your partner
function calReadOnly() {
    if (!calPreviewAs) return false;
    setStatus('Preview only: leave "View as" to make changes', 'error');
    return true;
}

// Shared with someone (or viewing someone else's)?
function calIsShared() {
    return !!calPreviewAs || (typeof calSync !== 'undefined' && !!calSync.owner && (calSync.member || (typeof shopSync !== 'undefined' && shopSync.members.length > 0)));
}

function calIsMine(ev) {
    return calPersonOf(ev) === calMe().uid;
}

// You can change your own entries, and anyone's they've unlocked.
// (While previewing this shows the locks as your partner sees them;
// the changes themselves are blocked separately.)
function calCanEdit(ev) {
    return !!ev && (calIsMine(ev) || !!ev.unlocked);
}

// Stop a change to someone else's locked entry, with a reason
function calGuard(ev) {
    if (calPreviewAs) { calReadOnly(); return false; }
    if (calCanEdit(ev)) return true;
    setStatus(`Locked: ${ev.createdBy?.name || 'they'} needs to unlock "${ev.title}" first`, 'error');
    return false;
}

function calStamp(ev) {
    ev.updatedBy = calMe();
    ev.updatedAt = Date.now();
}

function calInitials(name) {
    return String(name || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
}

function calAgo(ms) {
    if (!ms) return '';
    const d = new Date(ms), now = new Date();
    const mins = Math.round((now - d) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    if (mins < 24 * 60 && d.getDate() === now.getDate()) return `${Math.round(mins / 60)}h ago`;
    return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) + ' ' +
        d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
}

// ----------------------------------------------------------------
// Time helpers
// ----------------------------------------------------------------

function timeToMinutes(t) {
    const [h, m] = String(t || '0:0').split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
}

function minutesToTime(min) {
    const m = Math.max(0, Math.min(DAY_MIN, Math.round(min)));
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// Start and end of an event in minutes from the start of its date. An end
// at or before the start means it runs into the next day.
function calSpan(ev) {
    const s = timeToMinutes(ev.startTime);
    let e = timeToMinutes(ev.endTime);
    if (e <= s) e += DAY_MIN;
    return { s, e };
}

// Kept for older callers: end minutes where 00:00 means midnight
function endTimeToMinutes(t) {
    const m = timeToMinutes(t);
    return m === 0 ? DAY_MIN : m;
}

function calTimeLabel(min) {
    const h = Math.floor(((min % DAY_MIN) + DAY_MIN) % DAY_MIN / 60), m = ((min % 60) + 60) % 60;
    const hr = h % 12 === 0 ? 12 : h % 12;
    return `${hr}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
}

function calDuration(min) {
    const h = Math.floor(min / 60), m = min % 60;
    return h ? `${h}h${m ? ' ' + m + 'm' : ''}` : `${m}m`;
}

function calSnap(min) {
    return Math.round(min / CAL_SNAP) * CAL_SNAP;
}

function daysBetween(a, b) {
    const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((utcB - utcA) / 86400000);
}

function calDayDiff(isoA, isoB) {
    return daysBetween(parseLocalDate(isoA), parseLocalDate(isoB));
}

function daysInMonth(year, month) {
    return new Date(year, month + 1, 0).getDate();
}

function calAddDays(iso, n) {
    const d = parseLocalDate(iso);
    return toLocalISODate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
}

// The day a moment belongs to in the 4am-4am view
function calViewDay(date = new Date()) {
    const d = new Date(date.getTime() - CAL_DAY_OFFSET * 60000);
    return toLocalISODate(d);
}

// ----------------------------------------------------------------
// Categories (colour groups). Travel and Sleep always exist.
// ----------------------------------------------------------------

function calGroups() {
    const d = calData();
    if (!Array.isArray(d.groups)) d.groups = normalizeCalendarGroups(null, d.events);
    return d.groups;
}

function calGroup(id) {
    return calGroups().find(g => g.id === id) || null;
}

function calGroupColour(id) {
    const g = calGroup(id);
    return g ? g.colour : '#00d9a3';
}

// Dark text on light colours, white on dark ones
function calTextColour(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) > 140 ? '#0a0a0a' : '#ffffff';
}

function addCalendarGroup() {
    if (calReadOnly()) return null;
    const input = document.getElementById('calNewGroup');
    const name = (input?.value || '').trim();
    if (!name) return;
    const used = new Set(calGroups().map(g => g.colour));
    const colour = CAL_PALETTE.find(c => !used.has(c)) || CAL_PALETTE[calGroups().length % CAL_PALETTE.length];
    calGroups().push({ id: genId(), name, colour });
    input.value = '';
    updateUI();
}

function renameCalendarGroup(id, name) {
    if (calReadOnly()) return null;
    const g = calGroup(id);
    if (g && name.trim()) g.name = name.trim().slice(0, 30);
    updateUI();
}

function setCalendarGroupColour(id, colour) {
    if (calReadOnly()) return null;
    const g = calGroup(id);
    if (g && /^#[0-9a-f]{6}$/i.test(colour)) g.colour = colour;
    calClosePalette();
    updateUI();
}

// Older name: step to the next colour
function cycleCalendarGroupColour(id) {
    const g = calGroup(id);
    if (!g) return;
    const i = CAL_PALETTE.indexOf(g.colour);
    setCalendarGroupColour(id, CAL_PALETTE[(i + 1) % CAL_PALETTE.length]);
}

function deleteCalendarGroup(id) {
    if (calReadOnly()) return null;
    if (id === 'travel' || id === 'sleep') return;
    const g = calGroup(id);
    const used = calData().events.filter(e => e.group === id).length;
    if (used && !confirm(`Remove "${g?.name}"? ${used} entr${used === 1 ? 'y' : 'ies'} will lose ${used === 1 ? 'its' : 'their'} colour.`)) return;
    calData().groups = calGroups().filter(x => x.id !== id);
    calData().events.forEach(e => { if (e.group === id) e.group = ''; });
    updateUI();
}

// Colour wheel next to a category's swatch: any colour. Hue goes round
// the wheel, strength out from the middle, brightness on the slider.
function hexToHsv(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

function hsvToHex(h, s, v) {
    const f = n => {
        const k = (n + h / 60) % 6;
        return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
    };
    return '#' + [f(5), f(3), f(1)].map(x => x.toString(16).padStart(2, '0')).join('');
}

function calOpenPalette(id, btn) {
    if (calReadOnly()) return;
    calClosePalette();
    const g = calGroup(id);
    if (!g) return;
    const pop = document.createElement('div');
    pop.id = 'calPalette';
    pop.className = 'cal-palette cal-wheel';
    const SIZE = 168, R = SIZE / 2;
    pop.innerHTML = `
        <canvas width="${SIZE}" height="${SIZE}" class="cw-canvas"></canvas>
        <input type="range" class="cw-value" min="15" max="100" title="Brightness" />
        <div class="cw-row">
            <span class="cw-preview"></span>
            <input type="text" class="cw-hex" maxlength="7" spellcheck="false" />
            <button class="btn btn-primary btn-sm cw-done">Done</button>
        </div>
        <div class="cw-swatches">${CAL_PALETTE.map(c => `<button class="cal-palette-swatch" style="--c:${c}" data-c="${c}" title="${c}"></button>`).join('')}</div>`;
    document.body.appendChild(pop);
    const canvas = pop.querySelector('canvas'), ctx = canvas.getContext('2d');
    const slider = pop.querySelector('.cw-value'), hexIn = pop.querySelector('.cw-hex'), preview = pop.querySelector('.cw-preview');
    let hsv = hexToHsv(g.colour);
    slider.value = Math.round(hsv.v * 100);

    const draw = () => {
        const img = ctx.createImageData(SIZE, SIZE);
        for (let yy = 0; yy < SIZE; yy++) for (let xx = 0; xx < SIZE; xx++) {
            const dx = xx - R + 0.5, dy = yy - R + 0.5, r = Math.hypot(dx, dy);
            const i = (yy * SIZE + xx) * 4;
            if (r > R) { img.data[i + 3] = 0; continue; }
            const hex = hsvToHex((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, Math.min(1, r / R), hsv.v);
            const n = parseInt(hex.slice(1), 16);
            img.data[i] = (n >> 16) & 255; img.data[i + 1] = (n >> 8) & 255; img.data[i + 2] = n & 255;
            img.data[i + 3] = r > R - 1 ? Math.round(255 * (R - r)) : 255;
        }
        ctx.putImageData(img, 0, 0);
        // Marker for the chosen colour
        const a = hsv.h * Math.PI / 180, mr = hsv.s * R;
        ctx.beginPath();
        ctx.arc(R + Math.cos(a) * mr, R + Math.sin(a) * mr, 6, 0, Math.PI * 2);
        ctx.lineWidth = 2; ctx.strokeStyle = hsv.v > 0.6 ? '#000' : '#fff'; ctx.stroke();
        const hex = hsvToHex(hsv.h, hsv.s, hsv.v);
        preview.style.background = hex;
        if (document.activeElement !== hexIn) hexIn.value = hex;
    };
    const commit = () => { const hex = hsvToHex(hsv.h, hsv.s, hsv.v); g.colour = hex; btn.style.background = hex; };
    const pick = e => {
        const r = canvas.getBoundingClientRect();
        const dx = e.clientX - r.left - R, dy = e.clientY - r.top - R;
        hsv.h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
        hsv.s = Math.min(1, Math.hypot(dx, dy) / R);
        draw();
    };
    canvas.addEventListener('pointerdown', e => {
        canvas.setPointerCapture(e.pointerId);
        pick(e);
        const move = ev => pick(ev);
        const up = () => { canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerup', up); commit(); };
        canvas.addEventListener('pointermove', move);
        canvas.addEventListener('pointerup', up);
    });
    slider.addEventListener('input', () => { hsv.v = slider.value / 100; draw(); });
    slider.addEventListener('change', commit);
    hexIn.addEventListener('input', () => {
        const v = hexIn.value.trim();
        if (/^#?[0-9a-f]{6}$/i.test(v)) { hsv = hexToHsv(v.startsWith('#') ? v : '#' + v); slider.value = Math.round(hsv.v * 100); draw(); commit(); }
    });
    hexIn.addEventListener('keydown', e => { if (e.key === 'Enter') setCalendarGroupColour(id, hsvToHex(hsv.h, hsv.s, hsv.v)); });
    pop.querySelectorAll('.cal-palette-swatch').forEach(b => b.addEventListener('click', () => {
        hsv = hexToHsv(b.dataset.c); slider.value = Math.round(hsv.v * 100); draw(); commit();
    }));
    pop.querySelector('.cw-done').addEventListener('click', () => setCalendarGroupColour(id, hsvToHex(hsv.h, hsv.s, hsv.v)));
    draw();
    const r = btn.getBoundingClientRect();
    const top = r.bottom + 6 + pop.offsetHeight > window.innerHeight ? Math.max(8, r.top - pop.offsetHeight - 6) : r.bottom + 6;
    pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8)) + 'px';
    pop.style.top = top + 'px';
}

function calClosePalette() {
    const p = typeof document !== 'undefined' && document.getElementById ? document.getElementById('calPalette') : null;
    if (p && p.remove) p.remove();
}

// ----------------------------------------------------------------
// Which days an event lands on
// ----------------------------------------------------------------

function isRecurring(ev) {
    return !!ev.recurrence && ev.recurrence !== 'none';
}

// Does the event start on this date?
function eventOccursOn(event, day) {
    const origin = parseLocalDate(event.date);
    if (!origin || isNaN(origin.getTime())) return false;
    if (day < origin) return false;
    if (event.recurrenceEnd && day > parseLocalDate(event.recurrenceEnd)) return false;
    if ((event.skip || []).includes(toLocalISODate(day))) return false;

    const diffDays = daysBetween(origin, day);
    switch (event.recurrence) {
        case 'daily': return true;
        case 'weekdays': return day.getDay() >= 1 && day.getDay() <= 5;
        case 'weekly': return diffDays % 7 === 0;
        case 'fortnightly': return diffDays % 14 === 0;
        case 'monthly':
            return day.getDate() === Math.min(origin.getDate(), daysInMonth(day.getFullYear(), day.getMonth()));
        case 'yearly':
            return day.getDate() === origin.getDate() && day.getMonth() === origin.getMonth();
        default:
            return diffDays === 0;
    }
}

function getEventsForDay(day) {
    return calData().events.filter(e => eventOccursOn(e, day));
}

// Everything to draw (or count) in one day column, 4am to 4am: event
// pieces, travel pieces and sleep. Minutes are from 4am that day
// (0 to 1440). With { person } it's just that person's entries and
// sleep; otherwise whatever the current view shows (the together view
// draws sleep as bars only, so there's no shading).
function calDayPieces(day, opts = {}) {
    const iso = toLocalISODate(day);
    const pieces = [];
    const show = opts.person ? (ev => calPersonOf(ev) === opts.person) : calShows;
    const sleepUids = opts.person ? [opts.person] : (calTogether() ? [] : calViewSleepUids());
    const clip = (a, b) => [Math.max(0, a), Math.min(DAY_MIN, b)];
    for (let k = -1; k <= 1; k++) {
        const occDay = new Date(day.getFullYear(), day.getMonth(), day.getDate() + k);
        const occ = toLocalISODate(occDay);
        const off = k * DAY_MIN - CAL_DAY_OFFSET;   // event minutes -> this column
        calData().events.forEach(ev => {
            if (!show(ev)) return;
            if (!eventOccursOn(ev, occDay)) return;
            const { s, e } = calSpan(ev);
            const [a, b] = clip(s + off, e + off);
            if (b > a) pieces.push({ kind: 'event', ev, occ, start: a, end: b, realStart: a === s + off, realEnd: b === e + off });
            if (ev.travelBefore) {
                const [ta, tb] = clip(s - ev.travelBefore + off, s + off);
                if (tb > ta) pieces.push({ kind: 'travel', ev, occ, start: ta, end: tb, side: 'before' });
            }
            if (ev.travelAfter) {
                const [ta, tb] = clip(e + off, e + ev.travelAfter + off);
                if (tb > ta) pieces.push({ kind: 'travel', ev, occ, start: ta, end: tb, side: 'after' });
            }
        });
    }
    // Sleep: until getting up, and from bedtime to 4am
    if (typeof calSleepFor === 'function') sleepUids.forEach(uid => {
        const sl = calSleepFor(iso, uid);
        if (sl.wake > CAL_DAY_OFFSET) pieces.push({ kind: 'sleep', part: 'morning', start: 0, end: sl.wake - CAL_DAY_OFFSET, sleep: sl, uid });
        if (sl.bed < DAY_MIN + CAL_DAY_OFFSET) pieces.push({ kind: 'sleep', part: 'night', start: sl.bed - CAL_DAY_OFFSET, end: DAY_MIN, sleep: sl, uid });
    });
    return pieces.map(p => ({ ...p, day: iso }));
}

function getWeekStart(offset) {
    const today = parseLocalDate(calViewDay());
    const dow = (today.getDay() + 6) % 7;
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() - dow + offset * 7);
}

function calFindEvent(id) {
    return calData().events.find(e => e.id === id);
}

// ----------------------------------------------------------------
// Changes (all go through here so they can be undone)
// ----------------------------------------------------------------

function calPushUndo() {
    const d = calData();
    calUndoStack.push(JSON.stringify({ events: d.events, groups: d.groups, sleep: d.sleep }));
    if (calUndoStack.length > 40) calUndoStack.shift();
}

function calUndo() {
    if (calReadOnly()) return null;
    if (!calUndoStack.length) { setStatus('Nothing to undo', 'error'); return; }
    const snap = JSON.parse(calUndoStack.pop());
    const d = calData();
    d.events = snap.events;
    if (snap.groups) d.groups = snap.groups;
    if (snap.sleep) d.sleep = snap.sleep;
    calSelected = null;
    calCloseEditor(true);
    updateUI();
    setStatus('Undone', 'success');
}

// Put start/end minutes (from the start of `date`, may be negative or
// past midnight) into a date plus clock times.
function calPlace(date, startMin, endMin) {
    const len = Math.max(CAL_SNAP, Math.min(DAY_MIN - CAL_SNAP, endMin - startMin));
    const shift = Math.floor(startMin / DAY_MIN);
    const start = startMin - shift * DAY_MIN;
    const end = start + len;
    return { date: calAddDays(date, shift), startTime: minutesToTime(start), endTime: minutesToTime(end > DAY_MIN ? end - DAY_MIN : end) };
}

function calNewEvent(fields) {
    const me = calMe(), now = Date.now();
    return {
        id: genId(), title: '', details: '', recurrence: 'none', recurrenceEnd: null, skip: [],
        group: '', travelBefore: 0, travelAfter: 0, unlocked: false,
        createdBy: me, createdAt: now, updatedBy: me, updatedAt: now, ...fields
    };
}

// Move (or copy) one occurrence. Times are minutes from the start of
// toDate and may run past midnight. A one-off event just moves. One week
// of a repeating event is split off as a one-off. Returns the id of the
// event that now sits in the new spot (null if it's locked).
function calMoveOccurrence(id, fromDate, toDate, startMin, endMin, copy = false) {
    if (calReadOnly()) return null;
    const ev = calFindEvent(id);
    if (!ev) return null;
    if (!copy && !calGuard(ev)) return null;
    calPushUndo();
    const times = calPlace(toDate, startMin, endMin);
    if (!copy && !isRecurring(ev)) {
        Object.assign(ev, times);
        calStamp(ev);
        return ev.id;
    }
    if (!copy) { ev.skip = [...new Set([...(ev.skip || []), fromDate])]; calStamp(ev); }
    // A copy is yours; a week split off keeps its maker and lock
    const one = calNewEvent({
        title: ev.title, details: ev.details || '', group: ev.group || '',
        travelBefore: ev.travelBefore || 0, travelAfter: ev.travelAfter || 0, ...times,
        ...(copy ? {} : { createdBy: ev.createdBy || calMe(), createdAt: ev.createdAt || Date.now(), unlocked: !!ev.unlocked })
    });
    calData().events.push(one);
    return one.id;
}

function calCreateEvent(date, startMin, endMin, title = '', extra = {}) {
    if (calReadOnly()) return null;
    calPushUndo();
    const ev = calNewEvent({ title, ...extra, ...calPlace(date, startMin, endMin) });
    calData().events.push(ev);
    return ev;
}

function calCopy(id) {
    const ev = calFindEvent(id);
    if (!ev) return;
    const { s, e } = calSpan(ev);
    calClipboard = { title: ev.title, details: ev.details || '', startMin: s, duration: e - s,
        group: ev.group || '', travelBefore: ev.travelBefore || 0, travelAfter: ev.travelAfter || 0 };
    setStatus(`Copied "${ev.title}"`, 'success');
    renderCalendar();
}

// Paste the copied event at a day and start time (defaults to the spot
// last pointed at in the week).
function calPaste(date, startMin) {
    if (calReadOnly()) return null;
    if (!calClipboard) { setStatus('Copy an event first', 'error'); return null; }
    const target = date ? { date, min: startMin } : calTarget;
    if (!target || !target.date) { setStatus('Click a spot in the week first', 'error'); return null; }
    const start = target.min === undefined || target.min === null ? calClipboard.startMin : target.min;
    const c = calClipboard;
    const ev = calCreateEvent(target.date, start, start + c.duration, c.title,
        { details: c.details, group: c.group, travelBefore: c.travelBefore, travelAfter: c.travelAfter });
    calSelected = { id: ev.id, date: ev.date };
    updateUI();
    return ev.id;
}

function calDuplicate(id, date) {
    const ev = calFindEvent(id);
    if (!ev) return null;
    const { s, e } = calSpan(ev);
    const next = calAddDays(date, 1);
    const newId = calMoveOccurrence(id, date, next, s, e, true);
    calSelected = { id: newId, date: next };
    updateUI();
    return newId;
}

// Delete one week of a repeating event, or a whole event.
function calDeleteOccurrence(id, date, wholeSeries = false) {
    const ev = calFindEvent(id);
    if (!ev || !calGuard(ev)) return;
    calPushUndo();
    if (isRecurring(ev) && !wholeSeries) { ev.skip = [...new Set([...(ev.skip || []), date])]; calStamp(ev); }
    else calData().events = calData().events.filter(e => e.id !== id);
    if (calSelected && calSelected.id === id) calSelected = null;
    calCloseEditor(true);
    updateUI();
}

// Let others change one of your entries, or lock it again
function calSetUnlocked(id, on) {
    if (calReadOnly()) return null;
    const ev = calFindEvent(id);
    if (!ev || !calIsMine(ev)) return;
    calPushUndo();
    ev.unlocked = !!on;
    calStamp(ev);
    updateUI();
}

// Copy this week's one-off events into the week after. Repeating events
// already carry on, and anything already there isn't doubled up.
function calCopyWeekToNext(weekStart = getWeekStart(calWeekOffsetSafe())) {
    if (calReadOnly()) return null;
    const start = toLocalISODate(weekStart), end = calAddDays(start, 6);
    const events = calData().events;
    const key = e => `${e.date}|${e.startTime}|${e.endTime}|${e.title}`;
    const have = new Set(events.map(key));
    const copies = events
        .filter(e => !isRecurring(e) && e.date >= start && e.date <= end && calIsMine(e))
        .map(e => calNewEvent({ title: e.title, details: e.details || '', group: e.group || '', startTime: e.startTime, endTime: e.endTime,
            travelBefore: e.travelBefore || 0, travelAfter: e.travelAfter || 0, date: calAddDays(e.date, 7) }))
        .filter(e => !have.has(key(e)));
    if (!copies.length) { setStatus('Nothing new to copy', 'error'); return 0; }
    calPushUndo();
    events.push(...copies);
    calendarWeekOffset = calWeekOffsetSafe() + 1;
    updateUI();
    setStatus(`Copied ${copies.length} entr${copies.length === 1 ? 'y' : 'ies'} to next week`, 'success');
    return copies.length;
}

function calWeekOffsetSafe() { return calendarWeekOffset || 0; }

function deleteEvent(id) {
    const ev = calFindEvent(id);
    if (!ev || !calGuard(ev)) return;
    calPushUndo();
    calData().events = calData().events.filter(e => e.id !== id);
    updateUI();
}

function deleteEventPrompt(id) {
    const ev = calFindEvent(id);
    if (!ev || !calGuard(ev)) return;
    if (confirm(`Delete "${ev.title || 'this entry'}"? If it repeats, this removes every week.`)) deleteEvent(id);
}

// Quick add: a one hour event at the spot last clicked, or 9am today
function calQuickAdd() {
    if (calReadOnly()) return null;
    const week = getWeekStart(calWeekOffsetSafe());
    const today = calViewDay();
    const inWeek = today >= toLocalISODate(week) && today <= calAddDays(toLocalISODate(week), 6);
    const date = calTarget?.date || (inWeek ? today : toLocalISODate(week));
    const start = calTarget?.min ?? 9 * 60;
    const ev = calCreateEvent(date, start, start + 60);
    calSelected = { id: ev.id, date: ev.date };
    renderCalendar();
    calOpenEditor(ev.id, ev.date, true);
}

function calendarShiftWeek(delta) {
    calendarWeekOffset += delta;
    calCloseEditor(true);
    renderCalendar();
    renderTimeSummary();
    renderCalMetrics();
}

function calendarGoToday() {
    calendarWeekOffset = 0;
    calCloseEditor(true);
    renderCalendar();
    renderTimeSummary();
    renderCalMetrics();
}

// See the app the way your partner does: their calendar, their side of
// the locks, only the pages they get. Her own pages (Dashboard, Income,
// Expenses and so on) open from her data, and you can edit them. Calendar
// and Shopping are look-only here.
let calPreviewSwitching = false;
async function calTogglePreview() {
    if (calPreviewSwitching) return;
    const body = typeof document !== 'undefined' && document.body && document.body.classList ? document.body : null;
    // Leaving: save her changes and put your own data back first
    if (calPreviewAs && typeof partnerView !== 'undefined' && partnerView) {
        calPreviewSwitching = true;
        try { if (await stopPartnerView() === false) return; }
        finally { calPreviewSwitching = false; }
    }
    if (calPreviewAs) {
        calPreviewAs = null;
        if (body) {
            if (typeof memberMode === 'undefined' || !memberMode) body.classList.remove('member-mode');
            body.classList.remove('previewing', 'partner-pages-off', 'partner-loading');
        }
        const bar = document.getElementById('previewBar');
        if (bar && bar.remove) bar.remove();
    } else {
        const p = calPartner();
        calPreviewAs = { uid: p.uid, name: p.name };
        if (body) {
            const loading = typeof canViewPartnerData === 'function' && canViewPartnerData();
            body.classList.add('member-mode', 'previewing');
            // Her pages stay blank until her data is on screen
            body.classList.add(loading ? 'partner-loading' : 'partner-pages-off');
            const bar = document.createElement('div');
            bar.id = 'previewBar';
            bar.className = 'preview-bar';
            bar.innerHTML = `Viewing as ${escapeHtml(calFirstName(p.name))}: this is what they see. Calendar and Shopping can't be changed. <button onclick="calTogglePreview()">Stop</button>`;
            body.prepend(bar);
            if (!loading) calPreviewGoToHerPage();
        }
    }
    if (typeof shopPreviewLock === 'function') shopPreviewLock(!!calPreviewAs);
    calSelected = null;
    calCloseEditor(true);
    updateUI();
    // Her own pages, from her data (once she's opened the app since sharing)
    if (calPreviewAs && typeof canViewPartnerData === 'function' && canViewPartnerData()) {
        calPreviewSwitching = true;
        let opened = false;
        try { opened = await startPartnerView(calPreviewAs); }
        finally { calPreviewSwitching = false; }
        if (!calPreviewAs) return;
        if (body) { body.classList.toggle('partner-pages-off', !opened); body.classList.remove('partner-loading'); }
        const bar = document.getElementById('previewBar');
        const first = calFirstName((typeof partnerView !== 'undefined' && partnerView && partnerView.name) || calPreviewAs.name);
        if (bar) bar.innerHTML = opened
            ? `Viewing as ${escapeHtml(first)}. Her pages are hers: changes you make save to her data. Calendar and Shopping can't be changed. <button onclick="calTogglePreview()">Stop</button>`
            : `Viewing as ${escapeHtml(first)}: this is what they see. Her own pages show once she's opened the app. Nothing can be changed. <button onclick="calTogglePreview()">Stop</button>`;
        calPreviewGoToHerPage();
        updateUI();
    }
}

// Stay put if she has this page, otherwise go to the calendar
function calPreviewGoToHerPage() {
    if (typeof document === 'undefined' || !document.querySelector) return;
    const active = document.querySelector('.tab.active');
    const off = document.body && document.body.classList && document.body.classList.contains('partner-pages-off');
    const hers = active && (off ? ['calendar', 'shopping'] : PARTNER_TABS).includes(active.dataset.tab);
    const tab = document.querySelector('.tab[data-tab="calendar"]');
    if (!hers && tab) tab.click();
}

// The pages your partner gets
const PARTNER_TABS = ['dashboard', 'income', 'expenses', 'tax', 'networth', 'calendar', 'lists', 'shopping', 'investments', 'planning'];

// The "View as" button at the bottom of the page list (whole app)
function renderPreviewButton() {
    const btn = document.getElementById('previewBtn');
    if (!btn) return;
    const show = calIsShared() && !calSync.member;
    if (document.body && document.body.classList) document.body.classList.toggle('can-preview', show);
    const label = calPreviewAs ? 'Stop viewing as ' + calFirstName(calPreviewAs.name) : 'View as ' + calFirstName(calPartner().name);
    const span = btn.querySelector ? btn.querySelector('.preview-btn-label') : null;
    if (span) span.textContent = label; else btn.textContent = label;
    btn.title = calPreviewAs ? label : 'See the app the way ' + calFirstName(calPartner().name) + ' sees it';
    if (btn.classList) {
        btn.classList.toggle('btn-primary', !!calPreviewAs);
        btn.classList.toggle('btn-outline', !calPreviewAs);
    }
}

// The Mine / partner / Together buttons
function renderCalViews() {
    const box = document.getElementById('calViews');
    if (!box) return;
    const shared = calIsShared();
    box.style.display = shared ? '' : 'none';
    renderPreviewButton();
    if (!shared) return;
    const v = calViewNow(), partner = calFirstName(calPartner().name);
    const b = (id, label, dot) => `<button class="cal-view-btn ${v === id ? 'on' : ''}" onclick="calSetView('${id}')">${dot}${escapeHtml(label)}</button>`;
    box.innerHTML = b('mine', 'Mine', `<span class="cal-dot" style="background:${calPersonColour(calMe().uid)}"></span>`)
        + b('partner', partner + '\u2019s', `<span class="cal-dot" style="background:${calPersonColour(calPartner().uid)}"></span>`)
        + b('together', 'Together', '');
}

// ----------------------------------------------------------------
// Layout
// ----------------------------------------------------------------

function layoutDayEvents(items) {
    const MAX = calMaxLanes();
    const sorted = [...items].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
    // Group overlapping events so each cluster splits its own width
    const clusters = [];
    let current = null, clusterEnd = -1;
    sorted.forEach(item => {
        if (!current || item.startMin >= clusterEnd) { current = []; clusters.push(current); clusterEnd = item.endMin; }
        current.push(item);
        clusterEnd = Math.max(clusterEnd, item.endMin);
    });
    const visible = [], overflowItems = [];
    clusters.forEach(cluster => {
        const laneEnds = [];
        const placed = cluster.map(item => {
            let lane = laneEnds.findIndex(end => end <= item.startMin);
            if (lane === -1) { lane = laneEnds.length; laneEnds.push(item.endMin); } else laneEnds[lane] = item.endMin;
            return { ...item, lane };
        });
        const lanes = laneEnds.length;
        if (lanes <= MAX) placed.forEach(p => visible.push({ ...p, totalLanes: lanes }));
        else {
            placed.filter(p => p.lane < MAX - 1).forEach(p => visible.push({ ...p, totalLanes: MAX }));
            overflowItems.push(...placed.filter(p => p.lane >= MAX - 1));
        }
    });
    return { visible, overflowCount: overflowItems.length, overflowItems };
}

// Pixels per minute so the whole 24 hours fits on screen (phones scroll)
function calComputeScale(grid) {
    if (typeof window === 'undefined' || !grid.getBoundingClientRect) return calPx;
    if (window.innerWidth <= 700) return 0.9;
    if (!grid.offsetParent) return calPx;   // tab hidden: keep what we had
    const top = grid.getBoundingClientRect().top + (window.scrollY || 0);
    const header = 38, bottomRoom = 18;
    const avail = window.innerHeight - top - header - bottomRoom;
    return Math.max(0.42, Math.min(1.1, avail / DAY_MIN));
}

// ----------------------------------------------------------------
// Render
// ----------------------------------------------------------------

const LOCK_ICON = '<svg class="ev-lock" viewBox="0 0 16 16" aria-label="Locked"><path fill="currentColor" d="M4 7V5a4 4 0 1 1 8 0v2h1v8H3V7h1zm2 0h4V5a2 2 0 1 0-4 0v2z"/></svg>';

// Routine payments due on a day (Expenses page), from the data on screen:
// your own, or hers in her own app or while you View as her. Yours are
// never shown in View as (her data isn't loaded then, so nothing shows).
function calBillsOn(iso) {
    if (typeof routineDates !== 'function') return [];
    if (calPreviewAs && !(typeof partnerView !== 'undefined' && partnerView)) return [];
    const idx = typeof routineIndex === 'function' ? routineIndex() : null;
    const out = [];
    (appData.routine || []).forEach(r => {
        if (!routineDates(r, iso, iso).length) return;
        const paid = !!(idx && idx.matched.get(`${r.id}|${iso}`));
        if (!paid && r.done.includes(iso)) return;   // skipped
        out.push({ name: r.name, amount: routineMine(r, routinePriceOn(r, iso)), paid });
    });
    return out;
}

function renderCalendar() {
    const grid = document.getElementById('calendarGrid');
    if (!grid) return;
    calInitInput(grid);
    calPx = calComputeScale(grid);
    const px = calPx;
    const weekStart = getWeekStart(calWeekOffsetSafe());
    const todayIso = calViewDay();
    const days = Array.from({ length: 7 }, (_, i) => new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i));

    const fmtOpt = { day: 'numeric', month: 'short' };
    const label = document.getElementById('calendarWeekLabel');
    if (label) label.textContent = (calWeekOffsetSafe() === 0 ? 'This week · ' : '') +
        `${weekStart.toLocaleDateString('en-AU', fmtOpt)} – ${days[6].toLocaleDateString('en-AU', fmtOpt)}`;
    const pasteBtn = document.getElementById('calPasteBtn');
    if (pasteBtn) {
        pasteBtn.style.display = calClipboard ? '' : 'none';
        pasteBtn.title = calClipboard ? `Paste "${calClipboard.title}" at the spot you last clicked` : '';
    }
    const undoBtn = document.getElementById('calUndoBtn');
    if (undoBtn) undoBtn.disabled = !calUndoStack.length;
    renderCalViews();
    const together = calTogether();

    const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const gridHeight = DAY_MIN * px;
    const y = min => min * px;
    const real = dm => dm + CAL_DAY_OFFSET;     // column minutes -> clock minutes
    const labelEvery = px < 0.55 ? 120 : 60;

    let headerCells = `<div class="calendar-header-cell corner"></div>`;
    days.forEach((d, i) => {
        const iso = toLocalISODate(d);
        const bills = calBillsOn(iso);
        const billTip = bills.map(b => `${b.name} $${b.amount.toFixed(2)}${b.paid ? ' (paid)' : ''}`).join('\n');
        headerCells += `<div class="calendar-header-cell ${iso === todayIso ? 'is-today' : ''} ${i >= 5 ? 'weekend' : ''}">
            ${dayNames[i]}<span class="daynum">${d.getDate()}</span>${bills.length ? `<span class="cal-bill ${bills.every(b => b.paid) ? 'paid' : ''}" title="${escapeHtml('Due\n' + billTip)}">$${bills.length > 1 ? bills.length : ''}</span>` : ''}</div>`;
    });

    let timeAxis = `<div class="calendar-time-col" style="height:${gridHeight}px;">`;
    for (let m = 60; m < DAY_MIN; m += 60) {
        if (m % labelEvery === 0) timeAxis += `<span class="calendar-time-label" style="top:${y(m)}px;">${calTimeLabel(real(m))}</span>`;
    }
    timeAxis += `</div>`;

    let lines = '';
    for (let m = 60; m < DAY_MIN; m += 60) {
        lines += `<div class="calendar-hour-line ${real(m) % DAY_MIN === 0 ? 'midnight' : ''}" style="top:${y(m)}px;"></div>`;
    }

    // Now line on today's column
    const now = new Date();
    const nowDm = ((now.getHours() * 60 + now.getMinutes()) - CAL_DAY_OFFSET + DAY_MIN) % DAY_MIN;

    let dayCols = '';
    days.forEach((day, i) => {
        const iso = toLocalISODate(day);
        const pieces = calDayPieces(day);
        const items = pieces.filter(p => p.kind === 'event').map(p => ({ ...p, startMin: p.start, endMin: p.end }));
        const { visible, overflowCount, overflowItems } = layoutDayEvents(items);
        const laneOf = new Map(visible.map(v => [v.ev.id + '|' + v.occ, v]));

        let blocks = '';
        // Sleep shading at the back, then travel, then events, then the sleep bars
        const sleepColour = calGroupColour('sleep');
        pieces.filter(p => p.kind === 'sleep').forEach(p => {
            blocks += `<div class="cal-sleep ${p.part}" style="top:${y(p.start)}px;height:${(p.end - p.start) * px}px;--c:${sleepColour};"></div>`;
        });
        pieces.filter(p => p.kind === 'travel').forEach(p => {
            const v = laneOf.get(p.ev.id + '|' + p.occ);
            const w = v ? 100 / v.totalLanes : 100, lane = v ? v.lane : 0;
            const tc = together ? calPersonColour(calPersonOf(p.ev)) : calGroupColour('travel');
            blocks += `<div class="cal-travel" data-id="${escapeHtml(p.ev.id)}" data-date="${p.occ}"
                style="top:${y(p.start)}px;height:${(p.end - p.start) * px}px;left:calc(${lane * w}% + 2px);width:calc(${w}% - 4px);--c:${tc};"
                title="Travel ${calDuration(p.side === 'before' ? p.ev.travelBefore : p.ev.travelAfter)}"></div>`;
        });
        visible.forEach(p => {
            const { ev, start, end, lane, totalLanes, occ } = p;
            const height = Math.max(14, (end - start) * px);
            const w = 100 / totalLanes;
            const selected = calSelected && calSelected.id === ev.id && calSelected.date === occ;
            // Together: one colour per person. On your own: category colours.
            const colour = together ? calPersonColour(calPersonOf(ev)) : (ev.group ? calGroupColour(ev.group) : '#00d9a3');
            const { s, e } = calSpan(ev);
            const locked = !calCanEdit(ev);
            const narrow = totalLanes >= 3;
            const tall = height >= 30 && !narrow, roomy = height >= 46;
            const who = '';
            blocks += `
                <div class="calendar-event ${isRecurring(ev) ? 'recurring' : ''} ${selected ? 'selected' : ''} ${locked ? 'locked' : ''} ${height >= 30 ? '' : 'short'} ${narrow ? 'narrow' : ''}"
                     data-id="${escapeHtml(ev.id)}" data-date="${occ}" data-start="${start}" data-end="${end}"
                     data-real-start="${p.realStart ? 1 : 0}" data-real-end="${p.realEnd ? 1 : 0}"
                     style="--ev:${colour};--ev-ink:${calTextColour(colour)};top:${y(start)}px;height:${height}px;left:calc(${lane * w}% + 1px);width:calc(${w}% - 2px);"
                     title="${escapeHtml(`${ev.title} · ${calTimeLabel(s)} – ${calTimeLabel(e)}${ev.details ? '\n' + ev.details : ''}${ev.createdBy && calIsShared() ? '\nAdded by ' + ev.createdBy.name : ''}`)}">
                    <span class="ev-title">${locked ? LOCK_ICON : ''}${who}${escapeHtml(ev.title || 'New entry')}${isRecurring(ev) ? ' <span class="ev-repeat">↻</span>' : ''}</span>
                    ${tall ? `<span class="ev-time">${calTimeLabel(s)} – ${calTimeLabel(e)}</span>` : ''}
                    ${roomy && ev.details && totalLanes === 1 ? `<span class="ev-details">${escapeHtml(ev.details)}</span>` : ''}
                </div>`;
        });
        if (overflowCount > 0) {
            const top = y(Math.min(...overflowItems.map(it => it.startMin)));
            const MAX = calMaxLanes(), w = 100 / MAX;
            const titles = overflowItems.map(it => `${it.ev.title} (${it.ev.startTime}-${it.ev.endTime})`).join(', ');
            blocks += `<div class="calendar-event overflow" style="top:${top}px;height:20px;left:calc(${(MAX - 1) * w}% + 1px);width:calc(${w}% - 2px);"
                data-msg="${escapeHtml(overflowCount + ' more: ' + titles)}" onclick="alert(this.dataset.msg)" title="${escapeHtml(titles)}">
                <span class="ev-title">+${overflowCount} more</span></div>`;
        }
        // Get-up and bedtime bars. Yours can be dragged up and down this day;
        // your partner's are shown in their view, and thin in the together view.
        if (typeof calSleepFor === 'function') calViewSleepUids().forEach(uid => {
            const sl = calSleepFor(iso, uid);
            const nightLen = calSleepLength(iso, uid);
            const mineBar = uid === calMe().uid && !calPreviewAs;
            const bc = together ? calPersonColour(uid) : sleepColour;
            const who = together ? calFirstName((calPeople().find(p => p.uid === uid) || calPartner()).name) + ' · ' : '';
            const tip = (k, t) => `${who}${k} ${calTimeLabel(t)}${k === 'Bed' && nightLen ? ' · ' + calDuration(nightLen) + ' sleep' : ''}${mineBar ? ' · drag to change' : ''}`;
            blocks += `
                <div class="sleep-bar wake ${sl.custom ? 'custom' : ''} ${together ? 'thin' : ''} ${mineBar ? '' : 'fixed'}" data-date="${iso}" data-kind="wake" data-uid="${escapeHtml(uid)}" style="top:${y(sl.wake - CAL_DAY_OFFSET)}px;--c:${bc};" title="${escapeHtml(tip('Up', sl.wake))}">
                    ${together ? '' : `<span class="sleep-tag">Up ${calTimeLabel(sl.wake)}</span>`}</div>
                <div class="sleep-bar bed ${sl.custom ? 'custom' : ''} ${together ? 'thin' : ''} ${mineBar ? '' : 'fixed'}" data-date="${iso}" data-kind="bed" data-uid="${escapeHtml(uid)}" style="top:${y(sl.bed - CAL_DAY_OFFSET)}px;--c:${bc};" title="${escapeHtml(tip('Bed', sl.bed))}">
                    ${together ? '' : `<span class="sleep-tag">Bed ${calTimeLabel(sl.bed)}${nightLen ? ' · ' + calDuration(nightLen) : ''}</span>`}</div>`;
        });
        const target = calTarget && calTarget.date === iso && calTarget.min !== undefined && !calTarget.hover
            ? `<div class="cal-target" style="top:${y(calTarget.min - CAL_DAY_OFFSET)}px;"></div>` : '';
        const nowLine = iso === todayIso ? `<div class="cal-now" style="top:${y(nowDm)}px;"></div>` : '';
        dayCols += `<div class="calendar-day-col ${iso === todayIso ? 'is-today' : ''} ${i >= 5 ? 'weekend' : ''}" data-date="${iso}" style="height:${gridHeight}px;">${lines}${target}${blocks}${nowLine}</div>`;
    });

    grid.innerHTML = `<div class="calendar-grid">${headerCells}${timeAxis}${dayCols}</div>`;
    if (grid.classList) grid.classList.toggle('fits', typeof window !== 'undefined' && window.innerWidth > 700);
    if (!calScrolledOnce && grid.offsetHeight && typeof window !== 'undefined' && window.innerWidth <= 700) {
        grid.scrollTop = (6 * 60 - CAL_DAY_OFFSET) * px;   // phones open at 6am
        calScrolledOnce = true;
    }
    if (calEditing) calPositionEditor();
    renderCalendarGroups();
    if (typeof refreshCalendarSync === 'function') refreshCalendarSync();
}

const RECURRENCE_LABELS = { none: '', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', fortnightly: 'Fortnightly', monthly: 'Monthly', yearly: 'Yearly' };

function renderEventList() {
    const container = document.getElementById('eventList');
    if (!container) return;
    const events = calData().events;
    const count = document.getElementById('eventListCount');
    if (count) count.textContent = events.length ? `(${events.length})` : '';
    if (events.length === 0) {
        container.innerHTML = `<div class="tax-dim">Nothing yet. Drag on the week to add an entry.</div>`;
        return;
    }
    const sorted = [...events].sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
    container.innerHTML = sorted.map(ev => `
        <div class="event-list-item">
            <div class="ev-main">
                <span class="ev-name"><span class="cal-dot" style="background:${ev.group ? calGroupColour(ev.group) : 'var(--mint)'}"></span>${escapeHtml(ev.title)}${RECURRENCE_LABELS[ev.recurrence] ? `<span class="recur-tag">${RECURRENCE_LABELS[ev.recurrence]}</span>` : ''}</span>
                <span class="ev-meta">${escapeHtml(`${ev.date} · ${ev.startTime}-${ev.endTime}${ev.createdBy && calIsShared() ? ' · ' + ev.createdBy.name : ''}`)}</span>
            </div>
            ${calCanEdit(ev) ? `<button class="delete-btn" onclick="deleteEventPrompt('${escapeHtml(ev.id)}')">✕</button>` : ''}
        </div>`).join('');
}

function renderCalendarGroups() {
    const box = document.getElementById('calGroupList');
    if (!box) return;
    box.innerHTML = calGroups().map(g => `
        <div class="cal-group-row">
            <button class="cal-swatch" style="background:${g.colour}" onclick="calOpenPalette('${escapeHtml(g.id)}', this)" title="Pick a colour"></button>
            <input type="text" class="inline-edit" value="${escapeHtml(g.name)}" onchange="renameCalendarGroup('${escapeHtml(g.id)}', this.value)" />
            ${g.id === 'travel' || g.id === 'sleep' ? '<span class="cal-group-fixed">built in</span>'
                : `<button class="delete-btn" onclick="deleteCalendarGroup('${escapeHtml(g.id)}')" title="Remove">✕</button>`}
        </div>`).join('');
}

// ----------------------------------------------------------------
// Time summary: your hours per category, travel, sleep and free time
// ----------------------------------------------------------------

// Minutes per category for the week starting `weekStart` (a Monday),
// counting only your own entries and your sleep, plus free time: time
// with nothing booked. Overlapping entries each count for their own
// category.
function calWeekTime(weekStart, person = calSubject().uid) {
    const byGroup = {};
    let hasEvents = false;   // sleep alone doesn't make a week count in averages
    const marks = [];        // [start, end] in minutes from 4am Monday
    for (let i = 0; i < 7; i++) {
        const day = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
        calDayPieces(day, { person }).forEach(p => {
            const key = p.kind === 'travel' ? 'travel' : p.kind === 'sleep' ? 'sleep' : (p.ev.group && calGroup(p.ev.group) ? p.ev.group : '');
            byGroup[key] = (byGroup[key] || 0) + (p.end - p.start);
            marks.push([i * DAY_MIN + p.start, i * DAY_MIN + p.end]);
            if (p.kind !== 'sleep') hasEvents = true;
        });
    }
    marks.sort((a, b) => a[0] - b[0]);
    let booked = 0, curS = -1, curE = -1;
    marks.forEach(([a, b]) => {
        if (a > curE) { booked += curE - curS; curS = a; curE = b; } else curE = Math.max(curE, b);
    });
    booked += curE - curS;
    return { byGroup, free: 7 * DAY_MIN - booked, empty: !hasEvents };
}

function renderTimeSummary() {
    const box = document.getElementById('calTimeSummary');
    if (!box) return;
    const who = document.getElementById('calSummaryWho');
    if (who) who.textContent = calIsShared() ? calFirstName(calSubject().name) : '';
    const weekStart = getWeekStart(calWeekOffsetSafe());
    const all = [0, 1, 2, 3].map(n => calWeekTime(new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() - n * 7)));
    const thisWeek = all[0];
    const filled = all.filter(w => !w.empty);
    const weeks = filled.length ? filled : [thisWeek];
    const avg = key => weeks.reduce((t, w) => t + (key === 'free' ? w.free : (w.byGroup[key] || 0)), 0) / weeks.length;
    const hrs = m => (m / 60).toFixed(1).replace(/\.0$/, '') + 'h';
    const rows = [
        ...calGroups().map(g => ({ key: g.id, name: g.name, colour: g.colour })),
        { key: '', name: 'No category', colour: '#00d9a3' }
    ].filter(r => (thisWeek.byGroup[r.key] || 0) > 0 || avg(r.key) > 0);
    rows.push({ key: 'free', name: 'Free time', colour: null });
    const total = 7 * DAY_MIN;
    const bar = rows.filter(r => r.key !== 'free').map(r => {
        const m = thisWeek.byGroup[r.key] || 0;
        return m ? `<span style="width:${(m / total * 100).toFixed(2)}%;background:${r.colour}" title="${escapeHtml(r.name)} ${hrs(m)}"></span>` : '';
    }).join('');
    box.innerHTML = `
        <div class="cal-time-bar">${bar}</div>
        <table class="cal-time-table">
            <thead><tr><th></th><th>Week</th><th>${weeks.length > 1 ? weeks.length + '-wk avg' : 'Avg'}</th></tr></thead>
            <tbody>${rows.map(r => {
                const m = r.key === 'free' ? thisWeek.free : (thisWeek.byGroup[r.key] || 0);
                return `<tr class="${r.key === 'free' ? 'free' : ''}">
                    <td>${r.colour ? `<span class="cal-dot" style="background:${r.colour}"></span>` : '<span class="cal-dot free"></span>'}${escapeHtml(r.name)}</td>
                    <td>${hrs(m)}</td><td>${hrs(avg(r.key))}</td></tr>`;
            }).join('')}</tbody>
        </table>
        <div class="cal-time-note">Free time is time with nothing booked.</div>`;
}

// ----------------------------------------------------------------
// Metrics: sleep and how the week is filling up
// ----------------------------------------------------------------

// Booked minutes of a set of [start, end] marks once overlaps are joined
function calUnion(marks) {
    const sorted = marks.filter(m => m[1] > m[0]).sort((a, b) => a[0] - b[0]);
    let total = 0, s = -1, e = -1;
    sorted.forEach(([a, b]) => {
        if (a > e) { total += e - s; s = a; e = b; } else e = Math.max(e, b);
    });
    return total + (e - s);
}

function calMetrics(weekStart, person = calSubject().uid) {
    const iso0 = toLocalISODate(weekStart);
    const dates = n => Array.from({ length: n }, (_, i) => calAddDays(iso0, i - (n - 7)));
    const week = dates(7), four = dates(28);
    const nightLen = d => calSleepLength(d, person);
    const nights = week.map(nightLen), nights28 = four.map(nightLen);
    const avg = a => a.reduce((t, x) => t + x, 0) / (a.length || 1);
    const beds = week.map(d => calSleepFor(d, person).bed), ups = week.map(d => calSleepFor(d, person).wake);
    // Each day: minutes booked (not counting sleep) and travel
    const days = week.map((d, i) => {
        const pcs = calDayPieces(parseLocalDate(d), { person });
        const awake = pcs.filter(p => p.kind !== 'sleep');
        return {
            date: d,
            booked: calUnion(awake.map(p => [p.start, p.end])),
            free: DAY_MIN - calUnion(pcs.map(p => [p.start, p.end])),
            travel: awake.filter(p => p.kind === 'travel').reduce((t, p) => t + p.end - p.start, 0),
            entries: awake.filter(p => p.kind === 'event' && p.realStart).length
        };
    });
    const busiest = days.reduce((m, d) => (!m || d.booked > m.booked ? d : m), null);
    const out = {
        avgSleep: avg(nights), avgSleep28: avg(nights28),
        shortest: Math.min(...nights), longest: Math.max(...nights),
        shortNights: nights.filter(n => n < 7 * 60).length,
        avgBed: avg(beds), avgUp: avg(ups),
        busiest, avgBooked: avg(days.map(d => d.booked)),
        freePerDay: avg(days.map(d => d.free)),
        travel: days.reduce((t, d) => t + d.travel, 0),
        entries: days.reduce((t, d) => t + d.entries, 0)
    };
    // Time you're both awake with nothing on
    if (calIsShared()) {
        const other = calPeople().find(p => p.uid !== person) || calPartner();
        out.togetherWith = other.name;
        out.freeTogether = week.reduce((t, d) => {
            const day = parseLocalDate(d);
            const marks = [...calDayPieces(day, { person }), ...calDayPieces(day, { person: other.uid })].map(p => [p.start, p.end]);
            return t + DAY_MIN - calUnion(marks);
        }, 0);
    }
    return out;
}

function renderCalMetrics() {
    const box = document.getElementById('calMetrics');
    if (!box) return;
    const subject = calSubject();
    const who = document.getElementById('calMetricsWho');
    if (who) who.textContent = calIsShared() ? calFirstName(subject.name) : '';
    const m = calMetrics(getWeekStart(calWeekOffsetSafe()), subject.uid);
    const hm = min => calDuration(Math.round(min));
    const tile = (label, value, sub = '', cls = '') => `<div class="stat-tile ${cls}"><div class="label">${label}</div><div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
    const dayName = d => parseLocalDate(d).toLocaleDateString('en-AU', { weekday: 'long' });
    const sleepCls = m.avgSleep < 7 * 60 ? 'warn' : 'good';
    box.innerHTML = `
        <div class="cal-metrics-group">Sleep</div>
        <div class="stat-tiles cal-metric-tiles">
            ${tile('Average a night', hm(m.avgSleep), `4-week average ${hm(m.avgSleep28)}`, sleepCls)}
            ${tile('Shortest / longest', `${hm(m.shortest)} / ${hm(m.longest)}`, 'this week')}
            ${tile('Usual bedtime', calTimeLabel(Math.round(m.avgBed / 5) * 5), `up around ${calTimeLabel(Math.round(m.avgUp / 5) * 5)}`)}
            ${tile('Under 7 hours', `${m.shortNights} night${m.shortNights === 1 ? '' : 's'}`, 'this week', m.shortNights >= 3 ? 'warn' : '')}
        </div>
        <div class="cal-metrics-group">Week</div>
        <div class="stat-tiles cal-metric-tiles">
            ${tile('Busiest day', m.busiest && m.busiest.booked ? dayName(m.busiest.date) : '—', m.busiest && m.busiest.booked ? hm(m.busiest.booked) + ' booked' : '')}
            ${tile('Booked a day', hm(m.avgBooked), 'on average')}
            ${tile('Free a day', hm(m.freePerDay), 'awake, nothing on')}
            ${tile('Travel', hm(m.travel), `${m.entries} entr${m.entries === 1 ? 'y' : 'ies'} this week`)}
            ${m.freeTogether !== undefined ? tile('Free together', hm(m.freeTogether), `you and ${escapeHtml(calFirstName(m.togetherWith))} both free`) : ''}
        </div>`;
}

// ----------------------------------------------------------------
// Editor (small panel by the entry; a sheet at the bottom on phones)
// ----------------------------------------------------------------

function calOpenEditor(id, date, isNew = false) {
    const ev = calFindEvent(id);
    if (!ev) return;
    // Switching straight to another entry: tidy up the one being edited
    if (calEditing && calEditing.id !== id) calDropUntitled(calEditing);
    if (typeof calCloseSleepEditor === 'function') calCloseSleepEditor();
    calEditing = { id, date, isNew };
    calSelected = { id, date };
    let ed = document.getElementById('calEditor');
    if (!ed) {
        ed = document.createElement('div');
        ed.id = 'calEditor';
        ed.className = 'cal-editor';
        document.body.appendChild(ed);
    }
    const rec = isRecurring(ev);
    const can = calCanEdit(ev) && !calPreviewAs, mine = calIsMine(ev), shared = calIsShared();
    const lockedForThem = !calCanEdit(ev);
    const dis = can ? '' : 'disabled';
    const chips = [{ id: '', name: 'None', colour: '#00d9a3' }, ...calGroups().filter(g => g.id !== 'travel' && g.id !== 'sleep')]
        .map(g => `<button type="button" class="cal-chip ${(ev.group || '') === g.id ? 'on' : ''}" style="--c:${g.colour}" ${dis} onclick="calSetGroup('${escapeHtml(g.id)}')">${escapeHtml(g.name)}</button>`).join('');
    const by = ev.createdBy ? `Added by ${escapeHtml(ev.createdBy.uid === calMe().uid ? 'you' : ev.createdBy.name)}${ev.createdAt ? ' · ' + calAgo(ev.createdAt) : ''}` : '';
    const edited = ev.updatedAt && ev.updatedAt !== ev.createdAt
        ? `Last edited by ${escapeHtml(ev.updatedBy?.uid === calMe().uid ? 'you' : (ev.updatedBy?.name || 'someone'))} · ${calAgo(ev.updatedAt)}` : '';
    ed.innerHTML = `
        ${lockedForThem ? `<div class="cal-ed-locked">${LOCK_ICON} ${escapeHtml(ev.createdBy?.name || 'They')} needs to unlock this before you can change it</div>` : ''}
        ${calPreviewAs ? '<div class="cal-ed-note">Preview: nothing can be changed</div>' : ''}
        <input type="text" id="calEdTitle" placeholder="Title" value="${escapeHtml(ev.title)}" ${dis} />
        <div class="cal-chips">${chips}</div>
        <input type="date" id="calEdDate" value="${escapeHtml(rec ? ev.date : date)}" ${rec || !can ? 'disabled' : ''} ${rec ? 'title="Drag it to move one week"' : ''} />
        <div class="cal-ed-row">
            <input type="time" id="calEdStart" step="900" value="${escapeHtml(ev.startTime)}" ${dis} />
            <span>to</span>
            <input type="time" id="calEdEnd" step="900" value="${escapeHtml(ev.endTime === '24:00' ? '00:00' : ev.endTime)}" ${dis} />
        </div>
        <div class="cal-ed-next" id="calEdNext"></div>
        <div class="cal-ed-row cal-ed-travel">
            <span>Travel</span>
            <input type="number" id="calEdTravelBefore" min="0" step="5" placeholder="before" value="${ev.travelBefore || ''}" title="Minutes before" ${dis} />
            <input type="number" id="calEdTravelAfter" min="0" step="5" placeholder="after" value="${ev.travelAfter || ''}" title="Minutes after" ${dis} />
            <span>min</span>
        </div>
        <div class="cal-ed-row">
            <select id="calEdRepeat" ${dis}>
                ${Object.keys(RECURRENCE_LABELS).map(k => `<option value="${k}" ${ev.recurrence === k ? 'selected' : ''}>${RECURRENCE_LABELS[k] || 'No repeat'}</option>`).join('')}
            </select>
            <input type="date" id="calEdUntil" title="Repeat until (optional)" value="${escapeHtml(ev.recurrenceEnd || '')}" style="${rec ? '' : 'display:none;'}" ${dis} />
        </div>
        <input type="text" id="calEdDetails" placeholder="Details (optional)" value="${escapeHtml(ev.details || '')}" ${dis} />
        ${rec && can ? '<div class="cal-ed-note">Changes here apply to every week</div>' : ''}
        ${mine && shared ? `<label class="cal-ed-unlock"><input type="checkbox" ${ev.unlocked ? 'checked' : ''} ${calPreviewAs ? 'disabled' : ''} onchange="calSetUnlocked('${escapeHtml(id)}', this.checked)" /> Let others change this</label>` : ''}
        ${by || edited ? `<div class="cal-ed-meta">${by}${by && edited ? '<br>' : ''}${edited}</div>` : ''}
        <div class="cal-ed-actions">
            <button class="btn btn-outline btn-sm" onclick="calCopy('${escapeHtml(id)}')" title="Ctrl+C">Copy</button>
            <button class="btn btn-outline btn-sm" onclick="calCloseEditor();calDuplicate('${escapeHtml(id)}','${date}')" title="Same time next day">Duplicate</button>
            ${can && rec ? `<button class="btn btn-outline btn-sm cal-del" onclick="calDeleteOccurrence('${escapeHtml(id)}','${date}')">Delete this week</button>` : ''}
            ${can ? `<button class="btn btn-outline btn-sm cal-del" onclick="calDeleteOccurrence('${escapeHtml(id)}','${date}', true)">${rec ? 'Delete all' : 'Delete'}</button>` : ''}
            <button class="btn btn-primary btn-sm" onclick="calCloseEditor()">Done</button>
        </div>`;
    ed.style.display = 'block';
    const fields = ['calEdTitle', 'calEdDate', 'calEdStart', 'calEdEnd', 'calEdTravelBefore', 'calEdTravelAfter', 'calEdRepeat', 'calEdUntil', 'calEdDetails'];
    calEditing.snapshot = isNew;
    if (can) fields.forEach(f => {
        const el = document.getElementById(f);
        el.addEventListener('focus', () => calSnapshotOnce());
        el.addEventListener(f === 'calEdTitle' || f === 'calEdDetails' ? 'input' : 'change', () => calApplyEditor());
        el.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); calCloseEditor(); }
        });
    });
    calShowNextDayNote();
    calPositionEditor();
    const title = document.getElementById('calEdTitle');
    if (can) { title.focus(); if (!isNew) title.select(); }
}

function calSnapshotOnce() {
    if (calEditing && !calEditing.snapshot) { calPushUndo(); calEditing.snapshot = true; }
}

function calShowNextDayNote() {
    const note = document.getElementById('calEdNext');
    if (!note || !calEditing) return;
    const ev = calFindEvent(calEditing.id);
    if (!ev) return;
    const { s, e } = calSpan(ev);
    note.textContent = e > DAY_MIN ? `Ends next day · ${calDuration(e - s)}` : calDuration(e - s);
}

// Quick category pick from the chips
function calSetGroup(groupId) {
    if (!calEditing) return;
    const ev = calFindEvent(calEditing.id);
    if (!ev || !calGuard(ev)) return;
    calSnapshotOnce();
    ev.group = groupId;
    calStamp(ev);
    document.querySelectorAll('#calEditor .cal-chip').forEach(c => c.classList.toggle('on', c.getAttribute('onclick') === `calSetGroup('${groupId}')`));
    renderCalendar();
    renderEventList();
    renderTimeSummary();
}

function calApplyEditor() {
    if (!calEditing || calPreviewAs) return;
    const ev = calFindEvent(calEditing.id);
    if (!ev || !calCanEdit(ev)) return;
    const val = id => document.getElementById(id).value;
    ev.title = val('calEdTitle').trim();
    ev.details = val('calEdDetails').trim();
    const start = timeToMinutes(val('calEdStart') || ev.startTime);
    const end = timeToMinutes(val('calEdEnd') || ev.endTime);
    ev.startTime = minutesToTime(start);
    // End at or before the start = it finishes the next day
    ev.endTime = minutesToTime(end === start ? (start + 60) % DAY_MIN : end);
    ev.travelBefore = Math.max(0, Math.round(Number(val('calEdTravelBefore')) || 0));
    ev.travelAfter = Math.max(0, Math.round(Number(val('calEdTravelAfter')) || 0));
    const wasRec = isRecurring(ev);
    if (!wasRec && val('calEdDate')) { ev.date = val('calEdDate'); calEditing.date = ev.date; calSelected = { id: ev.id, date: ev.date }; }
    ev.recurrence = val('calEdRepeat');
    ev.recurrenceEnd = isRecurring(ev) ? (val('calEdUntil') || null) : null;
    if (!isRecurring(ev)) ev.skip = [];
    calStamp(ev);
    document.getElementById('calEdUntil').style.display = isRecurring(ev) ? '' : 'none';
    calShowNextDayNote();
    if (wasRec !== isRecurring(ev)) { const k = calEditing; calOpenEditor(k.id, k.date, k.isNew); }
    // Redraw the week but keep the editor open
    renderCalendar();
    renderEventList();
    renderTimeSummary();
}

// A new entry left without a title isn't kept
function calDropUntitled(editing) {
    const ev = calFindEvent(editing.id);
    if (editing.isNew && ev && !ev.title.trim()) {
        calData().events = calData().events.filter(e => e.id !== ev.id);
        calUndoStack.pop();
        if (calSelected && calSelected.id === ev.id) calSelected = null;
    } else if (ev && !ev.title.trim() && calCanEdit(ev)) {
        ev.title = 'Untitled';
    }
}

// silent: just hide it (used after deletes, undo and week changes)
function calCloseEditor(silent = false) {
    const ed = typeof document !== 'undefined' && document.getElementById ? document.getElementById('calEditor') : null;
    const editing = calEditing;
    calEditing = null;
    if (ed) ed.style.display = 'none';
    if (!editing) return;
    calDropUntitled(editing);
    if (!silent) updateUI();
}

function calPositionEditor() {
    const ed = document.getElementById('calEditor');
    if (!ed || !calEditing) return;
    if (window.innerWidth <= 600) { ed.classList.add('sheet'); ed.style.left = ed.style.top = ''; return; }
    ed.classList.remove('sheet');
    const block = document.querySelector(`.calendar-event[data-id="${CSS.escape(calEditing.id)}"][data-date="${calEditing.date}"]`);
    const r = block ? block.getBoundingClientRect() : { right: window.innerWidth / 2, left: window.innerWidth / 2, top: 120 };
    const w = 300, h = ed.offsetHeight || 340;
    let left = r.right + 8;
    if (left + w > window.innerWidth - 8) left = Math.max(8, r.left - w - 8);
    const top = Math.min(Math.max(8, r.top), window.innerHeight - h - 8);
    ed.style.left = left + 'px';
    ed.style.top = top + 'px';
}

// ----------------------------------------------------------------
// Mouse, touch and keyboard
// ----------------------------------------------------------------

let calInputReady = false;
let calDrag = null;

function calInitInput(grid) {
    if (calInputReady || !grid.addEventListener) return;
    calInputReady = true;
    grid.addEventListener('pointerdown', calPointerDown);
    grid.addEventListener('pointermove', e => {
        if (calDrag) return;
        const col = e.target.closest && e.target.closest('.calendar-day-col');
        if (col && e.pointerType === 'mouse') calTarget = { date: col.dataset.date, min: calMinuteAt(col, e.clientY, true), hover: true };
        // Show the resize cursor near an entry's real edges
        const block = e.target.closest && e.target.closest('.calendar-event:not(.overflow)');
        if (block) block.style.cursor = block.classList.contains('locked') ? 'pointer' : calEdgeAt(block, e.clientY, false) ? 'ns-resize' : '';
    });
    grid.addEventListener('dblclick', e => {
        if (e.target.closest('.calendar-event') || e.target.closest('.sleep-bar')) return;
        const col = e.target.closest('.calendar-day-col');
        if (!col || calPreviewAs) return;
        const start = calMinuteAt(col, e.clientY, true);
        const ev = calCreateEvent(col.dataset.date, start, start + 60);
        renderCalendar();
        calOpenEditor(ev.id, ev.date, true);
    });
    document.addEventListener('keydown', calKeyDown);
    document.addEventListener('pointerdown', e => {
        if (!e.target.closest('#calPalette') && !e.target.closest('.cal-swatch') && document.getElementById('calPalette')) { calClosePalette(); updateUI(); }
        if (!calEditing) return;
        if (e.target.closest('#calEditor') || e.target.closest('#calendarGrid')) return;
        calCloseEditor();
    });
    let resizeTimer = null;
    window.addEventListener('resize', () => {
        calPositionEditor();
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => { if (document.getElementById('tab-calendar')?.classList.contains('active')) renderCalendar(); }, 150);
    });
    // Stop the page scrolling while a touch drag is under way
    grid.addEventListener('touchmove', e => { if (calDrag && calDrag.active) e.preventDefault(); }, { passive: false });
}

// Which edge (if any) of an entry the pointer is on. Only an entry's real
// start and end can be dragged, not where it's cut off at 4am.
function calEdgeAt(block, clientY, touch) {
    const r = block.getBoundingClientRect();
    const zone = Math.min(touch ? 12 : 6, r.height / 3);
    if (block.dataset.realStart === '1' && clientY - r.top < zone) return 'top';
    if (block.dataset.realEnd === '1' && r.bottom - clientY < zone) return 'bottom';
    return '';
}

// Clock minutes (from midnight at the start of the column's date, so
// after midnight is past 1440) at a screen Y position, snapped
function calMinuteAt(col, clientY, floor = false) {
    const r = col.getBoundingClientRect();
    const raw = (clientY - r.top) / calPx;
    const snapped = floor ? Math.floor(raw / CAL_SNAP) * CAL_SNAP : calSnap(raw);
    return Math.max(0, Math.min(DAY_MIN, snapped)) + CAL_DAY_OFFSET;
}

function calColumnAt(clientX) {
    const cols = [...document.querySelectorAll('#calendarGrid .calendar-day-col')];
    let best = cols[0], dist = Infinity;
    cols.forEach(c => {
        const r = c.getBoundingClientRect();
        if (clientX >= r.left && clientX < r.right) { best = c; dist = -1; }
        else if (dist >= 0) {
            const d = Math.min(Math.abs(clientX - r.left), Math.abs(clientX - r.right));
            if (d < dist) { dist = d; best = c; }
        }
    });
    return best;
}

// Pointer position as clock minutes from the start of `baseDate`
function calAbsMinute(e, baseDate) {
    const col = calColumnAt(e.clientX);
    return calDayDiff(baseDate, col.dataset.date) * DAY_MIN + calMinuteAt(col, e.clientY);
}

function calPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    const touch = e.pointerType !== 'mouse';
    // Sleep bars: drag up and down within their own day
    const bar = e.target.closest('.sleep-bar');
    if (bar && (bar.classList.contains('fixed') || calPreviewAs)) return;   // someone else's sleep
    if (bar) {
        calDrag = { mode: 'sleep', kind: bar.dataset.kind, date: bar.dataset.date, col: bar.closest('.calendar-day-col'),
            x0: e.clientX, y0: e.clientY, active: false, touch, pointerId: e.pointerId };
        if (touch) calDrag.timer = setTimeout(() => { if (calDrag) { calDrag.active = true; if (navigator.vibrate) navigator.vibrate(10); } }, 280);
        calListen();
        return;
    }
    const block = e.target.closest('.calendar-event');
    if (block && block.classList.contains('overflow')) return;
    const col = e.target.closest('.calendar-day-col');
    if (!block && !col) return;
    if (!block && calPreviewAs) return;   // previewing: look, don't add
    // Clicking anywhere else in the week finishes the entry being edited
    if (calEditing && !(block && block.dataset.id === calEditing.id && block.dataset.date === calEditing.date)) {
        const editing = calEditing;
        calEditing = null;
        const ed = document.getElementById('calEditor');
        if (ed) ed.style.display = 'none';
        calDropUntitled(editing);
        if (!calFindEvent(editing.id)) {
            document.querySelectorAll(`[data-id="${CSS.escape(editing.id)}"]`).forEach(n => n.remove());
        }
    }
    if (block) {
        const ev = calFindEvent(block.dataset.id);
        const { s, e: end } = calSpan(ev);
        const locked = !calCanEdit(ev) || !!calPreviewAs;
        const edge = locked ? '' : calEdgeAt(block, e.clientY, touch);
        calDrag = {
            mode: edge ? 'resize-' + edge : 'move', block, id: block.dataset.id, date: block.dataset.date,
            s, e: end, x0: e.clientX, y0: e.clientY, copy: e.altKey, locked, active: false, touch, pointerId: e.pointerId
        };
        calDrag.grab = calAbsMinute(e, calDrag.date);
    } else {
        const anchor = calMinuteAt(col, e.clientY, true);
        calDrag = { mode: 'create', col, date: col.dataset.date, anchor, x0: e.clientX, y0: e.clientY, active: false, touch, pointerId: e.pointerId };
        calTarget = { date: col.dataset.date, min: anchor };
    }
    // Touch: hold still briefly to start dragging, otherwise it scrolls
    if (touch) {
        calDrag.timer = setTimeout(() => {
            if (!calDrag) return;
            calDrag.active = true;
            if (navigator.vibrate) navigator.vibrate(10);
            calDragStart();
        }, 280);
    }
    calListen();
}

function calListen() {
    document.addEventListener('pointermove', calPointerMove);
    document.addEventListener('pointerup', calPointerUp);
    document.addEventListener('pointercancel', calPointerCancel);
}

function calDragStart() {
    const d = calDrag;
    if (d.mode === 'sleep') return;
    if (d.mode === 'create') {
        d.ghost = document.createElement('div');
        d.ghost.className = 'calendar-event ghost';
        d.col.appendChild(d.ghost);
        d.newStart = d.anchor;
        d.newEnd = d.anchor + 60;
        calDrawGhost();
        return;
    }
    // Someone else's locked entry: only a copy (Alt) can be dragged
    if (calPreviewAs) { d.blocked = true; calReadOnly(); return; }
    if (d.locked && !d.copy) { d.blocked = true; calGuard(calFindEvent(d.id)); return; }
    if (d.copy) {
        d.ghost = d.block.cloneNode(true);
        d.ghost.classList.add('ghost');
        d.block.parentNode.appendChild(d.ghost);
    } else {
        d.ghost = d.block;
        // Hide its other pieces (travel, the other part of a long entry)
        document.querySelectorAll(`[data-id="${CSS.escape(d.id)}"][data-date="${d.date}"]`).forEach(n => { if (n !== d.block) n.style.visibility = 'hidden'; });
    }
    d.ghost.classList.add('dragging');
    d.ghost.style.left = '1px';
    d.ghost.style.width = 'calc(100% - 2px)';
    d.newStart = d.s;
    d.newEnd = d.e;
}

// Draw the dragged piece in the column its start falls in (cut at 4am)
function calDrawGhost() {
    const d = calDrag;
    const disp = d.newStart - CAL_DAY_OFFSET;
    const dayShift = Math.floor(disp / DAY_MIN);
    const colDate = calAddDays(d.date, dayShift);
    const col = document.querySelector(`#calendarGrid .calendar-day-col[data-date="${colDate}"]`);
    if (!col) { d.ghost.style.display = 'none'; return; }
    d.ghost.style.display = '';
    if (d.ghost.parentNode !== col) col.appendChild(d.ghost);
    const top = disp - dayShift * DAY_MIN;
    const bottom = Math.min(DAY_MIN, d.newEnd - CAL_DAY_OFFSET - dayShift * DAY_MIN);
    d.ghost.style.top = top * calPx + 'px';
    d.ghost.style.height = Math.max(14, (bottom - top) * calPx) + 'px';
    const label = `${calTimeLabel(d.newStart)} – ${calTimeLabel(d.newEnd)}`;
    const t = d.ghost.querySelector('.ev-time');
    if (t) t.textContent = label;
    else if (d.mode === 'create') d.ghost.innerHTML = `<span class="ev-time">${label}</span>`;
}

function calPointerMove(e) {
    const d = calDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    const moved = Math.hypot(e.clientX - d.x0, e.clientY - d.y0);
    if (!d.active) {
        if (d.touch) { if (moved > 8) calPointerCancel(); return; }
        if (moved < 4) return;
        d.active = true;
        calDragStart();
    }
    e.preventDefault();
    if (d.blocked) return;
    if (d.mode === 'sleep') {
        // Stays in its own day: only the height matters
        const col = document.querySelector(`#calendarGrid .calendar-day-col[data-date="${d.date}"]`) || d.col;
        const at = calMinuteAt(col, e.clientY);
        const cur = calSleepFor(d.date);
        let wake = cur.wake, bed = cur.bed;
        if (d.kind === 'wake') wake = Math.max(CAL_DAY_OFFSET, Math.min(at, bed - 30));
        else bed = Math.min(DAY_MIN + CAL_DAY_OFFSET, Math.max(at, wake + 30));
        calSleepPreview = { date: d.date, wake, bed };
        renderCalendar();
        return;
    }
    const at = calAbsMinute(e, d.date);
    if (d.mode === 'create') {
        const cur = at === d.anchor ? at + CAL_SNAP : at;
        d.newStart = Math.min(d.anchor, cur);
        d.newEnd = Math.max(d.anchor, cur);
        if (d.newEnd - d.newStart < CAL_SNAP) d.newEnd = d.newStart + CAL_SNAP;
        if (d.newEnd - d.newStart > DAY_MIN - CAL_SNAP) d.newEnd = d.newStart + DAY_MIN - CAL_SNAP;
    } else if (d.mode === 'move') {
        const delta = calSnap(at - d.grab);
        d.newStart = d.s + delta;
        d.newEnd = d.e + delta;
    } else if (d.mode === 'resize-top') {
        d.newStart = Math.max(d.e - (DAY_MIN - CAL_SNAP), Math.min(at, d.e - CAL_SNAP));
        d.newEnd = d.e;
    } else {
        d.newStart = d.s;
        d.newEnd = Math.min(d.s + DAY_MIN - CAL_SNAP, Math.max(at, d.s + CAL_SNAP));
    }
    calDrawGhost();
}

function calPointerUp(e) {
    const d = calDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    calEndDrag();
    if (d.mode === 'sleep') {
        const p = calSleepPreview;
        calSleepPreview = null;
        if (d.active && p) setSleepDay(p.date, p.wake, p.bed);
        else { renderCalendar(); calOpenSleepEditor(d.date, d.kind, e.clientX, e.clientY); }
        return;
    }
    if (!d.active) {
        // A plain click
        if (d.mode === 'create') {
            calSelected = null;
            renderCalendar();
            renderEventList();
        } else {
            calTarget = { date: d.date, min: d.s };
            if (e.altKey) return;
            calSelected = { id: d.id, date: d.date };
            renderCalendar();
            calOpenEditor(d.id, d.date);
        }
        return;
    }
    if (d.blocked) { renderCalendar(); return; }
    if (d.mode === 'create') {
        const ev = calCreateEvent(d.date, d.newStart, d.newEnd);
        calSelected = { id: ev.id, date: ev.date };
        renderCalendar();
        calOpenEditor(ev.id, ev.date, true);
        return;
    }
    if (!d.copy && d.newStart === d.s && d.newEnd === d.e) { renderCalendar(); return; }
    const newId = calMoveOccurrence(d.id, d.date, d.date, d.newStart, d.newEnd, d.copy || e.altKey);
    if (!newId) { renderCalendar(); return; }
    const placed = calFindEvent(newId);
    calSelected = { id: newId, date: placed ? placed.date : d.date };
    calTarget = { date: calSelected.date, min: timeToMinutes(placed ? placed.startTime : '09:00') };
    updateUI();
}

function calPointerCancel() {
    const d = calDrag;
    if (typeof calSleepPreview !== 'undefined') calSleepPreview = null;
    calEndDrag();
    if (d && d.active) renderCalendar();
}

function calEndDrag() {
    if (calDrag && calDrag.timer) clearTimeout(calDrag.timer);
    calDrag = null;
    document.body.classList.remove('cal-dragging');
    document.removeEventListener('pointermove', calPointerMove);
    document.removeEventListener('pointerup', calPointerUp);
    document.removeEventListener('pointercancel', calPointerCancel);
}

function calKeyDown(e) {
    const tab = document.getElementById('tab-calendar');
    if (!tab || !tab.classList.contains('active')) return;
    const typing = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT' || e.target.isContentEditable);
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z') { e.preventDefault(); calUndo(); return; }
    if (mod && key === 'c' && calSelected) { e.preventDefault(); calCopy(calSelected.id); return; }
    if (mod && key === 'v') { e.preventDefault(); calPaste(); return; }
    if (mod && key === 'd' && calSelected) { e.preventDefault(); calDuplicate(calSelected.id, calSelected.date); return; }
    if ((key === 'delete' || key === 'backspace') && calSelected) { e.preventDefault(); calDeleteOccurrence(calSelected.id, calSelected.date); return; }
    if (key === 'escape') { calSelected = null; calCloseEditor(); }
}
