// What a ticket's own text says: a local one's number, from its `NN-*.md` file
// name, and its `Status:` line; and, on either tracker, its blockers.

import path from "node:path";

/** The number as the file name writes it; undefined when it is no ticket file. */
export const ticketNn = (file: string): string | undefined => path.posix.basename(file).match(/^(\d+).*\.md$/)?.[1];

export const ticketNumber = (file: string): number | undefined => {
  const nn = ticketNn(file);
  return nn === undefined ? undefined : Number(nn);
};

export const ticketsIn = (files: string[]): string[] => files.map((f) => f.trim()).filter((f) => ticketNn(f) !== undefined);

/** What the `Status:` line says, "" without one. */
export const ticketStatus = (body: string): string =>
  (body.match(/^\**Status:\**\s*(.+)$/im)?.[1] ?? "").replace(/[`*]/g, "").trim();

/**
 * The blockers a body declares, inline (`**Blocked by:** …`) or under a
 * `## Blocked by` heading: [] for none, undefined when they cannot be read.
 * A blocker is its number; what follows, up to the next separator, is its title.
 */
export function blockedByRefs(body: string): number[] | undefined {
  const inline = body.match(/^\**Blocked by:?\**[ \t]*(.*)$/im)?.[1];
  const afterHeading = body.split(/^#{1,6}[ \t]*Blocked by[ \t]*$/im)[1];
  const declaration = (inline || afterHeading?.split(/^#{1,6}[ \t]/m)[0] || "").trim();
  if (!declaration) return [];

  const refs: number[] = [];
  for (const line of declaration.split("\n")) {
    const segments = separated(line);
    if (!segments) return undefined;
    for (const segment of segments) {
      const named = segment.replace(/^[-*\s]+/, "").trim();
      if (!named) continue;
      if (/^(none|n\/a|nothing)\b/i.test(named)) continue;
      const ref = named.match(/^#?(\d+)\b/)?.[1];
      if (!ref) return undefined;
      refs.push(Number(ref));
    }
  }
  return refs;
}

/** A line split at the separators outside its parentheses, or undefined when it leaves one open. */
function separated(line: string): string[] | undefined {
  const segments = [""];
  let depth = 0;
  for (const [i, piece] of line.split(/([(),;]|\band\b)/).entries()) {
    if (piece === "(") depth++;
    else if (piece === ")") depth = Math.max(0, depth - 1);
    else if (i % 2 === 1 && depth === 0) {
      segments.push(""); // split() puts what it matched at the odd places
      continue;
    }
    segments[segments.length - 1] += piece;
  }
  return depth === 0 ? segments : undefined;
}
