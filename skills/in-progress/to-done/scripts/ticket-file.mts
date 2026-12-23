// What the loop and the save both read of a local ticket: its number, from the
// `NN-*.md` file name, and its `Status:` line.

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
  (body.match(/^\**Status:?\**\s*(.+)$/im)?.[1] ?? "").replace(/[`*]/g, "").trim();
