// Google sign-in for the one allowed account.

const REAL = {
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    userinfo: 'https://openidconnect.googleapis.com/v1/userinfo'
};

// Local tests can point these at a fake Google. Ignored unless LOCAL_TEST
// is "yes", which must never be set on the real deployment.
function endpoints(env) {
    if (env.LOCAL_TEST !== 'yes') return REAL;
    return {
        auth: env.GOOGLE_AUTH_URL || REAL.auth,
        token: env.GOOGLE_TOKEN_URL || REAL.token,
        userinfo: env.GOOGLE_USERINFO_URL || REAL.userinfo
    };
}

export function googleAuthUrl(env, { redirectUri, state, codeChallenge }) {
    const u = new URL(endpoints(env).auth);
    u.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'openid email');
    u.searchParams.set('state', state);
    u.searchParams.set('code_challenge', codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    u.searchParams.set('prompt', 'select_account');
    if (env.ALLOWED_EMAIL) u.searchParams.set('login_hint', env.ALLOWED_EMAIL);
    return u.toString();
}

// Swap Google's code for the signed-in account's email. Returns
// { email, sub } only if it's the allowed, verified account; else null.
export async function googleIdentity(env, { code, verifier, redirectUri }) {
    const ep = endpoints(env);
    const tokenRes = await fetch(ep.token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code',
            client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET
        })
    });
    const tokens = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokens.access_token) return null;
    const infoRes = await fetch(ep.userinfo, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    const info = await infoRes.json().catch(() => ({}));
    if (!infoRes.ok) return null;
    return isAllowed(env, info) ? { email: info.email.toLowerCase(), sub: String(info.sub) } : null;
}

export function isAllowed(env, info) {
    const allowed = String(env.ALLOWED_EMAIL || '').trim().toLowerCase();
    if (!allowed || !info || info.email_verified !== true || typeof info.email !== 'string') return false;
    if (info.email.toLowerCase() !== allowed) return false;
    // Optional extra lock to one Google account ID
    if (env.ALLOWED_GOOGLE_SUB && String(info.sub) !== String(env.ALLOWED_GOOGLE_SUB)) return false;
    return true;
}

export async function s256(verifier) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
