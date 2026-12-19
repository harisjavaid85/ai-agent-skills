#!/usr/bin/env node
// Checks the writing-findings groups in a report (a file, or stdin) and prints
// each problem. Exit 0: the groups parse; 1: problems; 2: no groups found.
import { readFileSync } from "node:fs";

const GROUPS = ["Needs your decision", "Declined", "Fixed", "Reported"];
const OPENING: Record<string, RegExp> = {
  "Needs your decision": /^(Currently .+, because .+|Not done, because .+)\. Your call:$/,
  Declined: /^Declined to .+, because .+\.$/,
  Fixed: /^Fixed by .+\.$/,
  Reported: /^Suggest .+, because .+\.$/,
};
const LIMITS = { title: 20, call: 35, option: 30 };
// A quoted statement does not count toward a limit.
const words = (s: string): number => s.replace(/"[^"]*"/g, "").trim().split(/\s+/).filter(Boolean).length;

export function checkFindings(text: string): { problems: string[]; items: number } {
  const lines = text.split("\n");
  const problems: string[] = [];
  let group: string | undefined;
  let declared = 0;
  let counted = 0;
  let lastGroup = -1;
  let expectedF = 1;
  let item: { id: string; call?: string; options: string[] } | undefined;
  let seen = 0;

  const closeItem = () => {
    if (!item || !group) return;
    const at = item.id;
    if (!item.call) problems.push(at + ": no call line");
    else {
      if (!OPENING[group]!.test(item.call)) problems.push(at + ": call does not open as " + group + " requires: " + item.call);
      if (words(item.call) > LIMITS.call) problems.push(at + ": call has " + words(item.call) + " words (max " + LIMITS.call + ")");
    }
    if (group === "Needs your decision") {
      if (item.options.length < 2 || item.options.length > 4) problems.push(at + ": " + item.options.length + " options (want 2 to 4)");
      if (item.options[0] && !/^[^:]*\(recommended\):/.test(item.options[0])) problems.push(at + ": first option is not marked (recommended)");
      item.options.slice(1).forEach((o) => /\(recommended\)/.test(o.split(":")[0]!) && problems.push(at + ": a later option is marked (recommended)"));
    } else if (item.options.length) problems.push(at + ": options under " + group);
    for (const o of item.options) {
      if (!/^.+?: .+/.test(o)) problems.push(at + ": option lacks '<option>: <consequence>': " + o);
      if (words(o) > LIMITS.option) problems.push(at + ": option has " + words(o) + " words (max " + LIMITS.option + ")");
    }
    item = undefined;
  };
  const closeGroup = () => {
    closeItem();
    if (group && declared !== counted) problems.push(group + ": label says " + declared + ", holds " + counted);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\s+$/, "");
    // Each section of a report (code-review's Standards and Spec) orders its own groups; numbering spans the report.
    if (/^#+ /.test(line) && !/^#+ (Needs your decision|Declined|Fixed|Reported) \(/.test(line)) {
      closeGroup();
      group = undefined;
      lastGroup = -1;
      continue;
    }
    const label = line.match(/^(?:\*\*|#+ )(Needs your decision|Declined|Fixed|Reported) \((\d+)\):?(?:\*\*)?$/);
    if (label) {
      closeGroup();
      if (line.startsWith("#")) problems.push(label[1] + ": a # heading, not a bold label");
      else if (!line.endsWith("):**")) problems.push(label[1] + ": label must read **" + label[1] + " (N):**");
      const idx = GROUPS.indexOf(label[1]!);
      if (idx <= lastGroup) problems.push(label[1] + ": out of order or repeated");
      lastGroup = idx;
      group = label[1];
      declared = Number(label[2]);
      counted = 0;
      seen++;
      continue;
    }
    if (!group) continue;
    const head = line.match(/^- F(\d+): (.*)$/);
    if (head) {
      closeItem();
      counted++;
      const n = Number(head[1]);
      if (n !== expectedF) problems.push("F" + n + ": expected F" + expectedF);
      expectedF = n + 1;
      const id = "F" + n;
      const src = head[2]!.match(/^(.*\S)\s+\(([^()]*(?:\([^()]*\)[^()]*)*)\)$/);
      if (!src) problems.push(id + ": identity line does not end in (<source>)");
      else {
        if (words(src[1]!) > LIMITS.title) problems.push(id + ": title has " + words(src[1]!) + " words (max " + LIMITS.title + "; fine if carried)");
        if (/[`*]/.test(src[1]!)) problems.push(id + ": title uses backticks or bold");
      }
      if (counted > 1 && lines[i - 1]!.trim() !== "") problems.push(id + ": no blank line before it");
      item = { id, options: [] };
      continue;
    }
    if (!item) {
      if (line.trim() && !/^\s/.test(line)) { closeGroup(); group = undefined; }
      continue;
    }
    const opt = line.match(/^ {2,4}- (.*)$/);
    if (opt) item.options.push(opt[1]!);
    else if (/^ {2,4}\S/.test(line)) {
      if (item.call === undefined) item.call = line.trim();
      else if (!item.options.length) item.call += " " + line.trim();
      else problems.push(item.id + ": text after its options");
    } else if (line.trim() && !/^\s/.test(line)) { closeGroup(); group = undefined; }
  }
  closeGroup();
  if (seen === 0) problems.push("no findings groups found");
  return { problems, items: expectedF - 1 };
}

if (import.meta.url === "file://" + process.argv[1]) {
  const text = readFileSync(process.argv[2] ?? 0, "utf8");
  const { problems, items } = checkFindings(text);
  for (const p of problems) console.log("- " + p);
  console.log(problems.length ? problems.length + " problem(s) in " + items + " item(s)" : "ok: " + items + " item(s)");
  process.exit(problems.length === 0 ? 0 : problems[0] === "no findings groups found" ? 2 : 1);
}
