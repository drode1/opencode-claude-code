// XXH64 over a byte array. Claude Code attests request bodies with it (`cch`).
const MASK = 0xffffffffffffffffn;
const P1 = 0x9e3779b185ebca87n;
const P2 = 0xc2b2ae3d27d4eb4fn;
const P3 = 0x165667b19e3779f9n;
const P4 = 0x85ebca77c2b2ae63n;
const P5 = 0x27d4eb2f165667c5n;
const rotl = (value, bits) => ((value << bits) | (value >> (64n - bits))) & MASK;
const round = (acc, lane) => (rotl((acc + lane * P2) & MASK, 31n) * P1) & MASK;
const merge = (acc, value) => (((acc ^ round(0n, value)) * P1 + P4) & MASK);
export function xxHash64(input, seed) {
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const length = input.byteLength;
    let offset = 0;
    let hash;
    if (length >= 32) {
        let v1 = (seed + P1 + P2) & MASK;
        let v2 = (seed + P2) & MASK;
        let v3 = seed & MASK;
        let v4 = (seed - P1) & MASK;
        for (const limit = length - 32; offset <= limit; offset += 32) {
            v1 = round(v1, view.getBigUint64(offset, true));
            v2 = round(v2, view.getBigUint64(offset + 8, true));
            v3 = round(v3, view.getBigUint64(offset + 16, true));
            v4 = round(v4, view.getBigUint64(offset + 24, true));
        }
        hash = (rotl(v1, 1n) + rotl(v2, 7n) + rotl(v3, 12n) + rotl(v4, 18n)) & MASK;
        hash = merge(hash, v1);
        hash = merge(hash, v2);
        hash = merge(hash, v3);
        hash = merge(hash, v4);
    }
    else {
        hash = (seed + P5) & MASK;
    }
    hash = (hash + BigInt(length)) & MASK;
    for (; offset + 8 <= length; offset += 8) {
        hash ^= round(0n, view.getBigUint64(offset, true));
        hash = (rotl(hash, 27n) * P1 + P4) & MASK;
    }
    if (offset + 4 <= length) {
        hash ^= (BigInt(view.getUint32(offset, true)) * P1) & MASK;
        hash = (rotl(hash, 23n) * P2 + P3) & MASK;
        offset += 4;
    }
    for (; offset < length; offset++) {
        hash ^= (BigInt(input[offset]) * P5) & MASK;
        hash = (rotl(hash, 11n) * P1) & MASK;
    }
    hash ^= hash >> 33n;
    hash = (hash * P2) & MASK;
    hash ^= hash >> 29n;
    hash = (hash * P3) & MASK;
    hash ^= hash >> 32n;
    return hash;
}
