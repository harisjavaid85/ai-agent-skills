// The one base a to-done run works against: what agent/<slug> is cut from,
// what its PR targets, and what the review diffs against. Pure, so every rule
// is tested without a repo; loop.mts gathers the git and GitHub facts.

export type Resolution = { base: string; source: string } | { refusal: string };

/** An open PR's base is authoritative, then the stored base; else base=, else the launched branch. */
export function resolveBase(o: {
  explicit?: string;
  stored?: string;
  pr?: { number: number; base: string };
  head?: string;
}): Resolution {
  // Checked before precedence: a launch from a detached HEAD names its base, always.
  if (!o.explicit && !o.head) {
    return { refusal: "HEAD is detached, so there is no branch to work against; pass base=<branch>." };
  }
  const fixed = o.pr
    ? { base: o.pr.base, source: `PR #${o.pr.number}`, owner: `PR #${o.pr.number} targets ${o.pr.base}` }
    : o.stored
      ? { base: o.stored, source: "stored", owner: `this spec's stored base ${o.stored}` }
      : undefined;

  if (o.explicit && fixed && o.explicit !== fixed.base) {
    const retarget = o.pr ? `; retarget it with gh pr edit ${o.pr.number} --base ${o.explicit}` : "";
    return { refusal: `base=${o.explicit} conflicts: ${fixed.owner}${retarget}.` };
  }

  const chosen = fixed
    ? { base: fixed.base, source: fixed.source }
    : o.explicit
      ? { base: o.explicit, source: "base=" }
      : { base: o.head!, source: "launched branch" };

  if (chosen.base.startsWith("agent/")) {
    return { refusal: `${chosen.base} is a to-done branch, not a base; launch from the branch the spec should land on, or pass base=<branch>.` };
  }
  return chosen;
}

/** absent: no origin/<base>; missing: no local <base>. */
export type Comparison = "absent" | "missing" | "level" | "behind" | "ahead" | "diverged";

export function compareToOrigin(o: {
  local?: string;
  origin?: string;
  localInOrigin: boolean;
  originInLocal: boolean;
}): Comparison {
  if (!o.origin) return "absent";
  if (!o.local) return "missing";
  if (o.local === o.origin) return "level";
  if (o.localInOrigin) return "behind";
  if (o.originInLocal) return "ahead";
  return "diverged";
}

/**
 * The PR targets origin/<base>, so it must exist. The branch is cut from
 * origin/<base>, so commits only the local base has would be left out silently.
 */
export function baseRefusal(base: string, cmp: Comparison): string | undefined {
  if (cmp === "absent") return `origin/${base} does not exist; push ${base} first.`;
  if (cmp === "ahead") return `${base} has commits origin/${base} lacks; push ${base} first.`;
  if (cmp === "diverged") return `${base} and origin/${base} have diverged; reconcile them first.`;
  return undefined;
}

/** One check before either review path: the PR the verdict lands on is the diff the reviewer reads. */
export function reviewTargetFailure(
  pr: { number: number; baseRefName: string; headRefOid: string },
  base: string,
  tip: string | undefined,
): string | undefined {
  const wrongBase = prBaseFailure(pr, base);
  if (wrongBase) return wrongBase;
  if (tip !== pr.headRefOid) return `the local agent branch is not PR #${pr.number}'s head; bring it level with the PR first.`;
  return undefined;
}

/** A PR retargeted mid-run is a human's call: composing or reviewing it would work against another base. */
export function prBaseFailure(pr: { number: number; baseRefName: string }, base: string): string | undefined {
  return pr.baseRefName === base ? undefined : `PR #${pr.number} targets ${pr.baseRefName}, not ${base}; retargeting is a human's call.`;
}

/** Postcondition wording for a PR retargeted mid-run. */
export const targetsBase = (pr: { baseRefName: string }, base: string): string =>
  `the base \`${base}\` (it targets ${pr.baseRefName})`;
