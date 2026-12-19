// Is this IPv4 address inside one of the comma-separated CIDR ranges?
export function ipAllowed(ip, ranges) {
    const list = String(ranges || '').split(',').map(s => s.trim()).filter(Boolean);
    if (list.includes('any')) return true;
    const toInt = (a) => {
        const p = a.split('.');
        if (p.length !== 4 || p.some(x => !/^\d{1,3}$/.test(x) || Number(x) > 255)) return null;
        return p.reduce((n, x) => (n * 256) + Number(x), 0);
    };
    const n = ip ? toInt(ip) : null;
    if (n === null) return false;
    return list.some(r => {
        const [base, bitsStr] = r.split('/');
        const b = toInt(base), bits = Number(bitsStr ?? 32);
        if (b === null || !(bits >= 0 && bits <= 32)) return false;
        const size = 2 ** (32 - bits);
        return Math.floor(n / size) === Math.floor(b / size);
    });
}
