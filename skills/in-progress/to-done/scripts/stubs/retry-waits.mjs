// Preloaded into a driver under test: cuts each wait between retries to 10 ms and
// records the one asked for in $STUB_DIR/retry-waits. Only loop.mts's sleep() makes
// those, so the call stack tells them from every other timer, which stays real.
import { appendFileSync } from "node:fs";

if (process.argv[1]?.endsWith("loop.mts")) {
  const log = process.env.STUB_DIR + "/retry-waits";
  const real = globalThis.setTimeout;
  const cut = (fn, ms, ...args) => {
    if (!/^\s+at sleep \(\S*\/loop\.mts:/m.test(new Error().stack)) return real(fn, ms, ...args);
    appendFileSync(log, ms + "\n");
    return real(fn, 10, ...args);
  };
  globalThis.setTimeout = Object.defineProperties(cut, Object.getOwnPropertyDescriptors(real));
}
