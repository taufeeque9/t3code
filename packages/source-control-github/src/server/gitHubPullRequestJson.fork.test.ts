import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { toAssigneeCandidates, decodeIgnoredAssigneesJson } from "./gitHubPullRequestJson.ts";
import { AssigneeCandidates } from "./pullRequestReads.graphql.ts";

const through =
  <S extends Schema.Codec<unknown, unknown>, A>(schema: S, map: (result: S["Type"]) => A | null) =>
  (raw: string): Result.Result<A, unknown> => {
    const decoded = Schema.decodeUnknownResult(schema)(
      (JSON.parse(raw) as { readonly data: unknown }).data,
    );
    if (Result.isFailure(decoded)) return Result.fail(decoded.failure);
    const mapped = map(decoded.success);
    return mapped === null ? Result.fail("not found") : Result.succeed(mapped);
  };

const decodeAssigneeCandidatesJson = through(AssigneeCandidates.result, toAssigneeCandidates);

function expectSuccess<A>(result: Result.Result<A, unknown>): A {
  expect(Result.isSuccess(result)).toBe(true);
  if (!Result.isSuccess(result)) throw new Error("expected a successful decode");
  return result.success;
}

describe("assignee candidate decoding", () => {
  const assigneesJson = (input: {
    readonly assignable: ReadonlyArray<Record<string, unknown> | null>;
    readonly assigned?: ReadonlyArray<Record<string, unknown>>;
    readonly hasNextPage?: boolean;
  }) =>
    JSON.stringify({
      data: {
        repository: {
          assignableUsers: {
            pageInfo: { hasNextPage: input.hasNextPage ?? false },
            nodes: input.assignable,
          },
          pullRequest: { assignees: { nodes: input.assigned ?? [] } },
        },
      },
    });

  it("marks whoever is already assigned, once, and leads with them", () => {
    const list = expectSuccess(
      decodeAssigneeCandidatesJson(
        assigneesJson({
          assignable: [
            { login: "hubot", name: null, avatarUrl: "https://a/hubot" },
            { login: "octocat", name: "Octo Cat", avatarUrl: "https://a/octocat" },
            null,
          ],
          assigned: [{ login: "octocat", name: "Octo Cat", avatarUrl: "https://a/octocat" }],
        }),
      ),
    );
    expect(list.candidates).toEqual([
      { login: "octocat", name: "Octo Cat", avatarUrl: "https://a/octocat", isAssigned: true },
      { login: "hubot", name: null, avatarUrl: "https://a/hubot", isAssigned: false },
    ]);
    expect(list.truncated).toBe(false);
  });

  it("keeps an assignee GitHub no longer counts assignable, so they can be taken off", () => {
    const list = expectSuccess(
      decodeAssigneeCandidatesJson(
        assigneesJson({
          assignable: [{ login: "hubot", name: null, avatarUrl: "https://a/hubot" }],
          assigned: [{ login: "departed", name: null, avatarUrl: "https://a/departed" }],
        }),
      ),
    );
    expect(list.candidates.map((entry) => [entry.login, entry.isAssigned])).toEqual([
      ["departed", true],
      ["hubot", false],
    ]);
  });

  it("says so when more people are assignable than the read asked for", () => {
    expect(
      expectSuccess(
        decodeAssigneeCandidatesJson(assigneesJson({ assignable: [], hasNextPage: true })),
      ).truncated,
    ).toBe(true);
  });

  it("decodes against a number that names no pull request", () => {
    const raw = JSON.stringify({
      data: {
        repository: {
          assignableUsers: {
            pageInfo: { hasNextPage: false },
            nodes: [{ login: "hubot", name: null, avatarUrl: "https://a/hubot" }],
          },
          pullRequest: null,
        },
      },
    });
    expect(expectSuccess(decodeAssigneeCandidatesJson(raw)).candidates).toEqual([
      { login: "hubot", name: null, avatarUrl: "https://a/hubot", isAssigned: false },
    ]);
  });
});

describe("assignee change verification", () => {
  const issue = (logins: ReadonlyArray<string>) =>
    JSON.stringify({ number: 7, assignees: logins.map((login) => ({ login })) });

  it("names whoever GitHub answered 2xx for and did not assign", () => {
    expect(
      expectSuccess(
        decodeIgnoredAssigneesJson(issue(["Octocat"]), {
          assignees: ["octocat", "hubot"],
          assigned: true,
        }),
      ),
    ).toEqual(["hubot"]);
  });

  it("names whoever is still assigned after being taken off", () => {
    expect(
      expectSuccess(
        decodeIgnoredAssigneesJson(issue(["octocat", "hubot"]), {
          assignees: ["hubot", "departed"],
          assigned: false,
        }),
      ),
    ).toEqual(["hubot"]);
  });

  it("claims nothing where the answer does not say who is assigned", () => {
    expect(
      expectSuccess(decodeIgnoredAssigneesJson("{}", { assignees: ["octocat"], assigned: true })),
    ).toEqual([]);
  });
});
