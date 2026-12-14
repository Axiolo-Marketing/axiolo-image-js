import { sha256Hex } from './hash.js';

const REGISTRY_KEY = Symbol.for('@axiolo/image.outputs');

/**
 * The set lives on globalThis, so every copy of this package in one process shares it.
 * A build tool can load the package twice (once for its config, once bundled for its
 * image service), and both copies must see the same outputs.
 */
function outputs(): Set<string> {
  const store = globalThis as unknown as Record<symbol, Set<string> | undefined>;
  let set = store[REGISTRY_KEY];
  if (!set) {
    set = new Set<string>();
    store[REGISTRY_KEY] = set;
  }
  return set;
}

/**
 * Remember a file this process produced, so a later pass over the build output can
 * skip it. Returns the file's SHA-256.
 */
export function registerOutput(data: Uint8Array): string {
  const hash = sha256Hex(data);
  outputs().add(hash);
  return hash;
}

/** True when registerOutput saw a file with this SHA-256 in this process. */
export function isRegisteredOutput(sha256: string): boolean {
  return outputs().has(sha256);
}

/** Forget every registered output. Call it when a new build starts. */
export function clearRegisteredOutputs(): void {
  outputs().clear();
}
