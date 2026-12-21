(globalThis.APP_FILES = globalThis.APP_FILES || {})['file.js'] = '20261221-235539';
// ================================================================
// STORAGE - Your data in Firebase (Firestore), behind Google sign-in.
//
// Each financial year is one document:
//   users/{your uid}/years/{FY start year}  { json, rev, updatedAt, closedOn }
//   users/{your uid}                        { currentYear }
// Only your signed-in account can read or write these (see
// firestore.rules). "rev" counts saves, so a save never overwrites
// changes made on another device without asking.
// ================================================================

// The backend. Tests swap this for a fake with the same methods.
let cloudStore = null;
// Where the years on screen are read and saved: your own (cloudStore),
// or your partner's while you View as her (see startPartnerView)
let yearStore = null;
function ys() { return yearStore || cloudStore; }
let memberMode = false;            // signed in as someone the owner shares with: own finances, plus the shared Shopping and Calendar
let legacyShopping = null;         // shopping data found in an older year file
let signedInUser = null;           // { uid, email, name } once signed in
let currentYear = null;            // FY start year on screen
let lastKnownRev = 0;              // the year document's rev when we last read or wrote it

// Firestore allows 1 MiB per document; leave room for the other fields
const MAX_YEAR_DOC_CHARS = 1000000;

function isFirebaseConfigured() {
    return typeof FIREBASE_CONFIG === 'object' && FIREBASE_CONFIG.apiKey && !/PASTE/.test(FIREBASE_CONFIG.apiKey);
}

// One person's years: users/{uid}/years/{year}. Used for your own, and
// for your partner's while you View as her (the rules check you may).
function makeYearStore(db, uid, { ownUser = true } = {}) {
    const userRef = db.collection('users').doc(uid);
    const yearRef = year => userRef.collection('years').doc(String(year));
    return {
        async getUser() {
            const snap = await userRef.get();
            return snap.exists ? snap.data() : null;
        },
        // Only your own "last year open" is remembered
        async setCurrentYear(year) {
            if (ownUser) await userRef.set({ currentYear: year }, { merge: true });
        },
        async listYears() {
            const snap = await userRef.collection('years').get();
            return snap.docs.map(d => ({ year: Number(d.id), closedOn: d.data().closedOn || null }));
        },
        async getYear(year) {
            const snap = await yearRef(year).get();
            return snap.exists ? { json: snap.data().json, rev: snap.data().rev || 0 } : null;
        },
        async getYearRev(year) {
            const snap = await yearRef(year).get();
            return snap.exists ? (snap.data().rev || 0) : 0;
        },
        // Writes only if the stored rev is still expectRev (unless force)
        putYear(year, json, expectRev, force, meta = {}) {
            const ref = yearRef(year);
            return db.runTransaction(async tx => {
                const snap = await tx.get(ref);
                const rev = snap.exists ? (snap.data().rev || 0) : 0;
                if (!force && rev !== expectRev) return { conflict: true, rev };
                tx.set(ref, {
                    json, rev: rev + 1, closedOn: meta.closedOn || null,
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                });
                return { ok: true, rev: rev + 1 };
            });
        }
    };
}

function makeFirestoreStore(uid, name = '') {
    const db = firebase.firestore();
    const sharedRef = owner => db.collection('shared').doc(owner);
    const userRef = db.collection('users').doc(uid);
    return {
        ...makeYearStore(db, uid),
        // Your partner's years, while you View as her
        forUser(otherUid) { return makeYearStore(db, otherUid, { ownUser: false }); },
        // Partner: let the person who shares with you see and edit your
        // pages (they must still be sharing with you, see firestore.rules)
        async linkPartner(owner, ownerName = '') {
            await userRef.set({ partnerOwner: owner, partnerOwnerName: ownerName, email: (firebase.auth().currentUser?.email || '').toLowerCase(), name }, { merge: true });
        },
        async unlinkPartner() {
            await userRef.update({ partnerOwner: firebase.firestore.FieldValue.delete(), partnerOwnerName: firebase.firestore.FieldValue.delete() });
        },
        // Owner: the people who've linked their pages to you
        async findPartners() {
            const snap = await db.collection('users').where('partnerOwner', '==', uid).get();
            return snap.docs.map(d => ({ uid: d.id, name: d.data().name || '', email: d.data().email || '' }));
        },
        // Shared shopping (see shared-shopping.js)
        async getShared(owner) {
            const snap = await sharedRef(owner).get();
            if (!snap.exists) return null;
            const d = snap.data();
            return { json: d.json, rev: d.rev || 0, members: d.members || [], calJson: d.calJson || null, calRev: d.calRev || 0 };
        },
        // Shared calendar: its own fields in the same document (shared-calendar.js)
        putSharedCalendar(owner, calJson, expectRev, force) {
            const ref = sharedRef(owner);
            return db.runTransaction(async tx => {
                const snap = await tx.get(ref);
                if (!snap.exists) throw new Error('the shared document is missing');
                const rev = snap.data().calRev || 0;
                if (!force && rev !== expectRev) return { conflict: true, rev };
                tx.update(ref, { calJson, calRev: rev + 1, calUpdatedAt: firebase.firestore.FieldValue.serverTimestamp() });
                return { ok: true, rev: rev + 1 };
            });
        },
        putShared(owner, json, expectRev, force, meta = {}) {
            const ref = sharedRef(owner);
            return db.runTransaction(async tx => {
                const snap = await tx.get(ref);
                const rev = snap.exists ? (snap.data().rev || 0) : 0;
                if (!force && rev !== expectRev) return { conflict: true, rev };
                const stamp = firebase.firestore.FieldValue.serverTimestamp();
                if (snap.exists) tx.update(ref, { json, rev: rev + 1, updatedAt: stamp });
                else tx.set(ref, { owner, ownerName: meta.ownerName || name, members: [], json, rev: rev + 1, updatedAt: stamp });
                return { ok: true, rev: rev + 1 };
            });
        },
        watchShared(owner, callback) {
            return sharedRef(owner).onSnapshot(snap => {
                if (!snap.exists || snap.metadata.hasPendingWrites) return;
                const d = snap.data();
                callback({ json: d.json, rev: d.rev || 0, members: d.members || [], calJson: d.calJson || null, calRev: d.calRev || 0 });
            }, e => console.warn('Shopping updates stopped:', e));
        },
        async getMembership(email) {
            if (!email) return null;
            const snap = await db.collection('members').doc(email.toLowerCase()).get();
            return snap.exists ? snap.data() : null;
        },
        async setShoppingMembers(members, { add, remove } = {}) {
            const batch = db.batch();
            batch.update(sharedRef(uid), { members });
            if (add) batch.set(db.collection('members').doc(add), { owner: uid, ownerName: name });
            if (remove) batch.delete(db.collection('members').doc(remove));
            await batch.commit();
            return members;
        },
        // Claude connector (claude-connector.js): settings, waiting entries
        // and the request log, all under connector/{uid}
        watchConnector({ onConfig, onPending, onLog, onError }) {
            const ref = db.collection('connector').doc(uid);
            const ms = t => (t && t.toMillis) ? t.toMillis() : 0;
            const offs = [
                ref.onSnapshot(s => onConfig(s.exists ? s.data() : null), e => { console.warn('Connector settings stopped:', e); if (onError) onError(e); }),
                ref.collection('pending').where('status', '==', 'pending').onSnapshot(
                    s => onPending(s.docs.map(d => ({ ...d.data(), id: d.id, at: ms(d.data().at) }))),
                    e => console.warn('Connector entries stopped:', e)),
                ref.collection('log').orderBy('at', 'desc').limit(100).onSnapshot(
                    s => onLog(s.docs.map(d => ({ ...d.data(), id: d.id, at: ms(d.data().at) }))),
                    e => console.warn('Connector log stopped:', e))
            ];
            return () => offs.forEach(off => off());
        },
        setConnector(fields) {
            return db.collection('connector').doc(uid).set(fields, { merge: true });
        },
        decidePending(id, status) {
            return db.collection('connector').doc(uid).collection('pending').doc(id)
                .update({ status, decidedAt: firebase.firestore.FieldValue.serverTimestamp() });
        },
        async oldConnectorDocs(sub, beforeMs) {
            const snap = await db.collection('connector').doc(uid).collection(sub)
                .where('at', '<', firebase.firestore.Timestamp.fromMillis(beforeMs)).limit(200).get();
            return snap.docs.map(d => ({ id: d.id, status: d.data().status }));
        },
        async deleteConnectorDocs(sub, ids) {
            const batch = db.batch();
            ids.slice(0, 400).forEach(id => batch.delete(db.collection('connector').doc(uid).collection(sub).doc(id)));
            await batch.commit();
        }
    };
}

// ================================================================
// SIGN IN / OUT
// ================================================================

function initCloud() {
    if (typeof FIREBASE_CONFIG !== 'object') {
        showSignIn('js/firebase-config.js didn\'t load. Check it\'s in the js folder.');
        return;
    }
    if (!isFirebaseConfigured()) {
        showSignIn('js/firebase-config.js still has the PASTE placeholders. If you\'ve just updated it, wait a few minutes and refresh.');
        return;
    }
    if (typeof firebase === 'undefined') {
        showSignIn('The Firebase files in js/vendor didn\'t load. Check that folder is uploaded.');
        return;
    }
    firebase.initializeApp(FIREBASE_CONFIG);
    firebase.auth().onAuthStateChanged(async user => {
        if (!user) {
            signedInUser = null;
            cloudStore = null;
            showSignIn();
            return;
        }
        signedInUser = { uid: user.uid, email: user.email, name: user.displayName };
        cloudStore = makeFirestoreStore(user.uid, user.displayName || user.email);
        hideSignIn();
        yearStore = null;
        // Someone shares with this account: their Shopping and Calendar,
        // plus this account's own finances. An account that shares its own
        // Shopping with someone is always an owner.
        let share = null;
        try {
            share = await cloudStore.getMembership(user.email);
            if (share && share.owner !== user.uid && ((await cloudStore.getShared(user.uid))?.members || []).length) share = null;
        } catch (e) { console.warn('Sharing check failed:', e); }
        if (share && share.owner !== user.uid) await enterMemberMode(share);
        else await openStartYear();
    });
}

async function signIn() {
    const provider = new firebase.auth.GoogleAuthProvider();
    try {
        await firebase.auth().signInWithPopup(provider);
    } catch (e) {
        if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
            return firebase.auth().signInWithRedirect(provider);
        }
        if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
            showSignIn('Sign-in failed: ' + (e.message || e.code));
        }
    }
}

async function signOut() {
    if (newUserView) await stopNewUserView();
    if (typeof calPreviewAs !== 'undefined' && calPreviewAs) await calTogglePreview();
    if (shoppingHasUnsaved()) await saveSharedShopping();
    if (calendarHasUnsaved()) await saveSharedCalendar();
    if (hasUnsavedChanges() && !(await saveData())) {
        if (!confirm('Your latest changes aren\'t saved. Sign out anyway and lose them?')) return;
    }
    markClean();
    stopSharedShopping();
    stopSharedCalendar();
    stopConnector();
    shoppingState = null;
    memberMode = false;
    yearStore = null;
    renderPartnerNote(null);
    document.body?.classList.remove('member-mode');
    await firebase.auth().signOut();
    appData = normalizeAppData(DEFAULT_DATA);
    markCleanAfterRender = true;
    updateUI();
}

function showSignIn(message) {
    const screen = document.getElementById('signinScreen');
    if (!screen) return;
    screen.style.display = 'flex';
    const msg = document.getElementById('signinMessage');
    if (msg) msg.textContent = message || '';
    const btn = document.getElementById('signinBtn');
    if (btn) btn.style.display = isFirebaseConfigured() && typeof firebase !== 'undefined' ? '' : 'none';
}

function hideSignIn() {
    const screen = document.getElementById('signinScreen');
    if (screen) screen.style.display = 'none';
    const who = document.getElementById('signedInAs');
    if (who && signedInUser) who.textContent = signedInUser.email || signedInUser.name || '';
}

// ================================================================
// OPEN A YEAR
// ================================================================

// After sign-in: the year you were last working in, or this FY. With a
// share (your partner's), Shopping and Calendar are theirs, shared.
async function openStartYear(share = null) {
    setStatus('Loading…', '');
    try {
        const user = await ys().getUser();
        // No longer shared with: take the link to your pages away
        if (!share && user?.partnerOwner && cloudStore.unlinkPartner) {
            try { await cloudStore.unlinkPartner(); } catch (e) { console.warn('Unlink failed:', e); }
        }
        const year = user?.currentYear ?? getCurrentFinancialYear().start.getFullYear();
        const found = await openYear(year);
        try {
            if (share) await startSharedShopping(share.owner, { member: true, ownerName: share.ownerName || '' });
            else await startSharedShopping(signedInUser?.uid || 'me', { ownerName: signedInUser?.name || signedInUser?.email || '', legacyShopping });
        } catch (e) {
            console.warn('Shopping load failed:', e);
            setStatus('Couldn\'t load Shopping: ' + e.message, 'error');
        }
        try {
            if (share) await startSharedCalendar(share.owner, { member: true });
            else await startSharedCalendar(signedInUser?.uid || 'me');
        } catch (e) {
            console.warn('Calendar load failed:', e);
            setStatus('Couldn\'t load the calendar: ' + e.message, 'error');
        }
        if (!share) { try { startConnector(); } catch (e) { console.warn('Claude connector failed to start:', e); } }
        if (!found) setStatus('No data yet - Import your file, or just start entering', '');
    } catch (e) {
        console.error('Load failed:', e);
        setStatus('Couldn\'t load your data: ' + e.message, 'error');
    }
}

// Shows one financial year. Returns false if it has no saved data yet.
async function openYear(year) {
    const doc = await ys().getYear(year);
    appData = normalizeAppData(doc ? JSON.parse(doc.json) : { ...DEFAULT_DATA, financialYear: year });
    // Older files carried Shopping; it now lives in the shared document
    if (appData.shopping) { legacyShopping = legacyShopping || appData.shopping; delete appData.shopping; }
    currentYear = year;
    lastKnownRev = doc ? doc.rev : 0;
    markCleanAfterRender = true;
    updateUI();
    await renderYearPicker();
    otherYears = {}; otherYearsStamp++;
    loadOtherYears();
    if (doc) setStatus('Loaded', '');
    return !!doc;
}

// The year dropdown: every saved year, plus the one on screen
async function renderYearPicker() {
    const select = document.getElementById('yearPicker');
    if (!select || !cloudStore) return;
    let years = [];
    try { years = await ys().listYears(); } catch (e) { console.warn('Could not list years:', e); }
    if (!years.some(y => y.year === currentYear)) years.push({ year: currentYear, closedOn: null });
    years.sort((a, b) => b.year - a.year);
    const label = y => `${y.year}–${String(y.year + 1).slice(-2)}${y.closedOn ? ' (archived)' : ''}`;
    select.innerHTML = years.map(y => `<option value="${y.year}" ${y.year === currentYear ? 'selected' : ''}>${label(y)}</option>`).join('');
}

async function switchYear(value) {
    const year = Number(value);
    if (!cloudStore || year === currentYear) return;
    if (hasUnsavedChanges() && !(await saveData()) &&
        !confirm('Your latest changes aren\'t saved. Switch year anyway and lose them?')) {
        await renderYearPicker();
        return;
    }
    try {
        await openYear(year);
    } catch (e) {
        setStatus('Couldn\'t open that year: ' + e.message, 'error');
        await renderYearPicker();
    }
}

// Re-reads this year, discarding edits not yet saved
async function forceReloadData() {
    if (!cloudStore) { setStatus('Sign in first', 'error'); return false; }
    if (hasUnsavedChanges() && !confirm('You have unsaved changes. Reload and lose them?')) return false;
    try {
        await openYear(currentYear);
        setStatus('Reloaded', '');
        return true;
    } catch (e) {
        setStatus('Reload failed: ' + e.message, 'error');
        return false;
    }
}

// ================================================================
// SAVE
// ================================================================

// 'saved', or 'conflict' if another device saved this year since we
// last read it (nothing is written then, unless force)
async function writeCurrentYear(force = false) {
    if (globalThis.APP_STALE) throw new Error('the app only half updated. Reload');
    const json = serializeAppData();
    const compact = JSON.stringify(appData);
    if (compact.length > MAX_YEAR_DOC_CHARS) throw new Error('this year\'s data is too large to store (over 1 MB)');
    const r = await ys().putYear(currentYear, compact, lastKnownRev, force, { closedOn: appData.yearClosedOn || null });
    if (r.conflict) return 'conflict';
    lastKnownRev = r.rev;
    markClean(json);
    return 'saved';
}

// Returns true once the data is safely saved, false if not
async function saveData() {
    if (globalThis.APP_STALE) { setStatus('Not saved: the app only half updated. Reload.', 'error'); return false; }
    if (memberMode) await saveSharedShopping();
    if (!cloudStore) { setStatus('Sign in to save', 'error'); return false; }
    try {
        let result = await writeCurrentYear();
        if (result === 'conflict') {
            if (!confirm('This year was changed on another device since you opened it.\n\nSave anyway and replace those changes with what\'s on this screen? (Cancel, then Reload, to see the other version.)')) {
                setStatus('Not saved - changed on another device', 'error');
                return false;
            }
            result = await writeCurrentYear(true);
        }
        setStatus('Saved', '');
        return true;
    } catch (e) {
        console.error('Save failed:', e);
        setStatus('Save failed: ' + e.message, 'error');
        return false;
    }
}

// ================================================================
// UNSAVED CHANGES & AUTOSAVE
// "Unsaved" means what's on screen differs from what was last loaded
// or saved. Changes are saved automatically a few seconds after you
// stop editing - unless another device saved this year in the
// meantime, in which case nothing is overwritten.
// ================================================================

const AUTOSAVE_DELAY_MS = 4000;
let lastSavedJson = null;          // appData as last loaded or saved
let lastSeenJson = null;           // appData at the previous check
let markCleanAfterRender = false;  // set by loads; the next render counts as saved
let autosaveTimer = null;
let autosaveRunning = false;

function serializeAppData() {
    return JSON.stringify(appData, null, 2);
}

function hasUnsavedChanges() {
    return lastSavedJson !== null && serializeAppData() !== lastSavedJson;
}

function markClean(json = serializeAppData()) {
    lastSavedJson = json;
    lastSeenJson = json;
    clearTimeout(autosaveTimer);
    updateUnsavedBadge(false);
}

function updateUnsavedBadge(dirty) {
    const badge = document.getElementById('unsavedBadge');
    if (badge) badge.style.display = dirty ? '' : 'none';
}

// Called after every render (see updateUI) and on a timer, so edits that
// don't re-render the whole page are noticed too.
function refreshUnsavedState() {
    if (markCleanAfterRender) {
        markCleanAfterRender = false;
        markClean();
        return;
    }
    if (lastSavedJson === null) { markClean(); return; }
    const json = serializeAppData();
    const dirty = json !== lastSavedJson;
    updateUnsavedBadge(dirty);
    // Restart the autosave countdown only when something actually changed
    if (dirty && json !== lastSeenJson) scheduleAutosave();
    lastSeenJson = json;
}

function scheduleAutosave() {
    if (!cloudStore) return;
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosave, AUTOSAVE_DELAY_MS);
}

async function autosave() {
    if (globalThis.APP_STALE) return;
    if (autosaveRunning || !cloudStore || partnerViewBusy || !hasUnsavedChanges()) return;
    autosaveRunning = true;
    try {
        if (await writeCurrentYear() === 'conflict') {
            setStatus('Not autosaved - changed on another device. Reload, or Save to overwrite', 'error');
            return;
        }
        setStatus('Autosaved ' + new Date().toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }), '');
    } catch (e) {
        console.warn('Autosave failed:', e);
        setStatus('Autosave failed - press Save', 'error');
    } finally {
        autosaveRunning = false;
    }
}

// When you come back to the tab: pick up saves made on another device.
// If you have unsaved edits here, nothing is replaced; you're told instead.
let remoteCheckRunning = false;
async function checkForRemoteChanges() {
    if (!cloudStore || partnerViewBusy || currentYear === null || remoteCheckRunning || autosaveRunning) return;
    remoteCheckRunning = true;
    try {
        const rev = await ys().getYearRev(currentYear);
        if (rev === lastKnownRev) return;
        if (hasUnsavedChanges()) {
            setStatus('Changed on another device. Reload, or Save to overwrite', 'error');
            return;
        }
        await openYear(currentYear);
        setStatus('Updated from another device', '');
    } catch (e) {
        console.warn('Change check failed:', e);
    } finally {
        remoteCheckRunning = false;
    }
}

function warnBeforeLeaving(e) {
    if (!hasUnsavedChanges() && !shoppingHasUnsaved() && !calendarHasUnsaved()) return;
    e.preventDefault();
    e.returnValue = '';
}

// Signed in as someone the owner shares with (your partner): her own
// finances in her own years, and the owner's Shopping and Calendar,
// shared. No Home, Home Loans or From Claude. Her pages are linked to the
// owner, who can see and edit them with View as.
async function enterMemberMode(share) {
    memberMode = true;
    stopConnector();
    document.body?.classList.add('member-mode');
    // Her pages are linked to the person sharing with her, once she says
    // yes (asked again only if someone else starts sharing with her)
    let linked = false;
    if (cloudStore.linkPartner) {
        try {
            const user = await cloudStore.getUser();
            const who = String(share.ownerName || '').trim().split(/[\s@]+/)[0] || 'The person sharing with you';
            linked = user?.partnerOwner === share.owner
                || confirm(`${who} shares Shopping and Calendar with you.\n\nLet ${who} see and edit your own pages too (Income, Expenses, Tax and the rest)?`);
            if (linked) await cloudStore.linkPartner(share.owner, share.ownerName || '');
            else if (user?.partnerOwner) await cloudStore.unlinkPartner();
        } catch (e) { console.warn('Couldn\'t link your pages:', e); linked = false; }
    }
    renderPartnerNote(linked ? share : null);
    await openStartYear(share);
    const active = document.querySelector?.('.tab.active');
    if (active && ['home', 'rates', 'claude'].includes(active.dataset.tab)) document.querySelector?.('.tab[data-tab="dashboard"]')?.click();
    updateUI();
}

// Says who can see her pages (bottom of the page list)
function renderPartnerNote(share) {
    const el = document.getElementById('partnerNote');
    if (!el) return;
    const who = share ? (String(share.ownerName || '').trim().split(/[\s@]+/)[0] || 'The person sharing with you') : '';
    el.textContent = share ? `${who} can see and edit your pages` : '';
    el.style.display = share ? '' : 'none';
}

// ================================================================
// VIEW AS PARTNER - her own pages, from her own years. You can edit them,
// and changes save to her data. Your data is put aside meanwhile and comes
// back, unsaved edits included, when you stop. (Calendar and Shopping
// stay look-only, see calTogglePreview.)
// ================================================================
let partnerView = null;       // { uid, name, stash } while her data is on screen
let partnerViewBusy = false;  // switching between yours and hers

function canViewPartnerData() {
    return !!(cloudStore && cloudStore.findPartners && cloudStore.forUser && !memberMode && !newUserView);
}

async function startPartnerView(partner) {
    if (!canViewPartnerData()) return false;
    partnerViewBusy = true;
    try {
        let found = [];
        try { found = await cloudStore.findPartners(); } catch (e) { console.warn('Couldn\'t look for her pages:', e); }
        const her = found.find(p => p.uid === partner.uid) || found[0];
        if (!her) return false;
        if (hasUnsavedChanges()) await saveData();
        clearTimeout(autosaveTimer);
        partnerView = {
            uid: her.uid, name: her.name || partner.name,
            stash: { appData, currentYear, lastKnownRev, lastSavedJson, lastSeenJson, otherYears, legacyShopping }
        };
        yearStore = cloudStore.forUser(her.uid);
        let user = null;
        try { user = await yearStore.getUser(); } catch (e) { }
        await openYear(user?.currentYear ?? getCurrentFinancialYear().start.getFullYear());
        setStatus(`Showing ${calFirstName(partnerView.name)}'s pages. Changes save to her data.`, '');
        return true;
    } catch (e) {
        console.error('Opening her pages failed:', e);
        setStatus('Couldn\'t open her pages: ' + e.message, 'error');
        restoreOwnData();
        return false;
    } finally {
        partnerViewBusy = false;
    }
}

// Save her changes, then put your own data back
async function stopPartnerView() {
    if (!partnerView) return;
    partnerViewBusy = true;
    try {
        if (hasUnsavedChanges() && !(await saveData())) {
            if (!confirm('Her latest changes aren\'t saved. Stop viewing anyway and lose them?')) return false;
        }
        restoreOwnData();
        return true;
    } finally {
        partnerViewBusy = false;
    }
}

function restoreOwnData() {
    if (!partnerView) { yearStore = null; return; }
    const st = partnerView.stash;
    partnerView = null;
    yearStore = null;
    clearTimeout(autosaveTimer);
    appData = st.appData;
    currentYear = st.currentYear;
    lastKnownRev = st.lastKnownRev;
    lastSavedJson = st.lastSavedJson;
    lastSeenJson = st.lastSeenJson;
    legacyShopping = st.legacyShopping;
    markCleanAfterRender = false;
    otherYears = st.otherYears || {};
    otherYearsStamp++;
    renderYearPicker();
}


// ================================================================
// VIEW AS A NEW USER - the app as someone signing in for the first time
// sees it: no jobs, no figures, empty Shopping and Calendar, From Claude
// not set up. Try anything: it all goes to a pretend database that's
// thrown away when you stop. Your real account is put aside meanwhile
// (unsaved changes are saved first) and reloads when you stop.
// ================================================================
let newUserView = null;   // { stash } while viewing as a new user

// A database that only lives in memory, with every method the app uses
function makeSandboxStore() {
    const years = {}, shared = {};
    let user = null, connectorCfg = null;
    const putYear = async (year, json, expectRev, force, meta = {}) => {
        const rev = years[year]?.rev || 0;
        if (!force && rev !== expectRev) return { conflict: true, rev };
        years[year] = { json, rev: rev + 1, closedOn: meta.closedOn || null };
        return { ok: true, rev: rev + 1 };
    };
    return {
        sandbox: true,
        async getUser() { return user; },
        async setCurrentYear(year) { user = { ...(user || {}), currentYear: year }; },
        async listYears() { return Object.keys(years).map(y => ({ year: Number(y), closedOn: years[y].closedOn })); },
        async getYear(year) { return years[year] ? { json: years[year].json, rev: years[year].rev } : null; },
        async getYearRev(year) { return years[year]?.rev || 0; },
        putYear,
        forUser() { return this; },
        async linkPartner() {}, async unlinkPartner() {}, async findPartners() { return []; },
        async getMembership() { return null; },
        async getShared(owner) { return shared[owner] ? { ...shared[owner] } : null; },
        async putShared(owner, json, expectRev, force, meta = {}) {
            const d = shared[owner] = shared[owner] || { members: [], rev: 0, calJson: null, calRev: 0 };
            if (!force && d.rev !== expectRev) return { conflict: true, rev: d.rev };
            Object.assign(d, { json, rev: d.rev + 1, ownerName: meta.ownerName || d.ownerName || '' });
            return { ok: true, rev: d.rev };
        },
        async putSharedCalendar(owner, calJson, expectRev, force) {
            const d = shared[owner] = shared[owner] || { members: [], rev: 0, json: '{}', calJson: null, calRev: 0 };
            if (!force && (d.calRev || 0) !== expectRev) return { conflict: true, rev: d.calRev || 0 };
            Object.assign(d, { calJson, calRev: (d.calRev || 0) + 1 });
            return { ok: true, rev: d.calRev };
        },
        async setShoppingMembers(members) {
            const owner = Object.keys(shared)[0];
            if (owner) shared[owner].members = [...members];
            return [...members];
        },
        watchShared() { return () => {}; },
        watchConnector(h) {
            setTimeout(() => { h.onConfig && h.onConfig(connectorCfg); h.onPending && h.onPending([]); h.onLog && h.onLog([]); }, 0);
            return () => {};
        },
        async setConnector(fields) { connectorCfg = { ...(connectorCfg || {}), ...fields }; },
        async decidePending() {}, async oldConnectorDocs() { return []; }, async deleteConnectorDocs() {}
    };
}

function canViewAsNewUser() {
    return !!(cloudStore && !memberMode && !partnerView && !newUserView && !(typeof calPreviewAs !== 'undefined' && calPreviewAs));
}

async function toggleNewUserView() {
    if (partnerViewBusy) return;
    if (newUserView) return stopNewUserView();
    if (typeof calPreviewAs !== 'undefined' && calPreviewAs) await calTogglePreview();
    if (!canViewAsNewUser()) return;
    partnerViewBusy = true;
    try {
        // Save yours first
        if (hasUnsavedChanges()) await saveData();
        if (shoppingHasUnsaved()) await saveSharedShopping();
        if (calendarHasUnsaved()) await saveSharedCalendar();
        clearTimeout(autosaveTimer);
        stopConnector(); stopSharedShopping(); stopSharedCalendar();
        newUserView = { stash: { cloudStore, yearStore, appData, currentYear, lastKnownRev, lastSavedJson, lastSeenJson, otherYears, legacyShopping, shoppingState } };
        cloudStore = makeSandboxStore();
        yearStore = null;
        legacyShopping = null;
        shoppingState = null;
        otherYears = {}; otherYearsStamp++;
        appData = normalizeAppData({});
        document.body?.classList.add('new-user-view');
        renderNewUserBar();
        await openStartYear();
        setStatus('Viewing as a new user. Nothing here is saved.', '');
    } catch (e) {
        console.error('New user view failed:', e);
        partnerViewBusy = false;
        await stopNewUserView();
        setStatus('Couldn\'t open the new user view: ' + e.message, 'error');
    } finally {
        partnerViewBusy = false;
    }
}

async function stopNewUserView() {
    if (!newUserView) return;
    partnerViewBusy = true;
    try {
        clearTimeout(autosaveTimer);
        stopConnector(); stopSharedShopping(); stopSharedCalendar();
        const st = newUserView.stash;
        newUserView = null;
        cloudStore = st.cloudStore;
        yearStore = st.yearStore;
        appData = st.appData;
        currentYear = st.currentYear;
        lastKnownRev = st.lastKnownRev;
        lastSavedJson = st.lastSavedJson;
        lastSeenJson = st.lastSeenJson;
        legacyShopping = st.legacyShopping;
        shoppingState = st.shoppingState;
        markCleanAfterRender = false;
        otherYears = st.otherYears || {}; otherYearsStamp++;
        document.body?.classList.remove('new-user-view');
        renderNewUserBar();
        // Your Shopping, Calendar and Claude connector, fresh from the database
        const uid = signedInUser?.uid || 'me';
        try { await startSharedShopping(uid, { ownerName: signedInUser?.name || signedInUser?.email || '', legacyShopping }); }
        catch (e) { console.warn('Shopping load failed:', e); setStatus('Couldn\'t load Shopping: ' + e.message, 'error'); }
        try { await startSharedCalendar(uid); }
        catch (e) { console.warn('Calendar load failed:', e); setStatus('Couldn\'t load the calendar: ' + e.message, 'error'); }
        try { startConnector(); } catch (e) { console.warn('Claude connector failed to start:', e); }
        renderYearPicker();
        updateUI();
        setStatus('Back to your own data', 'success');
    } finally {
        partnerViewBusy = false;
    }
}

function renderNewUserBar() {
    if (typeof document === 'undefined' || !document.body || !document.createElement) return;
    const btnLabel = document.querySelector?.('#newUserBtn .preview-btn-label');
    if (btnLabel) btnLabel.textContent = newUserView ? 'Stop new user view' : 'View as new user';
    let bar = document.getElementById('newUserBar');
    if (!newUserView) { if (bar && bar.remove) bar.remove(); return; }
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'newUserBar';
        bar.className = 'preview-bar new-user-bar';
        document.body.prepend(bar);
    }
    bar.innerHTML = 'Viewing as a new user signing in for the first time. Try anything: nothing here is saved. <button onclick="toggleNewUserView()">Stop</button>';
}

// ================================================================
// IMPORT & BACKUP
// ================================================================

// Pick one or more backups (e.g. this year and archived years): Excel
// backups from the Backup button, or older JSON data files.
function importFiles() {
    if (!cloudStore) { setStatus('Sign in first', 'error'); return; }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx,.json,application/json';
    input.multiple = true;
    input.onchange = async () => {
        try {
            const texts = await readBackupFiles([...input.files]);
            if (texts) await importDataTexts(texts);
        } catch (e) {
            alert(e.message);
        }
    };
    input.click();
}

// Files -> [{ name, text }] ready for importDataTexts, or null if cancelled
async function readBackupFiles(files) {
    const texts = [];
    const edited = [];
    for (const f of files) {
        if (/\.xlsx$/i.test(f.name)) {
            let result;
            try {
                result = await readBackupWorkbook(await loadExcelJS(), await f.arrayBuffer());
            } catch (e) {
                throw new Error(`Couldn't import "${f.name}": ${e.message}.`);
            }
            if (result.warnings.length) edited.push(`${f.name} (${result.warnings.join(' and ')})`);
            texts.push({ name: f.name, text: result.text });
        } else {
            texts.push({ name: f.name, text: await f.text() });
        }
    }
    if (edited.length && !confirm(`Changes made in Excel to ${edited.join(', ')} won't be imported. Import restores the data as it was when the backup was made.\n\nImport anyway?`)) return null;
    return texts;
}

// texts: [{ name, text }]. Each file becomes the year it belongs to.
async function importDataTexts(texts) {
    const years = [];
    for (const { name, text } of texts) {
        try {
            years.push({ name, data: normalizeAppData(JSON.parse(text)) });
        } catch (e) {
            alert(`"${name}" isn't a valid data file. Nothing was imported.`);
            return false;
        }
    }
    if (!years.length) return false;
    const label = y => `${y}–${String(y + 1).slice(-2)}`;
    const existing = new Set((await ys().listYears()).map(y => y.year));
    const clashes = years.filter(y => existing.has(y.data.financialYear));
    if (clashes.length && !confirm(`Replace what's saved for ${clashes.map(y => label(y.data.financialYear)).join(', ')} with the imported file${clashes.length > 1 ? 's' : ''}?`)) return false;
    if (hasUnsavedChanges() && !(await saveData()) &&
        !confirm('Your latest changes aren\'t saved. Import anyway and lose them?')) return false;

    try {
        for (const { data } of years) {
            const compact = JSON.stringify(data);
            if (compact.length > MAX_YEAR_DOC_CHARS) throw new Error(`${label(data.financialYear)} is too large to store (over 1 MB)`);
            await ys().putYear(data.financialYear, compact, 0, true, { closedOn: data.yearClosedOn || null });
        }
        // Work in the latest year from now on
        const user = await ys().getUser();
        const latest = Math.max(user?.currentYear ?? 0, ...years.map(y => y.data.financialYear));
        await ys().setCurrentYear(latest);
        await openYear(latest);
        const added = typeof absorbImportedEvents === 'function' ? absorbImportedEvents() : 0;
        setStatus(`Imported ${years.length} file${years.length > 1 ? 's' : ''}${added ? ` (${added} calendar entr${added === 1 ? 'y' : 'ies'} added)` : ''}`, '');
        return true;
    } catch (e) {
        console.error('Import failed:', e);
        setStatus('Import failed: ' + e.message, 'error');
        return false;
    }
}

// Backup: the year on screen as an Excel file (see backup-excel.js)
function downloadBackup() {
    return downloadBackupExcel();
}

// The year on screen as a JSON file (the older backup format)
function downloadBackupJson() {
    const blob = new Blob([serializeAppData()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = getDefaultFileName();
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatus('Backup downloaded', '');
}

// ================================================================
// NEW FINANCIAL YEAR - archive this year, start the next
// ================================================================

async function startNewFinancialYear() {
    if (!cloudStore) { setStatus('Sign in first', 'error'); return; }
    const oldYear = appData.financialYear;
    const newYear = oldYear + 1;
    const label = y => `${y}–${String(y + 1).slice(-2)}`;
    const stillRunning = new Date() <= FY_END;
    if ((await ys().listYears()).some(y => y.year === newYear)) {
        alert(`${label(newYear)} has already been started. Pick it from the year list.`);
        return;
    }
    const message = [
        `Start ${label(newYear)}?`,
        '',
        `1. Your ${label(oldYear)} data is saved and marked as archived. You can still open it from the year list.`,
        '2. A new year is started.',
        '',
        'Carried over: categories, budgets, pay rates and pay cycles, loan, assets and liabilities, tax brackets, rate tracker, calendar, lists and renovation items.',
        'Starting fresh: expenses and the home office log. Income starts fresh too, except late-June work that is paid in July.',
        stillRunning ? `\nNote: ${label(oldYear)} doesn't end until 30 June ${oldYear + 1}.` : ''
    ].join('\n');
    if (!confirm(message)) return;

    // 1. Save and archive the old year. Stop if that fails.
    appData.yearClosedOn = toLocalISODate();
    if (!(await saveData())) {
        delete appData.yearClosedOn;
        alert(`Couldn't save ${label(oldYear)}, so the new year wasn't started. Nothing has changed.`);
        return;
    }

    // 2. Build and save the new year
    appData = normalizeAppData(buildNewYearData(appData, newYear));
    currentYear = newYear;
    lastKnownRev = 0;
    updateUI();
    const saved = await saveData();
    if (saved) await ys().setCurrentYear(newYear);
    else setStatus(`${label(newYear)} not saved yet - press Save`, 'error');
    await renderYearPicker();
    otherYears = {}; otherYearsStamp++;
    loadOtherYears();
    alert([
        `${label(newYear)} started.${saved ? '' : ' Press Save to keep it.'}`,
        '',
        'Worth updating now:',
        '- Tax tab: check the brackets on ato.gov.au (the 15% rate is legislated to drop to 14% from 1 July 2027).',
        '- Home tab: current loan balance and offset.',
        '- Net Worth: asset values.'
    ].join('\n'));
}

// ================================================================
// STATUS
// ================================================================

function setStatus(text, type = '') {
    const el = document.getElementById('fileStatus');
    el.textContent = '● ' + text;
    el.className = 'header-status ' + (type || '');
}
