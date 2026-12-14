/**
 * Caps how many async tasks run at the same time.
 *
 * Tasks past the limit wait in a first in, first out queue.
 */
export class Semaphore {
  readonly limit: number;
  #active = 0;
  readonly #waiting: Array<() => void> = [];

  constructor(limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(
        `concurrency must be a positive integer, got ${String(limit)}`
      );
    }
    this.limit = limit;
  }

  /** Run the task once a slot is free, and free the slot when it settles. */
  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.#acquire();
    try {
      return await task();
    } finally {
      this.#release();
    }
  }

  #acquire(): Promise<void> {
    if (this.#active < this.limit) {
      this.#active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.#waiting.push(resolve);
    });
  }

  #release(): void {
    const next = this.#waiting.shift();
    if (next) {
      // Hand the slot straight to the next task, so the active count stays the same
      next();
    } else {
      this.#active -= 1;
    }
  }
}
