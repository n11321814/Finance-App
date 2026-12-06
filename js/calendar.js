// ================================================================
// CALENDAR - a week view you set up by dragging.
//   Drag on empty space      create an event (then type its title)
//   Click an event           edit it
//   Drag an event            move it to another day or time
//   Drag its top or bottom   change its length
//   Alt + drag               drop a copy
//   Ctrl+C / Ctrl+V          copy, then paste where the mouse is
//   Ctrl+Z                   undo
// Everything snaps to 15 minutes. Dragging or resizing one week of a
// repeating event changes only that week: the series skips that date
// and a one-off event takes its place.
// ================================================================

let calendarWeekOffset = 0;

const CAL_DAY_START_MIN = 6 * 60;
const CAL_DAY_END_MIN = 24 * 60;
const CAL_PX_PER_MIN = 0.9;
const CAL_MAX_LANES = 3;
const CAL_SNAP = 15;

// Selected occurrence { id, date }, copied event, last spot pointed at
// in the grid { date, min }, and the undo history.
let calSelected = null;
let calClipboard = null;
let calTarget = null;
let calUndoStack = [];
let calEditing = null;   // { id, date, isNew }

// ----------------------------------------------------------------
// Time helpers
// ----------------------------------------------------------------

function timeToMinutes(t) {
    const [h, m] = String(t || '0:0').split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
}

function minutesToTime(min) {
    const m = Math.max(0, Math.min(24 * 60, Math.round(min)));
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// Ends are stored as minutes up to 24:00. A time box can't show 24:00,
// so an end of 00:00 means midnight at the end of the day.
function endTimeToMinutes(t) {
    const m = timeToMinutes(t);
    return m === 0 ? 24 * 60 : m;
}

function calTimeLabel(min) {
    const h = Math.floor(min / 60) % 24, m = min % 60;
    const hr = h % 12 === 0 ? 12 : h % 12;
    return `${hr}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
}

function calSnap(min) {
    return Math.round(min / CAL_SNAP) * CAL_SNAP;
}

function daysBetween(a, b) {
    const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((utcB - utcA) / 86400000);
}

function daysInMonth(year, month) {
    return new Date(year, month + 1, 0).getDate();
}

function calAddDays(iso, n) {
    const d = parseLocalDate(iso);
    return toLocalISODate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
}

// ----------------------------------------------------------------
// Which days an event lands on
// ----------------------------------------------------------------

function isRecurring(ev) {
    return !!ev.recurrence && ev.recurrence !== 'none';
}

function eventOccursOn(event, day) {
    const origin = parseLocalDate(event.date);
    if (!origin || isNaN(origin.getTime())) return false;
    if (day < origin) return false;
    if (event.recurrenceEnd && day > parseLocalDate(event.recurrenceEnd)) return false;
    if ((event.skip || []).includes(toLocalISODate(day))) return false;

    const diffDays = daysBetween(origin, day);
    switch (event.recurrence) {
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
    calUndoStack.push(JSON.stringify(appData.events || []));
    if (calUndoStack.length > 40) calUndoStack.shift();
}

function calUndo() {
    if (!calUndoStack.length) { setStatus('Nothing to undo', 'error'); return; }
    appData.events = JSON.parse(calUndoStack.pop());
    calSelected = null;
    calCloseEditor(true);
    updateUI();
    setStatus('Undone', 'success');
}

// Move (or copy) one occurrence to a new day and times. A one-off event
// just moves. One week of a repeating event is split off as a one-off.
// Returns the id of the event that now sits in the new spot.
function calMoveOccurrence(id, fromDate, toDate, startMin, endMin, copy = false) {
    const ev = calFindEvent(id);
    if (!ev) return null;
    startMin = Math.max(0, Math.min(startMin, 24 * 60 - CAL_SNAP));
    endMin = Math.max(startMin + CAL_SNAP, Math.min(endMin, 24 * 60));
    calPushUndo();
    const times = { date: toDate, startTime: minutesToTime(startMin), endTime: minutesToTime(endMin) };
    if (!copy && !isRecurring(ev)) {
        Object.assign(ev, times);
        return ev.id;
    }
    if (!copy) ev.skip = [...new Set([...(ev.skip || []), fromDate])];
    const one = { id: genId(), title: ev.title, details: ev.details || '', recurrence: 'none', recurrenceEnd: null, skip: [], ...times };
    appData.events.push(one);
    return one.id;
}

function calCreateEvent(date, startMin, endMin, title = '') {
    calPushUndo();
    const ev = {
        id: genId(), title, date, details: '', recurrence: 'none', recurrenceEnd: null, skip: [],
        startTime: minutesToTime(startMin), endTime: minutesToTime(Math.min(24 * 60, Math.max(endMin, startMin + CAL_SNAP)))
    };
    appData.events = appData.events || [];
    appData.events.push(ev);
    return ev;
}

function calCopy(id, date) {
    const ev = calFindEvent(id);
    if (!ev) return;
    const start = timeToMinutes(ev.startTime);
    calClipboard = { title: ev.title, details: ev.details || '', startMin: start, duration: endTimeToMinutes(ev.endTime) - start };
    setStatus(`Copied "${ev.title}"`, 'success');
    renderCalendar();
}

// Paste the copied event at a day and start time (defaults to the spot
// last pointed at, else the copied time on the selected day).
function calPaste(date, startMin) {
    if (!calClipboard) { setStatus('Copy an event first', 'error'); return null; }
    const target = date ? { date, min: startMin } : calTarget;
    if (!target || !target.date) { setStatus('Click a spot in the week first', 'error'); return null; }
    const start = target.min === undefined || target.min === null ? calClipboard.startMin : target.min;
    const ev = calCreateEvent(target.date, start, start + calClipboard.duration, calClipboard.title);
    ev.details = calClipboard.details;
    calSelected = { id: ev.id, date: ev.date };
    updateUI();
    return ev.id;
}

function calDuplicate(id, date) {
    const ev = calFindEvent(id);
    if (!ev) return null;
    const start = timeToMinutes(ev.startTime), end = endTimeToMinutes(ev.endTime);
    // Same time on the next day
    const newId = calMoveOccurrence(id, date, calAddDays(date, 1), start, end, true);
    calSelected = { id: newId, date: calAddDays(date, 1) };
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

// ----------------------------------------------------------------
// Old form + list (still used for deleting from the list)
// ----------------------------------------------------------------

function deleteEvent(id) {
    calPushUndo();
    appData.events = (appData.events || []).filter(e => e.id !== id);
    updateUI();
}

function deleteEventPrompt(id) {
    const title = calFindEvent(id)?.title || 'this event';
    if (confirm(`Delete "${title}"? If it repeats, this removes every week.`)) deleteEvent(id);
}

// Quick add: a one hour event on today (or the selected day) at the next
// free hour, opened ready to type its title.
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
}

function calendarGoToday() {
    calendarWeekOffset = 0;
    calCloseEditor(true);
    renderCalendar();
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

    let headerCells = `<div class="calendar-header-cell"></div>`;
    days.forEach((d, i) => {
        headerCells += `<div class="calendar-header-cell ${toLocalISODate(d) === todayIso ? 'is-today' : ''}">
            ${dayNames[i]}<span class="daynum">${d.getDate()}</span></div>`;
    });

    let timeAxis = `<div class="calendar-time-col" style="height:${gridHeight}px;">`;
    for (let m = CAL_DAY_START_MIN; m < CAL_DAY_END_MIN; m += 60) {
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
        const items = getEventsForDay(day).map(ev => ({
            ev,
            startMin: Math.max(CAL_DAY_START_MIN, timeToMinutes(ev.startTime)),
            endMin: Math.min(CAL_DAY_END_MIN, endTimeToMinutes(ev.endTime))
        })).filter(i => i.endMin > i.startMin);
        const { visible, overflowCount, overflowItems } = layoutDayEvents(items);

        let blocks = '';
        visible.forEach(({ ev, startMin, endMin, lane, totalLanes }) => {
            const height = Math.max(18, (endMin - startMin) * CAL_PX_PER_MIN);
            const w = 100 / totalLanes;
            const selected = calSelected && calSelected.id === ev.id && calSelected.date === iso;
            const showTime = height >= 28;
            const showDetails = ev.details && height >= (totalLanes === 1 ? 40 : 52);
            blocks += `
                <div class="calendar-event ${isRecurring(ev) ? 'recurring' : ''} ${selected ? 'selected' : ''}"
                     data-id="${escapeHtml(ev.id)}" data-date="${iso}" data-start="${startMin}" data-end="${endMin}"
                     style="top:${y(startMin)}px;height:${height}px;left:calc(${lane * w}% + 2px);width:calc(${w}% - 4px);"
                     title="${escapeHtml(ev.title + (ev.details ? ' - ' + ev.details : ''))}">
                    <div class="ev-resize top" data-edge="top"></div>
                    <span class="ev-title">${escapeHtml(ev.title || 'New event')}${isRecurring(ev) ? ' <span class="ev-repeat">↻</span>' : ''}</span>
                    ${showTime ? `<span class="ev-time">${calTimeLabel(startMin)} - ${calTimeLabel(endMin)}</span>` : ''}
                    ${showDetails ? `<span class="ev-details">${escapeHtml(ev.details)}</span>` : ''}
                    <div class="ev-resize bottom" data-edge="bottom"></div>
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
        const target = calTarget && calTarget.date === iso && calTarget.min !== undefined
            ? `<div class="cal-target" style="top:${y(calTarget.min)}px;"></div>` : '';
        dayCols += `<div class="calendar-day-col ${iso === todayIso ? 'is-today' : ''}" data-date="${iso}" style="height:${gridHeight}px;">${lines}${target}${blocks}</div>`;
    });

    grid.innerHTML = `<div class="calendar-grid">${headerCells}${timeAxis}${dayCols}</div>`;
    if (calEditing) calPositionEditor();
}

const RECURRENCE_LABELS = { none: '', weekly: 'Weekly', fortnightly: 'Fortnightly', monthly: 'Monthly', yearly: 'Yearly' };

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
                <span class="ev-name">${escapeHtml(ev.title)}${RECURRENCE_LABELS[ev.recurrence] ? `<span class="recur-tag">${RECURRENCE_LABELS[ev.recurrence]}</span>` : ''}</span>
                <span class="ev-meta">${escapeHtml(`${ev.date} · ${ev.startTime}-${ev.endTime}${ev.details ? ' · ' + ev.details : ''}${ev.recurrenceEnd ? ' · until ' + ev.recurrenceEnd : ''}`)}</span>
            </div>
            <button class="delete-btn" onclick="deleteEventPrompt('${escapeHtml(ev.id)}')">✕</button>
        </div>`).join('');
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
    // A repeating event's editor changes the whole series, so it shows the
    // series' own times. Dragging is how one week gets changed.
    ed.innerHTML = `
        <input type="text" id="calEdTitle" placeholder="Title" value="${escapeHtml(ev.title)}" />
        <input type="date" id="calEdDate" value="${escapeHtml(rec ? ev.date : date)}" ${rec ? 'disabled title="Drag it to move one week"' : ''} />
        <div class="cal-ed-row">
            <input type="time" id="calEdStart" step="900" value="${escapeHtml(ev.startTime)}" />
            <span>to</span>
            <input type="time" id="calEdEnd" step="900" value="${escapeHtml(ev.endTime === '24:00' ? '00:00' : ev.endTime)}" />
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
            <button class="btn btn-outline btn-sm" onclick="calCopy('${escapeHtml(id)}','${date}')" title="Ctrl+C">Copy</button>
            <button class="btn btn-outline btn-sm" onclick="calCloseEditor();calDuplicate('${escapeHtml(id)}','${date}')" title="Same time next day">Duplicate</button>
            ${rec ? `<button class="btn btn-outline btn-sm cal-del" onclick="calDeleteOccurrence('${escapeHtml(id)}','${date}')">Delete this week</button>` : ''}
            <button class="btn btn-outline btn-sm cal-del" onclick="calDeleteOccurrence('${escapeHtml(id)}','${date}', true)">${rec ? 'Delete all' : 'Delete'}</button>
            <button class="btn btn-primary btn-sm" onclick="calCloseEditor()">Done</button>
        </div>`;
    ed.style.display = 'block';
    const fields = ['calEdTitle', 'calEdDate', 'calEdStart', 'calEdEnd', 'calEdRepeat', 'calEdUntil', 'calEdDetails'];
    let snapshotTaken = isNew;
    fields.forEach(f => {
        const el = document.getElementById(f);
        el.addEventListener('focus', () => { if (!snapshotTaken) { calPushUndo(); snapshotTaken = true; } });
        el.addEventListener(f === 'calEdTitle' || f === 'calEdDetails' ? 'input' : 'change', () => calApplyEditor());
        el.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); calCloseEditor(); }
            if (e.key === 'Escape') { e.preventDefault(); calCloseEditor(); }
        });
    });
    calPositionEditor();
    const title = document.getElementById('calEdTitle');
    title.focus();
    if (!isNew) title.select();
}

function calApplyEditor() {
    if (!calEditing) return;
    const ev = calFindEvent(calEditing.id);
    if (!ev) return;
    const val = id => document.getElementById(id).value;
    ev.title = val('calEdTitle').trim();
    ev.details = val('calEdDetails').trim();
    const start = timeToMinutes(val('calEdStart') || ev.startTime);
    let end = endTimeToMinutes(val('calEdEnd') || ev.endTime);
    if (end <= start) end = Math.min(24 * 60, start + 60);
    ev.startTime = minutesToTime(start);
    ev.endTime = minutesToTime(end);
    const wasRec = isRecurring(ev);
    if (!wasRec && val('calEdDate')) { ev.date = val('calEdDate'); calEditing.date = ev.date; calSelected = { id: ev.id, date: ev.date }; }
    ev.recurrence = val('calEdRepeat');
    ev.recurrenceEnd = isRecurring(ev) ? (val('calEdUntil') || null) : null;
    if (!isRecurring(ev)) ev.skip = [];
    document.getElementById('calEdUntil').style.display = isRecurring(ev) ? '' : 'none';
    if (wasRec !== isRecurring(ev)) { const k = calEditing; calOpenEditor(k.id, k.date, k.isNew); }
    // Save quietly while typing; redraw the week but keep the editor
    try { refreshUnsavedState(); } catch (e) {}
    renderCalendar();
    renderEventList();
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
    const w = 300, h = ed.offsetHeight || 260;
    let left = r.right + 8;
    if (left + w > window.innerWidth - 8) left = Math.max(8, r.left - w - 8);
    let top = Math.min(Math.max(8, r.top), window.innerHeight - h - 8);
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
        // Show the resize cursor near an event's edges
        const block = e.target.closest && e.target.closest('.calendar-event:not(.overflow)');
        if (block) {
            const r = block.getBoundingClientRect();
            const zone = Math.min(7, r.height / 3);
            block.style.cursor = (e.clientY - r.top < zone || r.bottom - e.clientY < zone) ? 'ns-resize' : '';
        }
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

function calPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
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
            const gone = document.querySelector(`.calendar-event[data-id="${CSS.escape(editing.id)}"]`);
            if (gone) gone.remove();
        }
    }
    if (block) {
        // Near the top or bottom edge = resize (bigger target on touch)
        const r = block.getBoundingClientRect();
        const zone = Math.min(touch ? 12 : 7, r.height / 3);
        const edge = e.clientY - r.top < zone ? 'top' : r.bottom - e.clientY < zone ? 'bottom' : '';
        calDrag = {
            mode: edge ? 'resize-' + edge : 'move', block, id: block.dataset.id, date: block.dataset.date,
            start: Number(block.dataset.start), end: Number(block.dataset.end),
            x0: e.clientX, y0: e.clientY, copy: e.altKey, active: false, touch, pointerId: e.pointerId
        };
        const col0 = block.closest('.calendar-day-col');
        calDrag.grabOffset = calMinuteAt(col0, e.clientY) - calDrag.start;
    } else {
        calDrag = { mode: 'create', col, date: col.dataset.date, anchor: calMinuteAt(col, e.clientY, true), x0: e.clientX, y0: e.clientY, active: false, touch, pointerId: e.pointerId };
        calTarget = { date: col.dataset.date, min: calDrag.anchor };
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
    if (d.mode === 'create') {
        d.ghost = document.createElement('div');
        d.ghost.className = 'calendar-event ghost';
        d.col.appendChild(d.ghost);
        calShowCreate(d.anchor + CAL_SNAP * 4);
    } else {
        if (d.copy) {
            d.ghost = d.block.cloneNode(true);
            d.ghost.classList.add('ghost');
            d.block.parentNode.appendChild(d.ghost);
        } else {
            d.ghost = d.block;
        }
        d.ghost.classList.add('dragging');
        d.ghost.style.left = '2px';
        d.ghost.style.width = 'calc(100% - 4px)';
    }
    document.body.classList.add('cal-dragging');
}

function calShowCreate(curMin) {
    const d = calDrag;
    const a = d.anchor, b = Math.max(CAL_DAY_START_MIN, Math.min(CAL_DAY_END_MIN, curMin));
    d.newStart = Math.min(a, b);
    d.newEnd = Math.max(a, b);
    if (d.newEnd - d.newStart < CAL_SNAP) d.newEnd = d.newStart + CAL_SNAP;
    d.ghost.style.top = (d.newStart - CAL_DAY_START_MIN) * CAL_PX_PER_MIN + 'px';
    d.ghost.style.height = (d.newEnd - d.newStart) * CAL_PX_PER_MIN + 'px';
    d.ghost.innerHTML = `<span class="ev-time">${calTimeLabel(d.newStart)} - ${calTimeLabel(d.newEnd)}</span>`;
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
    if (d.mode === 'create') {
        const cur = calMinuteAt(d.col, e.clientY);
        calShowCreate(cur === d.anchor ? cur + CAL_SNAP : cur);
        return;
    }
    const col = d.mode === 'move' ? calColumnAt(e.clientX) : d.block.closest('.calendar-day-col');
    const min = calMinuteAt(col, e.clientY);
    let start = d.start, end = d.end;
    if (d.mode === 'move') {
        const len = d.end - d.start;
        start = Math.max(CAL_DAY_START_MIN, Math.min(CAL_DAY_END_MIN - len, calSnap(min - d.grabOffset)));
        end = start + len;
        if (d.ghost.parentNode !== col) col.appendChild(d.ghost);
        d.toDate = col.dataset.date;
    } else if (d.mode === 'resize-top') {
        start = Math.min(min, d.end - CAL_SNAP);
    } else {
        end = Math.max(min, d.start + CAL_SNAP);
    }
    d.newStart = start;
    d.newEnd = end;
    d.ghost.style.top = (start - CAL_DAY_START_MIN) * CAL_PX_PER_MIN + 'px';
    d.ghost.style.height = Math.max(18, (end - start) * CAL_PX_PER_MIN) + 'px';
    const t = d.ghost.querySelector('.ev-time');
    if (t) t.textContent = `${calTimeLabel(start)} - ${calTimeLabel(end)}`;
}

function calPointerUp(e) {
    const d = calDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    calEndDrag();
    if (!d.active) {
        // A plain click
        if (d.mode === 'create') {
            calSelected = null;
            renderCalendar();
            renderEventList();
        } else {
            calTarget = { date: d.date, min: d.start };
            if (e.altKey) return;
            calSelected = { id: d.id, date: d.date };
            renderCalendar();
            calOpenEditor(d.id, d.date);
        }
        return;
    }
    if (d.mode === 'create') {
        const ev = calCreateEvent(d.date, d.newStart, d.newEnd);
        calSelected = { id: ev.id, date: d.date };
        renderCalendar();
        calOpenEditor(ev.id, d.date, true);
        return;
    }
    const toDate = d.toDate || d.date;
    if (d.newStart === undefined || (!d.copy && toDate === d.date && d.newStart === d.start && d.newEnd === d.end)) {
        renderCalendar();
        return;
    }
    const newId = calMoveOccurrence(d.id, d.date, toDate, d.newStart, d.newEnd, d.copy || e.altKey);
    calSelected = { id: newId, date: toDate };
    calTarget = { date: toDate, min: d.newStart };
    updateUI();
}

function calPointerCancel() {
    const d = calDrag;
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
    if (mod && key === 'c' && calSelected) { e.preventDefault(); calCopy(calSelected.id, calSelected.date); return; }
    if (mod && key === 'v') { e.preventDefault(); calPaste(); return; }
    if (mod && key === 'd' && calSelected) { e.preventDefault(); calDuplicate(calSelected.id, calSelected.date); return; }
    if ((key === 'delete' || key === 'backspace') && calSelected) { e.preventDefault(); calDeleteOccurrence(calSelected.id, calSelected.date); return; }
    if (key === 'escape') { calSelected = null; calCloseEditor(); }
}
