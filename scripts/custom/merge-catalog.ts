#!/usr/bin/env node
// Git merge driver for the translation catalogs: `merge-catalog.ts %O %A %B %P`, result in %A.
// Merges by key, since both sides append at the end of the file. A key that both sides changed
// differently, or that one side changed and the other removed, keeps conflict markers and exits 1.
// oxlint-disable effecttsgo/node-builtin-import -- Git runs it before dependencies are installed.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

const ENTRY = /^ {2}("(?:[^"\\]|\\.)*"): /;

interface Entry {
  /** The entry as written, without its trailing comma, so it keeps its formatting. */
  readonly source: string;
  /** Compared instead of the source, which can differ in line breaks alone. */
  readonly value: string;
}

function parseEntry(source: string) {
  try {
    return JSON.stringify(JSON.parse(`{${source}}`));
  } catch {
    return undefined;
  }
}

/** Null unless every line belongs to exactly one two-space-indented entry with its own key. */
function entriesOf(text: string) {
  const lines = text.trimEnd().split("\n");
  if (lines[0] !== "{" || lines.at(-1) !== "}") return null;
  const entries = new Map<string, Entry>();
  let open = "";
  for (const line of lines.slice(1, -1)) {
    if (open === "" && !ENTRY.test(line)) return null;
    open += open === "" ? line : `\n${line}`;
    const source = open.replace(/,$/, "");
    const value = parseEntry(source);
    // An entry ends at the first line that completes it, so the next one must start a new key.
    if (value === undefined) continue;
    const key = JSON.parse(ENTRY.exec(source)![1]!) as string;
    if (entries.has(key)) return null;
    entries.set(key, { source, value });
    open = "";
  }
  return open === "" ? entries : null;
}

/** `text` is null when a side is not a catalog this can read. */
export function mergeCatalogs(baseText: string, oursText: string, theirsText: string) {
  const base = entriesOf(baseText);
  const ours = entriesOf(oursText);
  const theirs = entriesOf(theirsText);
  if (!base || !ours || !theirs) return { text: null, conflicts: [] };
  const merged: Array<string> = [];
  const marked: Array<string> = [];
  const conflicts: Array<string> = [];
  // Upstream's order, with the fork's own keys at the end.
  for (const key of new Set([...theirs.keys(), ...ours.keys()])) {
    const [was, our, their] = [base.get(key), ours.get(key), theirs.get(key)];
    if (our?.value === was?.value || our?.value === their?.value) {
      if (their !== undefined) merged.push(`${their.source},`);
    } else if (their?.value === was?.value) {
      if (our !== undefined) merged.push(`${our.source},`);
    } else {
      conflicts.push(key);
      const side = (entry: Entry | undefined) => (entry === undefined ? [] : [`${entry.source},`]);
      marked.push(
        ["<<<<<<< ours", ...side(our), "=======", ...side(their), ">>>>>>> theirs"].join("\n"),
      );
    }
  }
  // Conflicts go first: whichever side is kept, commas then stay right.
  const body = [...marked, merged.join("\n").replace(/,$/, "")].join("\n");
  return { text: `{\n${body}\n}\n`, conflicts };
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  const [basePath, oursPath, theirsPath, name] = process.argv.slice(2) as [
    string,
    string,
    string,
    string,
  ];
  const read = (path: string) => NodeFS.readFileSync(path, "utf8");
  const { text, conflicts } = mergeCatalogs(read(basePath), read(oursPath), read(theirsPath));
  if (text === null) {
    // Even when the lines merge cleanly, a repeated key would silently drop a translation.
    NodeChildProcess.spawnSync("git", ["merge-file", oursPath, basePath, theirsPath]);
    process.stderr.write(`${name}: a side repeats a key or is not formatted; merge it by hand.\n`);
    process.exit(1);
  }
  NodeFS.writeFileSync(oursPath, text);
  process.exit(conflicts.length === 0 ? 0 : 1);
}
