/**
 * Wait for the given number of milliseconds.
 *
 * Lives in its own module so tests can replace it and skip real waits.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}
