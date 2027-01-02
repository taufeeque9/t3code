# Custom fork inventory

Everything this fork carries on top of `pingdotgg/t3code@main`, so an upstream
merge can tell fork work from upstream work without reading history. Update this
file in the same commit that adds, changes, or retires a fork feature.

Regenerate the raw picture with:

```bash
git diff --name-only upstream/main...custom | rg -v '^\.repos/'
git log --oneline --no-merges upstream/main..custom
```

The three-dot diff isolates fork changes since the shared ancestor. A direct
`upstream/main` versus `custom` diff also includes upstream changes not yet merged.

Each entry records why the fork carries it and what a future merge should do
when upstream moves into the same area. See the conflict rule in `AGENTS.md`.
Client additions below are web/desktop only unless mobile is explicitly listed.
Fork UI strings use upstream's GT v12 tagged templates (`` gt`…` ``, `` msg`…` ``);
after a catalog re-key, regenerate and port the fork's translations by English text.

## Merging upstream

On a temporary branch, run `scripts/custom/merge-upstream.sh merge`. It lists the files to
resolve by hand. Stage those, then run `scripts/custom/merge-upstream.sh finish`, which installs,
regenerates the generated files and commits. The weekly workflow runs the same two steps.

- Translation catalogs merge by key (`merge-catalog.ts`). A key left with conflict markers was
  changed differently on each side, or repeated in one file: normally keep upstream's translation.
- `*.graphql.ts` and `assets.generated.ts` stay unmerged until `finish` rewrites them from their
  sources, so resolve the `.graphql` file instead.

Most conflicts repeat from merge to merge: in the ten merges to 2027-01-01, catalogs and generated
files were 199 of 567 conflicted files and the migration ledger 31. Two things that look like fixes
are not. A syntax-aware merge driver (mergiraf) silently dropped two decisions in the eleven clean
results read by hand. Merging daily would still need a person: the first day of upstream commits
after a merge already conflicted in source files in eight of those ten replays.

The fork's user documentation is `docs/user/custom-fork.md`. Edit an upstream guide only where its
text would be wrong for the fork.

## Keep: no upstream equivalent

### Custom desktop build and self-updater

The reason the fork exists: an independently branded, self-installing build.

- `apps/desktop/package.json` (`productName`), `apps/desktop/src/app/DesktopEnvironment.ts`
  (app base name, `appUserModelId`)
- `scripts/build-desktop-artifact.ts` (`appId`, artifact name, URL schemes) and its test
- `scripts/custom/update-installed-app.sh` and its test. Its dirty-tree guard
  checks tracked changes only: the desktop build emits `.d.ts` beside its
  sources, and counting untracked files let the updater's own output block
  every later run until the checkout was cleaned by hand. Its active-session
  guard counts live Orchestration V2 runs in `statev2.sqlite`, falling back to
  the V1 session table in `state.sqlite` until a V2 build has seeded it. With
  no `-shm` file nothing has the WAL database open, and a read-only connection
  cannot create one, so the guard reads it as immutable; otherwise an install
  that broke the backend could never be replaced.
  Dependency installation sets `CI=true` so pnpm can replace a stale layout
  without a TTY. It first moves the global `vp` to the repo's vite-plus version:
  the packaged build installs its staged app outside the repo, where vite-plus
  1.8 manages pnpm only through a global CLI it accepts. Staged bundles are signed with a stable local identity and
  verified before installation; preserving it avoids changing macOS's app identity
  on each update. Installation waits for a manual quit; `--after-app-exit`
  installs the staged build and relaunches without initiating that quit. Its LaunchAgent
  watches `server-runtime.json`, which the server writes at launch, and the script then waits for
  T3 to exit. The file alone does not mean T3 is running: a server killed after its 5-second
  shutdown grace leaves it behind, so the script checks the recorded process.
- `.gitignore` ignores those generated `scripts/lib/*.d.ts`
- `.github/workflows/custom-ci.yml`, `.github/workflows/custom-upstream-sync.yml`
- `.github/workflows/custom-linux-server.yml` builds the fork's `t3` server for Linux x64 on
  request; its steps follow the CLI archive parts of `release.yml` and `release-desktop.yml`.
  A machine moving from an official build needs its migration record renumbered first (see
  "Database migration ledger")
- `.github/workflows/ci.yml` restricts upstream's CI to `main` so fork branches do not run it
- `oxlint-plugin-t3code/fork-mock-soup-allowlist.json`, spread into `vite.config.ts`'s
  `no-mock-soup-in-tests` exclusions beside upstream's legacy list: fork tests that
  used mocks before upstream banned them (#53201). Shrink it as those tests are rewritten.
- `AGENTS.md` adds the fork's deployment and conflict-resolution rules

**On conflict:** keep the fork's values. Take upstream's structural changes to
the build script and re-apply the identity constants on top.

### Claude account sign-in from the Limits view

Upstream signs in to Claude from Settings → Providers (`ClaudeAuth.ts`, #49783). Its
Limits view names a broken account but offers no way to fix it there, and drops an
account whose probe reported nothing at all, which is exactly what an unusable
credential looks like. The fork lists those accounts under the notices with a
**Sign in** button that opens upstream's `ProviderAuthenticationSection` in a dialog.

- `apps/web/src/components/usage/claudeSignIn.ts` (with its test) and
  `ClaudeSignIns.tsx`, plus one line rendering `<ClaudeSignIns />` in upstream's
  `UsageLimitsPooled.tsx`. The accounts are collected apart from
  `collectLimitNotices`, whose plain strings carry no provider identity.
- `apps/server/src/provider/ClaudeProvider.ts`: `claudeAuthMetadata` labels an
  install that authenticates with an API key as "Claude API Key", which upstream
  leaves unlabelled; one test in the provider-registry test covers it
- the instance-registry test, whose Claude fixture
  (`provider/testing/ProviderInstanceRegistryLive.fixture.mjs`) reports signed out
  when a sibling `claude-account-state` file says so

**On conflict:** re-apply the render line and the API-key label. Retire the rows
once upstream's Limits view offers the sign-in itself.

### Claude multi-account support

Switch between Claude accounts in the same thread while preserving the provider
session. Each account remains a separate provider instance with its own
`CLAUDE_CONFIG_DIR`. Accounts can share a transcript tree or keep separate ones.

- `ProviderSessionTransitionPolicy.ts` also permits native continuation between
  Claude accounts with different `claude:sessions:` keys. Upstream's key names the
  resolved `projects` path, which `ProviderTurnStartService.ts` cuts out of it for the
  transfer, so a change to that key's format breaks both.
- `provider/Drivers/ClaudeSessionHistory.ts` copies the complete native session
  transcript and its auxiliary directory into the destination account's projects
  tree. `ProviderTurnStartService.ts` transfers from the last account that
  actually ran that native conversation (`lastNativeHistoryInstance` in
  `ProviderSessionTransitionPolicy.ts`: the latest settled attempt with a
  delivered prompt, earlier attempts of the same run included), then resumes the same native ID.
  Transfers preserve unrelated sessions and atomically publish the transcript.
  A missing or unreadable source fails the switch instead of sending a portable
  handoff. Switching back copies the updated native history back in full. Accounts
  with the same continuation key share a tree, so nothing is transferred.
- `Orchestrator.ts` plans a queued run's switch from the active provider
  thread's instance whenever they differ (upstream's `activeProviderDiffers`). Upstream does this only for monitor
  updates (`followsCurrentConversation`), so a message queued after the picker
  moved to another account would skip the native transfer. The fork uses
  `activeProviderDiffers` where upstream uses `switchFromActiveProvider`.

Upstream refuses `thread.model-selection.set` across instances while a run is
active (#22755), so a switch made mid-run reaches the server only through the
queued message's own selection; the fork's story test
(`apps/server/stories/claude-account-switch.story.ts`, which also covers a missing source
transcript) sends it that way. The detach of background work below has no test:
upstream's story stub adapter reports no background work.

A user's message that switches accounts (a `restart_and_resume` to another
instance) ends the replaced session's background work instead of refusing the send
or holding the queue as upstream does. `Orchestrator.ts` detaches the busy session
and records what it ended on the new run (`accountSwitchStoppedBackgroundWork`,
listed by `sessionBackgroundWork` in `RestartBackgroundNote.ts`).
`ProviderTurnStartService.ts` prepends a note to that run's prompt so the agent
restarts what it still needs. The send rebinds the provider-thread row before the
detach runs, so the detach effect carries the rows bound at dispatch
(`providerThreadIds`) and `ProviderSessionManager.ts` releases those too. Agent
and provider messages, hand-offs to another provider, and fresh runs keep
upstream's behavior. Upstream's busy-session check (#45373) lets a portable
hand-off proceed but still refuses `restart_and_resume`; the fork's detach runs
before it. Drop this
once upstream lets an instance switch end background work.

`docs/user/providers-claude.md` describes the switch, since upstream's text there is wrong for it.

Sharing a transcript tree through symlinks avoids copying. Distinct directories
are supported without changing their links or account credentials. Claude ↔
Codex switches still use upstream's portable handoff.

**On conflict:** preserve full native continuation across Claude account config
directories. Retire the transfer only when upstream supports equivalent history
preservation; provider-name equality alone is insufficient without making the
native transcript available to the destination account.

Upstream now scans every configured Claude, Codex, and Grok instance for usage
history and collapses aliased homes. That behavior is no longer fork-owned.

### Composer: warning when the thread's account is nearly spent

Upstream offers Usage → Limits and a recovery banner after a usage-limit failure,
but no proactive warning before exhaustion. This warns in the thread at 95% of
a session or weekly window, with a button that switches to another account.

- `apps/web/src/components/usage/limitWarning.ts` and its test
- `apps/web/src/components/usage/useLimitWarningBanner.tsx` builds the banner
- `apps/web/src/components/ChatView.tsx`: calls the hook and stacks the banner
  first in `composerBannerItems`
- `apps/web/src/components/chat/useComposerSelection.ts`: upstream's
  `onProviderModelSelect` takes `modelOptions`, since a pick on another account
  otherwise takes the options last used there; tested in
  `apps/web/src/components/usage/useLimitWarningBanner.browser.test.tsx`

The web/desktop warning follows the composer's selected account and model. It reads
the pick itself: ChatView's `activeProviderInstanceId` keeps a started thread on
accounts with the same continuation key, while the composer accepts any account.
Model-specific windows only warn for that model; shared windows always apply.
Antigravity buckets are matched by family: Gemini models read the Gemini
buckets, everything else the shared Claude and GPT ones.
The banner names other accounts with quota, ranked by their tightest applicable
window, or says when every reported account is exhausted. Missing or failed
reads remain unknown, and a passed reset needs fresh data before it counts as
available. Comparisons use providers and hubs in the thread's environment.
Reads the existing config stream without extra requests, and re-renders when a
reported window resets (`useNowAfterDeadlines`) instead of every minute. Dismissals lapse on
rollover and when usage reaches 100%.

"Switch to …" picks the best-ranked account the model picker would accept: a
local login that is signed in and enabled for the project, offers the selected
model, and has more left than the current account (so two nearly spent accounts
do not offer each other in turn). A hub's reading counts for a login only while the
login's own reading is not spent, since the hub may have read another workspace of that
email. It changes only the composer's account, keeping model and options, and sends
nothing. Like any pick in the model picker, it is remembered for new threads. It is
absent for a multi-model draft, a
connection that cannot change threads, or a thread that cannot move to another
instance, and disabled during a send. A click while the composer's Resume is in
flight does nothing. When the next message on the new account will end the session's
background work ("Claude multi-account support"), its tooltip says so. Background
commands started by a turn that is still running are not counted, because the
client lists them as that turn's own work. Upstream's picker gives no such warning.

After a usage-limit failure, upstream's recovery banner sits above this one.
Switching removes only this one; the recovery banner stays until the next run
starts. The two kinds of Resume use different accounts:

- The composer's Resume button sends the composer's selection, so it continues on
  the account just picked.
- The recovery banner's "Resume at reset" and "Resume now" are dispatched by the
  server (`UsageLimitRecoveryWorker.ts`) on the thread's stored account. A pick of
  another account is stored only when a message or the composer's Resume is sent
  (`useApplyThreadModelPick.ts`), so until then they run on the old account.

**On conflict:** retain model filtering and account availability on top of an
upstream warning if it lacks them; compare before retiring this implementation.

### Safeguard refusals continue on a fallback model

A Claude turn its safeguards refuse otherwise ends failed, or drops to an older Claude model
when Claude Code's `switchModelsOnFlag` allows it. With `refusalFallbackModelSelection` set
(null by default), the thread continues on that model, on any provider, through upstream's
portable handoff.

- `ClaudeAdapter.ts` codes a turn failure as `MODEL_REFUSAL_ERROR_CODE` when the last root
  assistant message has `stop_reason: "refusal"`; `ClaudeQueryFake.ts` can fake one. Upstream
  reads only the result's stop reason (#69044). The constant is upstream's code, `refusal`, so
  its workflow steps recognise both. ACP agents report it too, so `refusalFallbackEffects`
  accepts only Claude's, and no usage limit.
- `RefusalFallback.ts`: a refused run commits a `provider-runtime.continue` effect
  (`refusalFallback: true`) with its failure, under the restart continuation's effect id, and
  the run that takes over carries `restartContinuationOfRunId` and `refusalFallback`. Upstream's
  waiters, delegated tasks, scheduled outcomes, Stop and crash recovery therefore follow it as
  they do a restart, and a start the new provider never accepted is retried with the same
  prompt. It declines after a Stop, for a run with its own context, for `/compact`, and when
  the fallback model itself refused.
- `Orchestrator.ts`: the continuation guard's `refusalFallback` branch (also declines when the
  thread's model changed), which moves messages queued for the refused model and unread steers
  to the fallback; `runAwaitingRefusalFallback` keeps the queue and new sends behind a pending
  fallback; Stop reaches any failed run that still awaits a continuation
- `RestartBackgroundNote.ts`: `delegatedTaskRuns` follows restart continuations of a task's wakes
- `RestartContinuation.ts`, `ProviderRuntimeRecoveryService.ts`: startup recovery continues a
  fallback cut off before its provider opened
- `EffectOutbox.ts`, `EffectWorker.ts` and `RunExecutionService.ts` carry the effect
- `PullRequestWatchReactor.test.ts` waits for the stored wake: the fallback check in
  `dispatchMessage` shifts where Effect's automatic yield lands, so the clock can advance first
- Known gap: a refusal in the same turn after Claude Code's own model switch does not fall back
- `stories/RefusalFallback.story.ts`; `testkit/story/Runner.ts` accepts the setting
- the setting's row in `policy/fixtures/current.json`; `RefusalFallbackRow.tsx` in Settings →
  Providers → Advanced, with a settings-search entry. Mobile has no row; it follows the server.

**On conflict:** keep it on upstream's restart continuation path. Retire it if upstream adds a
refusal fallback that can cross providers.

### Model picker: remaining quota

Web, desktop, and mobile model rows show remaining weekly quota. Fable uses its
own bucket; other Claude models use the shared weekly allowance. Claude account
selectors show session quota separately. Codex model rows show weekly quota,
with no session figure in the account selector. Low balances use warning text;
expired or failed readings with an existing quota window show an unknown balance
until refreshed. Missing or unsupported windows show no quota label.

The picker uses the environment's existing provider snapshots, including in
Settings and new-thread pickers. Selection and formatting live in
`packages/shared/src/modelPickerQuota.ts` so clients agree. On mobile the
quota text and the `quota` row prop live in upstream's
`ThreadSettingsRows.shared.tsx`, and the session figure sits in the sheet's
provider section header.

**On conflict:** compare quota selection and account placement before replacing
this with upstream's picker. Retire the helper when upstream covers both clients.

### New threads: pick the account by usage limits

A new thread on web, desktop, or mobile moves its default selection (project
default, carried selection, or sticky last pick) to the same-driver account with
the best usable limits for that model, keeping the model and options. When the
selection's account hides its model, the model kept is the one Settings and the composer
show in its place, and an account that hides the kept model is skipped. An explicit
composer pick wins, and the auto pick is never written as the sticky selection.
`delegate_task` and `create_threads` targets without a `providerInstanceId` pick
the same way among accounts of the target driver (the parent's when none is given),
keeping the parent's model and options when the driver matches. Existing threads are
unchanged, and scheduled tasks leave their account only when it cannot run ("Scheduled
tasks: another account when one cannot run"). Upstream starts new threads on the default account
and child threads on the parent's account.

- `packages/shared/src/providerAccountPick.ts` and its test: the ranking heuristic,
  plus the model-scope helpers and 95% threshold the composer warning now imports.
  Antigravity's Gemini Argon and Carbon buckets apply only to their own models,
  matching upstream's separate metering.
- `packages/client-runtime/src/newThreadAccount.ts` and its test: candidate
  filtering (same driver, enabled for the project, available, signed in, shows the model)
- `apps/web/src/lib/newThreadAccount.ts`, called after the defaults in
  `hooks/useHandleNewThread.ts` and at the end of upstream's
  `lib/seedDraftModelSelection.ts`, which reseeds a draft moved to another
  project or machine (hero headline, draft environment routing, add-to-machine)
- `apps/mobile/src/features/threads/new-task-flow-provider.tsx`: derives
  `selectedModel` through the same helper when the draft has no explicit pick
- `autoPickProviderAccount` server setting (default on) in `packages/contracts/src/settings.ts`, with
  a row in upstream's managed-policy baseline (`policy/fixtures/current.json`);
  the toggle is `AutoPickProviderAccountRow` in Settings → Providers → Advanced, with a
  settings-search entry. Mobile has no toggle; it follows the server setting.
- `apps/server/src/mcp/OrchestratorMcpService.ts`: `pickAccountByLimits`, called at the
  top of `resolveTarget` (an Antigravity model with a thinking suffix matches its base
  model), and `inheritsSelection` covering a picked same-driver account;
  tested in `OrchestratorMcpService.test.ts` ("delegation with … by usage limits")

Upstream's `fallbackModelSelection` setting (#26164) swaps an exhausted default
for one configured fallback model, on any driver. Both run: upstream's
`resolveNewThreadModelSelection` first, then the fork's pick on its result, so a
fallback lands on the best account of the fallback's driver. With no fallback
configured (the default) upstream's step changes nothing.

**On conflict:** keep the call after upstream's default and fallback resolution
in each new-thread path, and keep the pick ahead of upstream's driver-only
fallback in `resolveTarget`. If upstream adds account ranking for new or child
threads, keep its ranking and re-apply what this one adds (per-model buckets,
the 95% threshold) on top of it.

### Limits bars: short names

Upstream prints the full instance name on each bar, so each row repeats the
heading's own word.

- `apps/web/src/components/usage/accountName.ts` and its test
- `apps/web/src/components/usage/UsageLimitsPooled.tsx`: the `shortAccountName`
  call in `AccountName`

Popover titles and aria-labels keep the full name, which is read without the
heading for context. Per-instance bar colours were retired on 2026-11-01 when
upstream painted each bar with its account's accent colour (#24630).

### Pull request assignees (GitHub)

An **Assignees** row under Reviewers on the pull request summary: who is assigned,
and a menu to assign or unassign anyone GitHub counts assignable. Upstream reads and
changes reviewers and labels but not assignees.

It follows upstream's label feature layer for layer: an optional `assignees`
capability and viewer permission (triage access), an optional `assignees` list on
`PullRequestDetail`, two RPCs (`pullRequests.assigneeCandidates`,
`pullRequests.setAssignees`), optional provider methods, and a cache update in
`client-runtime`. The GraphQL side is an `assignees` selection on upstream's
`PullRequestCoreFieldsBase` fragment and an `AssigneeCandidates` query, both in
`pullRequestReads.graphql`; regenerate `pullRequestReads.graphql.ts` with
`vp run generate` in that package after a conflict there. `setAssignees` needs `source-control:write`, declared beside
`setLabels` in `clientRpcPermissions.ts`, and a session without it sees the
menu disabled like the label menu (`usePullRequestDetail.ts`). A successful edit patches every
loaded detail (`loadedDetails`), since the page reads the strict one. Only the GitHub provider implements it; assignees ride upstream's
core GraphQL detail query, so the detail costs no extra request. The UI lives in the
fork-owned `PullRequestAssignees.tsx`, which sends picks once when the menu closes through
upstream's `pull-request-selection` draft, as the reviewer and label pickers do;
`PullRequestSummaryTab.tsx` only mounts it.
There is no mobile assignee UI or agent MCP tool. GitHub can return success
without applying an assignment; preserve the API's check of the returned assignees.

**On conflict:** the edits to upstream files are additions next to the label code, so
keep both sides. If upstream ships assignees, take theirs and delete this.

### Chat: stop-hook follow-ups

A Claude stop hook appends a self-check reply after the real final response, in
the same turn. Upstream marks the hook with a "Stop hook asked Claude to
continue" notification (#27747) but still treats the last assistant message of a
turn as its answer and folds everything before it under "Worked for ...", which
hides the final response. The fork leaves such turns unfolded:

- `MessagesTimeline.logic.ts` (web) and `packages/client-runtime/src/work-log/threadFeed.ts`
  (mobile): a run with a notice or notification whose text starts with "Stop hook"
  does not fold (Claude's notification, Codex's `Stop hook feedback` system
  notice). Web checks before the notification starts a new response. Web also
  keeps the older `Self-check` reply-text match for turns recorded before either
  existed.

Upstream's #47146 keeps "real" replies visible inside a fold
(`turnFoldReplies.ts`), but both fork fold tests still fail on its code alone
(checked 2026-12-06), so the checks stay on top of it.

Do not rely on the reply text alone: Claude does not always open its follow-up
with "Self-check", and turns that didn't were folded.

**On conflict:** keep both fold checks, with their tests ("keeps turns with a
stop-hook self-check fully expanded", "keeps a response with a stop-hook
follow-up unfolded"). Retire them only once those fold tests pass on upstream's
code without the fork's checks.

### Chat: stop one command

Upstream's Stop ends the whole turn, pauses the queue and ends all background work. Its
narrower stops cover a subagent, a Claude workflow and an agent's dev server, not a
command the agent waits on. The fork adds a **Stop** on each running command row and on
each command or monitor in the background work details, which ends that command and
leaves the turn and the queue alone. Details therefore stays offered for a single
command, where upstream hides it as a repeat of the line.

- Contracts and RPC: `orchestration.stopCommand`, beside upstream's `stopWorkflow` in
  every list that names it. `ThreadManagementService.stopCommand` finds the session that
  runs the item, walking up from a native subagent's thread to its parent.
- `ProviderAdapter.ts`: optional `stopCommand`, implemented for Claude and Codex only.
  Cursor and OpenCode can end just their background shells (upstream's `stopTask`), so
  their rows get no button; `COMMAND_STOP_DRIVERS` in `client-runtime`'s `itemDetail.ts`
  lists the drivers that do.
- `ClaudeAdapter.ts`: uses the SDK's `stopTask`, which also ends foreground commands once
  Claude has registered them (about three seconds in). The result says only `[killed]`,
  so a `PostToolUseFailure` hook adds that the user did it. A stopped background task
  never wakes Claude, so its wake eligibility is dropped, or the thread would wait forever.
- `CodexAdapter.ts`: terminates the command's terminal and reuses upstream's
  `userStoppedCommandItemIds`, so the exit wakes nobody and shows as stopped, not failed.
  Codex is not told who ended the command.
- `StopCommandButton.tsx`, rendered by `TimelineWorkEntryRow.tsx`,
  `TimelineWorkGroupRows.tsx` (the live row) and `BackgroundWorkDetails.tsx`
- Tests: "stops one ... command" in the Claude and Codex adapter tests

No MCP tool: agents have their own way to stop what they started.

**On conflict:** keep the fork's calls beside upstream's `stopWorkflow` and `stopTask`.
Retire it if upstream lets a user stop a single foreground command.

### Delegation: Stop hook results

Codex correlates a blocked `stop` notification with the injected `hookPrompt`
before opening a Stop hook round, and the flush there discards replies a later
answer superseded, by the same rule as upstream's turn completion
(`latestAgentMessageId`). Its redundant-final text check resets at that
boundary. Completed native item IDs still suppress replays. Claude's Stop hook
boundary is upstream's notification item, which the fork gives an optional
`continuation` (contracts) with the hook's question, so result reads load `notification`
items (`SUBAGENT_RESULT_ITEMS`, also used by upstream's workflow agent threads); a goal evaluator check that
follows a hook round adds a `goal_evaluator` system notice, since upstream emits
nothing for it. Codex persists its boundary on a system notice. The selector
(`continuationOf`) reads `continuation` from either.

The selector chooses the last provider turn with a reply before comparing item
ordinals, which can overlap across turns. In that turn, it uses item start times
from the child host to compare accepted steers with provider output and breaks
ties using projection insertion order. The report
is the final response before the first Stop hook. A new hook or goal evaluator
boundary closes the current round. Claude joins text blocks by native response
ID and records tool-use response IDs alongside the last tool ordinal. A snapshot
with a tool-use stop reason can include progress text after the tool item.

**Stop hook follow-up** lists retained rounds newest first. A short **Hook asked**
line precedes each answer when the provider supplied a question. Questions and
answers share a 4 KiB UTF-8 limit, with an omission note when needed. A failed or
interrupted run keeps its effective outcome and includes the report as partial
work, plus any completed hook answer. Upstream's provider stop reason
(`withStopNotice`) ends the result as it does any other.

When the question follows more than 240 UTF-8 bytes of setup, **Hook asked**
shows only the setup; the notification's `detail` keeps the full feedback.

One labelled string serves the parent notification and the existing `summary`
and `latestTerminalSummary` fields. Separate result fields would require every
consumer to render both. A transcript would repeat progress, and a pointer alone
would leave the parent to find the report. The stored report offset lets the
wake prioritize the report within its 16,000-byte allowance. Upstream's open-question
opening (`openQuestionsText`) goes in front of it, outside the allowance, in
`Orchestrator.ts`'s `delegatedCompletionWakeText`. The allowance reserves space
for the `task_status` pointer and marks any cut at a UTF-8 boundary.
`task_status` provides the full report and acknowledges results whose source
items span multiple transcript pages. An activity page can acknowledge a result
only when it includes its source messages and any retained hook questions.

For linked delegation, the child host selects the result using the effective run
outcome. The existing settled wait carries report item IDs and the bounded
appendix. The parent reads the selected blocks through the existing paginated item
read. Failed and multipart results use a separate response field so older peers
can still read failures from activity. The exact legacy Stop hook notice
remains a boundary for results pending at upgrade.

**On conflict:** keep provider classification at the prompt handlers, preserve
the typed boundaries and native response IDs at projection, and keep selection
and formatting shared between local and linked results. Check upstream changes
to provider Stop events, Codex final-answer deduplication, and linked wait
metadata against the regression fixtures. `apps/server/stories/stop-hook-delegated-result.story.ts` covers
the wake's report cut.

### Chat: fork from a user message

Upstream forks only after an assistant response. A **Fork from here** button on
a user message forks after the run before it and leaves the message's text in
the new thread's composer, to resend or edit it. It rides upstream's
`thread.fork`; nothing server-side is fork-owned.

- `apps/web/src/components/chat/userMessageFork.ts` and its test map each run's
  starting message to the forkable run before it
- `TimelineUserMessageRow.tsx`: `ForkUserMessageButton` in upstream's
  `messageActions`; `MessagesTimeline.tsx` and `timelineRowContext.ts`: the
  `userMessageForkSources` prop and an optional `prompt` on upstream's `onForkFromRun`
- `ChatView.tsx` computes the sources from the projection's runs and passes them
  alongside upstream's `onForkFromRun`;
  `useTimelineRewind.ts` sets the forked thread's draft before navigating

A thread's first message has no run before it, so it gets no button. A message
sent after a completed `/compact` run forks before that run, because Claude
records no reply there to fork at.
The restored draft contains message text with context-reference labels;
attachments and structured context references are not copied.

**On conflict:** keep the button beside upstream's fork-from-response. Retire it
if upstream adds forking before a user message.

### File picker: open an absolute path

Upstream's file picker (`filePicker.toggle`) only searches the active project's
index. Typing or pasting an absolute path offers that path as the single result,
which opens it in the read-only host-file preview upstream already uses for
absolute chat links, from any project.

- `ProjectFilePicker.logic.ts`: `hostFilePathFromQuery` and its test
- `ProjectFilePicker.tsx`: the `host-file` result group; the index search runs
  with an empty query while the input holds an absolute path

**On conflict:** re-apply the result group on upstream's picker. Retire it if
upstream's picker opens absolute paths.

### Composer: compacting a stale Claude thread is opt-in

Upstream's Compact chip (shown after Claude's prompt cache expires on a 100k+
token thread) is on by default, so Enter and the send button run `/compact`
before the message. Taufeeque wants a normal send by default. The chip is a
one-click "compact, then send" button instead of a toggle; Enter and the send
button always keep full history. On an empty draft the chip stays enabled and
runs upstream's standalone `/compact` (`compactThreadContext`).

- `ComposerPrimaryActions.tsx`: the chip calls `onCompactAndSendMessage` and
  keeps upstream's narrow-composer layout; the send button no longer changes
  label or tooltip for compaction
- `ChatComposer.tsx`: `handleCompactAndSendMessage` passes `compactFirst` in
  `submitComposer`'s options to `onSend`, via `ComposerFooterControls.tsx`; the
  mobile collapsed send button sends
- `useComposerSend.ts`: `onSend` takes `compactFirst` and hands it to
  `planComposerTurn` (`ChatView.logic.ts`); `ChatView.tsx` no longer keeps the
  per-thread full-history toggle state
- `docs/user/providers-claude.md`: the chip's description

`submitComposer` also forwards `compactFirst` through `submitComposerRef` and
upstream's detached send, so a chip click during dictation still compacts once
the transcript lands. Upstream's
`/clear` wins over the chip: an armed fresh session never compacts. This is web
and desktop only. Upstream's mobile composer has its own chip, on by default:
an eligible send compacts first unless the chip is tapped (#36872).
Upstream's web chip became a keep-full-history toggle that still compacts by
default (`keepFullHistory`, 2026-12); the fork drops that toggle for its
one-click button.

**On conflict:** keep upstream's offer conditions (`shouldOfferResumeCompaction`)
and re-apply the opt-in wiring. Retire it if upstream makes plain send the
default.

### Composer: context window circle

Upstream removed the composer's context window circle in #33131 and moved
context usage to the thread details card. Taufeeque wants the circle back. It
shows whenever the provider reports usage, with no setting, and its hover card
offers **Compact context** when the provider has `/compact`.

- `ContextWindowMeter.tsx`: upstream's deleted meter, restored without the model
  name and disabled-reason text
- `ComposerFooterControls.tsx`: `ComposerFooterPrimaryActions` renders the
  meter, or a placeholder while thread detail loads
- `ChatComposer.tsx`: passes the snapshot, placeholder flag and
  `compactThreadContext`; `compaction.logic.ts` exports
  `providerSupportsManualCompaction` for it
- `ChatView.tsx`: passes `activeContextWindow` and the loading flag

**On conflict:** re-apply the props on upstream's footer. Retire it if upstream
brings back a composer context indicator.

### Temporary worktree branches use the branch-name prefix

Upstream names worktree branches `t3/<hex>` and only applies the
`branchNamePrefix` setting when the background rename lands, so a failed
rename leaves a `t3/` branch. The fork names temporary branches under the same
prefix (`tf-c/<hex>`), still recognising upstream's `t3` and legacy shapes.

- `packages/shared/src/git.ts`: optional `branchNamePrefix` on
  `buildTemporaryWorktreeBranchName`, `flattenTemporaryWorktreeBranchName`, and
  `isTemporaryWorktreeBranch`, plus `temporaryWorktreeBranchPrefix`
- `apps/server/src/orchestration-v2/ThreadLaunchService.ts` passes the project's
  `branchNamePrefix`, and upstream's `TaskFolders.create` reads it to flatten a
  temporary name nested under an existing prefix branch

Mobile still sends `t3/<hex>` names, which the server recognises and renames.
Upstream formats the temporary name itself in static mode (from its prefix,
#35718) and custom mode (bare hex, #54288); the fork's prefix covers the default
generated mode, and a failed settings read falls back to `t3/<hex>` as upstream does.

**On conflict:** re-apply the optional parameter. Retire it once upstream
names temporary branches from its prefix setting.

### Database migration ledger

The retired sidebar search left migration ID 50, `ProjectionThreadSearchUnits`,
in installed databases. Keep that migration and its unused table. Upstream's
migrations from ID 50 onward run one ID later here (`OrchestrationV2` is 56).
Preserve every released ID/name pair; renumbering would make a later schema change look
already applied.

`Migrations.ts` keeps upstream's table and numbers, and `forkMigrationIds.ts` adds the fork's
row and converts the rest. Take upstream's rows as they come, with upstream's numbers, also in
`LONG_MIGRATION_IDS` and the prefetch check in `runMigrations`, which already convert. A new
constant that upstream names outside those needs `forkMigrationId` around it, as
`LATEST_DEADLINE_BREAKING_MIGRATION_ID` and `FIRST_V2_MIGRATION_ID` have. Tests name recorded IDs, one higher than upstream's copy
from 50 on, so shift the IDs in upstream's new migration tests, including the dev-database one.
`Migrations.test.ts` checks every migration file against the ID it is recorded under.

`scripts/fixtures/desktop-launch/statev2.sqlite` carries the fork's ledger too, with
migration 50's tables added, and `Migrations.test.ts` upgrades it. If upstream replaces
the fixture, redo that: shift its IDs from 50 up by one and add the row and tables.

`reconcileV2PreviewMigration` only matches an `OrchestrationV2` row at 53 or 54,
which the fork's ledger does not use. Likewise `migrate-dev-db.ts`'s
`forgetPeerLinksPreviewHistory` only matches peer-links preview rows at 68-70,
where the fork has `WebhookDedupe` onward. Both upstream fixture tests are
removed; the implementations remain upstream-owned. Upstream's
`checkMigrationHistory` refuses to start on a ledger whose names differ from the
manifest, so a wrong shift stops the app instead of warning: before promoting a
ledger change, compare the manifest with a copy of the live `statev2.sqlite`.

**On conflict:** take upstream's rows and keep the calls into `forkMigrationIds.ts`. Retiring a feature does not retire its applied migration.

### Monthly spend amounts

`claudeUsageLimits.ts` labels upstream's "Monthly spend" window with the amounts
it already reads, such as "Monthly spend · $46.31 of $500", so every client that
shows a window label shows the spend without a contract change.

**On conflict:** keep upstream's parsing and re-apply the label. Retire this
once upstream shows the amounts itself.

### Pull requests from forks and submodules

Upstream lists one repository per project, the canonical one (`upstream`, else
`origin`). A fork checkout then lists the original project's pull requests
instead of the fork's, and a submodule's pull requests never show. The fork
lists the fork (upstream's `RepositoryIdentity.origin`) in place of the
canonical repository, and adds one entry per initialized direct
submodule. Project grouping still uses the canonical identity.

- `RepositoryIdentityResolver.ts`: `changeRequestRepositoryIdentity` rebuilds
  an identity on its `origin` remote, keeping the origin's key, which upstream
  resolves through SSH host aliases; `resolveSubmodules` reads the top-level
  `.gitmodules` and keeps paths whose own checkout lies below the project's.
  `resolveSubmodules` is optional so upstream's test stubs of the resolver need no
  edit; `PullRequestServiceHarness.ts` takes one for the fork's tests.
- `PullRequestService.ts`: `repositoryCheckouts` expands each project into its
  checkouts in upstream's `readWorkspaceProjects`, after the tracked-folder
  expansion for multi-repository projects (#44399), so tracked folders get the
  fork identity too, and before `resolveRemoteHosts`. A checkout with a
  `trackedRepository` also indexes that repository, so a turn there refreshes
  its upstream's pull requests in other clones. Each `SupportedProject.project` is the
  project shell with that checkout's `workspaceRoot` and identity, so every
  provider call and `detail.workspaceRoot` already run in the submodule.
  `requireProject` picks the project's entry for the requested repository
  rather than `supported[0]`, and its host fallback prefers the requested
  project, so a fork project's canonical pull requests stay on it.
  `checkout` exposes the shell to the review guide. Each
  checkout (root, tracked folder or submodule) carries the repository it tracks
  (`trackedRepository`, read before `changeRequestRepositoryIdentity`), so
  `requireProject` routes that repository's change requests to the checkout itself.
- `PullRequestReviewGuideService.ts`: writes from `checkout`'s directory. At
  the project root upstream's `ownPullRequestRepositories` (#39601) accepts the
  canonical repository and its `origin` fork; a submodule's checkout passes its
  own identity instead.
- Web `PullRequestDetailPanel.tsx`: a submodule pull request (the server sets
  `PullRequestDetail.submodule` for submodule checkouts) checks out in
  `detail.workspaceRoot` and offers no other environment; it passes
  `keepsThreadBranch` to upstream's `prepareDraftCheckout`
  (`usePullRequestActions.ts`), so a local checkout leaves the thread's branch
  alone. Checkout waits for the detail, since only it carries the checkout root.
  `pullRequestRepositoryKey` in `packages/client-runtime/src/pullRequestListMerge.ts`
  (web and mobile lists) and mobile `pullRequestEnvironmentFallback.ts` match projects
  by the fork key.
  Mobile `usePullRequestThreads.ts` refuses to start work on a pull request
  whose detail has `submodule` set, because its outbox checks out in the
  project root.

**On conflict:** keep upstream's listing and re-apply `repositoryCheckouts`,
the `requireProject` lookup, and the shell override. If upstream lists forks or
submodules itself, take its listing and keep only what it lacks.

### Desktop: secondary windows

Upstream's desktop app has one app window, plus Labs thread pop-outs (#49694,
off by default) that the main page draws into. The fork opens full secondary app
windows: File → New Window (`CmdOrCtrl+Alt+Shift+N`, since `mod+shift+n` is
`chat.newLocal`) duplicates the focused window's route, and the thread menus'
"Open in new window" opens that thread. The sidebar menu, where upstream offers
"Pop out into window", shows it only while Labs pop-outs are off
(`canOpenInNewWindow && !canPopout` in `threadActionMenu.logic.ts`); the chat
header menu and command palette have no pop-out entry and always show it. Only the
main window draws pop-outs (`threadPopoutsSupported` in `threadPopoutStore.ts`),
since the desktop app keys pop-outs by a per-page counter that two pages would
reuse. A secondary window's reload still must not close main's pop-outs, so each
app window closes only its own (`ownThreadPopouts` in `DesktopWindow.ts`).
Upstream's keep-running-in-tray close handler hides only main; a secondary window closes.

- `DesktopWindow.ts`: `openWindow` calls `createWindow` with a route. A
  secondary window cascades from the focused one, loads `#<route>`, skips
  saved bounds, the tray close handler and `previewManager.setMainWindow`, and refuses webviews.
  Upstream's origin-header policy (#41092) is one listener per session, so main
  installs it and `RemoteRequestHeaders.ts` also strips requests from the
  `secondaryWebContentsIds` main passes. Closing main leaves the listener in
  place while a secondary is open, and a recreated main replaces it.
  `zoomMain` and `runMainContentsCommand` act on `ElectronWindow.focusedApp`, and the
  wake-from-sleep event goes to every window, not only main.
- `ElectronWindow.ts`: `addSecondary`, `focusedApp` and `appWindowFor` track app
  windows apart from popups, and `currentMainOrFirst` skips secondaries (as well
  as upstream's auxiliary windows) so a
  closed main is recreated (Dock click or New Window) instead of a secondary
  standing in for it. `ipc/methods/window.ts` uses `appWindowFor` for
  `pasteAsText`, `readMedia`, `revealWindow`, `syncHtmlFullscreen` and the new `openWindow`.
- `ipc/DesktopIpc.ts`: upstream's trusted-sender guard accepts any app window's
  main frame (`appWindowFor`), not only main's, and `createWindow` registers a
  secondary with `addSecondary` before loading it, as upstream does with
  `setMain`. Preview guests stay rejected.
- `preload.ts`: a secondary window (`SECONDARY_WINDOW_ARGUMENT`) gets the bridge
  without `preview`, `webLinks` and `appActivation` (optional in `DesktopBridge`
  for that reason), which the main process ties
  to the main window, and with `secondaryWindow: true`. The web then treats it
  like a browser client: the panel uses the server browser.
- Web: `ElectronBrowserHost`, `rendersServerTabNatively` and
  `useDesktopHostedPreviewSessions` check `isPreviewSupportedInRuntime()`
  instead of `isElectron`; a tab main hosts shows upstream's "open in the
  desktop app" placeholder. In secondary windows `ThreadNotificationCoordinator`
  reads the notification mode as `"off"` (in-app toasts only),
  `setNotificationBadge` is a no-op, and guide notifications do not start, so
  sound, OS alerts and the dock badge come from main alone.
  `scripts/verify-preload-bundle.mjs` stubs `process.argv` for the preload.

**On conflict:** keep the `isSecondary` branches in `createWindow` and the
preload split. Retire "Open in new window" if upstream's pop-outs leave Labs and
are on by default. If upstream adds full multi-window support, take it and keep
only what it lacks (duplicating the focused route, per-window bridge limits).

### Telemetry is opt-in

Upstream sends product analytics at the **Minimal** level unless the user picks
**Off** (#56412). The fork defaults the level to Off, so a fresh install, shell or
devbox server never sends events until someone picks a level in Settings or sets
`T3CODE_TELEMETRY_TIER` or `T3CODE_TELEMETRY_ENABLED=true`.

- `packages/contracts/src/settings.ts`: `DEFAULT_TELEMETRY_TIER` is `"off"`. Server
  analytics, relay tracing and the desktop and web clients all read it.
- `cloud/publicConfig.ts` and the desktop's `installRelayTelemetryEnabled` read only the
  environment's opt-out, so they pass Minimal; otherwise a level picked in Settings
  could never start relay traces. The saved level is still checked before each send.
- `serverSettings.ts` keeps a chosen Off in `settings.json` although it equals the
  default, since the official app shares that file and reads a missing level as Minimal.
- Upstream's tests that assume Minimal pass a level or expect Off
  (`AnalyticsService.test.ts`, `otelEnvironment.test.ts`, `relayTracing.test.ts`,
  `serverSettings.test.ts`).
- `docs/user/telemetry.md` names Off as the default, and the onboarding
  `WelcomePage.tsx` telemetry notice says usage data is sent only after opting in.

On 2026-12-22 upstream's levels replaced the fork's own opt-in checks in
`AnalyticsService.ts` and `otelEnvironment.ts`.

**On conflict:** take upstream's code and re-apply the one default.

### An agent archiving its own thread: delegated tasks

Upstream defers an agent's archive of its own thread to turn end (#63822) and retries
while other work holds it. A running delegated task also blocks archiving and can end
without a run or provider-thread update, which would leave the thread unarchived, so
`closeAfterRun` in `ThreadManagementService.ts` also retries on `subagent.updated`.
Upstream's #65786 retries on turn items, but only after a Stop, so it does not cover a
delegated task that finishes by itself.

**On conflict:** keep that one event type. Retire it once upstream's wait covers
delegated tasks.

### Chat: highlighted phrases in agent replies

Long replies hide the parts that need Taufeeque: a decision, a question, or a
claim that something was pushed or deployed. Agent replies tint phrases from a
per-device rule list, each rule with its own color.

- `packages/contracts/src/chatHighlights.ts` (with its subpath in that package's `exports`): the rule schema, its 50-rule bound,
  and the default rules mined from past replies. Negation guards wrap the whole
  alternation, since a lookbehind before `a|b` guards only `a`.
  `settings.ts` adds the `chatHighlightRules` client setting and its patch key.
- `apps/web/src/components/chat/markdownHighlights.ts` and its test: a greedy
  scan over all rules (earliest start wins, list order breaks ties) and the hast
  transform, which upstream's `wordsHast` runs last, after sanitizing, through an
  optional `highlight` on `WordsHastOptions`. Within a block, text joins across inline
  elements, so `not **pushed**` keeps its negation; code, links, `kbd`, plain
  quotes and block boundaries break it (alerts and insights are highlighted).
  Skill and model-mention tokens are never wrapped, since chips are parsed from
  the rendered text; the plugin finds them with the chip parsers' own matchers
  (`matchInlineSkillTokens`, added to `packages/shared/src/inlineSkills.ts` over
  upstream's `SKILL_MENTION_PATTERN`, and
  `collectComposerModelMentions`). Inline elements are the sanitizer's allowed
  tags (`CHAT_MARKDOWN_ALLOWED_TAGS`, exported from `markdownHast.ts`) minus
  block and skipped ones. Marks and regex searches are capped per block, and
  regex rules with nested repetition are rejected: rules persist and the thread
  renders under the Settings modal, so a catastrophic pattern could otherwise
  lock the app.
  `chatHighlighter` returns one transform per rule configuration, keyed by the
  settings array and then by its enabled rules, and ChatMarkdown's `parseOptions`
  keys its options by that transform, so each configuration has one shared
  renderer and parse cache, and streaming keeps block splitting.
- `ChatMarkdown.tsx` takes `highlightRules` and passes it to `useChatHighlighter.ts`, which
  skips a thread hidden under a modal route (`HiddenThreadContext`); `TimelineAssistantRows.tsx` sets it for
  assistant and sent messages only. `index.css` styles `mark.chat-highlight`.
  `packages/shared/src/markdownClipboard.ts` unwraps highlights (marked by
  `CHAT_HIGHLIGHT_ATTRIBUTE` in contracts) and merges the text they split
  before serializing a copy.
- `apps/web/src/components/settings/ChatHighlightsSettings.tsx`, the Highlights
  section in `ChatSettingsPanel` and Restore defaults (`SettingsPanels.tsx`), its
  settings-search entry, and translations.
- Mobile is not supported: it renders replies through a separate native markdown
  library.

**On conflict:** if upstream adds message highlighting, move the rules onto its
mechanism and keep the per-rule colors and negation guards. A change to `wordsHast` or `parseOptions` only needs the
`highlight` option re-applied.

### Chat: cite a whole block

Answering a reply point by point meant selecting each passage before Cite.
Option/Alt-click on a paragraph, heading, list item, table row or code block
opens upstream's comment box on all of it, and Option/Alt+Enter in the box saves
and opens it on the reply's next block. An empty comment takes its new chip back.

- `apps/web/src/lib/citeBlock.ts` and its test: which block a click means (the
  innermost; a list item stops at whatever is nested in it), and the next block
  after a citation. Both capture through upstream's `captureAssistantTextSelection`,
  whose `selection` parameter is typed as the three members it reads. The anchor's
  `wholeBlock` lines the box up with the start of the block's last line (in a
  table row, its last cell), not with the last word.
- `apps/web/src/components/chat/useCiteBlock.ts`: the click listener and
  `nextBlockCiter`. A `WeakMap` keyed by timeline viewport hands the composer's
  chip that timeline's `onCite`, so `ChatView.tsx` is untouched. That `onCite`
  writes into its own chat's composer, so a chip in a side chat that cites the
  main chat only saves.
- `AssistantSelectionToolbar.tsx` calls the hook. `AssistantCitationCommentEditor.tsx`
  adds `onSubmitAndCiteNext`, its key and the Save tooltip's second string;
  `AssistantCitationChip.tsx` saves or removes the chip and then cites. While it
  steps, `onRestoreFocus` runs before the next chip is inserted and not from
  `finalFocus`: there it would move the caret back behind the older chip, and the
  following chips would land out of order. It and `onRemove` in
  `ComposerPromptEditorTiptap.tsx` take `focusComposer`, since `chain.focus()`
  lands a frame later and would take focus from the next box.
- `ChatView.browser.test.tsx` ("citing a whole block") covers the click, the chip
  order, the empty comment, a reopened chip and the side chat in the whole app.
  Upstream's chip test said Alt+Enter does nothing; the fork's presses a held one.
- Mobile is not supported: both gestures need a mouse or a hardware keyboard.

**On conflict:** take upstream's citing code and re-apply the hook call, the key
and the chip's `onSubmitAndCiteNext`. If upstream changes how the caret returns
after the comment box closes, keep the chip-order test passing. Retire it if
upstream cites whole blocks.

### Desktop: client settings follow edits to their file

Upstream's desktop app reads `client-settings.json` once per renderer and
rewrites the whole file from the renderer's snapshot on every change, so an
outside edit (an agent changing `chatHighlightRules`) was ignored and then
overwritten. The fork picks such edits up while the app runs and keeps them.

- Saves are patches on desktop: `persistence.setClientSettings(settings, patch)`
  (contracts `ipc.ts`) sends only `patch` through `patchClientSettings`, which
  decodes it with `ClientSettingsPatchSchema` (derived from upstream's
  `ClientSettingsSchema` in `settings.ts`, since upstream keeps only the type), and a
  browser still stores `settings` whole. `useSettings.ts` passes the patch it
  applied, or the keys an update changed, and skips an empty one. Upstream joins patches that
  wait behind a slow save, so the save sends the joined patch, not its first part. A whole-object
  save would revert an edit the renderer had not refreshed yet, even one main
  had announced. A patch replaces a whole top-level key, so an outside edit to
  another entry of the same map or list (`favorites`, project overrides) that
  the renderer has not refreshed yet is still lost. Restore defaults
  (`SettingsPanels.tsx`) leaves out device settings already at their default.
- `DesktopClientSettings.ts`: `patch` reads the file, applies the patch, writes
  it through upstream's `writeFileStringAtomically` (#64572), and only then records it as last known. A file that exists but does not
  decode (an editor mid-save) is re-read for up to 300 ms, then the save fails
  and leaves it alone. An empty or NUL-filled file counts as missing, as upstream reads it
  after power loss (#64572), so a writer that truncates before writing gets no such wait. Just before its rename (the helper's `beforeRename`), a save re-reads the file and, if
  it changed, patches the new contents instead (three attempts; the last
  renames regardless, and a write in the moment before the rename is still
  lost). It reports `mergedExternalEdit` when the file held settings it had
  neither written nor announced. Patches and the watcher's read and compare
  share one semaphore.
- `externalChanges` watches the settings path's directory, since writes replace
  the file by rename, plus a link target's directory. Only the settings file's
  own link and its final target directory are watched: retargeting an
  intermediate link in a chain goes unnoticed until the next event. Each
  start arms the watches before its first read, and a synchronous `fs.watch`
  throw is retried like a watch error. It debounces events by
  150 ms, then re-resolves the link (re-arming the target watch) and announces
  settings that differ from the last known ones, seeded when watching starts.
  Invalid, partial and deleted files announce nothing. Watch failures retry
  with a backoff capped at a minute, and a restart compares the file instead of
  seeding, so an edit made meanwhile is announced.
- `ipc/methods/clientSettings.ts`: an announced change and every patch run
  `snapShot.configure` and `applyLanguage` like an in-app save and send
  `CLIENT_SETTINGS_CHANGED_CHANNEL` (`preload.ts`: `onClientSettingsChanged`).
  An announced change or a merging patch goes to every window; an ordinary
  patch skips its sender (`ElectronWindow.sendAllExcept`), whose refresh would
  race its queued saves.
- `useSettings.ts`: hydration subscribes to that event (storage events in a
  browser) before its first read and refreshes once more if one arrived during
  it; the event also retries a hydration that failed. A refresh that finds no
  readable settings retries once after 500 ms.

**On conflict:** if upstream starts watching the file or saving patches, take
theirs and keep only what it lacks (patch saves, own-write suppression, all
windows).

### Full access: no command approval prompts

Full access should not stop a run for a command approval. Two provider checks
still asked anyway.

- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts` (`canUseTool`):
  in bypass mode, with no matching ask rule, allow the CLI's "can't be sure it
  read this command the way the shell will" ask. The CLI uses that wording only
  after its rm detector found no removal in the command, and it fires on syntax
  its parser cannot read, such as zsh's `${(f)…}`. Commands that do contain rm
  keep upstream's automatic refusal. One row in the shell-safety table of
  `ClaudeAdapter.test.ts` covers it. Upstream's #38581 denies the same ask on
  purpose; the fork's allow runs first, and upstream's test row expecting the
  denial is dropped.
- `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts`: upstream's
  #40773 accepts Codex's dangerous-command asks in full access but still asks
  for managed-network commands. The fork drops that exception from upstream's
  condition, so full access accepts every command ask. It keeps upstream's check for
  an explicit `approvalPolicy` or `sandboxPolicy`, which only test harnesses set and
  the Codex replays need; upstream's "full access asks about a
  managed-network command" row expects no ask, and its approval-scope test no
  longer shows that command's prompt.

**On conflict:** keep both as small patches on upstream's handlers. Retire the
Claude one if the SDK starts exposing the CLI's `removalRule`, or upstream allows
unparsed commands in bypass mode. Retire the Codex one if upstream accepts every
command ask in full access.

### Thread details: research hub links

Research threads keep a hub note or study open for the whole session. The
details card lists every one the thread's messages link to, including history
the client has not loaded, so it does not take scrolling to find.

- `apps/server/src/orchestration-v2/ResearchHubLinksQuery.ts` and its test: the
  `orchestration.getResearchHubLinks` read. It matches any host whose URL has
  `project=notes|studies` and a `path`, so `hub.localhost`, loopback ports and
  tailnet hosts all count, and prefers a non-loopback host for a page seen on
  several. `hub://` references are not matched. The same read then asks the hub
  at `HUB_URL` (GET only, 2 seconds at most) for each page's title, last change
  and whether someone else changed it since the user last opened it. Pages match
  by project and path, not host, since the hubs serve copies of the same pages.
  Each hub knows only its own opens, so only a link to this hub (any loopback address, the
  `HUB_URL` origin or the tailnet origin it advertises) gets the mark. A hub that
  is down or lacks the page leaves the link as it was, named by its folder.
- Contracts, RPC registration, auth scope and instrumentation rows beside
  `getNativeChildWork`; the layer in `server.ts`; the handler in `ws.ts`.
- `researchHubLinks` in `packages/client-runtime/src/state/orchestration.ts`.
- `apps/web/src/components/chat/ThreadResearchHubPanel.tsx`, its
  `researchHub` entry in upstream's reorderable `THREAD_DETAILS_BLOCKS`
  (`threadDetailsItems.ts`), its block in `ThreadDetailsPanel.tsx`, and its list
  selector in `ThreadDetailsCard.tsx`. It asks again when shown, when the thread
  settles a message and when its window regains focus, since reading a page in
  the hub sends nothing here.
  Web and desktop only.

**On conflict:** keep the rows next to their `getNativeChildWork` neighbours.

### File menus: Open in research hub

Taufeeque reads Markdown and notes in the hub, so a file's right-click menu opens
its hub page in the system browser, on the tailnet address the hub advertises,
like the links hub agents print. The item always shows, since only the hub knows
which files it has; a file it lacks gets a toast with the hub's reason.

- `getResearchHubFileLink` in `ResearchHubLinksQuery.ts`, with rows beside
  `getResearchHubLinks`. The environment's server asks the hub at `HUB_URL`
  (default `http://127.0.0.1:8700`) for `/api/locate` and `/api/instance`, so a
  remote environment's files open in that machine's hub.
- `apps/web/src/useOpenInResearchHub.ts`, used by `ChatMarkdown.tsx` for
  `MarkdownFileLink.tsx` and by `fileContextMenu.ts` (file browser, diffs,
  workflows). Web and desktop only; inline image menus do not have it.

**On conflict:** keep the item as one entry in upstream's menus.

### Scheduled tasks: missed slots run on wake

Taufeeque's laptop sleeps on battery, so a fixed-time task often comes due while
it sleeps. Upstream drops a slot more than 10 minutes late ("Missed a scheduled
run because the server was not running"); the fork runs it once when the host is
back. A run started in a macOS DarkWake stalls when the Mac sleeps again seconds
later (2026-12-02: three overnight runs died with "Claude sent nothing for 10
minutes"), so timer-driven runs wait for a full wake.

- `apps/server/src/background/HostWake.ts` and its test: `IsFullyAwake`, read
  from `ioreg`'s IOPMrootDomain "System Capabilities" graphics bit on macOS and
  always true elsewhere. Provided to `ScheduledTaskService.layer` in
  `orchestration-v2/runtimeLayer.ts`.
- `runDueTasks` in `ScheduledTaskService.ts`: upstream's missed-slot branch
  (#48502) runs a later slot the server is back in time for and otherwise skips;
  the fork runs the missed slot itself in that case (`currentFixedTimeSlot(...) ?? dueAt`),
  and returns early while `IsFullyAwake` is false. Workflows keep upstream's
  skip. The missed-slot test in `ScheduledTaskService.schedule.test.ts` covers
  both cases.

Webhook deliveries are not gated: they run when they arrive, even in a DarkWake.

**On conflict:** keep the two-line `runDueTasks` change on upstream's loop.
Retire it if upstream catches up missed slots or gates on host wake itself.

### Scheduled tasks: another account when one cannot run

The research hub posts its webhook again every hour while work is waiting, and each
post opens a thread. On 2026-12-19 one signed-out account left ten failed threads.
Before a run starts, the fork re-checks the task's account. If it is signed out or out of
usage limits, the run goes to the same-driver account with the best usable limits;
with none, the run fails on the task and opens no thread. This applies whatever
`autoPickProviderAccount` says, since the pinned account cannot run at all.

- `apps/server/src/scheduledTasks/runAccount.ts` and its test: the choice, and the
  in-memory record of accounts whose last scheduled run failed for sign-in or limits.
  A sign-in revoked early still probes as signed in, so the first run after it fails.
- `ScheduledTaskService.ts`: calls it before both dispatch paths and reports failed
  runs to it. A task bound to a thread moves that thread to the new account, and the
  thread stays there.
- `ClaudeAdapter.ts`: `providerFailureFromResult` gives a sign-in failure the code
  `authentication_failed`; upstream's code is the generic `api_error`.
- `packages/shared/src/providerAccountPick.ts`: `belowPercent`, so an account between 95%
  and 100% is still taken when no other is left.

**On conflict:** keep the two calls around upstream's dispatch. If upstream adds an
account or model fallback for scheduled runs, take it and re-apply only what it lacks.

### Guest links: trusted guests

Taufeeque shares a thread with a colleague to watch an agent while he is away,
so nobody is there to approve each guest message. Upstream always holds a guest
message for the owner; the fork lets the owner pick, per link, that messages run
as they arrive. Access stays one thread, in the guest's browser.

- Contracts: optional `autoSend` on `ThreadGuestShare`, `GuestShareCreateInput`,
  the `thread.guest-share.open` command and `GuestShareView`.
- `GuestShareDecider.ts` stores it when a link opens. `GuestShareService.submit`
  sends the message right after submitting it, through
  `ThreadMessageIntake.dispatchCommand` with the `message.dispatch` the owner's
  Send issues (`resolveGuestMessage`), so the guest's files, the project's
  provider checks, attribution and the "sent" status all follow upstream's path.
  It is `creationSource: "server"` so it does not release queues the owner held.
  A failed send leaves the message waiting for the owner. The service now needs
  `ThreadManagementService` (`runtimeLayer.ts`). One test in
  `GuestShareService.test.ts`.
- `clientRpcPermissions.ts`: creating an `autoSend` link also needs
  `orchestration:operate`, the scope behind the owner's Send; the checkbox is
  disabled without it.
- Not covered: three queued guest messages no longer bound the guest's backlog,
  since each one counts as sent once it queues.
- Web: the "Send their messages without asking me" checkbox in the share dialog
  and the "is a trusted guest" header status (`GuestShareControls.tsx`); the
  guest composer's "Messages go straight to the agent" (`GuestPage.tsx`).
  Mobile creates ordinary links only. The guest join form still says the owner
  approves each message.

**On conflict:** keep the field on upstream's share types and the send after
upstream's submit. Retire it if upstream adds trusted or auto-approved guests.

## Retired: superseded by upstream

### Claude continuation and sign-in keys

Retired on 2027-01-01: upstream's `makeClaudeContinuationGroupKey` now names the shared
`projects` folder and `makeClaudeCredentialKey` the config directory (#70118), as the fork's
did. The fork also matched accounts whose `projects` links pointed at one folder that did not
exist yet. They now match only after the provider instance reloads with the folder in place;
until then a switch still resumes natively, and `ClaudeSessionHistory.ts` creates the folder.

### An agent archiving its own thread waits for its turn

Retired on 2026-12-23 when upstream shipped the same deferral (#63822): `closeThread` and
`closeThreadIfUnchanged` replaced the fork's `archiveOwnThread` and the `onlyIfIdle` flag on
`thread.archive`. The delegated-task retry above is what remains.

### Claude sign-in service

Retired on 2026-12-20: upstream's `ClaudeAuth.ts` (#49783, #56004, #58511) runs the same
`claude auth login` per instance, on desktop, remote and mobile. The fork's
`ProviderLoginService`, its two `server.*ProviderLogin` RPCs and its dialog went; the
Limits-view button above now opens upstream's flow.

### Subagent transcripts from another account's config directory

Retired on 2026-12-20: upstream's query runner reads them through its Claude history
worker (`readSubagentMessages` in `ClaudeAdapter.ts`), as the fork's did.

### Cite without the multi-click wait

Retired on 2026-11-22 when upstream's `immediateMultiClick` (#33221) showed Cite
at once after a double- or triple-click, anchored below the selection. The
assistant toolbar is its only caller, so the fork's patch to every observer did
the same thing.

### Packaged backend ships zod for @cursor/sdk

Retired on 2026-11-09: upstream's `apps/server/package.json` declares `zod` (#25841),
so the fork's dependency and its knip ignore went with it.

### Native conversation forks, end-of-turn queue, worktree prefix setting

Retired on 2026-10-06 when upstream replaced its orchestrator with V2 (#2829),
deleting the V1 code all three were built on.

- Forks: V2's `thread.fork` forks from any completed assistant response, natively
  on Claude, Codex, OpenCode, and Pi. Other providers follow their advertised
  capabilities, with portable context as fallback; ACP can also fork at the
  current native head when its runtime supports it. The
  fork's sidebar "Fork thread" entry and forking a running thread went with it;
  forking from a user message was re-ported on V2 (above).
- Queue: V2 queues follow-ups on the server and starts the next one only when
  the active run ends, which is the rule the fork carried.
- The `worktreeBranchPrefix` setting gave way to upstream's `branchNamePrefix`;
  only the temporary-branch patch above survives.

### Claude extra usage credits

Retired on 2026-10-25 when upstream began reading `rate_limits.spend` and
`rate_limits.extra_usage` into a "Monthly spend" window on the account's bar.
Upstream shows the percentage only; the fork keeps the amounts in that window's
label (see "Monthly spend amounts").

### Fuzzy sidebar search over thread contents

Retired on 2026-09-22 after upstream fed its thread search into the sidebar
(#11761): a substring scan over user and assistant messages across connected
environments, with a highlighted excerpt under each row. The fork's fuzzy,
per-unit search let too many threads through to be useful, so the parallel
service, RPC, shared matcher, and client state were deleted and the sidebar is
upstream's again.

The migration remains fork-owned; see Database migration ledger above.

### Claude thinking in conversation history

Retired on 2026-09-18 when upstream shipped provider thinking traces across
Claude, Cursor, and Grok with web/mobile rendering, snapshot-only backfill,
partial-stream completion, and subagent filtering. The fork's parallel activity
model also supported late correction of a completed Claude snapshot, but keeping
two reasoning projections for that rare case was not worth the duplication.

### Provider limits view

Removed on 2026-09-05 when upstream shipped its own limits view. Do not revive.

- `apps/server/src/limits/ProviderLimitsService.ts` → upstream's
  `providerUsageLimits.ts` / `codexUsageLimits.ts`, which also report Codex reset
  credits and support redeeming them
- `apps/web/src/components/limits/*`, `routes/limits.tsx`, `state/limits.ts`,
  `docs/user/limits.md` → upstream's **Usage → Limits** (`UsageLimits.tsx`), which
  additionally covers mobile and CLIProxyAPI hubs
- `server.getProviderLimits` RPC and its contracts

What survived the retirement: the sign-in flow above, and a `metric` search param
on the usage route so the sidebar's Limits entry opens that view in one click
(`apps/web/src/routes/_chat.usage.tsx`, `SidebarChrome.tsx`). That button makes upstream's
footer button counts in `SidebarUpdatePill.browser.test.tsx` one higher. Upstream later added a
stored metric preference; the route prop overrides it while the search param is
present, so a deep link still wins and an ordinary visit resumes the last view.
The Limits entry hides with Usage under upstream's hidden navigation entries.

On 2026-09-07 upstream replaced the per-provider list with the pooled view
(`UsageLimitsPooled.tsx`), deleting the `ProviderLimits` component the fork's
sign-in button and extra-usage bar lived in. Both were re-homed onto the pooled
view rather than kept as a parallel one.
