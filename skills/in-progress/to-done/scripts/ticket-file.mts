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

/** The label at the start of a line, whatever Markdown is around it. */
const BLOCKED_BY = /^([ \t#*_+-]*)Blocked by(?![a-z])[ \t:*_]*(.*)$/im;

/**
 * The blockers a body declares: [] for none, undefined when they cannot be read.
 * The first line that opens with `Blocked by` declares them, on that line or, when
 * it says no more, below it, up to the next heading or field written like it.
 * A blocker is its number; what follows, up to the next separator, is its title.
 */
export function blockedByRefs(body: string): number[] | undefined {
  const label = body.match(BLOCKED_BY);
  if (!label) return [];
  const [line, lead, rest] = label;
  const nextField = new RegExp(`^(?:#{1,6}[ \\t]|${lead.replace(/[*+]/g, "\\$&")}[a-z][^:\\n]*:)`, "im");
  const declaration = rest.trim() || body.slice(label.index! + line.length).split(nextField)[0];

  const refs: number[] = [];
  for (const line of declaration.split("\n")) {
    const segments = separated(line);
    if (!segments) return undefined;
    let none = false; // then what names no number outside parentheses only remarks on it
    for (const segment of segments) {
      const named = segment.replace(/^[-+*_\s]+/, "").trim();
      if (!named) continue;
      none ||= /^(none|n\/a|nothing)(?![a-z])/i.test(named);
      if (none && !/\d/.test(named.replace(/\(.*\)/, ""))) continue;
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
