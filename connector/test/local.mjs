// End-to-end test on this computer, with made-up data:
//   the real connector code in Cloudflare's local runtime (wrangler dev)
//   + Firebase's Firestore and sign-in emulators
//   + a stand-in for Google sign-in
// A script plays Claude: discovers sign-in, signs in, then calls the tools.
// Run with:  npm run test:local   (needs Java for the Firestore emulator)
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const W = 'http://localhost:8787';
const FS = 'http://127.0.0.1:8080', AUTH = 'http://127.0.0.1:9099', PROJECT = 'demo-finance';
const DOCS = `${FS}/v1/projects/${PROJECT}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
// Every request gives up after 15 seconds rather than hanging
const fetch = (u, i = {}) => globalThis.fetch(u, { signal: AbortSignal.timeout(15000), ...i });

// ---- a stand-in for Google ----------------------------------------------
let googleEmail = 'nic@example.com';
const google = createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1:8790');
    if (u.pathname === '/auth') {
        assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
        const back = new URL(u.searchParams.get('redirect_uri'));
        back.searchParams.set('code', 'code-' + encodeURIComponent(googleEmail));
        back.searchParams.set('state', u.searchParams.get('state'));
        res.writeHead(302, { Location: back.toString() }).end();
    } else if (u.pathname === '/token') {
        let body = '';
        req.on('data', c => body += c).on('end', () => {
            const p = new URLSearchParams(body);
            const ok = p.get('client_secret') === 'test-secret' && p.get('code_verifier');
            res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' })
                .end(JSON.stringify(ok ? { access_token: 'at:' + decodeURIComponent(p.get('code').slice(5)) } : { error: 'bad' }));
        });
    } else if (u.pathname === '/userinfo') {
        const email = (req.headers.authorization || '').replace('Bearer at:', '');
        res.writeHead(200, { 'Content-Type': 'application/json' })
            .end(JSON.stringify({ sub: 'g-' + email, email, email_verified: true }));
    } else res.writeHead(404).end();
});

// ---- helpers -----------------------------------------------------------------
const jar = new Map();
async function web(url, init = {}) {
    const headers = new Headers(init.headers || {});
    if (url.startsWith(W) && jar.size) headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await fetch(url, { ...init, headers, redirect: 'manual' });
    for (const c of res.headers.getSetCookie?.() || []) {
        const [pair] = c.split(';'); const i = pair.indexOf('=');
        const name = pair.slice(0, i), value = pair.slice(i + 1);
        if (/max-age=0/i.test(c) || value === '') jar.delete(name); else jar.set(name, value);
    }
    return res;
}
const b64url = (buf) => Buffer.from(buf).toString('base64url');

async function signIn(clientId, redirectUri) {
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const a = new URL(W + '/authorize');
    a.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state: 'st123',
        code_challenge: challenge, code_challenge_method: 'S256', scope: 'entries:add offline_access', resource: W + '/mcp' });
    const consent = await web(a.toString());
    const html = await consent.text();
    if (consent.status !== 200) return { status: consent.status, html };
    const handle = html.match(/name="handle" value="([^"]+)"/)[1];
    const toGoogle = await web(W + '/authorize', { method: 'POST', body: new URLSearchParams({ handle, decision: 'approve' }) });
    assert.equal(toGoogle.status, 302, 'consent goes to Google');
    const g = await fetch(toGoogle.headers.get('location'), { redirect: 'manual' });
    const cb = await web(g.headers.get('location'));
    assert.equal(cb.status, 302, 'callback redirects back to the client');
    const back = new URL(cb.headers.get('location'));
    return { back, verifier, html };
}

async function mcp(token, method, params = {}, id = 1) {
    const res = await fetch(W + '/mcp', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
    });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body, headers: res.headers };
}
const toolText = (r) => r.body.result.content[0].text;
async function adminGet(path) {
    const r = await fetch(`${DOCS}/${path}`, { headers: ADMIN });
    return r.ok ? r.json() : null;
}
async function adminList(path) {
    const r = await fetch(`${DOCS}/${path}`, { headers: ADMIN });
    return (await r.json()).documents || [];
}
async function setConfig(fields) {
    const enc = (v) => typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) }
        : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { stringValue: v };
    const f = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, enc(v)]));
    const mask = Object.keys(fields).map(k => `updateMask.fieldPaths=${k}`).join('&');
    const r = await fetch(`${DOCS}/connector/owner1?${mask}`, { method: 'PATCH', headers: ADMIN, body: JSON.stringify({ fields: f }) });
    assert.ok(r.ok, 'config saved');
}

// ---- run ---------------------------------------------------------------------
async function main() {
    await new Promise(r => google.listen(8790, '127.0.0.1', r));
    // Fresh emulators with the real rules
    await fetch(`${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
    await fetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
    const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
    const rr = await fetch(`${FS}/emulator/v1/projects/${PROJECT}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }) });
    assert.ok(rr.ok, 'rules loaded');
    const su = await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bot@example.com', password: 'test-password-123', returnSecureToken: true })
    })).json();
    const botUid = su.localId;
    await setConfig({ enabled: true, botUid, jobs: ['Avanale', 'Cinema', 'Thiess'], categories: ['Food', 'Bills'], calCategories: ['Personal', 'Bayside Cinemas'] });
    await fetch(`${DOCS}/users/owner1/years/2026-27`, { method: 'PATCH', headers: ADMIN, body: JSON.stringify({ fields: { json: { stringValue: '{"secret":true}' }, rev: { integerValue: '1' } } }) });

    let running = false;
    try { running = (await fetch(W + '/')).ok; } catch { }
    const wr = running ? { kill() {}, stdout: { on() {} }, stderr: { on() {} } } : spawn('npx', ['wrangler', 'dev', '-c', 'wrangler.local.jsonc', '--port', '8787', '--ip', '127.0.0.1', '--log-level', 'warn'],
        { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let wlog = '';
    wr.stdout.on('data', d => wlog += d); wr.stderr.on('data', d => wlog += d);
    for (let i = 0; i < 60; i++) {
        try { if ((await fetch(W + '/')).ok) break; } catch { }
        await new Promise(r => setTimeout(r, 1000));
    }

    try {
        // 1. Discovery, the way Claude does it
        const first = await fetch(W + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        assert.equal(first.status, 401);
        assert.match(first.headers.get('www-authenticate'), /resource_metadata=/);
        const prm = await (await fetch(W + '/.well-known/oauth-protected-resource/mcp')).json();
        assert.equal(prm.resource, W + '/mcp');
        const asm = await (await fetch(prm.authorization_servers[0] + '/.well-known/oauth-authorization-server')).json();
        assert.ok(asm.token_endpoint_auth_methods_supported.includes('none'));
        assert.deepEqual(asm.code_challenge_methods_supported, ['S256']);
        console.log('ok  discovery');

        // 2. Only Claude (or a local test client) may start sign-in
        const stranger = await fetch(W + '/authorize?client_id=https://evil.example/c.json&redirect_uri=https://evil.example/cb&response_type=code');
        assert.equal(stranger.status, 403);
        console.log('ok  other apps refused');

        // A throwaway local client (registration only exists in local test mode)
        const reg = await (await fetch(W + '/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_name: 'Local test', redirect_uris: ['http://localhost:9999/cb'], token_endpoint_auth_method: 'none' }) })).json();
        const clientId = reg.client_id;

        // 3. The wrong Google account is refused
        googleEmail = 'someone.else@example.com';
        const wrong = await signIn(clientId, 'http://localhost:9999/cb');
        assert.equal(wrong.back.searchParams.get('error'), 'access_denied');
        assert.equal(wrong.back.searchParams.get('code'), null);
        console.log('ok  wrong Google account refused');

        // 4. The right account signs in and gets tokens
        googleEmail = 'nic@example.com';
        const good = await signIn(clientId, 'http://localhost:9999/cb');
        assert.match(good.html, /can't see your totals/);
        const code = good.back.searchParams.get('code');
        assert.ok(code, 'got a code');
        const tok = await (await fetch(W + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: good.verifier, client_id: clientId, redirect_uri: 'http://localhost:9999/cb', resource: W + '/mcp' }) })).json();
        assert.ok(tok.access_token && tok.refresh_token, 'access and refresh tokens');
        console.log('ok  sign-in with the allowed account');
        const T = tok.access_token;

        // 5. MCP: the tools Claude sees
        const init = await mcp(T, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
        assert.equal(init.status, 200);
        const list = await mcp(T, 'tools/list', {}, 2);
        const names = list.body.result.tools.map(t => t.name).sort();
        assert.deepEqual(names, ['add_calendar_entry', 'add_expense', 'add_home_loan_rate_change', 'add_shift', 'change_shift', 'list_calendar_categories', 'list_expense_categories', 'list_jobs', 'set_sleep']);
        console.log('ok  tools:', names.join(', '));

        const jobs = await mcp(T, 'tools/call', { name: 'list_jobs', arguments: {} }, 3);
        assert.equal(toolText(jobs), 'Avanale\nCinema\nThiess');

        // 6. Adding, duplicates, bad input
        const shift = { job: 'Cinema', date: new Date().toISOString().slice(0, 10), hours: 5.5, source: 'Deputy roster email' };
        const s1 = await mcp(T, 'tools/call', { name: 'add_shift', arguments: shift }, 4);
        assert.match(toolText(s1), /Queued/);
        const s2 = await mcp(T, 'tools/call', { name: 'add_shift', arguments: shift }, 5);
        assert.match(toolText(s2), /Already sent/);
        const e1 = await mcp(T, 'tools/call', { name: 'add_expense', arguments: { date: shift.date, amount: 79.95, category: 'Bills', description: 'NBN bill', split: true } }, 6);
        assert.match(toolText(e1), /Queued/);
        const e2 = await mcp(T, 'tools/call', { name: 'add_expense', arguments: { date: shift.date, amount: 10, category: 'Holidays', description: 'x' } }, 7);
        assert.match(toolText(e2), /Category must be/);
        assert.equal(e2.body.result.isError, true);
        const e3 = await mcp(T, 'tools/call', { name: 'add_expense', arguments: { date: shift.date, amount: 10, category: 'Food', description: 'acct 12345678' } }, 8);
        assert.match(toolText(e3), /long numbers/);
        const r1 = await mcp(T, 'tools/call', { name: 'add_home_loan_rate_change', arguments: { date: shift.date, rate: 5.79, lender: 'Macquarie' } }, 9);
        assert.match(toolText(r1), /Queued/);
        const t1 = await mcp(T, 'tools/call', { name: 'add_shift', arguments: { ...shift, hours: 7, start: '17:30', end: '00:30' } }, 20);
        assert.match(toolText(t1), /Queued/, toolText(t1));
        const c1 = await mcp(T, 'tools/call', { name: 'change_shift', arguments: { job: 'Cinema', date: shift.date, removed: true } }, 21);
        assert.match(toolText(c1), /Queued/, toolText(c1));
        const ev1 = await mcp(T, 'tools/call', { name: 'add_calendar_entry', arguments: { title: 'Dentist', date: shift.date, start: '09:00', end: '10:00', category: 'Personal' } }, 22);
        assert.match(toolText(ev1), /Queued/, toolText(ev1));
        const sl1 = await mcp(T, 'tools/call', { name: 'set_sleep', arguments: { date: shift.date, wake: '06:15', bed: '00:15' } }, 23);
        assert.match(toolText(sl1), /Queued/, toolText(sl1));
        const sl2 = await mcp(T, 'tools/call', { name: 'set_sleep', arguments: { date: shift.date, wake: '6am' } }, 24);
        assert.match(toolText(sl2), /HH:MM/);
        const cats = await mcp(T, 'tools/call', { name: 'list_calendar_categories', arguments: {} }, 25);
        assert.equal(toolText(cats), 'Personal\nBayside Cinemas');
        const pend = await adminList('connector/owner1/pending');
        assert.equal(pend.length, 7, 'seven entries waiting');
        const logs = await adminList('connector/owner1/log');
        assert.equal(logs.length, 13, 'every request logged');
        assert.ok(!JSON.stringify(logs).includes('12345678'), 'no account number in the log');
        console.log('ok  add, duplicate, rejected, all logged');

        // 7. Replies never include stored data
        assert.ok(![s1, s2, e1, r1].some(r => /secret|79\.95|5\.79/.test(toolText(r))), 'replies carry no stored values');
        console.log('ok  replies carry nothing back');

        // 8. Switched off
        await setConfig({ enabled: false });
        const off = await mcp(T, 'tools/call', { name: 'add_shift', arguments: { ...shift, hours: 3 } }, 10);
        assert.match(toolText(off), /switched off/);
        assert.equal((await adminList('connector/owner1/pending')).length, 7);
        await setConfig({ enabled: true });
        console.log('ok  switch off works immediately');

        // 9. "Sign Claude out" in the app
        await setConfig({ revokedBefore: Date.now() });
        const revoked = await mcp(T, 'tools/call', { name: 'list_jobs', arguments: {} }, 11);
        assert.equal(revoked.status, 401);
        console.log('ok  sign Claude out works');

        // 10. Garbage and missing tokens
        assert.equal((await mcp('nonsense', 'tools/list', {}, 12)).status, 401);
        console.log('ok  bad tokens refused');

        // 11. The connector account still can't see your finances
        const botTok = su.idToken;
        const peek = await fetch(`${DOCS}/users/owner1/years/2026-27`, { headers: { Authorization: `Bearer ${botTok}` } });
        assert.equal(peek.status, 403);
        console.log('ok  connector account blocked from your finances');
        console.log('\nALL PASSED');
    } catch (e) {
        console.error('FAILED:', e.message);
        console.error(wlog.slice(-3000));
        process.exitCode = 1;
    } finally {
        wr.kill('SIGTERM');
        google.close();
    }
}
main();
