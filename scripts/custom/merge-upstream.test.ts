import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { mergeCatalogs } from "./merge-catalog.ts";

const inheritedEnv = process.env;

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
    assert.include(merged.text, '<<<<<<< ours\n=======\n  "b": "B2",\n>>>>>>> theirs');
    for (const side of [
      /<<<<<<< ours\n|=======\n[^>]*>>>>>>> theirs\n/g,
      /<<<<<<< ours\n[^=]*=======\n|>>>>>>> theirs\n/g,
    ]) {
      assert.doesNotThrow(() => JSON.parse(merged.text!.replace(side, "")));
    }
  });

  it.each([
    ["repeated", '{\n  "a": "A",\n  "a": "B"\n}\n'],
    ["indented differently", '{\n  "a": "A",\n    "b": "B"\n}\n'],
  ])("does not merge a file with a key that is %s", (_, ours) => {
    assert.isNull(mergeCatalogs(base, ours, base).text);
  });
});

it.layer(NodeServices.layer)("merge-upstream.sh", (it) => {
  const de = "apps/web/src/i18n/translations/de.json";
  const query = "packages/host/src/server/reads.graphql.ts";
  const schema = "packages/host/schema/host.graphql.ts";
  // Stands in for the install and every generator: it rewrites the operation and its schema.
  const fakeVp = `#!/bin/sh\ncd "$(git rev-parse --show-toplevel)"\necho generated | tee ${query} > ${schema}\n`;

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
            PATH: `${path.join(repo, ".git/bin")}:${inheritedEnv.PATH}`,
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
    const unchanged = [
      "apps/server/src/other.graphql.ts",
      "apps/mobile/app.json",
      "apps/desktop/app.json",
      "packages/shared/src/htmlRender/assets.generated.ts",
    ];
    for (const file of [de, query, schema, ".git/bin/vp", ...unchanged]) {
      yield* fs.makeDirectory(path.join(repo, path.dirname(file)), { recursive: true });
    }
    for (const file of [schema, ...unchanged]) {
      yield* fs.writeFileString(path.join(repo, file), "base\n");
    }
    yield* fs.copy(import.meta.dirname, path.join(repo, "scripts/custom"));
    yield* run("git", "init", "-q", "-b", "sync");
    yield* fs.writeFileString(path.join(repo, ".git/bin/vp"), fakeVp, { mode: 0o755 });
    yield* commit({ a: '"A"' }, "base\n");
    yield* run("git", "switch", "-qc", "up");
    yield* commit({ a: '"A"', shared: upstreamValue, up: '"U"' }, "upstream\n");
    yield* run("git", "switch", "-q", "sync");
    yield* commit({ a: '"A"', shared: forkValue, fork: '"F"' }, "fork\n");
    const merge = yield* run("scripts/custom/merge-upstream.sh", "merge", "up");
    const mergedCatalog = yield* fs.readFileString(path.join(repo, de));
    const unmerged = (yield* run("git", "diff", "--name-only", "--diff-filter=U")).output.trim();
    // Staging everything is how conflict markers get committed by accident.
    yield* run("git", "add", de);
    return {
      merge,
      catalog: mergedCatalog,
      unmerged,
      finish: yield* run("scripts/custom/merge-upstream.sh", "finish"),
      parents: (yield* run("git", "log", "-1", "--format=%P")).output.trim().split(" ").length,
      left: (yield* run("git", "status", "--porcelain")).output.trim(),
      schema: (yield* run("git", "show", `HEAD:${schema}`)).output.trim(),
    };
  }, Effect.scoped);

  it.effect("merges catalogs, then commits the merge with everything it regenerated", () =>
    Effect.gen(function* () {
      const result = yield* startMerge('"S"', '"S"');
      assert.strictEqual(result.merge.exitCode, 0, result.merge.output);
      assert.strictEqual(
        result.catalog,
        catalog({ a: '"A"', shared: '"S"', up: '"U"', fork: '"F"' }),
      );
      assert.strictEqual(result.unmerged, query);
      assert.strictEqual(result.finish.exitCode, 0, result.finish.output);
      assert.deepInclude(result, { parents: 2, left: "", schema: "generated" });
    }),
  );

  it.effect("stops on a key translated differently, and again if its markers are staged", () =>
    Effect.gen(function* () {
      const result = yield* startMerge('"English"', '"Deutsch"');
      assert.strictEqual(result.merge.exitCode, 1, result.merge.output);
      assert.include(result.merge.output, de);
      assert.strictEqual(result.finish.exitCode, 1, result.finish.output);
      assert.include(result.finish.output, `still have conflict markers:\n${de}`);
    }),
  );
});
