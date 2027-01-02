# This fork's additions

What T3 Code Custom does beyond the other guides. Where the fork changes something a guide describes, that guide says so itself: [Claude](./providers-claude.md), [guest links](./remote-access.md) and [telemetry](./telemetry.md).

## Composer and replies

- **Highlighted phrases.** On web and desktop, replies tint phrases worth noticing, such as a question for you or something that was pushed. Edit the rules in **Settings → Chat → Highlights**. They stay on this device. Phrases match whole words in any case. Turn on **Regex** for a JavaScript expression. Nested repetition such as `(a+)+` is rejected.
- **Cite a whole block.** On web and desktop, `Option`-click (`Alt`-click on Windows and Linux) a paragraph, heading, list item, table row or code block in a reply to cite all of it. In the comment box, `Option+Enter` saves and opens the box on the next block. Without a comment, it skips the block.
- **Stop one command.** On web and desktop with Claude or Codex, choose **Stop** on a running command's row to end only that command. The turn and queued messages continue, and Claude is told that you stopped it. For commands left in the background, open **Details** on the background work line.
- **Context circle.** On web and desktop, the circle beside Send shows context usage and offers **Compact context**.

## Accounts and limits

- New threads and subagents start on the signed-in account with the best remaining usage for the model. An account you or the agent pick wins. To keep the default account, turn off **Settings → Providers → Pick account by usage**. This applies to Claude and Codex accounts.
- A scheduled task whose account is signed out or out of usage runs on another account of that provider that has its model. If none can run it, the task fails without opening a thread. A task bound to a thread moves that thread.
- At 95% of a limit, the warning above the composer offers **Switch to** another account with room. It changes the account for your next message and keeps the model. It sends nothing.
- A Claude account that stops reporting limits usually has an expired credential, and is listed under **Usage → Limits** with **Sign in**. That opens the same sign-in as **Settings → Providers**. Limits re-check as soon as it succeeds, and each account signs in separately.

## Safeguard refusals

Choose a **Safeguard fallback model** in **Settings → Providers → Advanced** to continue a thread on another model, from any provider, when Claude's safeguards stop a turn. The thread and its queued messages stay on that model until you pick another. Claude Code can try another Claude model first. Set `"switchModelsOnFlag": false` in Claude settings to skip that. Refused Claude subagents fail instead.

## Git and pull requests

- On GitHub, assign people from the pull request's summary.
- A project cloned from your fork, with the original as `upstream`, lists the fork's pull requests. Pull requests of initialized top-level submodules are listed too, and actions on them run in the submodule's directory. Start work on those from web or desktop.
- New worktrees start on a temporary branch under your static prefix, such as `t3/a1b2c3d4`.
