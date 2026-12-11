(globalThis.APP_FILES = globalThis.APP_FILES || {})['calendar.js'] = '20261211-233852';
// ================================================================
// CALENDAR - a week view you set up by dragging.
//   Drag on empty space      create an event (then type its title)
//   Click an event           edit it (colour group, travel, repeat)
//   Drag an event            move it to another day or time
//   Drag its top or bottom   change its length (past midnight is fine)
//   Alt + drag               drop a copy
//   Ctrl+C / Ctrl+V          copy, then paste where the mouse is
//   Ctrl+Z                   undo
// Everything snaps to 15 minutes. Dragging or resizing one week of a
// repeating event changes only that week: the series skips that date
// and a one-off event takes its place.
//
// An event whose end is at or before its start runs past midnight into
// the next day (e.g. sleep 22:00 to 06:00). Travel before and after an
// event is stored on the event in minutes and drawn striped.
// ================================================================

let calendarWeekOffset = 0;

const CAL_DAY_START_MIN = 0;
const CAL_DAY_END_MIN = 24 * 60;
const CAL_OPEN_AT_MIN = 6 * 60;     // the week opens scrolled to 6am
const CAL_PX_PER_MIN = 0.9;
const CAL_MAX_LANES = 3;
const CAL_SNAP = 15;
const DAY_MIN = 24 * 60;

// Colours offered for groups (no pinks; green/amber/red are for status)
const CAL_PALETTE = ['#3b82f6', '#22d3ee', '#00d9a3', '#a855f7', '#6366f1', '#facc15', '#fb923c', '#64748b', '#a78bfa', '#0ea5e9'];

// Selected occurrence { id, date }, copied event, last spot pointed at
// in the grid { date, min }, and the undo history.
let calSelected = null;
let calClipboard = null;
let calTarget = null;
let calUndoStack = [];
let calEditing = null;   // { id, date, isNew }
let calScrolledOnce = false;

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

// Start and end of an event in minutes from the start of its day. An end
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
    const h = Math.floor(min / 60) % 24, m = ((min % 60) + 60) % 60;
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

// ----------------------------------------------------------------
// Groups
// ----------------------------------------------------------------

function calGroups() {
    if (!Array.isArray(appData.calendarGroups)) appData.calendarGroups = normalizeCalendarGroups(null);
    return appData.calendarGroups;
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
    const g = calGroup(id);
    if (g && name.trim()) g.name = name.trim();
    updateUI();
}

function cycleCalendarGroupColour(id) {
    const g = calGroup(id);
    if (!g) return;
    const i = CAL_PALETTE.indexOf(g.colour);
    g.colour = CAL_PALETTE[(i + 1) % CAL_PALETTE.length];
    updateUI();
}

function deleteCalendarGroup(id) {
    if (id === 'travel' || id === 'sleep') return;
    const g = calGroup(id);
    const used = (appData.events || []).filter(e => e.group === id).length;
    if (used && !confirm(`Remove "${g?.name}"? ${used} event${used === 1 ? '' : 's'} will lose their colour.`)) return;
    appData.calendarGroups = calGroups().filter(x => x.id !== id);
    (appData.events || []).forEach(e => { if (e.group === id) e.group = ''; });
    updateUI();
}

// ----------------------------------------------------------------
// Which days an event lands on
// ----------------------------------------------------------------

function isRecurring(ev) {
    return !!ev.recurrence && ev.recurrence !== 'none';
}

// Does the event start on this day?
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
    return (appData.events || []).filter(e => eventOccursOn(e, day));
}

// Everything to draw (or count) on one day: event pieces and travel
// pieces, including the part of last night's event that runs past
// midnight and travel that spills over from the day before or after.
// Minutes are from the start of `day`.
function calDayPieces(day) {
    const iso = toLocalISODate(day);
    const pieces = [];
    for (let k = -1; k <= 1; k++) {
        const occDay = new Date(day.getFullYear(), day.getMonth(), day.getDate() + k);
        const occ = toLocalISODate(occDay);
        const off = k * DAY_MIN;    // minutes to add to the event's own times
        (appData.events || []).forEach(ev => {
            if (!eventOccursOn(ev, occDay)) return;
            const { s, e } = calSpan(ev);
            const clip = (a, b) => [Math.max(0, a + off), Math.min(DAY_MIN, b + off)];
            const [a, b] = clip(s, e);
            if (b > a) pieces.push({ kind: 'event', ev, occ, start: a, end: b, realStart: a === s + off, realEnd: b === e + off, off });
            if (ev.travelBefore) {
                const [ta, tb] = clip(s - ev.travelBefore, s);
                if (tb > ta) pieces.push({ kind: 'travel', ev, occ, start: ta, end: tb, side: 'before' });
            }
            if (ev.travelAfter) {
                const [ta, tb] = clip(e, e + ev.travelAfter);
                if (tb > ta) pieces.push({ kind: 'travel', ev, occ, start: ta, end: tb, side: 'after' });
            }
        });
    }
    // Sleep: tonight from bedtime, and the end of last night's sleep
    for (let k = -1; k <= 0; k++) {
        const nightDay = new Date(day.getFullYear(), day.getMonth(), day.getDate() + k);
        const n = typeof calSleepNight === 'function' ? calSleepNight(toLocalISODate(nightDay)) : null;
        if (!n) continue;
        const off = k * DAY_MIN;
        const a = Math.max(0, n.bedMin + off), b = Math.min(DAY_MIN, n.wakeMin + off);
        if (b > a) pieces.push({ kind: 'sleep', night: n.night, sleep: n, start: a, end: b, realStart: a === n.bedMin + off, realEnd: b === n.wakeMin + off });
    }
    return pieces.map(p => ({ ...p, day: iso }));
}

function getWeekStart(offset) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dow = (today.getDay() + 6) % 7;
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() - dow + offset * 7);
}

function calFindEvent(id) {
    return (appData.events || []).find(e => e.id === id);
}

// ----------------------------------------------------------------
// Changes (all go through here so they can be undone)
// ----------------------------------------------------------------

function calPushUndo() {
    calUndoStack.push(JSON.stringify({ events: appData.events || [], sleep: appData.sleep || null }));
    if (calUndoStack.length > 40) calUndoStack.shift();
}

function calUndo() {
    if (!calUndoStack.length) { setStatus('Nothing to undo', 'error'); return; }
    const snap = JSON.parse(calUndoStack.pop());
    appData.events = snap.events;
    if (snap.sleep) appData.sleep = snap.sleep;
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

// Move (or copy) one occurrence. Times are minutes from the start of
// toDate and may run past midnight. A one-off event just moves. One week
// of a repeating event is split off as a one-off. Returns the id of the
// event that now sits in the new spot.
function calMoveOccurrence(id, fromDate, toDate, startMin, endMin, copy = false) {
    const ev = calFindEvent(id);
    if (!ev) return null;
    calPushUndo();
    const times = calPlace(toDate, startMin, endMin);
    if (!copy && !isRecurring(ev)) {
        Object.assign(ev, times);
        return ev.id;
    }
    if (!copy) ev.skip = [...new Set([...(ev.skip || []), fromDate])];
    const one = {
        id: genId(), title: ev.title, details: ev.details || '', recurrence: 'none', recurrenceEnd: null, skip: [],
        group: ev.group || '', travelBefore: ev.travelBefore || 0, travelAfter: ev.travelAfter || 0, ...times
    };
    appData.events.push(one);
    return one.id;
}

function calCreateEvent(date, startMin, endMin, title = '', extra = {}) {
    calPushUndo();
    const ev = {
        id: genId(), title, details: '', recurrence: 'none', recurrenceEnd: null, skip: [],
        group: '', travelBefore: 0, travelAfter: 0, ...extra, ...calPlace(date, startMin, endMin)
    };
    appData.events = appData.events || [];
    appData.events.push(ev);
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
    if (!ev) return;
    calPushUndo();
    if (isRecurring(ev) && !wholeSeries) ev.skip = [...new Set([...(ev.skip || []), date])];
    else appData.events = appData.events.filter(e => e.id !== id);
    if (calSelected && calSelected.id === id) calSelected = null;
    calCloseEditor(true);
    updateUI();
}

// Copy this week's one-off events into the week after. Repeating events
// already carry on, and anything already there isn't doubled up.
function calCopyWeekToNext(weekStart = getWeekStart(calWeekOffsetSafe())) {
    const start = toLocalISODate(weekStart), end = calAddDays(start, 6);
    const events = appData.events || [];
    const key = e => `${e.date}|${e.startTime}|${e.endTime}|${e.title}`;
    const have = new Set(events.map(key));
    const copies = events
        .filter(e => !isRecurring(e) && e.date >= start && e.date <= end)
        .map(e => ({ ...e, id: genId(), skip: [], date: calAddDays(e.date, 7) }))
        .filter(e => !have.has(key(e)));
    if (!copies.length) { setStatus('Nothing new to copy', 'error'); return 0; }
    calPushUndo();
    events.push(...copies);
    appData.events = events;
    calendarWeekOffset = calWeekOffsetSafe() + 1;
    updateUI();
    setStatus(`Copied ${copies.length} event${copies.length === 1 ? '' : 's'} to next week`, 'success');
    return copies.length;
}

function calWeekOffsetSafe() { return calendarWeekOffset || 0; }

function deleteEvent(id) {
    calPushUndo();
    appData.events = (appData.events || []).filter(e => e.id !== id);
    updateUI();
}

function deleteEventPrompt(id) {
    const title = calFindEvent(id)?.title || 'this event';
    if (confirm(`Delete "${title}"? If it repeats, this removes every week.`)) deleteEvent(id);
}

// Quick add: a one hour event at the spot last clicked, or 9am today
function calQuickAdd() {
    const week = getWeekStart(calWeekOffsetSafe());
    const today = toLocalISODate(new Date());
    const inWeek = today >= toLocalISODate(week) && today <= calAddDays(toLocalISODate(week), 6);
    const date = calTarget?.date || (inWeek ? today : toLocalISODate(week));
    const start = calTarget?.min ?? 9 * 60;
    const ev = calCreateEvent(date, start, start + 60);
    calSelected = { id: ev.id, date };
    renderCalendar();
    calOpenEditor(ev.id, date, true);
}

function calendarShiftWeek(delta) {
    calendarWeekOffset += delta;
    calCloseEditor(true);
    renderCalendar();
    renderTimeSummary();
}

function calendarGoToday() {
    calendarWeekOffset = 0;
    calCloseEditor(true);
    renderCalendar();
    renderTimeSummary();
}

// ----------------------------------------------------------------
// Layout
// ----------------------------------------------------------------

function layoutDayEvents(items) {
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
        if (lanes <= CAL_MAX_LANES) placed.forEach(p => visible.push({ ...p, totalLanes: lanes }));
        else {
            placed.filter(p => p.lane < CAL_MAX_LANES - 1).forEach(p => visible.push({ ...p, totalLanes: CAL_MAX_LANES }));
            overflowItems.push(...placed.filter(p => p.lane >= CAL_MAX_LANES - 1));
        }
    });
    return { visible, overflowCount: overflowItems.length, overflowItems };
}

// ----------------------------------------------------------------
// Render
// ----------------------------------------------------------------

function renderCalendar() {
    const grid = document.getElementById('calendarGrid');
    if (!grid) return;
    calInitInput(grid);
    const weekStart = getWeekStart(calWeekOffsetSafe());
    const todayIso = toLocalISODate(new Date());
    const days = Array.from({ length: 7 }, (_, i) => new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i));

    const fmtOpt = { day: 'numeric', month: 'short' };
    const label = document.getElementById('calendarWeekLabel');
    if (label) label.textContent = (calWeekOffsetSafe() === 0 ? 'This Week · ' : '') +
        `${weekStart.toLocaleDateString('en-AU', fmtOpt)} - ${days[6].toLocaleDateString('en-AU', fmtOpt)}`;
    const pasteBtn = document.getElementById('calPasteBtn');
    if (pasteBtn) {
        pasteBtn.style.display = calClipboard ? '' : 'none';
        pasteBtn.title = calClipboard ? `Paste "${calClipboard.title}" at the spot you last clicked` : '';
    }
    const undoBtn = document.getElementById('calUndoBtn');
    if (undoBtn) undoBtn.disabled = !calUndoStack.length;

    const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const gridHeight = (CAL_DAY_END_MIN - CAL_DAY_START_MIN) * CAL_PX_PER_MIN;
    const y = min => (min - CAL_DAY_START_MIN) * CAL_PX_PER_MIN;

    let headerCells = `<div class="calendar-header-cell corner"></div>`;
    days.forEach((d, i) => {
        headerCells += `<div class="calendar-header-cell ${toLocalISODate(d) === todayIso ? 'is-today' : ''}">
            ${dayNames[i]}<span class="daynum">${d.getDate()}</span></div>`;
    });

    let timeAxis = `<div class="calendar-time-col" style="height:${gridHeight}px;">`;
    for (let m = CAL_DAY_START_MIN + 60; m < CAL_DAY_END_MIN; m += 60) {
        timeAxis += `<span class="calendar-time-label" style="top:${y(m)}px;">${calTimeLabel(m)}</span>`;
    }
    timeAxis += `</div>`;

    let lines = '';
    for (let m = CAL_DAY_START_MIN; m <= CAL_DAY_END_MIN; m += 30) {
        lines += `<div class="calendar-hour-line ${m % 60 ? 'half' : ''}" style="top:${y(m)}px;"></div>`;
    }

    let dayCols = '';
    days.forEach(day => {
        const iso = toLocalISODate(day);
        const pieces = calDayPieces(day);
        const items = pieces.filter(p => p.kind === 'event').map(p => ({ ...p, startMin: p.start, endMin: p.end }));
        const { visible, overflowCount, overflowItems } = layoutDayEvents(items);
        const laneOf = new Map(visible.map(v => [v.ev.id + '|' + v.occ, v]));

        let blocks = '';
        // Sleep bands at the back, with grab edges and labels
        pieces.filter(p => p.kind === 'sleep').forEach(p => {
            const n = p.sleep;
            blocks += `<div class="cal-sleep ${n.custom ? 'custom' : ''}" style="top:${y(p.start)}px;height:${(p.end - p.start) * CAL_PX_PER_MIN}px;--c:${calGroupColour('sleep')};">
                ${p.realStart ? `<div class="sleep-handle top" data-night="${n.night}" data-edge="bed" title="Drag to change bedtime"></div>
                    <button class="sleep-label" data-night="${n.night}" onclick="calOpenSleepEditor('${n.night}', event.clientX, event.clientY)">Bed ${calTimeLabel(n.bedMin)}</button>` : ''}
                ${p.realEnd ? `<button class="sleep-label bottom" data-night="${n.night}" onclick="calOpenSleepEditor('${n.night}', event.clientX, event.clientY)">Up ${calTimeLabel(n.wakeMin)} · ${calDuration(n.wakeMin - n.bedMin)}</button>
                    <div class="sleep-handle bottom" data-night="${n.night}" data-edge="wake" title="Drag to change wake time"></div>` : ''}
            </div>`;
        });
        // Travel first so events sit on top
        pieces.filter(p => p.kind === 'travel').forEach(p => {
            const v = laneOf.get(p.ev.id + '|' + p.occ);
            const w = v ? 100 / v.totalLanes : 100, lane = v ? v.lane : 0;
            blocks += `<div class="cal-travel" data-id="${escapeHtml(p.ev.id)}" data-date="${p.occ}"
                style="top:${y(p.start)}px;height:${(p.end - p.start) * CAL_PX_PER_MIN}px;left:calc(${lane * w}% + 2px);width:calc(${w}% - 4px);--c:${calGroupColour('travel')};"
                title="Travel ${calDuration(p.side === 'before' ? p.ev.travelBefore : p.ev.travelAfter)}"></div>`;
        });
        visible.forEach(p => {
            const { ev, start, end, lane, totalLanes, occ } = p;
            const height = Math.max(18, (end - start) * CAL_PX_PER_MIN);
            const w = 100 / totalLanes;
            const selected = calSelected && calSelected.id === ev.id && calSelected.date === occ;
            const showTime = height >= 28;
            const showDetails = ev.details && height >= (totalLanes === 1 ? 40 : 52);
            const colour = ev.group ? calGroupColour(ev.group) : '';
            const style = colour ? `--ev:${colour};--ev-ink:${calTextColour(colour)};` : '';
            const { s, e } = calSpan(ev);
            blocks += `
                <div class="calendar-event ${colour ? 'grouped' : ''} ${isRecurring(ev) ? 'recurring' : ''} ${selected ? 'selected' : ''}"
                     data-id="${escapeHtml(ev.id)}" data-date="${occ}" data-off="${p.off}" data-start="${start}" data-end="${end}"
                     data-real-start="${p.realStart ? 1 : 0}" data-real-end="${p.realEnd ? 1 : 0}"
                     style="${style}top:${y(start)}px;height:${height}px;left:calc(${lane * w}% + 2px);width:calc(${w}% - 4px);"
                     title="${escapeHtml(ev.title + (ev.details ? ' - ' + ev.details : ''))}">
                    <span class="ev-title">${escapeHtml(ev.title || 'New event')}${isRecurring(ev) ? ' <span class="ev-repeat">↻</span>' : ''}</span>
                    ${showTime ? `<span class="ev-time">${calTimeLabel(s)} - ${calTimeLabel(e)}</span>` : ''}
                    ${showDetails ? `<span class="ev-details">${escapeHtml(ev.details)}</span>` : ''}
                </div>`;
        });
        if (overflowCount > 0) {
            const top = y(Math.min(...overflowItems.map(i => i.startMin)));
            const w = 100 / CAL_MAX_LANES;
            const titles = overflowItems.map(i => `${i.ev.title} (${i.ev.startTime}-${i.ev.endTime})`).join(', ');
            blocks += `<div class="calendar-event overflow" style="top:${top}px;height:22px;left:calc(${(CAL_MAX_LANES - 1) * w}% + 2px);width:calc(${w}% - 4px);"
                data-msg="${escapeHtml(overflowCount + ' more: ' + titles)}" onclick="alert(this.dataset.msg)" title="${escapeHtml(titles)}">
                <span class="ev-title">+${overflowCount} more</span></div>`;
        }
        const target = calTarget && calTarget.date === iso && calTarget.min !== undefined && !calTarget.hover
            ? `<div class="cal-target" style="top:${y(calTarget.min)}px;"></div>` : '';
        dayCols += `<div class="calendar-day-col ${iso === todayIso ? 'is-today' : ''}" data-date="${iso}" style="height:${gridHeight}px;">${lines}${target}${blocks}</div>`;
    });

    grid.innerHTML = `<div class="calendar-grid">${headerCells}${timeAxis}${dayCols}</div>`;
    if (!calScrolledOnce && grid.offsetHeight) {
        grid.scrollTop = (CAL_OPEN_AT_MIN - CAL_DAY_START_MIN) * CAL_PX_PER_MIN;
        calScrolledOnce = true;
    }
    if (calEditing) calPositionEditor();
    renderCalendarGroups();
    if (typeof renderSleepCard === 'function') renderSleepCard();
}

const RECURRENCE_LABELS = { none: '', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', fortnightly: 'Fortnightly', monthly: 'Monthly', yearly: 'Yearly' };

function renderEventList() {
    const container = document.getElementById('eventList');
    if (!container) return;
    const events = appData.events || [];
    if (events.length === 0) {
        container.innerHTML = `<div class="empty-state"><div class="icon">🗓️</div><div class="message">No events yet</div><div class="sub">Drag on the week above to add one</div></div>`;
        return;
    }
    const sorted = [...events].sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
    container.innerHTML = sorted.map(ev => `
        <div class="event-list-item">
            <div class="ev-main">
                <span class="ev-name"><span class="cal-dot" style="background:${ev.group ? calGroupColour(ev.group) : 'var(--mint)'}"></span>${escapeHtml(ev.title)}${RECURRENCE_LABELS[ev.recurrence] ? `<span class="recur-tag">${RECURRENCE_LABELS[ev.recurrence]}</span>` : ''}</span>
                <span class="ev-meta">${escapeHtml(`${ev.date} · ${ev.startTime}-${ev.endTime}${ev.details ? ' · ' + ev.details : ''}${ev.recurrenceEnd ? ' · until ' + ev.recurrenceEnd : ''}`)}</span>
            </div>
            <button class="delete-btn" onclick="deleteEventPrompt('${escapeHtml(ev.id)}')">✕</button>
        </div>`).join('');
}

function renderCalendarGroups() {
    const box = document.getElementById('calGroupList');
    if (!box) return;
    box.innerHTML = calGroups().map(g => `
        <div class="cal-group-row">
            <button class="cal-swatch" style="background:${g.colour}" onclick="cycleCalendarGroupColour('${escapeHtml(g.id)}')" title="Change colour"></button>
            <input type="text" class="inline-edit" value="${escapeHtml(g.name)}" onchange="renameCalendarGroup('${escapeHtml(g.id)}', this.value)" />
            ${g.id === 'travel' || g.id === 'sleep' ? '<span class="cal-group-fixed">built in</span>'
                : `<button class="delete-btn" onclick="deleteCalendarGroup('${escapeHtml(g.id)}')" title="Remove">✕</button>`}
        </div>`).join('');
}

// ----------------------------------------------------------------
// Time summary: hours per group, travel, sleep and free time
// ----------------------------------------------------------------

// Minutes per group for the week starting `weekStart` (a Monday), plus
// free time: hours in the week with nothing booked (travel counts as
// booked). Overlapping events each count for their own group.
function calWeekTime(weekStart) {
    const byGroup = {};
    let hasEvents = false;   // sleep alone doesn't make a week count in averages
    const marks = [];   // [start, end] in minutes from the start of the week
    for (let i = 0; i < 7; i++) {
        const day = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
        calDayPieces(day).forEach(p => {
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
    const weekStart = getWeekStart(calWeekOffsetSafe());
    const all = [0, 1, 2, 3].map(n => calWeekTime(new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() - n * 7)));
    const thisWeek = all[0];
    // Average only the weeks that have something in them
    const filled = all.filter(w => !w.empty);
    const weeks = filled.length ? filled : [thisWeek];
    const avg = key => weeks.reduce((t, w) => t + (key === 'free' ? w.free : (w.byGroup[key] || 0)), 0) / weeks.length;
    const hrs = m => (m / 60).toFixed(1).replace(/\.0$/, '') + 'h';
    const rows = [
        ...calGroups().map(g => ({ key: g.id, name: g.name, colour: g.colour })),
        { key: '', name: 'No group', colour: '#00d9a3' }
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
            <thead><tr><th></th><th>This week</th><th>${weeks.length > 1 ? weeks.length + '-week avg' : 'Avg'}</th></tr></thead>
            <tbody>${rows.map(r => {
                const m = r.key === 'free' ? thisWeek.free : (thisWeek.byGroup[r.key] || 0);
                return `<tr class="${r.key === 'free' ? 'free' : ''}">
                    <td>${r.colour ? `<span class="cal-dot" style="background:${r.colour}"></span>` : '<span class="cal-dot free"></span>'}${escapeHtml(r.name)}</td>
                    <td>${hrs(m)}</td><td>${hrs(avg(r.key))}</td></tr>`;
            }).join('')}</tbody>
        </table>
        <div class="cal-time-note">Free time is time with nothing booked. Overlaps count once.</div>`;
}

// ----------------------------------------------------------------
// Editor (small panel by the event; a sheet at the bottom on phones)
// ----------------------------------------------------------------

function calOpenEditor(id, date, isNew = false) {
    const ev = calFindEvent(id);
    if (!ev) return;
    // Switching straight to another event: tidy up the one being edited
    if (calEditing && calEditing.id !== id) calDropUntitled(calEditing);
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
    const chips = [{ id: '', name: 'None', colour: '#00d9a3' }, ...calGroups().filter(g => g.id !== 'travel' && g.id !== 'sleep')]
        .map(g => `<button type="button" class="cal-chip ${(ev.group || '') === g.id ? 'on' : ''}" style="--c:${g.colour}" onclick="calSetGroup('${escapeHtml(g.id)}')">${escapeHtml(g.name)}</button>`).join('');
    // A repeating event's editor changes the whole series, so it shows the
    // series' own times. Dragging is how one week gets changed.
    ed.innerHTML = `
        <input type="text" id="calEdTitle" placeholder="Title" value="${escapeHtml(ev.title)}" />
        <div class="cal-chips">${chips}</div>
        <input type="date" id="calEdDate" value="${escapeHtml(rec ? ev.date : date)}" ${rec ? 'disabled title="Drag it to move one week"' : ''} />
        <div class="cal-ed-row">
            <input type="time" id="calEdStart" step="900" value="${escapeHtml(ev.startTime)}" />
            <span>to</span>
            <input type="time" id="calEdEnd" step="900" value="${escapeHtml(ev.endTime === '24:00' ? '00:00' : ev.endTime)}" />
        </div>
        <div class="cal-ed-next" id="calEdNext"></div>
        <div class="cal-ed-row cal-ed-travel">
            <span>Travel</span>
            <input type="number" id="calEdTravelBefore" min="0" step="5" placeholder="before" value="${ev.travelBefore || ''}" title="Minutes before" />
            <input type="number" id="calEdTravelAfter" min="0" step="5" placeholder="after" value="${ev.travelAfter || ''}" title="Minutes after" />
            <span>min</span>
        </div>
        <div class="cal-ed-row">
            <select id="calEdRepeat">
                ${Object.keys(RECURRENCE_LABELS).map(k => `<option value="${k}" ${ev.recurrence === k ? 'selected' : ''}>${RECURRENCE_LABELS[k] || 'No repeat'}</option>`).join('')}
            </select>
            <input type="date" id="calEdUntil" title="Repeat until (optional)" value="${escapeHtml(ev.recurrenceEnd || '')}" style="${rec ? '' : 'display:none;'}" />
        </div>
        <input type="text" id="calEdDetails" placeholder="Details (optional)" value="${escapeHtml(ev.details || '')}" />
        ${rec ? '<div class="cal-ed-note">Changes here apply to every week</div>' : ''}
        <div class="cal-ed-actions">
            <button class="btn btn-outline btn-sm" onclick="calCopy('${escapeHtml(id)}')" title="Ctrl+C">Copy</button>
            <button class="btn btn-outline btn-sm" onclick="calCloseEditor();calDuplicate('${escapeHtml(id)}','${date}')" title="Same time next day">Duplicate</button>
            ${rec ? `<button class="btn btn-outline btn-sm cal-del" onclick="calDeleteOccurrence('${escapeHtml(id)}','${date}')">Delete this week</button>` : ''}
            <button class="btn btn-outline btn-sm cal-del" onclick="calDeleteOccurrence('${escapeHtml(id)}','${date}', true)">${rec ? 'Delete all' : 'Delete'}</button>
            <button class="btn btn-primary btn-sm" onclick="calCloseEditor()">Done</button>
        </div>`;
    ed.style.display = 'block';
    const fields = ['calEdTitle', 'calEdDate', 'calEdStart', 'calEdEnd', 'calEdTravelBefore', 'calEdTravelAfter', 'calEdRepeat', 'calEdUntil', 'calEdDetails'];
    calEditing.snapshot = isNew;
    fields.forEach(f => {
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
    title.focus();
    if (!isNew) title.select();
}

function calSnapshotOnce() {
    if (calEditing && !calEditing.snapshot) { calPushUndo(); calEditing.snapshot = true; }
}

function calShowNextDayNote() {
    const note = document.getElementById('calEdNext');
    if (!note || !calEditing) return;
    const ev = calFindEvent(calEditing.id);
    const { s, e } = calSpan(ev);
    note.textContent = e > DAY_MIN ? `Ends next day · ${calDuration(e - s)}` : calDuration(e - s);
}

// Quick group pick from the chips
function calSetGroup(groupId) {
    if (!calEditing) return;
    const ev = calFindEvent(calEditing.id);
    if (!ev) return;
    calSnapshotOnce();
    ev.group = groupId;
    document.querySelectorAll('#calEditor .cal-chip').forEach(c => c.classList.toggle('on', c.getAttribute('onclick') === `calSetGroup('${groupId}')`));
    try { refreshUnsavedState(); } catch (e) {}
    renderCalendar();
    renderEventList();
    renderTimeSummary();
}

function calApplyEditor() {
    if (!calEditing) return;
    const ev = calFindEvent(calEditing.id);
    if (!ev) return;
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
    document.getElementById('calEdUntil').style.display = isRecurring(ev) ? '' : 'none';
    calShowNextDayNote();
    if (wasRec !== isRecurring(ev)) { const k = calEditing; calOpenEditor(k.id, k.date, k.isNew); }
    // Save quietly while typing; redraw the week but keep the editor
    try { refreshUnsavedState(); } catch (e) {}
    renderCalendar();
    renderEventList();
    renderTimeSummary();
}

// A new event left without a title isn't kept
function calDropUntitled(editing) {
    const ev = calFindEvent(editing.id);
    if (editing.isNew && ev && !ev.title.trim()) {
        appData.events = appData.events.filter(e => e.id !== ev.id);
        calUndoStack.pop();
        if (calSelected && calSelected.id === ev.id) calSelected = null;
    } else if (ev && !ev.title.trim()) {
        ev.title = 'Untitled';
    }
}

// silent: just hide it (used after deletes, undo and week changes)
function calCloseEditor(silent = false) {
    const ed = document.getElementById('calEditor');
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
    const w = 300, h = ed.offsetHeight || 320;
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
    if (calInputReady) return;
    calInputReady = true;
    grid.addEventListener('pointerdown', calPointerDown);
    grid.addEventListener('pointermove', e => {
        if (calDrag) return;
        const col = e.target.closest && e.target.closest('.calendar-day-col');
        if (col && e.pointerType === 'mouse') calTarget = { date: col.dataset.date, min: calMinuteAt(col, e.clientY, true), hover: true };
        // Show the resize cursor near an event's real edges
        const block = e.target.closest && e.target.closest('.calendar-event:not(.overflow)');
        if (block) block.style.cursor = calEdgeAt(block, e.clientY, false) ? 'ns-resize' : '';
    });
    grid.addEventListener('dblclick', e => {
        if (e.target.closest('.calendar-event')) return;
        const col = e.target.closest('.calendar-day-col');
        if (!col) return;
        const start = calMinuteAt(col, e.clientY, true);
        const ev = calCreateEvent(col.dataset.date, start, start + 60);
        renderCalendar();
        calOpenEditor(ev.id, col.dataset.date, true);
    });
    document.addEventListener('keydown', calKeyDown);
    document.addEventListener('pointerdown', e => {
        if (!calEditing) return;
        if (e.target.closest('#calEditor') || e.target.closest('#calendarGrid')) return;
        calCloseEditor();
    });
    window.addEventListener('resize', () => calPositionEditor());
    // Stop the page scrolling while a touch drag is under way
    grid.addEventListener('touchmove', e => { if (calDrag && calDrag.active) e.preventDefault(); }, { passive: false });
}

// Which edge (if any) of an event the pointer is on. Only an event's real
// start and end can be dragged, not the midnight cut of an overnight one.
function calEdgeAt(block, clientY, touch) {
    const r = block.getBoundingClientRect();
    const zone = Math.min(touch ? 12 : 7, r.height / 3);
    if (block.dataset.realStart === '1' && clientY - r.top < zone) return 'top';
    if (block.dataset.realEnd === '1' && r.bottom - clientY < zone) return 'bottom';
    return '';
}

// Minute of the day at a screen Y position in a day column, snapped
function calMinuteAt(col, clientY, floor = false) {
    const r = col.getBoundingClientRect();
    const raw = CAL_DAY_START_MIN + (clientY - r.top) / CAL_PX_PER_MIN;
    const snapped = floor ? Math.floor(raw / CAL_SNAP) * CAL_SNAP : calSnap(raw);
    return Math.max(CAL_DAY_START_MIN, Math.min(CAL_DAY_END_MIN, snapped));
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

// Pointer position as minutes from the start of `baseDate` (so a spot on
// the next day is past 1440)
function calAbsMinute(e, baseDate) {
    const col = calColumnAt(e.clientX);
    return calDayDiff(baseDate, col.dataset.date) * DAY_MIN + calMinuteAt(col, e.clientY);
}

function calPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest('.sleep-label')) return;     // its own click opens the night
    const handle = e.target.closest('.sleep-handle');
    if (handle) {
        calDrag = { mode: 'sleep-' + handle.dataset.edge, night: handle.dataset.night, x0: e.clientX, y0: e.clientY,
            active: false, touch: e.pointerType !== 'mouse', pointerId: e.pointerId };
        if (calDrag.touch) calDrag.timer = setTimeout(() => { if (calDrag) { calDrag.active = true; if (navigator.vibrate) navigator.vibrate(10); } }, 280);
        document.addEventListener('pointermove', calPointerMove);
        document.addEventListener('pointerup', calPointerUp);
        document.addEventListener('pointercancel', calPointerCancel);
        return;
    }
    const block = e.target.closest('.calendar-event');
    if (block && block.classList.contains('overflow')) return;
    const col = e.target.closest('.calendar-day-col');
    if (!block && !col) return;
    const touch = e.pointerType !== 'mouse';
    // Clicking anywhere else in the week finishes the event being edited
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
        const edge = calEdgeAt(block, e.clientY, touch);
        calDrag = {
            mode: edge ? 'resize-' + edge : 'move', block, id: block.dataset.id, date: block.dataset.date,
            s, e: end, segStart: Number(block.dataset.start), segEnd: Number(block.dataset.end),
            x0: e.clientX, y0: e.clientY, copy: e.altKey, active: false, touch, pointerId: e.pointerId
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
    document.addEventListener('pointermove', calPointerMove);
    document.addEventListener('pointerup', calPointerUp);
    document.addEventListener('pointercancel', calPointerCancel);
}

function calDragStart() {
    const d = calDrag;
    if (d.mode.startsWith('sleep')) return;
    if (d.mode === 'create') {
        d.ghost = document.createElement('div');
        d.ghost.className = 'calendar-event ghost';
        d.col.appendChild(d.ghost);
        d.newStart = d.anchor;
        d.newEnd = d.anchor + 60;
        calDrawGhost();
        return;
    }
    if (d.copy) {
        d.ghost = d.block.cloneNode(true);
        d.ghost.classList.add('ghost');
        d.block.parentNode.appendChild(d.ghost);
    } else {
        d.ghost = d.block;
        // Hide its other pieces (travel, the other half of an overnight event)
        document.querySelectorAll(`[data-id="${CSS.escape(d.id)}"][data-date="${d.date}"]`).forEach(n => { if (n !== d.block) n.style.visibility = 'hidden'; });
    }
    d.ghost.classList.add('dragging');
    d.ghost.style.left = '2px';
    d.ghost.style.width = 'calc(100% - 4px)';
    d.newStart = d.s;
    d.newEnd = d.e;
}

// Draw the dragged piece in the column of its start (clipped at midnight)
function calDrawGhost() {
    const d = calDrag;
    const base = d.date;
    const dayShift = Math.floor(d.newStart / DAY_MIN);
    const colDate = calAddDays(base, dayShift);
    const col = document.querySelector(`#calendarGrid .calendar-day-col[data-date="${colDate}"]`);
    if (!col) { d.ghost.style.display = 'none'; return; }
    d.ghost.style.display = '';
    if (d.ghost.parentNode !== col) col.appendChild(d.ghost);
    const top = d.newStart - dayShift * DAY_MIN;
    const bottom = Math.min(DAY_MIN, d.newEnd - dayShift * DAY_MIN);
    d.ghost.style.top = (top - CAL_DAY_START_MIN) * CAL_PX_PER_MIN + 'px';
    d.ghost.style.height = Math.max(18, (bottom - top) * CAL_PX_PER_MIN) + 'px';
    const label = `${calTimeLabel(d.newStart)} - ${calTimeLabel(d.newEnd)}${d.newEnd - dayShift * DAY_MIN > DAY_MIN ? ' (next day)' : ''}`;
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
    if (d.mode.startsWith('sleep')) {
        // Minutes from the start of that night's evening
        const at = calAbsMinute(e, d.night);
        const n = calSleepNight(d.night) || sleepMinutes(getSleep().bed || '22:00', getSleep().wake || '06:00');
        let bed = n.bedMin, wake = n.wakeMin;
        if (d.mode === 'sleep-bed') bed = Math.max(12 * 60, Math.min(at, wake - 60));
        else wake = Math.max(bed + 60, Math.min(at, DAY_MIN + 18 * 60));
        const t = m => minutesToTime(((m % DAY_MIN) + DAY_MIN) % DAY_MIN);
        calSleepPreview = { night: d.night, bed: t(bed), wake: t(wake) };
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
    if (d.mode.startsWith('sleep')) {
        const p = calSleepPreview;
        calSleepPreview = null;
        if (d.active && p) setNightSleep(p.night, p.bed, p.wake);
        else calOpenSleepEditor(d.night, e.clientX, e.clientY);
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
    if (d.mode === 'create') {
        const ev = calCreateEvent(d.date, d.newStart, d.newEnd);
        calSelected = { id: ev.id, date: ev.date };
        renderCalendar();
        calOpenEditor(ev.id, ev.date, true);
        return;
    }
    if (!d.copy && d.newStart === d.s && d.newEnd === d.e) { renderCalendar(); return; }
    const newId = calMoveOccurrence(d.id, d.date, d.date, d.newStart, d.newEnd, d.copy || e.altKey);
    const placed = calFindEvent(newId);
    calSelected = { id: newId, date: placed && !isRecurring(placed) ? placed.date : calAddDays(d.date, Math.floor(d.newStart / DAY_MIN)) };
    calTarget = { date: calSelected.date, min: ((d.newStart % DAY_MIN) + DAY_MIN) % DAY_MIN };
    updateUI();
}

function calPointerCancel() {
    const d = calDrag;
    calSleepPreview = null;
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
