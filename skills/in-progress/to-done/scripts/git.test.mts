import { test } from "node:test";
import assert from "node:assert/strict";
import { quote, sh } from "./git.mts";

test("quote passes any branch name to the shell as one word", () => {
  for (const name of ["dev", "@team/dev", "release/1.0=rc1", "it's", "dev;rm -rf x", "dev$(id)", "a`b`", "-dev"]) {
    assert.equal(sh(`printf %s ${quote(name)}`), name);
  }
});
