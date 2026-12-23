// Preloaded into a driver under test: cuts its waits to 10 ms. Those are the ones
// between retries, each recorded as asked for in $STUB_DIR/retry-waits, and the ones
// for GitHub to show a write, which move the driver's clock on by what they cut.
// Only loop.mts's sleep() and lifecycle.mts's blockFor() make them, so the call
// stack tells them from every other wait, which stays real.
import { appendFileSync } from "node:fs";

if (process.argv[1]?.endsWith("loop.mts")) {
  const from = (place) => new RegExp("^\\s+at " + place, "m").test(new Error().stack);
  const log = process.env.STUB_DIR + "/retry-waits";
  const real = globalThis.setTimeout;
  const cut = (fn, ms, ...args) => {
    if (!from("sleep \\(\\S*\\/loop\\.mts:")) return real(fn, ms, ...args);
    appendFileSync(log, ms + "\n");
    return real(fn, 10, ...args);
  };
  globalThis.setTimeout = Object.defineProperties(cut, Object.getOwnPropertyDescriptors(real));

  const now = Date.now;
  const wait = Atomics.wait;
  let skipped = 0;
  Date.now = () => now() + skipped;
  Atomics.wait = (array, index, value, ms) => {
    if (!from("(?:Object\\.)?blockFor (?:\\[as wait\\] )?\\(\\S*\\/lifecycle\\.mts:")) return wait(array, index, value, ms);
    skipped += ms - 10;
    return wait(array, index, value, 10);
  };
}
