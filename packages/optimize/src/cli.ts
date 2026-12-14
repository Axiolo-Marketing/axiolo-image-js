#!/usr/bin/env node
import { run } from './index.js';

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (error) {
  console.error(
    `axiolo-optimize: ${error instanceof Error ? error.message : String(error)}`
  );
  process.exitCode = 1;
}
