import {
  OrchestrationV2GetResearchHubFileLinkError,
  type OrchestrationV2GetResearchHubFileLinkInput,
  type OrchestrationV2GetResearchHubFileLinkResult,
  OrchestrationV2GetResearchHubLinksError,
  type OrchestrationV2GetResearchHubLinksInput,
  type OrchestrationV2GetResearchHubLinksResult,
  type OrchestrationV2ResearchHubLink,
} from "@t3tools/contracts/orchestrationV2";
import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as SqlClient from "effect/sql/SqlClient";

const HUB_TIMEOUT = "5 seconds";
/** Shorter, because the thread's links wait for it. */
const HUB_PAGES_TIMEOUT = "2 seconds";

/** What the hub's `GET /api/locate` says of an absolute path. */
const LocatedFile = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("found"),
    project: Schema.String,
    path: Schema.String,
    kind: Schema.String,
  }),
  Schema.Struct({ status: Schema.Literal("missing"), reason: Schema.String }),
  Schema.Struct({ status: Schema.Literals(["outside", "not_a_path"]) }),
]);
/** `tailnet` is the origin the hub is served at off its own machine, when it has one. */
const HubInstance = Schema.Struct({ tailnet: Schema.optionalKey(Schema.String) });
/** `GET /api/tree` of the hub's notes or its studies. */
const HubTree = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      title: Schema.NullOr(Schema.String),
      updated: Schema.NullOr(Schema.String),
    }),
  ),
});
/** `GET /api/unseen`: pages last changed by someone else than the user since they last opened them. */
const HubUnseen = Schema.Struct({
  notes: Schema.Array(Schema.String),
  studies: Schema.Array(Schema.String),
});

const PROJECTS = new Set<string>(["notes", "studies"]);
// ASCII only: prose in other scripts often follows a URL with no space between them.
const URL_PATTERN = /https?:\/\/(?:\[[0-9a-f:.]+\])?[!#-&*-;=?-Z^_a-z|~()]+/giu;
const TRAILING_PUNCTUATION = /[.,;:!?*]+$/u;

function isLoopbackHost(hostname: string) {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    hostname === "0.0.0.0" ||
    /^127(?:\.\d{1,3}){3}$/u.test(hostname)
  );
}

/** Drops punctuation and a closing parenthesis that belong to the surrounding prose or Markdown. */
function trimUrl(raw: string) {
  let url = raw.replaceAll("&amp;", "&");
  for (;;) {
    const trimmed = url.replace(TRAILING_PUNCTUATION, "");
    const unbalanced =
      trimmed.endsWith(")") && trimmed.split("(").length < trimmed.split(")").length;
    const next = unbalanced ? trimmed.slice(0, -1) : trimmed;
    if (next === url) return url;
    url = next;
  }
}

function parseResearchHubUrl(raw: string): OrchestrationV2ResearchHubLink | null {
  let url: URL;
  try {
    url = new URL(trimUrl(raw));
  } catch {
    return null;
  }
  const project = url.searchParams.get("project");
  const path = url.searchParams.get("path")?.trim().replace(/\/+$/u, "");
  if (project === null || !PROJECTS.has(project) || !path) return null;
  const query = new URLSearchParams({ project, path });
  return {
    project: project as OrchestrationV2ResearchHubLink["project"],
    path,
    url: `${url.origin}/?${query.toString()}`,
  };
}

/**
 * Hub notes and studies named by URL in `texts`, oldest text first, deduplicated by page and
 * returned newest mention first. A page seen on several hosts opens on one reachable off this
 * machine, such as its tailnet address, when any was mentioned.
 */
export function extractResearchHubLinks(
  texts: Iterable<string>,
): ReadonlyArray<OrchestrationV2ResearchHubLink> {
  const byPage = new Map<string, OrchestrationV2ResearchHubLink>();
  for (const text of texts) {
    for (const match of assistantCitationsToPlainText(text).matchAll(URL_PATTERN)) {
      const link = parseResearchHubUrl(match[0]);
      if (link === null) continue;
      const key = `${link.project}\u0000${link.path}`;
      const previous = byPage.get(key);
      byPage.delete(key);
      const keepPrevious =
        previous !== undefined &&
        isLoopbackHost(new URL(link.url).hostname) &&
        !isLoopbackHost(new URL(previous.url).hostname);
      byPage.set(key, keepPrevious ? previous : link);
    }
  }
  return [...byPage.values()].reverse();
}

export class ResearchHubLinksQuery extends Context.Service<
  ResearchHubLinksQuery,
  {
    readonly getResearchHubLinks: (
      input: OrchestrationV2GetResearchHubLinksInput,
    ) => Effect.Effect<
      OrchestrationV2GetResearchHubLinksResult,
      OrchestrationV2GetResearchHubLinksError
    >;
    /** The page showing a file of this host in the hub this host reaches. */
    readonly getResearchHubFileLink: (
      input: OrchestrationV2GetResearchHubFileLinkInput,
    ) => Effect.Effect<
      OrchestrationV2GetResearchHubFileLinkResult,
      OrchestrationV2GetResearchHubFileLinkError
    >;
  }
>()("t3/orchestration-v2/ResearchHubLinksQuery") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const httpClient = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
  // The hub's own CLI reads the same variable.
  const hubUrl = yield* Config.String("HUB_URL").pipe(Config.withDefault("http://127.0.0.1:8700"));

  const askHub = <A>(path: string, body: Schema.Codec<A, unknown>) =>
    httpClient.execute(HttpClientRequest.get(path).pipe(HttpClientRequest.prependUrl(hubUrl))).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(body)),
      Effect.timeout(HUB_PAGES_TIMEOUT),
      Effect.orElseSucceed(() => null),
    );

  /**
   * Adds what the hub says of each page; what it does not answer is left out. Titles and times
   * match by project and path whatever host the link names, since hubs on several machines serve
   * the same pages. Each hub records only its own opens, so only a link to this hub, whose reading
   * clears the mark, gets one. Any loopback address counts, as a proxy may serve it on another port.
   */
  const describeLinks = Effect.fn("ResearchHubLinksQuery.describeLinks")(function* (
    links: ReadonlyArray<OrchestrationV2ResearchHubLink>,
  ) {
    if (links.length === 0) return links;
    const linkedProjects = [...new Set(links.map((link) => link.project))];
    const [trees, unseen, instance] = yield* Effect.all(
      [
        Effect.forEach(
          linkedProjects,
          (project) =>
            askHub(`/api/tree?project=${project}`, HubTree).pipe(
              Effect.map(
                (tree) =>
                  [project, new Map(tree?.entries.map((entry) => [entry.path, entry]))] as const,
              ),
            ),
          { concurrency: "unbounded" },
        ),
        askHub("/api/unseen", HubUnseen),
        askHub("/api/instance", HubInstance),
      ],
      { concurrency: "unbounded" },
    );
    const pages = new Map(trees);
    const hubOrigins = [hubUrl, instance?.tailnet].map((url) => url && URL.parse(url)?.origin);
    const opensThisHub = (link: OrchestrationV2ResearchHubLink) => {
      const { hostname, origin } = new URL(link.url);
      return isLoopbackHost(hostname) || hubOrigins.includes(origin);
    };
    return links.map((link): OrchestrationV2ResearchHubLink => {
      const page = pages.get(link.project)?.get(link.path);
      const title = page?.title?.trim();
      return {
        ...link,
        ...(title ? { title } : {}),
        ...(page?.updated ? { updatedAt: page.updated } : {}),
        ...(unseen?.[link.project].includes(link.path) && opensThisHub(link)
          ? { unseen: true }
          : {}),
      };
    });
  });

  const getResearchHubLinks = Effect.fn("ResearchHubLinksQuery.getResearchHubLinks")(
    function* (input: OrchestrationV2GetResearchHubLinksInput) {
      const rows = yield* sql<{ readonly text: string | null }>`
        SELECT json_extract(payload_json, '$.text') AS text
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${input.threadId}
          AND streaming = 0
          AND (payload_json LIKE '%project_notes%' OR payload_json LIKE '%project_studies%'
            OR payload_json LIKE '%project_3Dnotes%' OR payload_json LIKE '%project_3Dstudies%')
        ORDER BY created_at, message_id`.pipe(NodeSqliteClient.readOnly);
      const links = extractResearchHubLinks(rows.flatMap((row) => (row.text ? [row.text] : [])));
      return { links: yield* describeLinks(links) };
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetResearchHubLinksError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  const getResearchHubFileLink = Effect.fn("ResearchHubLinksQuery.getResearchHubFileLink")(
    function* (input: OrchestrationV2GetResearchHubFileLinkInput) {
      const [located, instance] = yield* Effect.all(
        [
          httpClient
            .execute(
              HttpClientRequest.get(new URL("/api/locate", hubUrl)).pipe(
                HttpClientRequest.setUrlParam("path", input.path),
              ),
            )
            .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(LocatedFile))),
          httpClient
            .execute(HttpClientRequest.get(new URL("/api/instance", hubUrl)))
            .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(HubInstance))),
        ],
        { concurrency: "unbounded" },
      );
      if (located.status !== "found") {
        return {
          status: "missing" as const,
          reason: located.status === "missing" ? located.reason : null,
        };
      }
      const url = new URL("/", instance.tailnet ?? hubUrl);
      url.searchParams.set("project", located.project);
      url.searchParams.set(located.kind === "folder" ? "folder" : "path", located.path);
      return { status: "found" as const, url: url.href };
    },
    (effect, input) =>
      effect.pipe(
        Effect.timeout(HUB_TIMEOUT),
        Effect.mapError(
          (cause) => new OrchestrationV2GetResearchHubFileLinkError({ path: input.path, cause }),
        ),
      ),
  );

  return ResearchHubLinksQuery.of({ getResearchHubLinks, getResearchHubFileLink });
});

export const layer = Layer.effect(ResearchHubLinksQuery, make);
