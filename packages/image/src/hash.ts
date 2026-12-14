import { createHash } from 'node:crypto';

/** Return the SHA-256 digest of the bytes as 64 lowercase hex characters. */
export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}
