import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ResearchHubLinksQuery from "./ResearchHubLinksQuery.ts";

const { extractResearchHubLinks } = ResearchHubLinksQuery;

const quoteWithComment = serializeAssistantCitation({
  version: 1,
  environmentId: EnvironmentId.make("environment:local"),
  threadId: ThreadId.make("thread:quoted"),
  messageId: MessageId.make("quoted-answer"),
  text: "The thresholds hold.",
  comment: "write it up in http://hub.localhost/?project=notes&path=quoted%2Fnote.md",
  start: 0,
  end: 20,
  prefix: "",
  suffix: "",
});

it("finds hub notes and studies on any host, newest mention first", () => {
  const links = extractResearchHubLinks([
    "Note: https://tf-work.tail1234.ts.net/?project=notes&path=deception%2F2026-11-08-reviews%2Fnote.md.",
    "Study [here](http://127.0.0.1:8700/?project=studies&path=nemo-rl%2Fci%2F2026-11-09-gpu-tests), see https://github.com/org/repo/pull/1?project=notes",
    "Skills: http://hub.localhost/?project=claude&path=docs%2Fk8s.md and http://hub.localhost/?project=notes",
    "Again at http://127.0.0.2/?project=notes&path=deception%2F2026-11-08-reviews%2Fnote.md&revision=working-tree",
    "Devbox: `https://hub-devbox.tail1234.ts.net/?project=studies&path=a%2Fb%2F`",
    "Escaped http://[::1]:8700/?project=studies&amp;path=trial_ and **http://hub.localhost/?project=studies&path=c**",
    "See [trial](http://hub.localhost/?project=notes&path=x%2Ftrial(2).md)。次です",
    quoteWithComment,
  ]);
  expect(links.map((link) => link.url)).toEqual([
    "http://hub.localhost/?project=notes&path=quoted%2Fnote.md",
    "http://hub.localhost/?project=notes&path=x%2Ftrial%282%29.md",
    "http://hub.localhost/?project=studies&path=c",
    "http://[::1]:8700/?project=studies&path=trial_",
    "https://hub-devbox.tail1234.ts.net/?project=studies&path=a%2Fb",
    "https://tf-work.tail1234.ts.net/?project=notes&path=deception%2F2026-11-08-reviews%2Fnote.md",
    "http://127.0.0.1:8700/?project=studies&path=nemo-rl%2Fci%2F2026-11-09-gpu-tests",
  ]);
  expect(links[1]).toMatchObject({ project: "notes", path: "x/trial(2).md" });
});

const linkingThread = ThreadId.make("thread:linking");
const threadWithoutLinks = ThreadId.make("thread:plain");

const treeEntry = (path: string, title: string | null, updated: string | null) => ({
  path,
  title,
  updated,
  kind: "markdown",
});
const hubAnswers: Record<string, unknown> = {
  "/api/tree?project=notes": {
    entries: [
      treeEntry("demo/2026-01-02-plan/note.md", "Plan: what to try first", "2026-01-03T10:00:00Z"),
      treeEntry("demo/2026-01-02-empty/note.md", " ", null),
    ],
    ref: null,
  },
  "/api/tree?project=studies": {
    entries: [
      treeEntry("demo/2026-01-04-curves", "Learning curves", "2026-01-05T10:00:00+00:00"),
      treeEntry("demo/2026-01-05-table", "Results table", "2026-01-06T10:00:00+00:00"),
    ],
  },
  "/api/unseen": {
    notes: ["demo/2026-01-02-plan/note.md", "demo/2026-01-02-empty/note.md"],
    studies: ["demo/2026-01-04-curves", "demo/2026-01-05-table", "demo/not-linked"],
  },
  "/api/instance": { instance: "demo", tailnet: "https://hub-tailnet.test" },
};

/** Reads a thread's links while the hub answers `hubAnswers`, but for the overridden paths. */
const readLinks = (
  threadId: ThreadId,
  overrides: Record<string, Effect.Effect<Response>> = {},
  requests: Array<string> = [],
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const texts = [
      [linkingThread, "Table: http://hub.localhost/?project=studies&path=demo/2026-01-05-table"],
      [
        linkingThread,
        "Empty: https://hub-tailnet.test/?project=notes&path=demo/2026-01-02-empty/note.md",
      ],
      [
        linkingThread,
        "Gone: http://hub.test:8700/?project=notes&path=demo/2026-01-01-gone/note.md",
      ],
      [linkingThread, "Study: http://hub.test:8700/?project=studies&path=demo/2026-01-04-curves"],
      [
        linkingThread,
        "Plan: http://other-hub.test/?project=notes&path=demo/2026-01-02-plan/note.md",
      ],
      [threadWithoutLinks, "Nothing here has project_notes in a link."],
    ] as const;
    for (const [index, [thread, text]] of texts.entries()) {
      yield* sql`INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
        VALUES (${`message:${index}`}, ${thread}, NULL, NULL, 'assistant', 0,
          ${`2026-01-06T00:00:0${index}Z`}, ${`2026-01-06T00:00:0${index}Z`}, ${JSON.stringify({ text })})`;
    }
    const query = yield* ResearchHubLinksQuery.ResearchHubLinksQuery;
    return (yield* query.getResearchHubLinks({ threadId })).links;
  }).pipe(
    Effect.provide(
      ResearchHubLinksQuery.layer.pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request, url) => {
              const path = `${url.pathname}${url.search}`;
              requests.push(path);
              return (overrides[path] ?? Effect.sync(() => Response.json(hubAnswers[path]))).pipe(
                Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
              );
            }),
          ),
        ),
        Layer.provide(
          ConfigProvider.layer(ConfigProvider.fromUnknown({ HUB_URL: "http://hub.test:8700" })),
        ),
      ),
    ),
  );

const planUrl = "http://other-hub.test/?project=notes&path=demo%2F2026-01-02-plan%2Fnote.md";
const plan = { project: "notes", path: "demo/2026-01-02-plan/note.md", url: planUrl };
const curves = {
  project: "studies",
  path: "demo/2026-01-04-curves",
  url: "http://hub.test:8700/?project=studies&path=demo%2F2026-01-04-curves",
};
const gone = {
  project: "notes",
  path: "demo/2026-01-01-gone/note.md",
  url: "http://hub.test:8700/?project=notes&path=demo%2F2026-01-01-gone%2Fnote.md",
};
const empty = {
  project: "notes",
  path: "demo/2026-01-02-empty/note.md",
  url: "https://hub-tailnet.test/?project=notes&path=demo%2F2026-01-02-empty%2Fnote.md",
};
const table = {
  project: "studies",
  path: "demo/2026-01-05-table",
  url: "http://hub.localhost/?project=studies&path=demo%2F2026-01-05-table",
};
const planFacts = { title: "Plan: what to try first", updatedAt: "2026-01-03T10:00:00Z" };
const curvesFacts = { title: "Learning curves", updatedAt: "2026-01-05T10:00:00+00:00" };
const tableFacts = { title: "Results table", updatedAt: "2026-01-06T10:00:00+00:00" };

it.effect("adds title and last change to the hub's pages, and unseen to links that open it", () =>
  Effect.gen(function* () {
    expect(yield* readLinks(linkingThread)).toEqual([
      { ...plan, ...planFacts },
      { ...curves, ...curvesFacts, unseen: true },
      gone,
      { ...empty, unseen: true },
      { ...table, ...tableFacts, unseen: true },
    ]);
  }),
);

it.effect("keeps the links and what the hub did answer when it fails or stalls", () =>
  Effect.gen(function* () {
    const failed = Effect.sync(() => new Response("restarting", { status: 503 }));
    expect(yield* readLinks(linkingThread, { "/api/unseen": failed })).toEqual([
      { ...plan, ...planFacts },
      { ...curves, ...curvesFacts },
      gone,
      empty,
      { ...table, ...tableFacts },
    ]);
    expect(yield* readLinks(linkingThread, { "/api/instance": failed })).toEqual([
      { ...plan, ...planFacts },
      { ...curves, ...curvesFacts, unseen: true },
      gone,
      empty,
      { ...table, ...tableFacts, unseen: true },
    ]);
    const unreadable = Effect.sync(() => Response.json({ entries: "none" }));
    expect(yield* readLinks(linkingThread, { "/api/tree?project=notes": unreadable })).toEqual([
      plan,
      { ...curves, ...curvesFacts, unseen: true },
      gone,
      { ...empty, unseen: true },
      { ...table, ...tableFacts, unseen: true },
    ]);
    const asked = yield* Queue.unbounded<void>();
    const never = Queue.offer(asked, undefined).pipe(Effect.andThen(Effect.never));
    const stalled = yield* readLinks(linkingThread, {
      "/api/tree?project=notes": never,
      "/api/tree?project=studies": never,
      "/api/unseen": never,
      "/api/instance": never,
    }).pipe(Effect.forkChild);
    yield* Queue.takeN(asked, 4);
    yield* TestClock.adjust("2 seconds");
    expect(yield* Fiber.join(stalled)).toEqual([plan, curves, gone, empty, table]);
  }),
);

it.effect("asks the hub nothing for a thread without links", () =>
  Effect.gen(function* () {
    const requests: Array<string> = [];
    expect(yield* readLinks(threadWithoutLinks, {}, requests)).toEqual([]);
    expect(requests).toEqual([]);
  }),
);
