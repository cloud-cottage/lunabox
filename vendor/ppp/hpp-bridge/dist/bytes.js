export function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined')
        return Buffer.from(bytes).toString('base64');
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}
export function base64ToBytes(value) {
    const clean = value.replace(/\s+/g, '');
    if (typeof Buffer !== 'undefined')
        return new Uint8Array(Buffer.from(clean, 'base64'));
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++)
        bytes[i] = binary.charCodeAt(i);
    return bytes;
}
export function utf8Encode(value) {
    return new TextEncoder().encode(value);
}
export function bytesToUtf8(bytes) {
    return new TextDecoder().decode(bytes);
}
//# sourceMappingURL=bytes.js.map