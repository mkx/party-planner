import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Short public id (72 bits). */
export const newId = () => randomBytes(9).toString('base64url');

/** Secret token (128 bits) for links. Only its hash is stored. */
export const newSecret = () => randomBytes(16).toString('base64url');

export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
