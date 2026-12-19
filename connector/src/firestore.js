// Talks to your Firebase as the connector's own restricted account, using
// Firestore's REST API. It never uses an admin key: your Firestore rules
// decide what this account may do, and they only let it read the settings,
// check for an already-sent entry, and add entries and log lines.

const IDENTITY = 'https://identitytoolkit.googleapis.com';
const FIRESTORE = 'https://firestore.googleapis.com';

export class FirestoreError extends Error {
    constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}

// ---- values ----------------------------------------------------------------

// Firestore's typed JSON -> plain values
export function decodeValue(v) {
    if (!v || typeof v !== 'object') return null;
    if ('stringValue' in v) return v.stringValue;
    if ('booleanValue' in v) return v.booleanValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('timestampValue' in v) return v.timestampValue;
    if ('nullValue' in v) return null;
    if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
    if ('mapValue' in v) return decodeFields(v.mapValue.fields || {});
    return null;
}
export function decodeFields(fields) {
    const out = {};
    for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
    return out;
}

// Plain values -> Firestore's typed JSON. Numbers are stored as doubles,
// except counters, which are passed in as { int: n }.
export function encodeValue(v) {
    if (v === null || v === undefined) return { nullValue: null };
    if (typeof v === 'string') return { stringValue: v };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') return { doubleValue: v };
    if (typeof v === 'object' && 'int' in v) return { integerValue: String(v.int) };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
    throw new TypeError('Unsupported value');
}
export function encodeFields(obj) {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = encodeValue(v);
    return out;
}

// ---- client ----------------------------------------------------------------

let cachedToken = null;   // { key, token, expires }  kept per Worker instance

export class Firestore {
    /**
     * @param {object} o
     * @param {string} o.projectId
     * @param {string} o.apiKey      the web API key (same one the app uses)
     * @param {string} o.email       the connector account's email
     * @param {string} o.password    and password
     * @param {string} o.ownerUid    your Firebase user ID
     * @param {string} [o.firestoreBase] and [o.identityBase]  only for local tests
     * @param {typeof fetch} [o.fetch]
     */
    constructor(o) {
        this.o = o;
        this.fetch = o.fetch || ((...a) => fetch(...a));
        this.fsBase = (o.firestoreBase || FIRESTORE) + `/v1/projects/${o.projectId}/databases/(default)/documents`;
        this.idBase = o.identityBase || IDENTITY;
        this.root = `projects/${o.projectId}/databases/(default)/documents`;
    }

    docName(path) { return `${this.root}/connector/${this.o.ownerUid}${path ? '/' + path : ''}`; }

    async token() {
        const key = this.o.projectId + '|' + this.o.email;
        if (cachedToken && cachedToken.key === key && cachedToken.expires > Date.now() + 60000) return cachedToken.token;
        const res = await this.fetch(`${this.idBase}/v1/accounts:signInWithPassword?key=${encodeURIComponent(this.o.apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: this.o.email, password: this.o.password, returnSecureToken: true })
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body.idToken) throw new FirestoreError(res.status, 'SIGN_IN_FAILED', 'The connector account could not sign in to Firebase');
        cachedToken = { key, token: body.idToken, expires: Date.now() + Number(body.expiresIn || 3600) * 1000 };
        return cachedToken.token;
    }

    async call(url, init = {}, retried = false) {
        const res = await this.fetch(url, {
            ...init,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await this.token()}`, ...(init.headers || {}) }
        });
        const body = await res.json().catch(() => ({}));
        // A refused sign-in token may just be stale (e.g. the connector
        // account was recreated): sign in again once before giving up
        if ((res.status === 401 || res.status === 403) && !retried) {
            cachedToken = null;
            return this.call(url, init, true);
        }
        if (!res.ok) {
            const code = body?.error?.status || String(res.status);
            throw new FirestoreError(res.status, code, body?.error?.message);
        }
        return body;
    }

    // One document under connector/{you}, or null if it isn't there.
    // The rules only allow this for the settings, an already-sent check and
    // today's counter.
    async get(path) {
        try {
            const doc = await this.call(`${this.fsBase}/connector/${this.o.ownerUid}${path ? '/' + path : ''}`);
            return decodeFields(doc.fields);
        } catch (e) {
            if (e.code === 'NOT_FOUND' || e.status === 404) return null;
            throw e;
        }
    }

    async commit(writes) {
        return this.call(`${this.fsBase}:commit`, { method: 'POST', body: JSON.stringify({ writes }) });
    }

    // ---- the writes the rules allow --------------------------------------

    // Add one to today's counter (and the entry counter if adding an entry)
    usageWrite(day, current, addEntry) {
        const name = this.docName(`usage/${day}`);
        if (!current) {
            return { update: { name, fields: encodeFields({ requests: { int: 1 }, entries: { int: addEntry ? 1 : 0 } }) }, currentDocument: { exists: false } };
        }
        const transforms = [{ fieldPath: 'requests', increment: { integerValue: '1' } }];
        if (addEntry) transforms.push({ fieldPath: 'entries', increment: { integerValue: '1' } });
        return { update: { name, fields: {} }, updateMask: { fieldPaths: [] }, updateTransforms: transforms, currentDocument: { exists: true } };
    }

    // A new document stamped with the server's time
    createWrite(path, fields) {
        return {
            update: { name: this.docName(path), fields: encodeFields(fields) },
            updateTransforms: [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }],
            currentDocument: { exists: false }
        };
    }
}

// Only for tests
export function _resetTokenCache() { cachedToken = null; }
