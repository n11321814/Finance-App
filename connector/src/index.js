// Finance app connector for Claude (a remote MCP server on Cloudflare Workers).
//
// What it can do: add shifts, expenses and home loan rate changes to a
// waiting list in your Firebase, which you approve or reject in the app,
// and list your job and expense category names. Nothing else. See README.md.
//
// Who can use it: only Claude (claude.ai's published client), only after you
// sign in with the one Google account in ALLOWED_EMAIL, and (by default)
// only from Anthropic's network.
import { OAuthProvider, authorizationErrorRedirect } from '@cloudflare/workers-oauth-provider';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { buildServer } from './tools.js';
import { Firestore } from './firestore.js';
import { googleAuthUrl, googleIdentity, s256 } from './google.js';
import { ipAllowed } from './net.js';

// Claude's published client document lives on Claude's own site
const CLAUDE_CLIENT_PREFIXES = 'https://claude.ai/,https://claude.com/';
const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const SCOPE = 'entries:add';
const MAX_BODY = 32 * 1024;

// ---- small helpers ---------------------------------------------------------

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title, body, status = 200, headers = new Headers()) {
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Frame-Options', 'DENY');
    // form-action also covers where the form's reply redirects to: Google's
    // sign-in on Continue, or back to Claude on Cancel
    headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com https://claude.ai https://claude.com; frame-ancestors 'none'");
    return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:440px;margin:60px auto;padding:0 20px;color:#1f2937}
h1{font-size:20px} .box{border:1px solid #e5e7eb;border-radius:12px;padding:20px}
button{font:inherit;padding:10px 18px;border-radius:8px;border:1px solid #d1d5db;background:#fff;cursor:pointer;margin-right:8px}
button.go{background:#3b82f6;border-color:#3b82f6;color:#fff} .muted{color:#6b7280;font-size:14px}
</style></head><body><div class="box">${body}</div></body></html>`, { status, headers });
}

function fromAnthropic(request, env) {
    return ipAllowed(request.headers.get('CF-Connecting-IP'), env.ALLOWED_IPS || '160.79.104.0/21');
}

function firestoreFor(env) {
    const local = env.LOCAL_TEST === 'yes';
    return new Firestore({
        projectId: env.FIREBASE_PROJECT_ID,
        apiKey: env.FIREBASE_API_KEY,
        email: env.BOT_EMAIL,
        password: env.BOT_PASSWORD,
        ownerUid: env.OWNER_UID,
        firestoreBase: local ? env.FIRESTORE_BASE : undefined,
        identityBase: local ? env.IDENTITY_BASE : undefined
    });
}

function missingSettings(env) {
    return ['PUBLIC_URL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ALLOWED_EMAIL', 'FIREBASE_PROJECT_ID',
        'FIREBASE_API_KEY', 'OWNER_UID', 'BOT_EMAIL', 'BOT_PASSWORD'].filter(k => !env[k]);
}

// ---- the MCP endpoint (only reached with a valid token) --------------------

const mcpHandler = {
    async fetch(request, env, ctx) {
        if (!fromAnthropic(request, env)) return new Response('Forbidden', { status: 403 });
        const props = ctx.props || {};
        const allowed = String(env.ALLOWED_EMAIL || '').toLowerCase();
        if (!allowed || props.email !== allowed) return new Response('Forbidden', { status: 403 });
        if (!(ctx.auth?.scope || []).includes(SCOPE)) return new Response('Forbidden', { status: 403 });
        if (request.method === 'POST' && Number(request.headers.get('Content-Length') || 0) > MAX_BODY) {
            return new Response('Too large', { status: 413 });
        }
        if (request.method !== 'POST') {
            return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
        }
        const body = await request.text();
        if (body.length > MAX_BODY) return new Response('Too large', { status: 413 });

        const fs = firestoreFor(env);
        let config;   // undefined = couldn't load, null = not set up in the app yet
        try { config = await fs.get(''); } catch (e) { console.error('settings unavailable', e?.code); }

        // "Sign Claude out" in the app: tokens from before then stop working
        if (config && Number(config.revokedBefore || 0) > Number(props.grantedAt || 0)) {
            return new Response('Signed out in the app', {
                status: 401,
                headers: { 'WWW-Authenticate': `Bearer error="invalid_token", error_description="Signed out in the app", resource_metadata="${env.PUBLIC_URL}/.well-known/oauth-protected-resource/mcp"` }
            });
        }
        const getContext = async () => {
            if (config === undefined) throw new Error('settings unavailable');
            return { fs, config: config || {} };
        };

        const server = buildServer(getContext);
        const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        await server.connect(transport);
        const replay = new Request(request.url, { method: 'POST', headers: request.headers, body });
        return transport.handleRequest(replay);
    }
};

// ---- sign-in pages ----------------------------------------------------------

function allowedClient(env, url) {
    const clientId = url.searchParams.get('client_id') || '';
    const redirect = url.searchParams.get('redirect_uri') || '';
    const prefixes = String(env.ALLOWED_CLIENT_PREFIXES || CLAUDE_CLIENT_PREFIXES).split(',').map(p => p.trim()).filter(Boolean);
    if (prefixes.some(p => clientId.startsWith(p)) && redirect === CLAUDE_CALLBACK) return true;
    // Local tests only: a test client on this computer
    if (env.LOCAL_TEST === 'yes' && /^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(redirect)) return true;
    return false;
}

const defaultHandler = {
    async fetch(request, env) {
        const url = new URL(request.url);
        const oauth = env.OAUTH_PROVIDER;

        if (url.pathname === '/' && request.method === 'GET') {
            return page('Finance connector', '<h1>Finance connector</h1><p class="muted">Private connector for one person\'s finance app. Nothing to see here.</p>');
        }

        if (url.pathname === '/authorize' && request.method === 'GET') {
            if (!allowedClient(env, url)) {
                return page('Not allowed', `<h1>Not allowed</h1><p>Only Claude can connect to this connector.</p>
<p class="muted">Asked by: ${escape(url.searchParams.get('client_id') || 'unknown')}<br>
If this was Claude, add the start of that address to ALLOWED_CLIENT_PREFIXES (see README.md).</p>`, 403);
            }
            let authReq;
            try { authReq = await oauth.parseAuthRequest(request); }
            catch { return page('Sign-in problem', '<h1>Sign-in problem</h1><p>That sign-in request was not valid. Try connecting again from Claude.</p>', 400); }
            const details = await oauth.describeConsent(authReq);
            const consent = await oauth.beginConsent(authReq);
            const local = details.redirectIsLoopback
                ? '<p><strong>This sends access to an app on this computer.</strong> Only continue if you started it.</p>' : '';
            return page('Allow Claude?', `<h1>Allow ${escape(details.clientName)} to add entries?</h1>
<p>${escape(details.clientName)}${details.clientDomain ? ` (from <strong>${escape(details.clientDomain)}</strong>)` : ''} will be able to add
shifts, expenses and home loan rate changes. Each one waits for you to approve it in the app.
It can't see your totals, entries or anything else.</p>
<p class="muted">Access goes to <strong>${escape(details.redirectHost)}</strong>. Next you'll sign in with Google.</p>${local}
<form method="post"><input type="hidden" name="handle" value="${escape(consent.handle)}">
<button class="go" name="decision" value="approve">Continue with Google</button>
<button name="decision" value="deny">Cancel</button></form>`, 200, consent.headers);
        }

        if (url.pathname === '/authorize' && request.method === 'POST') {
            const form = await request.formData();
            const handle = String(form.get('handle') || '');
            try {
                if (form.get('decision') !== 'approve') {
                    const denied = await oauth.denyConsent(request, handle);
                    return new Response(null, { status: 302, headers: denied.headers });
                }
                const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE, 'offline_access'] });
                const verifier = crypto.randomUUID() + crypto.randomUUID();
                const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
                headers.set('Location', googleAuthUrl(env, { redirectUri: `${env.PUBLIC_URL}/callback`, state, codeChallenge: await s256(verifier) }));
                return new Response(null, { status: 302, headers });
            } catch {
                return page('Sign-in problem', '<h1>Sign-in problem</h1><p>That page expired. Try connecting again from Claude.</p>', 400);
            }
        }

        if (url.pathname === '/callback' && request.method === 'GET') {
            let resumed;
            try { resumed = await oauth.finishUpstream(request); }
            catch { return page('Sign-in problem', '<h1>Sign-in problem</h1><p>That sign-in expired. Try connecting again from Claude.</p>', 400); }
            const { request: original, data, headers } = resumed;
            const code = url.searchParams.get('code');
            const who = !url.searchParams.get('error') && code
                ? await googleIdentity(env, { code, verifier: data.verifier, redirectUri: `${env.PUBLIC_URL}/callback` }).catch(() => null)
                : null;
            if (!who) {
                headers.set('Location', authorizationErrorRedirect(original, 'access_denied'));
                return new Response(null, { status: 302, headers });
            }
            const { redirectTo } = await oauth.completeAuthorization({
                request: original,
                userId: who.sub,
                metadata: {},
                scope: original.scope.filter(s => s === SCOPE || s === 'offline_access'),
                props: { email: who.email, sub: who.sub, grantedAt: Date.now() }
            });
            headers.set('Location', redirectTo);
            return new Response(null, { status: 302, headers });
        }

        return new Response('Not found', { status: 404 });
    }
};

// ---- putting it together ----------------------------------------------------

let provider = null, providerKey = null;
function getProvider(env) {
    const base = String(env.PUBLIC_URL).replace(/\/+$/, '');
    const key = base + '|' + env.LOCAL_TEST;
    if (provider && providerKey === key) return provider;
    providerKey = key;
    provider = new OAuthProvider({
        apiRoute: '/mcp',
        apiHandler: mcpHandler,
        defaultHandler,
        authorizeEndpoint: '/authorize',
        tokenEndpoint: '/token',
        scopesSupported: [SCOPE, 'offline_access'],
        requiredScopes: [SCOPE],
        resourceMetadata: { resource: `${base}/mcp`, authorization_servers: [base] },
        clientIdMetadataDocumentEnabled: true,
        // Claude identifies itself with its published client document, so no
        // open registration. Local tests register a throwaway client instead.
        clientRegistrationEndpoint: env.LOCAL_TEST === 'yes' ? '/register' : undefined,
        accessTokenTTL: 3600,
        refreshTokenIdleTTL: 30 * 24 * 3600
    });
    return provider;
}

export default {
    async fetch(request, env, ctx) {
        const missing = missingSettings(env);
        if (missing.length) return new Response(`Connector not set up yet. Missing: ${missing.join(', ')}`, { status: 500 });
        const path = new URL(request.url).pathname;
        // Claude's servers call these two; nobody else should
        if ((path === '/token' || path.startsWith('/mcp')) && !fromAnthropic(request, env)) {
            return new Response('Forbidden', { status: 403 });
        }
        return getProvider(env).fetch(request, env, ctx);
    }
};
