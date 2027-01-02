import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { mergeCatalogs } from "./merge-catalog.ts";

const catalog = (entries: Record<string, string>) =>
  `{\n${Object.entries(entries)
    .map(([key, value]) => `  "${key}": ${value}`)
    .join(",\n")}\n}\n`;

describe("mergeCatalogs", () => {
  const base = catalog({ a: '"A"', b: '"B"', c: '"C"' });

  it("keeps both sides' additions and removals, with entries formatted as they were", () => {
    const multiline = '[\n    "x",\n    ["n"]\n  ]';
    const merged = mergeCatalogs(
      base,
      catalog({ a: '"A"', c: '"C"', fork: multiline }),
      catalog({ up: '"U"', a: '"A2"', b: '"B"' }),
    );
    assert.deepStrictEqual(merged, {
      text: catalog({ up: '"U"', a: '"A2"', fork: multiline }),
      conflicts: [],
    });
  });

  it("leaves a key for a person when the sides disagree about it", () => {
    const merged = mergeCatalogs(
      base,
      catalog({ a: '"ours"', c: '"C"', added: '"ours"' }),
      catalog({ a: '"theirs"', b: '"B2"', c: '"C"', added: '"theirs"' }),
    );
    assert.deepStrictEqual(merged.conflicts, ["a", "b", "added"]);
    assert.include(
      merged.text,
      '<<<<<<< ours\n  "a": "ours",\n=======\n  "a": "theirs",\n>>>>>>> theirs',
    );
    assert.include(merged.text, '<<<<<<< ours\n=======\n  "b": "B2",\n>>>>>>> theirs');
  });

  it("does not merge a file with a repeated key", () => {
    assert.isNull(mergeCatalogs(base, '{\n  "a": "A",\n  "a": "B"\n}\n', base).text);
  });
});

it.layer(NodeServices.layer)("merge-upstream.sh", (it) => {
  const de = "apps/web/src/i18n/translations/de.json";
  const query = "packages/host/src/server/reads.graphql.ts";

  const startMerge = Effect.fn(function* (forkValue: string, upstreamValue: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const repo = yield* fs.makeTempDirectoryScoped({ prefix: "t3-merge-upstream-" });
    const run = Effect.fn(function* (command: string, ...args: ReadonlyArray<string>) {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, args, {
          cwd: repo,
          env: {
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_AUTHOR_NAME: "t",
            GIT_AUTHOR_EMAIL: "t@example.invalid",
            GIT_COMMITTER_NAME: "t",
            GIT_COMMITTER_EMAIL: "t@example.invalid",
          },
          extendEnv: true,
        }),
      );
      const output = yield* Stream.mkString(Stream.decodeText(handle.all));
      return { output, exitCode: Number(yield* handle.exitCode) };
    }, Effect.scoped);
    const commit = Effect.fn(function* (entries: Record<string, string>, generated: string) {
      yield* fs.writeFileString(path.join(repo, de), catalog(entries));
      yield* fs.writeFileString(path.join(repo, query), generated);
      yield* run("git", "add", "-A");
      yield* run("git", "commit", "-qm", "change");
    });
    for (const file of [de, query]) {
      yield* fs.makeDirectory(path.join(repo, path.dirname(file)), { recursive: true });
    }
    yield* fs.copy(import.meta.dirname, path.join(repo, "scripts/custom"));
    yield* run("git", "init", "-q", "-b", "sync");
    yield* commit({ a: '"A"' }, "base\n");
    yield* run("git", "switch", "-qc", "up");
    yield* commit({ a: '"A"', shared: upstreamValue, up: '"U"' }, "upstream\n");
    yield* run("git", "switch", "-q", "sync");
    yield* commit({ a: '"A"', shared: forkValue, fork: '"F"' }, "fork\n");
    const merge = yield* run("scripts/custom/merge-upstream.sh", "merge", "up");
    return {
      ...merge,
      catalog: yield* fs.readFileString(path.join(repo, de)),
      unmerged: (yield* run("git", "diff", "--name-only", "--diff-filter=U")).output.trim(),
    };
  }, Effect.scoped);

  it.effect("merges catalogs and leaves generated files unmerged for the finish step", () =>
    Effect.gen(function* () {
      const result = yield* startMerge('"S"', '"S"');
      assert.strictEqual(result.exitCode, 0, result.output);
      assert.strictEqual(
        result.catalog,
        catalog({ a: '"A"', shared: '"S"', up: '"U"', fork: '"F"' }),
      );
      assert.strictEqual(result.unmerged, query);
    }),
  );

  it.effect("stops when both sides translated a key differently", () =>
    Effect.gen(function* () {
      const result = yield* startMerge('"English"', '"Deutsch"');
      assert.strictEqual(result.exitCode, 1, result.output);
      assert.include(result.output, de);
    }),
  );
});
