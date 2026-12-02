function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>) {
  if (globalThis.crypto.subtle) {
    return hex(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)));
  }
  // Browsers restrict SubtleCrypto to secure contexts. Keep PDF hashing local on HTTP.
  const { sha256 } = await import('@noble/hashes/sha2.js');
  return hex(sha256(bytes));
}

export function randomGreId() {
  return hex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
}
