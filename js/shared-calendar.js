(globalThis.APP_FILES = globalThis.APP_FILES || {})['shared-calendar.js'] = '20261221-235539';
// ================================================================
// SHARED CALENDAR - the calendar lives in the same shared document as
// Shopping (shared/{owner uid}), in its own fields:
//   calJson   { events, groups, sleep }   calRev   its own version number
// so anyone Shopping is shared with sees the calendar too. Changes save
// a moment after you make them and appear on the other screen straight
// away. If you both change something at once, both changes are kept.
//
// The first time the owner opens it, the calendar entries from this
// year's data are moved across (stamped as the owner's).
// ================================================================

const calSync = {
    owner: null,          // uid of the shared document's owner (null = not syncing)
    member: false,
    rev: 0,               // calRev when we last read or wrote
    baseJson: null,       // our calendar as last read or written
    state: null,          // { events, groups, sleep } while syncing
    timer: null,
    saving: false,
    failures: 0
};
const CAL_SAVE_DELAY_MS = 800;

function normalizeCalendarEvent(e) {
    const who = p => (p && p.uid ? { uid: String(p.uid), name: String(p.name || '') } : null);
    return {
        id: e.id || genId(),
        title: e.title || 'Untitled',
        date: e.date || toLocalISODate(),
        startTime: e.startTime || '09:00',
        endTime: e.endTime || '10:00',
        details: e.details || '',
        recurrence: e.recurrence || 'none',
        recurrenceEnd: e.recurrenceEnd || null,
        skip: Array.isArray(e.skip) ? e.skip.filter(d => typeof d === 'string') : [],
        group: typeof e.group === 'string' ? e.group : '',
        travelBefore: Math.max(0, Math.round(Number(e.travelBefore) || 0)),
        travelAfter: Math.max(0, Math.round(Number(e.travelAfter) || 0)),
        unlocked: !!e.unlocked,
        // Set on entries added from the Claude connector, so a later change
        // or removal of that shift finds it
        claudeKey: typeof e.claudeKey === 'string' ? e.claudeKey.slice(0, 120) : '',
        createdBy: who(e.createdBy),
        createdAt: Number(e.createdAt) || null,
        updatedBy: who(e.updatedBy),
        updatedAt: Number(e.updatedAt) || null
    };
}

function normalizeCalendarState(s) {
    return {
        events: (s?.events || []).map(normalizeCalendarEvent),
        groups: normalizeCalendarGroups(s?.groups, s?.events),
        sleep: normalizeSleepState(s?.sleep)
    };
}

const calStateJson = () => JSON.stringify(calSync.state);

function mergeCalendar(base, local, remote) {
    const users = new Set([...Object.keys(base.sleep || {}), ...Object.keys(local.sleep || {}), ...Object.keys(remote.sleep || {})]);
    const sleep = {};
    users.forEach(u => {
        const b = base.sleep?.[u] || { days: {} }, l = local.sleep?.[u] || { days: {} }, r = remote.sleep?.[u] || { days: {} };
        sleep[u] = {
            usual: JSON.stringify(b.usual) !== JSON.stringify(l.usual) ? l.usual : (r.usual || l.usual),
            days: mergeMap(b.days, l.days, r.days)
        };
    });
    return {
        events: mergeById(base.events, local.events, remote.events),
        groups: mergeById(base.groups, local.groups, remote.groups),
        sleep
    };
}

// ---------------------------------------------------------------
// Starting and stopping
// ---------------------------------------------------------------

async function startSharedCalendar(ownerUid, { member = false } = {}) {
    stopSharedCalendar();
    const doc = await cloudStore.getShared(ownerUid);
    if (!doc) throw new Error('the shared calendar wasn\'t found');
    Object.assign(calSync, { owner: ownerUid, member, failures: 0 });
    if (doc.calJson) {
        adoptRemoteCalendar(doc);
    } else if (!member) {
        await moveCalendarToShared(ownerUid);
    } else {
        // The owner hasn't opened the new version yet: start empty
        calSync.state = normalizeCalendarState(null);
        calSync.rev = 0;
        calSync.baseJson = calStateJson();
    }
}

function stopSharedCalendar() {
    clearTimeout(calSync.timer);
    Object.assign(calSync, { owner: null, member: false, rev: 0, baseJson: null, state: null, timer: null, saving: false });
}

// First open: this year's calendar becomes the shared one
async function moveCalendarToShared(ownerUid) {
    const me = calMe();
    const state = normalizeCalendarState({
        events: (appData.events || []).map(e => ({ ...e, createdBy: e.createdBy || me, createdAt: e.createdAt || Date.now() })),
        groups: appData.calendarGroups,
        sleep: {}
    });
    const old = sleepFromOldSettings(appData.sleep);
    if (old) state.sleep[me.uid] = old;
    const json = JSON.stringify(state);
    const r = await cloudStore.putSharedCalendar(ownerUid, json, 0, false);
    if (r.conflict) {
        // Another of your devices did it first
        adoptRemoteCalendar(await cloudStore.getShared(ownerUid));
    } else {
        calSync.state = state;
        calSync.rev = r.rev;
        calSync.baseJson = json;
    }
    // The year's copy is no longer used (it's in the shared document now).
    // Dropped quietly: the year saves without it next time anything changes.
    const wasDirty = typeof hasUnsavedChanges === 'function' && hasUnsavedChanges();
    appData.events = [];
    delete appData.sleep;
    if (!wasDirty && typeof markClean === 'function') markClean();
    if (typeof updateUI === 'function') updateUI();
}

function adoptRemoteCalendar(doc) {
    calSync.state = normalizeCalendarState(JSON.parse(doc.calJson || 'null'));
    calSync.rev = doc.calRev || 0;
    calSync.baseJson = calStateJson();
    calRerender();
}

function calRerender() {
    if (typeof renderCalendar !== 'function' || calDrag) return;   // don't redraw under a drag
    renderCalendar();
    renderEventList();
    renderTimeSummary();
}

// Someone (maybe us) saved: take their version, keeping our unsaved changes
function onRemoteCalendar(doc) {
    if (!doc || !calSync.owner || !doc.calJson) return;
    if ((doc.calRev || 0) <= calSync.rev) return;
    const local = calStateJson();
    if (local === calSync.baseJson) { adoptRemoteCalendar(doc); return; }
    const remote = normalizeCalendarState(JSON.parse(doc.calJson));
    calSync.state = normalizeCalendarState(mergeCalendar(JSON.parse(calSync.baseJson), JSON.parse(local), remote));
    calSync.rev = doc.calRev;
    calSync.baseJson = JSON.stringify(remote);
    calRerender();
    scheduleCalendarSave();
}

// ---------------------------------------------------------------
// Saving
// ---------------------------------------------------------------

function calendarHasUnsaved() {
    return !!calSync.owner && !!calSync.state && calStateJson() !== calSync.baseJson;
}

// Called after every calendar redraw
function refreshCalendarSync() {
    if (calendarHasUnsaved()) scheduleCalendarSave();
}

function scheduleCalendarSave() {
    clearTimeout(calSync.timer);
    calSync.timer = setTimeout(saveSharedCalendar, CAL_SAVE_DELAY_MS);
}

async function saveSharedCalendar() {
    if (globalThis.APP_STALE) return;   // half-updated app: don't save
    if (!calSync.owner || calSync.saving || !calendarHasUnsaved()) return;
    if (calDrag) { scheduleCalendarSave(); return; }   // wait until you let go
    calSync.saving = true;
    try {
        for (let attempt = 0; attempt < 4; attempt++) {
            const json = calStateJson();
            const r = await cloudStore.putSharedCalendar(calSync.owner, json, calSync.rev, false);
            if (!r.conflict) {
                calSync.rev = Math.max(calSync.rev, r.rev);
                calSync.baseJson = json;
                break;
            }
            // Saved by someone else in the meantime: merge and try again
            const doc = await cloudStore.getShared(calSync.owner);
            const remote = normalizeCalendarState(JSON.parse(doc.calJson || 'null'));
            calSync.state = normalizeCalendarState(mergeCalendar(JSON.parse(calSync.baseJson), JSON.parse(json), remote));
            calSync.rev = doc.calRev || 0;
            calSync.baseJson = JSON.stringify(remote);
            calRerender();
        }
        calSync.failures = 0;
    } catch (e) {
        console.warn('Calendar save failed:', e);
        calSync.failures++;
        setStatus('Calendar not saved - check your connection', 'error');
    } finally {
        calSync.saving = false;
        if (calSync.owner && calendarHasUnsaved()) {
            clearTimeout(calSync.timer);
            calSync.timer = setTimeout(saveSharedCalendar, calSync.failures ? Math.min(60000, 2000 * 2 ** calSync.failures) : CAL_SAVE_DELAY_MS);
        }
    }
}

// Calendar entries found in an imported backup join the shared calendar
function absorbImportedEvents() {
    if (!calSync.state || !(appData.events || []).length) return 0;
    const have = new Set(calSync.state.events.map(e => e.id));
    const me = calMe();
    const add = appData.events.filter(e => !have.has(e.id))
        .map(e => normalizeCalendarEvent({ ...e, createdBy: e.createdBy || me, createdAt: e.createdAt || Date.now() }));
    calSync.state.events.push(...add);
    appData.events = [];
    calRerender();
    return add.length;
}
