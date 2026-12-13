/**
 * A random id for client-only bookkeeping (React row keys, toast ids). Never sent
 * anywhere as an identity.
 *
 * Not `crypto.randomUUID()` on its own: browsers only expose it in a secure context
 * (HTTPS or localhost). Narya is reached over plain http by hostname or LAN/tailnet
 * address too (the tablet, another PC), and there it is undefined. Calling it inside a
 * React state updater blanked the whole settings page on "Add condition".
 * `crypto.getRandomValues` exists in every context, so it is the fallback.
 */
export function newClientId(
  c: Partial<Pick<Crypto, 'randomUUID' | 'getRandomValues'>> | undefined = typeof crypto === 'undefined' ? undefined : crypto,
): string {
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues.call(c, bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
