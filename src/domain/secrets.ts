import { createHash, randomBytes } from 'node:crypto';

/** Short public id (72 bits). */
export const newId = () => randomBytes(9).toString('base64url');

/** Secret token (128 bits) for links. Only its hash is stored. */
export const newSecret = () => randomBytes(16).toString('base64url');

export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');
