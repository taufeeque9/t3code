import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import { type ProviderChangeRequest } from "@t3tools/source-control-core/server/PullRequestProvider";
import { makePullRequestServiceHarness } from "../../testkit/PullRequestServiceHarness.ts";

function project(input: {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repository?: string;
  readonly provider?: string;
  readonly host?: string;
  readonly remoteUrl?: string;
}): OrchestrationProjectShell {
  const host = input.host ?? (input.provider === "gitlab" ? "gitlab.com" : "github.com");
  return {
    id: input.id as ProjectId,
    title: input.title,
    workspaceRoot: input.workspaceRoot,
    ...(input.repository
      ? {
          repositoryIdentity: {
            canonicalKey: `${host}/${input.repository}`,
            locator: {
              source: "git-remote" as const,
              remoteName: "origin",
              remoteUrl: input.remoteUrl ?? `https://${host}/${input.repository}.git`,
            },
            provider: SourceControlProviderKind.make(input.provider ?? "github"),
            displayName: input.repository,
          },
        }
      : {}),
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-01T00:00:00Z",
  };
}

function changeRequest(number: number, updatedAt: string): ProviderChangeRequest {
  return {
    number,
    title: `Change request ${number}`,
    url: `https://host/pull/${number}`,
    author: { login: "octocat", name: null, avatarUrl: null },
    headBranch: `feat/${number}`,
    baseBranch: "main",
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 1,
    deletions: 0,
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt,
    reviewRequestLogins: [],
    labels: [],
  };
}

function hostedChangeRequest(body: string) {
  return {
    ...changeRequest(1, "2026-07-02T00:00:00Z"),
    body,
    changedFiles: 2,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    checks: [],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
    viewerPermissions: {
      actions: ["merge"] as const,
      comment: true,
      resolve: true,
      verdicts: ["comment", "approve", "request-changes"] as const,
      requestReviewers: true,
    },
  };
}

function makeService(input: Parameters<typeof makePullRequestServiceHarness>[0]) {
  return makePullRequestServiceHarness(input).pipe(Effect.map((harness) => harness.service));
}

it.effect("refuses an assignee change the host or this viewer cannot make", () =>
  Effect.gen(function* () {
    let changed = false;
    const setAssignees = () => {
      changed = true;
      return Effect.void;
    };
    const change = {
      projectId: "p1" as ProjectId,
      repository: "acme/web",
      number: 1,
      assignees: ["octocat"],
      assigned: true,
    };
    const projects = [
      project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" }),
    ];

    // The method is there; the capability that would let it be called is not.
    const incapable = yield* makeService({
      projects,
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), { setAssignees }),
      ],
    });
    const unsupported = yield* Effect.flip(incapable.setAssignees(change));
    assert.include(unsupported.message, "cannot change who a change request is assigned to");

    const forbidden = yield* makeService({
      projects,
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          capabilities: {
            ...fakePullRequestProvider(SourceControlProviderKind.make("github")).capabilities,
            assignees: true,
          },
          getViewerPermissions: () =>
            Effect.succeed({
              actions: [],
              comment: true,
              resolve: false,
              verdicts: ["comment"],
              requestReviewers: false,
              assignees: false,
            }),
          listAssigneeCandidates: () => Effect.die("must not be called"),
          setAssignees,
        }),
      ],
    });
    const listError = yield* Effect.flip(
      forbidden.assigneeCandidates({
        projectId: "p1" as ProjectId,
        repository: "acme/web",
        number: 1,
      }),
    );
    assert.include(listError.message, "You need triage access on this repository");
    const error = yield* Effect.flip(forbidden.setAssignees(change));
    assert.include(error.message, "You need triage access on this repository");
    assert.isFalse(changed);
  }),
);

it.effect("hands an assignee change to the host, and reads the candidates for the menu", () =>
  Effect.gen(function* () {
    let received: { assignees: ReadonlyArray<string>; assigned: boolean } | null = null;
    const service = yield* makeService({
      projects: [project({ id: "p1", title: "web", workspaceRoot: "/a", repository: "acme/web" })],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          capabilities: {
            ...fakePullRequestProvider(SourceControlProviderKind.make("github")).capabilities,
            assignees: true,
          },
          listAssigneeCandidates: () =>
            Effect.succeed({
              candidates: [{ login: "octocat", name: null, avatarUrl: null, isAssigned: true }],
              truncated: false,
            }),
          setAssignees: (input) => {
            received = { assignees: input.assignees, assigned: input.assigned };
            return Effect.void;
          },
        }),
      ],
    });

    const list = yield* service.assigneeCandidates({
      projectId: "p1" as ProjectId,
      repository: "acme/web",
      number: 4,
    });
    assert.deepStrictEqual(
      list.candidates.map((candidate) => candidate.login),
      ["octocat"],
    );

    yield* service.setAssignees({
      projectId: "p1" as ProjectId,
      repository: "acme/web",
      number: 4,
      assignees: ["octocat"],
      assigned: false,
    });
    assert.deepStrictEqual(received, { assignees: ["octocat"], assigned: false });
  }),
);

function forkProject(): OrchestrationProjectShell {
  const base = project({
    id: "rl",
    title: "nemo-rl",
    workspaceRoot: "/nemo-rl",
    repository: "NVIDIA-NeMo/RL",
  });
  const identity = base.repositoryIdentity!;
  return {
    ...base,
    repositoryIdentity: {
      ...identity,
      locator: { ...identity.locator, remoteName: "upstream" },
      origin: {
        canonicalKey: "github.com/alignmentresearch/nemo-rl",
        remoteUrl: "https://github.com/AlignmentResearch/nemo-rl.git",
        displayName: "AlignmentResearch/nemo-rl",
      },
    },
  };
}

it.effect(
  "lists a fork project's change requests from its fork, not the canonical repository",
  () =>
    Effect.gen(function* () {
      const listed: Array<string> = [];
      const acted: Array<readonly [string, string]> = [];
      const service = yield* makeService({
        projects: [forkProject()],
        providers: [
          fakePullRequestProvider(SourceControlProviderKind.make("github"), {
            listChangeRequests: ({ repository }) => {
              listed.push(repository);
              return Effect.succeed({
                items: [changeRequest(7, "2026-07-05T00:00:00Z")],
                truncated: false,
                continues: false,
              });
            },
            runAction: ({ cwd, repository }) =>
              Effect.sync(() => void acted.push([cwd, repository])),
          }),
        ],
      });

      const result = yield* service.list({ state: "open" });
      assert.deepStrictEqual(listed, ["AlignmentResearch/nemo-rl"]);
      assert.deepStrictEqual(
        result.entries.map(({ projectId, repository, number }) => [projectId, repository, number]),
        [["rl", "AlignmentResearch/nemo-rl", 7]],
      );

      yield* service.runAction({
        projectId: "rl" as ProjectId,
        host: "github.com",
        repository: "AlignmentResearch/nemo-rl",
        number: 7,
        action: "close",
      });
      assert.deepStrictEqual(acted, [["/nemo-rl", "AlignmentResearch/nemo-rl"]]);
    }),
);

it.effect("keeps a fork project's canonical change requests on that project", () =>
  Effect.gen(function* () {
    const acted: Array<readonly [string, string]> = [];
    const service = yield* makeService({
      projects: [
        project({ id: "web", title: "web", workspaceRoot: "/web", repository: "acme/web" }),
        forkProject(),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          runAction: ({ cwd, repository }) => Effect.sync(() => void acted.push([cwd, repository])),
        }),
      ],
    });

    yield* service.runAction({
      projectId: "rl" as ProjectId,
      host: "github.com",
      repository: "NVIDIA-NeMo/RL",
      number: 3,
      action: "close",
    });
    assert.deepStrictEqual(acted, [["/nemo-rl", "NVIDIA-NeMo/RL"]]);
  }),
);

it.effect("keeps each tracked fork's canonical change requests on its own checkout", () =>
  Effect.gen(function* () {
    const forkOf = (repository: string, fork: string) => {
      const identity = project({
        id: "x",
        title: "x",
        workspaceRoot: "/x",
        repository,
      }).repositoryIdentity!;
      return {
        ...identity,
        locator: { ...identity.locator, remoteName: "upstream" },
        origin: {
          canonicalKey: `github.com/${fork.toLowerCase()}`,
          remoteUrl: `https://github.com/${fork}.git`,
          displayName: fork,
        },
      };
    };
    const identities: Record<string, OrchestrationProjectShell["repositoryIdentity"]> = {
      "/ws/one": forkOf("up/one", "me/one"),
      "/ws/two": forkOf("up/two", "me/two"),
    };
    const acted: Array<readonly [string, string]> = [];
    const service = yield* makeService({
      projects: [
        {
          ...project({ id: "p1", title: "workspace", workspaceRoot: "/ws" }),
          trackedFolders: [
            { name: "one", path: "/ws/one", discovered: true },
            { name: "two", path: "/ws/two", discovered: true },
          ],
        },
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          runAction: ({ cwd, repository }) => Effect.sync(() => void acted.push([cwd, repository])),
        }),
      ],
      resolveRepositoryIdentity: (cwd) => Effect.succeed(identities[cwd] ?? null),
    });

    const close = (host?: string) =>
      service.runAction({
        projectId: "p1" as ProjectId,
        ...(host === undefined ? {} : { host }),
        repository: "up/two",
        number: 4,
        action: "close",
      });
    yield* close("github.com");
    yield* close();
    assert.deepStrictEqual(acted, [
      ["/ws/two", "up/two"],
      ["/ws/two", "up/two"],
    ]);
  }),
);

it.effect("keeps a fork's upstream change requests off a plain clone of that upstream", () =>
  Effect.gen(function* () {
    const acted: Array<readonly [string, string]> = [];
    const service = yield* makeService({
      projects: [
        project({
          id: "rl-clone",
          title: "RL",
          workspaceRoot: "/rl",
          repository: "NVIDIA-NeMo/RL",
        }),
        forkProject(),
      ],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          runAction: ({ cwd, repository }) => Effect.sync(() => void acted.push([cwd, repository])),
        }),
      ],
    });

    yield* service.runAction({
      projectId: "rl" as ProjectId,
      host: "github.com",
      repository: "NVIDIA-NeMo/RL",
      number: 3,
      action: "close",
    });
    yield* service.runAction({
      projectId: "rl" as ProjectId,
      repository: "NVIDIA-NeMo/RL",
      number: 4,
      action: "close",
    });
    assert.deepStrictEqual(acted, [
      ["/nemo-rl", "NVIDIA-NeMo/RL"],
      ["/nemo-rl", "NVIDIA-NeMo/RL"],
    ]);
  }),
);

it.effect("lists a direct submodule's change requests and acts on them from its checkout", () =>
  Effect.gen(function* () {
    const submoduleRoot = "/deception/third_party/llm";
    const submodule = {
      ...project({
        id: "llm",
        title: "llm",
        workspaceRoot: "",
        repository: "AlignmentResearch/llm",
      }).repositoryIdentity!,
      rootPath: submoduleRoot,
    };
    const listed: Array<readonly [string, string]> = [];
    const read: Array<string> = [];
    const acted: Array<readonly [string, string]> = [];
    const service = yield* makeService({
      projects: [
        project({ id: "web", title: "web", workspaceRoot: "/web", repository: "acme/web" }),
        project({
          id: "deception",
          title: "deception",
          workspaceRoot: "/deception",
          repository: "AlignmentResearch/deception",
        }),
      ],
      resolveSubmodules: (cwd) => Effect.succeed(cwd === "/deception" ? [submodule] : []),
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          listChangeRequests: ({ cwd, repository }) => {
            listed.push([cwd, repository]);
            return Effect.succeed({
              items:
                repository === "AlignmentResearch/llm"
                  ? [changeRequest(3, "2026-07-05T00:00:00Z")]
                  : [],
              truncated: false,
              continues: false,
            });
          },
          getChangeRequest: ({ cwd }) =>
            Effect.sync(() => {
              read.push(cwd);
              return { ...hostedChangeRequest("Description"), number: 3 };
            }),
          runAction: ({ cwd, repository }) => Effect.sync(() => void acted.push([cwd, repository])),
        }),
      ],
    });

    const result = yield* service.list({ state: "open" });
    assert.deepInclude(listed, [submoduleRoot, "AlignmentResearch/llm"]);
    assert.deepStrictEqual(
      result.entries.map(({ projectId, repository, number }) => [projectId, repository, number]),
      [["deception", "AlignmentResearch/llm", 3]],
    );

    const reference = {
      projectId: "deception" as ProjectId,
      host: "github.com",
      repository: "AlignmentResearch/llm",
      number: 3,
    };
    const detail = yield* service.detail(reference);
    assert.strictEqual(detail.workspaceRoot, submoduleRoot);
    assert.isTrue(detail.submodule);
    assert.strictEqual(detail.projectId, "deception");
    assert.deepStrictEqual(read, [submoduleRoot]);

    yield* service.runAction({ ...reference, action: "close" });
    assert.deepStrictEqual(acted, [[submoduleRoot, "AlignmentResearch/llm"]]);
  }),
);

it.effect("a turn in a fork checkout refreshes its upstream's pull requests in another clone", () =>
  Effect.gen(function* () {
    let title = "Before";
    const fork = forkProject();
    const repository = "NVIDIA-NeMo/RL";
    const clone = project({
      id: "p2",
      title: "upstream clone",
      workspaceRoot: "/clone",
      repository,
    });
    const service = yield* makeService({
      projects: [fork, clone],
      providers: [
        fakePullRequestProvider(SourceControlProviderKind.make("github"), {
          getChangeRequest: () => Effect.succeed({ ...hostedChangeRequest("Body"), title }),
        }),
      ],
    });
    yield* service.list({ state: "open" });
    const ref = { projectId: clone.id, repository, host: "github.com", number: 7 };
    assert.strictEqual((yield* service.summary(ref))?.title, "Before");
    title = "After";
    yield* service.refreshAfterTurn(fork.id);
    assert.strictEqual((yield* service.summary(ref))?.title, "After");
  }),
);
