(globalThis.APP_FILES = globalThis.APP_FILES || {})['tab-layout.js'] = '20261219-222456';
// ================================================================
// TAB LAYOUT - drag the tabs into your own order and rename them
// (right-click a tab, or double-click its name). Saved with your data
// as appData.tabLayout = { order: [tab ids], names: { id: 'Name' } }.
// ================================================================

const DEFAULT_TABS = [
    ['dashboard', 'Dashboard'], ['income', 'Income'], ['expenses', 'Expenses'], ['home', 'Home'],
    ['tax', 'Tax'], ['networth', 'Net Worth'], ['calendar', 'Calendar'], ['lists', 'Lists'],
    ['shopping', 'Shopping'], ['rates', 'Home Loans'], ['investments', 'Investments'], ['planning', 'Planning'],
    ['claude', 'From Claude']
];

function normalizeTabLayout(layout) {
    const ids = DEFAULT_TABS.map(t => t[0]);
    const order = Array.isArray(layout?.order) ? layout.order.filter(id => ids.includes(id)) : [];
    ids.forEach(id => { if (!order.includes(id)) order.push(id); });
    const names = {};
    Object.entries(layout?.names || {}).forEach(([id, n]) => {
        if (ids.includes(id) && typeof n === 'string' && n.trim()) names[id] = n.trim().slice(0, 30);
    });
    return { order: [...new Set(order)], names };
}

function getTabLayout() {
    appData.tabLayout = normalizeTabLayout(appData.tabLayout);
    return appData.tabLayout;
}

function tabName(id) {
    return getTabLayout().names[id] || (DEFAULT_TABS.find(t => t[0] === id) || [, id])[1];
}

// Put the tab buttons in order with their names and numbers
function applyTabLayout() {
    const nav = typeof document !== 'undefined' && document.querySelector ? document.querySelector('.tabs') : null;
    if (!nav || !nav.appendChild) return;
    const layout = getTabLayout();
    layout.order.forEach((id, i) => {
        const btn = nav.querySelector(`.tab[data-tab="${id}"]`);
        if (!btn) return;
        if (!btn.querySelector('.tab-name')) {
            // First run: wrap the label so it can be renamed
            const text = [...btn.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
            [...btn.childNodes].filter(n => n.nodeType === 3).forEach(n => n.remove());
            const span = document.createElement('span');
            span.className = 'tab-name';
            span.textContent = text;
            btn.appendChild(span);
            btn.draggable = true;
        }
        btn.querySelector('.tab-num').textContent = String(i + 1).padStart(2, '0');
        const name = btn.querySelector('.tab-name');
        if (!name.isContentEditable) name.textContent = tabName(id);
        btn.title = tabName(id);   // shows when the list is collapsed
        nav.appendChild(btn);
    });
    initTabDrag(nav);
}

function moveTab(id, delta) {
    const layout = getTabLayout();
    const i = layout.order.indexOf(id), j = i + delta;
    if (i < 0 || j < 0 || j >= layout.order.length) return;
    layout.order.splice(j, 0, layout.order.splice(i, 1)[0]);
    updateUI();
}

function placeTab(id, beforeId) {
    const layout = getTabLayout();
    const order = layout.order.filter(x => x !== id);
    const at = beforeId ? order.indexOf(beforeId) : order.length;
    order.splice(at < 0 ? order.length : at, 0, id);
    layout.order = order;
    updateUI();
}

function renameTab(id, name) {
    const layout = getTabLayout();
    const def = DEFAULT_TABS.find(t => t[0] === id)?.[1];
    name = (name || '').trim();
    if (!name || name === def) delete layout.names[id]; else layout.names[id] = name.slice(0, 30);
    updateUI();
}

function resetTabLayout() {
    appData.tabLayout = normalizeTabLayout(null);
    updateUI();
}

// Rename in place: the name becomes editable; Enter saves, Esc cancels
function startRenameTab(id) {
    const span = document.querySelector(`.tab[data-tab="${id}"] .tab-name`);
    if (!span) return;
    const before = span.textContent;
    span.contentEditable = 'true';
    span.classList.add('editing');
    span.focus();
    const range = document.createRange();
    range.selectNodeContents(span);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const finish = save => {
        span.removeEventListener('keydown', onKey);
        span.removeEventListener('blur', onBlur);
        span.contentEditable = 'false';
        span.classList.remove('editing');
        if (save) renameTab(id, span.textContent); else span.textContent = before;
    };
    const onKey = e => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    const onBlur = () => finish(true);
    span.addEventListener('keydown', onKey);
    span.addEventListener('blur', onBlur);
}

function tabMenu(id) {
    const layout = getTabLayout();
    const i = layout.order.indexOf(id);
    const across = typeof window !== 'undefined' && window.innerWidth <= 860;
    return [
        { label: 'Rename', action: () => startRenameTab(id) },
        i > 0 ? { label: across ? 'Move left' : 'Move up', action: () => moveTab(id, -1) } : null,
        i < layout.order.length - 1 ? { label: across ? 'Move right' : 'Move down', action: () => moveTab(id, 1) } : null,
        'sep',
        { label: 'Reset all tab names and order', action: resetTabLayout }
    ];
}

// Drag a tab onto another to put it there
let tabDragReady = false;
function initTabDrag(nav) {
    if (tabDragReady || !nav.addEventListener) return;
    tabDragReady = true;
    let dragging = null;
    nav.addEventListener('dragstart', e => {
        const tab = e.target.closest && e.target.closest('.tab');
        if (!tab || tab.querySelector('.tab-name.editing')) { e.preventDefault(); return; }
        dragging = tab.dataset.tab;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', dragging);
        tab.classList.add('dragging');
    });
    nav.addEventListener('dragover', e => {
        if (!dragging) return;
        e.preventDefault();
        nav.querySelectorAll('.tab.drop-before, .tab.drop-after').forEach(t => t.classList.remove('drop-before', 'drop-after'));
        const tab = e.target.closest && e.target.closest('.tab');
        if (!tab || tab.dataset.tab === dragging) return;
        const r = tab.getBoundingClientRect();
        const across = getComputedStyle(nav).flexDirection === 'row';
        const after = across ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
        tab.classList.add(after ? 'drop-after' : 'drop-before');
    });
    nav.addEventListener('drop', e => {
        if (!dragging) return;
        e.preventDefault();
        const target = nav.querySelector('.tab.drop-before, .tab.drop-after');
        if (target) {
            const order = getTabLayout().order.filter(x => x !== dragging);
            const idx = order.indexOf(target.dataset.tab) + (target.classList.contains('drop-after') ? 1 : 0);
            placeTab(dragging, order[idx] || null);
        }
    });
    nav.addEventListener('dragend', () => {
        dragging = null;
        nav.querySelectorAll('.tab').forEach(t => t.classList.remove('dragging', 'drop-before', 'drop-after'));
    });
    nav.addEventListener('dblclick', e => {
        const name = e.target.closest && e.target.closest('.tab-name');
        if (name) startRenameTab(name.closest('.tab').dataset.tab);
    });
}

// ----------------------------------------------------------------
// Collapse the page list down to its numbers (remembered on this device)
// ----------------------------------------------------------------

function applyNavState() {
    let on = false;
    try { on = localStorage.getItem('navCollapsed') === '1'; } catch (e) {}
    if (typeof document !== 'undefined' && document.body && document.body.classList) document.body.classList.toggle('nav-collapsed', on);
    const btn = typeof document !== 'undefined' && document.getElementById ? document.getElementById('navCollapse') : null;
    if (btn) btn.title = on ? 'Show the page list' : 'Hide the page list';
}

function toggleNav() {
    const on = !document.body.classList.contains('nav-collapsed');
    try { localStorage.setItem('navCollapsed', on ? '1' : '0'); } catch (e) {}
    applyNavState();
    // The calendar can use the extra width straight away
    if (typeof renderCalendar === 'function' && document.getElementById('tab-calendar')?.classList.contains('active')) renderCalendar();
}

if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('DOMContentLoaded', applyNavState);
}
