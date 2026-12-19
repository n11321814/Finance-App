// Deploys the connector to Cloudflare without installing anything (Node 20+).
// An alternative to `npx wrangler deploy` for computers where installing
// wrangler is a problem.
//
//   node deploy.mjs            build is read from dist/index.js
//
// It reads your Cloudflare API token from cloudflare-token.txt and your
// settings from secrets.txt (NAME=value lines) in this folder. It never
// prints a token, password or secret. After sending the secrets it blanks
// GOOGLE_CLIENT_SECRET and BOT_PASSWORD in secrets.txt so they aren't left
// on disk.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || '5ab9d3f39f80a93a71feb0a956400299';
const SCRIPT = 'finance-connector';
const KV_TITLE = 'finance-connector-OAUTH_KV';
const VARS = { FIREBASE_PROJECT_ID: 'finance-app-2dc6f', ALLOWED_IPS: '160.79.104.0/21' };
const COMPAT = { compatibility_date: '2026-11-01', compatibility_flags: ['nodejs_compat', 'global_fetch_strictly_public'] };
const SECRET_NAMES = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ALLOWED_EMAIL', 'FIREBASE_API_KEY', 'OWNER_UID', 'BOT_EMAIL', 'BOT_PASSWORD'];
const BLANK_AFTER = ['GOOGLE_CLIENT_SECRET', 'BOT_PASSWORD'];

const here = (f) => new URL(f, import.meta.url);
const token = readFileSync(here('cloudflare-token.txt'), 'utf8').replace(/\s+/g, '');
const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}`;

async function cf(path, init = {}) {
    const res = await fetch(API + path, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
    const body = await res.json().catch(() => ({}));
    if (!body.success) {
        const msg = (body.errors || []).map(e => `${e.code}: ${e.message}`).join('; ') || res.status;
        const err = new Error(`${init.method || 'GET'} ${path} failed (${msg})`);
        err.status = res.status; err.body = body;
        throw err;
    }
    return body.result;
}

function readSecrets() {
    if (!existsSync(here('secrets.txt'))) return {};
    const out = {};
    for (const line of readFileSync(here('secrets.txt'), 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z_]+)\s*=(.*)$/);
        if (m && SECRET_NAMES.includes(m[1]) && m[2].trim()) out[m[1]] = m[2].trim();
    }
    return out;
}

async function main() {
    // 1. Storage for sign-in records
    const spaces = await cf('/storage/kv/namespaces?per_page=100');
    let kv = spaces.find(n => n.title === KV_TITLE);
    if (!kv) kv = await cf('/storage/kv/namespaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: KV_TITLE }) });
    console.log('Storage ready:', kv.id);

    // 2. Your workers.dev address
    let sub;
    try { sub = (await cf('/workers/subdomain')).subdomain; } catch (e) { sub = null; }
    if (!sub) {
        console.log('No workers.dev subdomain yet. Open Workers & Pages in the Cloudflare dashboard once, then run this again.');
        process.exit(1);
    }
    const publicUrl = `https://${SCRIPT}.${sub}.workers.dev`;

    // 3. Upload the connector (keeping any secrets already set)
    const code = readFileSync(here('dist/index.js'));
    const metadata = {
        main_module: 'index.js',
        ...COMPAT,
        bindings: [
            { type: 'kv_namespace', name: 'OAUTH_KV', namespace_id: kv.id },
            { type: 'plain_text', name: 'PUBLIC_URL', text: publicUrl },
            ...Object.entries(VARS).map(([name, text]) => ({ type: 'plain_text', name, text }))
        ],
        keep_bindings: ['secret_text', 'secret_key'],
        observability: { enabled: true }
    };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('index.js', new Blob([code], { type: 'application/javascript+module' }), 'index.js');
    await cf(`/workers/scripts/${SCRIPT}`, { method: 'PUT', body: form });
    console.log('Connector uploaded');

    // 4. Turn on its workers.dev address
    await cf(`/workers/scripts/${SCRIPT}/subdomain`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, previews_enabled: false }) });
    console.log('Address:', publicUrl);

    // 5. Settings from secrets.txt (names only are printed)
    const secrets = readSecrets();
    for (const [name, text] of Object.entries(secrets)) {
        await cf(`/workers/scripts/${SCRIPT}/secrets`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, text, type: 'secret_text' }) });
        console.log('Setting saved:', name);
    }
    const have = (await cf(`/workers/scripts/${SCRIPT}/secrets`)).map(s => s.name);
    const missing = SECRET_NAMES.filter(n => !have.includes(n));
    console.log(missing.length ? 'Still missing: ' + missing.join(', ') : 'All settings saved');

    // Don't leave the two real secrets lying around
    if (existsSync(here('secrets.txt')) && BLANK_AFTER.some(n => secrets[n])) {
        const text = readFileSync(here('secrets.txt'), 'utf8').split(/\r?\n/)
            .map(l => BLANK_AFTER.some(n => l.trim().startsWith(n + '=')) ? l.replace(/=.*/, '=') : l).join('\r\n');
        writeFileSync(here('secrets.txt'), text);
        console.log('Blanked the secret values in secrets.txt (they are saved in Cloudflare)');
    }
}

main().catch(e => { console.error(e.message); process.exit(1); });
