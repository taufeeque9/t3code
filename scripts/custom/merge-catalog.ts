#!/usr/bin/env node
// Git merge driver for the translation catalogs: `merge-catalog.ts %O %A %B`, result in %A.
// Merges by key, since both sides append at the end of the file. A key that both sides changed
// differently, or that one side changed and the other removed, keeps conflict markers and exits 1.
// oxlint-disable effecttsgo/node-builtin-import -- Git runs it before dependencies are installed.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

const ENTRY = /^ {2}("(?:[^"\\]|\\.)*"): /;

/** Each key with its source text, so entries keep their formatting; null when not a catalog. */
function entriesOf(text: string) {
  const lines = text.trimEnd().split("\n");
  if (lines[0] !== "{" || lines.at(-1) !== "}") return null;
  const entries = new Map<string, string>();
  let key: string | undefined;
  for (const line of lines.slice(1, -1)) {
    const start = ENTRY.exec(line);
    if (start) {
      key = JSON.parse(start[1]!) as string;
      if (entries.has(key)) return null;
      entries.set(key, line);
    } else if (key === undefined) {
      return null;
    } else {
      entries.set(key, `${entries.get(key)}\n${line}`);
    }
  }
  for (const [name, source] of entries) entries.set(name, source.replace(/,$/, ""));
  return entries;
}

/** Compares translations, not their line breaks. */
function sameEntry(left: string | undefined, right: string | undefined) {
  if (left === undefined || right === undefined) return left === right;
  const value = (source: string) => JSON.stringify(JSON.parse(`{${source}}`));
  return left === right || value(left) === value(right);
}

/** `text` is null when a side is not a catalog this can read. */
export function mergeCatalogs(baseText: string, oursText: string, theirsText: string) {
  const base = entriesOf(baseText);
  const ours = entriesOf(oursText);
  const theirs = entriesOf(theirsText);
  if (!base || !ours || !theirs) return { text: null, conflicts: [] };
  const merged: Array<string> = [];
  const conflicts: Array<string> = [];
  // Upstream's order, with the fork's own keys at the end.
  for (const key of new Set([...theirs.keys(), ...ours.keys()])) {
    const [was, our, their] = [base.get(key), ours.get(key), theirs.get(key)];
    if (sameEntry(our, was) || sameEntry(our, their)) {
      if (their !== undefined) merged.push(`${their},`);
    } else if (sameEntry(their, was)) {
      if (our !== undefined) merged.push(`${our},`);
    } else {
      conflicts.push(key);
      const side = (source: string | undefined) => (source === undefined ? [] : [`${source},`]);
      merged.push(
        ["<<<<<<< ours", ...side(our), "=======", ...side(their), ">>>>>>> theirs"].join("\n"),
      );
    }
  }
  const body = merged.join("\n");
  const text = `{\n${conflicts.length === 0 ? body.replace(/,$/, "") : body}\n}\n`;
  return { text, conflicts };
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  const [basePath, oursPath, theirsPath] = process.argv.slice(2) as [string, string, string];
  const read = (path: string) => NodeFS.readFileSync(path, "utf8");
  const { text, conflicts } = mergeCatalogs(read(basePath), read(oursPath), read(theirsPath));
  if (text === null) {
    const plain = NodeChildProcess.spawnSync("git", ["merge-file", oursPath, basePath, theirsPath]);
    process.exit(plain.status === 0 ? 0 : 1);
  }
  NodeFS.writeFileSync(oursPath, text);
  process.exit(conflicts.length === 0 ? 0 : 1);
}
