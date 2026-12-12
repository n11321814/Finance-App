(globalThis.APP_FILES = globalThis.APP_FILES || {})['context-menu.js'] = '20261212-183512';
// ================================================================
// RIGHT-CLICK MENUS - quick actions on calendar events and empty slots,
// weeks and shifts, expenses, partner payments and list items.
// Right-clicking a box you're typing in keeps the browser's own menu
// (for copy and paste).
// ================================================================

// Each entry: { label, action, danger, hint } or 'sep', or
// { swatches: [{ colour, title, action, on }] } for a row of colours.
function showContextMenu(x, y, items) {
    hideContextMenu();
    const menu = document.createElement('div');
    menu.id = 'ctxMenu';
    menu.className = 'ctx-menu';
    menu.setAttribute('role', 'menu');
    const actions = [];
    menu.innerHTML = items.filter(Boolean).map(it => {
        if (it === 'sep') return '<div class="ctx-sep"></div>';
        if (it.swatches) {
            return `<div class="ctx-swatches">${it.swatches.map(sw => {
                actions.push(sw.action);
                return `<button class="ctx-swatch ${sw.on ? 'on' : ''}" data-a="${actions.length - 1}" style="--c:${sw.colour}" title="${escapeHtml(sw.title)}"></button>`;
            }).join('')}</div>`;
        }
        actions.push(it.action);
        return `<button class="ctx-item ${it.danger ? 'danger' : ''}" role="menuitem" data-a="${actions.length - 1}">
            <span>${escapeHtml(it.label)}</span>${it.hint ? `<span class="ctx-hint">${escapeHtml(it.hint)}</span>` : ''}</button>`;
    }).join('');
    menu.addEventListener('click', e => {
        const btn = e.target.closest('[data-a]');
        if (!btn) return;
        const fn = actions[Number(btn.dataset.a)];
        hideContextMenu();
        if (fn) fn();
    });
    document.body.appendChild(menu);
    // Keep it on screen
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(x, window.innerWidth - r.width - 6)) + 'px';
    menu.style.top = Math.max(6, Math.min(y, window.innerHeight - r.height - 6)) + 'px';
    const first = menu.querySelector('.ctx-item');
    if (first) first.focus({ preventScroll: true });
}

function hideContextMenu() {
    const m = document.getElementById('ctxMenu');
    if (m) m.remove();
}

// ----------------------------------------------------------------
// What to offer for whatever was right-clicked
// ----------------------------------------------------------------

function contextItemsFor(target, e) {
    // A tab
    const tab = target.closest('.tabs .tab');
    if (tab) return tabMenu(tab.dataset.tab);
    // Sleep bar
    const bar = target.closest('#calendarGrid .sleep-bar');
    if (bar) return bar.classList.contains('fixed') || calPreviewAs ? null : sleepBarMenu(bar.dataset.date, bar.dataset.kind);
    // Calendar event
    const ev = target.closest('#calendarGrid .calendar-event:not(.overflow):not(.ghost)');
    if (ev) return calendarEventMenu(ev.dataset.id, ev.dataset.date);
    // Empty spot in the calendar
    const col = target.closest('#calendarGrid .calendar-day-col');
    if (col) return calendarSlotMenu(col.dataset.date, calMinuteAt(col, e.clientY, true));
    // A shift in a week
    const chip = target.closest('#incomeList .shift-chip');
    if (chip) return shiftMenu(Number(chip.dataset.week), chip.dataset.shift);
    // A week
    const week = target.closest('#incomeList .week-card');
    if (week) return weekMenu(Number(week.dataset.week));
    // An expense
    const exp = target.closest('#expenseList [data-exp]');
    if (exp) return expenseMenu(Number(exp.dataset.exp));
    // A partner payment
    const pp = target.closest('#partnerPaymentList [data-pp]');
    if (pp) return partnerPaymentMenu(pp.dataset.pp);
    // A list item
    const li = target.closest('.list-item-row[data-item]');
    if (li) return listItemMenu(li.dataset.list, li.dataset.item);
    return null;
}

function calendarEventMenu(id, date) {
    const ev = calFindEvent(id);
    if (!ev) return null;
    const rec = isRecurring(ev);
    const can = calCanEdit(ev), mine = calIsMine(ev);
    const groups = [{ id: '', name: 'No category', colour: '#00d9a3' }, ...calGroups().filter(g => g.id !== 'travel' && g.id !== 'sleep')];
    const setGroup = gid => () => { if (!calGuard(ev)) return; calPushUndo(); ev.group = gid; calStamp(ev); updateUI(); };
    return [
        { label: can ? 'Edit' : `Open (locked by ${ev.createdBy?.name || 'them'})`, action: () => { calSelected = { id, date }; renderCalendar(); calOpenEditor(id, date); } },
        { label: 'Copy', hint: 'Ctrl+C', action: () => { calSelected = { id, date }; calCopy(id); } },
        { label: 'Duplicate to next day', hint: 'Ctrl+D', action: () => calDuplicate(id, date) },
        rec ? null : { label: 'Copy to next week', action: () => {
            const { s, e } = calSpan(ev);
            calMoveOccurrence(id, date, calAddDays(date, 7), s, e, true);
            updateUI();
            setStatus('Copied to next week', 'success');
        } },
        can ? { swatches: groups.map(g => ({ colour: g.colour, title: g.name, on: (ev.group || '') === g.id, action: setGroup(g.id) })) } : null,
        mine && calIsShared() ? { label: ev.unlocked ? 'Lock (only you can change it)' : 'Let others change this', action: () => calSetUnlocked(id, !ev.unlocked) } : null,
        can ? 'sep' : null,
        can && rec ? { label: 'Delete this week', danger: true, action: () => calDeleteOccurrence(id, date) } : null,
        can ? { label: rec ? 'Delete every week' : 'Delete', danger: true, action: () => calDeleteOccurrence(id, date, true) } : null
    ];
}

function sleepBarMenu(date, kind) {
    const sl = calSleepFor(date);
    return [
        { label: kind === 'bed' ? 'Set bedtime' : 'Set get-up time', action: () => calOpenSleepEditor(date, kind, lastCtxX, lastCtxY) },
        sl.custom ? { label: 'Back to usual', action: () => resetSleepDay(date) } : null,
        { label: 'Make this day usual', action: () => makeSleepUsual(date) }
    ];
}

function calendarSlotMenu(date, min) {
    if (calPreviewAs) return null;
    calTarget = { date, min };
    const label = `${parseLocalDate(date).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })} ${calTimeLabel(min)}`;
    return [
        { label: `New entry at ${label}`, action: () => {
            const ev = calCreateEvent(date, min, min + 60);
            calSelected = { id: ev.id, date: ev.date };
            renderCalendar();
            calOpenEditor(ev.id, ev.date, true);
        } },
        calClipboard ? { label: `Paste "${calClipboard.title}" here`, hint: 'Ctrl+V', action: () => calPaste(date, min) } : null,
        { label: 'My sleep this day', action: () => calOpenSleepEditor(date, 'wake', lastCtxX, lastCtxY) },
        'sep',
        { label: 'Copy this week to next', action: () => calCopyWeekToNext() },
        calUndoStack.length ? { label: 'Undo', hint: 'Ctrl+Z', action: () => calUndo() } : null
    ];
}

function weekMenu(idx) {
    const w = appData.income[idx];
    if (!w) return null;
    const has = (w.shifts || []).length > 0;
    return [
        { label: openWeeks.has(w.date) ? 'Collapse' : 'Expand', action: () => toggleWeekExpanded(idx) },
        has ? { label: 'Copy shifts to next week', action: () => copyWeekShiftsToNext(idx) } : null,
        { label: 'Change start date', action: () => changeWeekDatePrompt(idx) },
        'sep',
        has ? { label: 'Clear shifts', danger: true, action: () => { if (confirm('Remove every shift in this week?')) { w.shifts = []; updateUI(); } } } : null,
        { label: 'Delete week', danger: true, action: () => deleteWeek(idx) }
    ];
}

// Same shifts again the week after (made if it isn't there yet)
function copyWeekShiftsToNext(idx) {
    const w = appData.income[idx];
    const date = calAddDays(w.date, 7);
    let next = appData.income.find(x => x.date === date);
    if (next && (next.shifts || []).length && !confirm('Next week already has shifts. Add these as well?')) return;
    if (!next) {
        next = { week: getWeekNumber(date), date, shifts: [] };
        appData.income.push(next);
        appData.income.sort((a, b) => a.date.localeCompare(b.date));
    }
    next.shifts = [...(next.shifts || []), ...(w.shifts || []).map(s => ({ job: s.job, hours: s.hours, id: genId(), ph: false }))];
    openWeeks.add(date);
    updateUI();
    setStatus('Shifts copied to next week', 'success');
}

function shiftMenu(weekIdx, shiftId) {
    const w = appData.income[weekIdx];
    const sh = w && (w.shifts || []).find(s => s.id === shiftId);
    if (!sh) return null;
    return [
        jobHasPh(sh.job) ? { label: sh.ph ? 'Normal rate' : 'Public holiday rate', action: () => toggleShiftPH(weekIdx, shiftId) } : null,
        { label: 'Duplicate', action: () => { w.shifts.push({ ...sh, id: genId() }); updateUI(); } },
        'sep',
        { label: 'Remove', danger: true, action: () => deleteWeekShift(weekIdx, shiftId) }
    ];
}

function expenseMenu(idx) {
    const e = appData.expenses[idx];
    if (!e) return null;
    return [
        { label: 'Duplicate for today', action: () => {
            appData.expenses.push({ ...e, date: toLocalISODate(new Date()) });
            updateUI();
        } },
        { label: e.split ? 'Stop splitting' : 'Split', action: () => toggleSplitExpense(idx) },
        { label: e.deductible ? 'Not deductible' : 'Deductible', action: () => updateExpense(idx, 'deductible', !e.deductible) },
        { label: e.excludeFromTotals ? 'Include in totals' : 'Exclude from totals', action: () => toggleExcludeExpense(idx) },
        { label: `Show only ${e.category || 'Other'}`, action: () => {
            const sel = document.getElementById('expenseFilterCategory');
            if (sel) sel.value = e.category || 'Other';
            setExpenseFilter(e.category || 'Other');
        } },
        'sep',
        { label: 'Delete', danger: true, action: () => deleteExpense(idx) }
    ];
}

function partnerPaymentMenu(id) {
    const p = (appData.partnerPayments || []).find(x => x.id === id);
    if (!p) return null;
    return [
        { label: `Add $${p.amount} again for today`, action: () => {
            appData.partnerPayments.push({ id: genId(), date: toLocalISODate(new Date()), amount: p.amount });
            updateUI();
        } },
        'sep',
        { label: 'Remove', danger: true, action: () => deletePartnerPayment(id) }
    ];
}

function listItemMenu(listId, itemId) {
    const list = (appData.lists || []).find(l => l.id === listId);
    const item = list && list.items.find(i => i.id === itemId);
    if (!item) return null;
    return [
        { label: 'Edit', action: () => startEditItem(listId, itemId) },
        { label: item.starred ? 'Unstar' : 'Star', action: () => toggleStarItem(listId, itemId) },
        { label: item.done ? 'Mark not done' : 'Mark done', action: () => toggleListItem(listId, itemId) },
        'sep',
        { label: 'Delete', danger: true, action: () => deleteListItem(listId, itemId) }
    ];
}

// ----------------------------------------------------------------
// Wiring
// ----------------------------------------------------------------

let lastCtxX = 0, lastCtxY = 0;

function initContextMenus() {
    if (typeof document === 'undefined' || !document.addEventListener) return;
    document.addEventListener('contextmenu', e => {
        const t = e.target;
        if (!t || !t.closest) return;
        if (t.closest('#ctxMenu')) { e.preventDefault(); return; }
        // Typing in a box: keep the browser's menu (copy, paste, spelling)
        const editing = (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') && document.activeElement === t
            && !t.closest('.shift-chip');
        if (editing) { hideContextMenu(); return; }
        lastCtxX = e.clientX; lastCtxY = e.clientY;
        const items = contextItemsFor(t, e);
        if (!items) { hideContextMenu(); return; }
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY, items);
    });
    document.addEventListener('pointerdown', e => { if (!e.target.closest || !e.target.closest('#ctxMenu')) hideContextMenu(); }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') hideContextMenu(); });
    if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('blur', hideContextMenu);
        window.addEventListener('resize', hideContextMenu);
    }
    document.addEventListener('scroll', hideContextMenu, true);
}

initContextMenus();
