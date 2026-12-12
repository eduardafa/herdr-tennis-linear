# Tennis + Linear for Herdr

The [Tennis](https://github.com/eduardafa/herdr-tennis) layout for the [Herdr app](https://herdr.dev), with your Linear issues beside it: see which issue each agent is playing, change issues without leaving Herdr, and serve one to a new agent in a fresh worktree.

![Tennis + Linear](preview.png?v=3)

## Install

Ask your coding agent:

```
Read ~/.config/herdr-app/AGENTS.md, then add this layout: https://github.com/eduardafa/herdr-tennis-linear
```

Or copy `layouts/`, `mods/` and `themes/` into `~/.config/herdr-app/`, merge `keys.json` into yours, then switch to it with `ctrl-shift-l`.

## Connect Linear

macOS only.

1. In Linear, create a personal API key: Settings > Account > Security & access > Personal API keys. Give it write access if you want to change issues from Herdr.
2. Store it in your Keychain. In a terminal, run this and paste the key at both prompts:
   ```
   security add-generic-password -s herdr-linear -a linear -w
   ```
3. Click Refresh in the "Order of play" panel.

## Serve

To start agents on issues from a fresh worktree, list your repos in `~/.config/herdr-app/mods/linear-court/serve.json`:

```json
{ "agent": ["claude"], "base": "main", "repos": [{ "name": "my-app", "path": "~/code/my-app" }] }
```

## Use

- Pick a court with the Hard (NY or MEL), Grass, Clay and Indoor buttons on the scoreboard, or a tennis theme in Settings. After installing, restart Herdr once so it loads the Melbourne theme.
- Each player wears its space's color, except on grass, where everyone wears white.
- An agent working with no partner on the other side rallies with a ball machine instead.
- Click a player, or an agent in the left panel, to jump to that agent; from Post-its, Pull requests, Diffs, Worktrees or CI this brings back the Terminals page.
- Hover over a player to see its model, program, what it's doing, its branch and when it started.
- Right-click a player, or an agent in the left panel, for its menu: go to it, peek at it, rename it, pin it to the top, split a shell beside it, or close it. A renamed agent shows its new name everywhere; renaming it to nothing goes back to its space's name.
- Agents in Rally and Challenge show how long they've been in that status in the left panel.
- Your name and a settings button sit under the Spaces list.
- The left panel groups your agents into Rally (working), Challenge (needs you), Ready and Point (finished). Each space below shows the same marker for its busiest agent.
- Click a section header, the Spaces header or a repo's arrow to fold it.
- "Order of play" groups your issues by status or by project. By project, sub-issues fold under their parent (click "N sub-issues" to show them); by status, each issue stays under its own status and shows its parent's ID.
- In "Order of play", click an issue to open it in Linear, or right-click it to serve it, change its status, priority or title, comment, or see its parent and sub-issues. Copy branch copies its Linear branch name. The arrow in the header folds the panel.

## Pull requests

The PRS view shows your open pull requests from the GitHub CLI (`gh`, signed in with `gh auth login`), in two tabs.

When a pull request you wrote, are assigned or are asked to review shows up while you are on another page, the PRS tab turns green with a pulsing "N NEW" badge. Opening the view clears it and marks those pull requests NEW until you leave. Bot pull requests don't count.

- **My PRs**: the PRs you wrote and the ones assigned to you, grouped by repository, most recently updated first. Each shows whether it's approved, has changes requested or is waiting on reviewers, its open review threads, merge conflicts, merge queue or auto-merge, and "Assigned to you" when someone else wrote it.
- **Review requests**: PRs waiting on your review, grouped by repository. People's PRs come first, longest waiting at the top; bot PRs (dependabot) fold under "N bot PRs". A "Code owner" badge marks the ones you were asked to review as a code owner.
- Both tabs group PRs by account (an organization or your own user), then by repository. Click Order to choose which accounts come first; the order is saved on each machine, so a work laptop can put the company first and a personal one your own repos.
- Ready PRs are solid cards with a green stripe on the left; drafts are faded, with a dashed outline and no stripe.
- Every PR shows its number, how long it has waited or when it was last updated, its size, its checks ("14/14 checks", red when any failed, amber while running) and labels. Click it to open it on GitHub; Copy branch copies its branch name.
- The VIEW switch counts your PRs, then review requests from people and from bots. It refreshes every 3 minutes, and Herdr notifies you when a person asks for a new review.
- When someone @mentions you (or a team you're on) on a pull request, Herdr shows a notification within a minute with who it was and what they wrote. Unread mentions also sit in a MENTIONS box at the top of the Pull requests view; click one to open it and mark it read.

## Diffs

The DIFFS view shows what each agent changed.

- Pick an agent on the left (the focused one is picked for you). **Uncommitted** shows everything not committed in its worktree, new files included; **Turns** lists each time it worked, so you see exactly what that turn changed; **Committed** shows its branch's commits since `origin/main`, whole or one at a time.
- Turns are recorded in the background: Herdr snapshots the worktree when the agent starts working and when it goes idle, without touching your index or branches.
- A Claude Code agent that edits other checkouts (other worktrees or repos) gets a CHECKOUT row: one button per checkout, the most recently edited first and picked for you. Uncommitted and Committed show the picked one, and the agent list shows its branch (with "+N" for the other checkouts).
- A Claude Code agent's edits to files outside its space show too, in an amber OUTSIDE THIS SPACE list, with the exact changes. Scratch files (in temp folders) and files under `~/.claude` are left out.

## Worktrees

The WORKTREES view lists every checkout of the git repos open in your spaces, grouped by repo, the main checkout first and then the most recently committed.

- Each row shows the folder and branch (click the branch to copy it), uncommitted files, how far it is ahead of and behind `main`, commits not pushed, and its last commit.
- Its pull request (yours, matched by branch) shows with its state, checks and review. Its Linear issue shows as a chip beside the branch, and with its status and title under it; click either to open it. The issue comes from an ID like `abc-123` in the branch name, else in the PR title, else from the issue the PR is linked to in Linear. A row with none says "No Linear issue".
- **Open** starts a new space in that folder, or **Go to space** switches to the one already there; **New Claude** starts Claude there. The space's name and its agents show on the row.
- A row is **Ready to remove** when its PR is merged or closed and nothing is uncommitted, when its remote branch was deleted and nothing is left to push, or when its folder is gone. **Remove** asks first, deletes the folder and, when the PR is merged, the local branch. **Remove N ready** does that for all of them, except those with a space open.
- Filters: All, In progress, Ready to remove. The search box narrows the list by folder, branch, PR number or title, Linear issue, last commit or space name. The VIEW switch counts the checkouts, and in green the ones ready to remove. Local state refreshes every minute; PRs and Linear every 3 minutes.

## CI

The CI view shows the checks on your open pull requests, failing ones first.

- Each pull request shows its checks' state and how many workflows passed. Failing and running workflows are listed; the ones that passed fold into one line. When a workflow runs more than once on the same commit, the latest run counts, and skipped runs are only counted. If GitHub still shows the PR as failing because of an older failed or cancelled run that a later run replaced, the card says so.
- A failed workflow opens to its jobs. **Show log** on a failed job shows the lines before the first error and the errors themselves, with Copy and Open job. **Re-run failed jobs** re-runs only those; **Cancel** stops a running run after asking.
- A pull request in the merge queue shows its position, the estimated time to merge and the queue's own checks.
- Herdr notifies you when a pull request's checks finish, with the failing workflows. The VIEW switch counts pull requests failing (red), running and passed. Checks refresh every 30 seconds while any are running, else every minute.

## Resume Claude sessions

Press `cmd-shift-r` (or "Resume a Claude session" in the palette) for your recent Claude Code sessions with their title, last prompt, folder, branch and when they were last active. Enter or a click resumes one in its own new space; Shift+Enter or As a tab adds it as a tab to the space already open on its folder. A running one takes you to it.

After your laptop restarts, Herdr notices the tabs that were running Claude and offers to resume them right where they were (Resume here, or Resume all).

## Post-its

Sticky notes for the things you'd otherwise stick on your laptop, kept in `~/.config/herdr-app/post-its.json`.

- Switch between your terminals and the notes board with the VIEW switch above the tabs, `cmd-shift-y` (which also puts the cursor in the add box), or "Toggle Post-its" in the command palette. TERMINALS counts the agent sessions and plain terminals in the space you're in; POST-ITS counts urgent and other open notes, and overdue ones.
- Drag a view tab to put the views in the order you want; Herdr remembers it.
- Type a note and press Enter. Click Options to add details or pick its tags, due date (Today, Tomorrow, Friday, Next Mon or a calendar), whether it repeats, colour and a Linear issue from your assigned ones, or type any issue ID.
- Urgent notes are coral and priority notes orange; other notes take the colour you pick. Manage tags adds, renames and deletes your own tags.
- Delete and Clear ask first in a small window. After you confirm, Undo brings the notes back for 10 seconds.
- Drag a note onto another to put it before or after it; dropping it in Pinned pins it. Drag a note's bottom-right corner to resize it (double-click the corner for the normal size); a resized note that hides some text ends in "... more".
- Click the pin in a note's top-right corner (or Pin in its editor) to keep it in a Pinned section at the top. The board groups the other notes into Overdue, Today, This week, Later and No date. Click a note to edit it in a window over the whole screen (Esc or a click outside saves and closes it), its box to mark it done.
- In a note's editor: add details (several lines; lines starting with `-` show as bullets), set it to repeat (every day, weekdays, every week or every month; finishing it makes the next one), or create a Linear issue from it in the team you pick, assigned to you and linked back.
- Format a note's text and details: select words and click B, I, S or </> (or press Cmd+Shift+B, Cmd+I, Cmd+Shift+X, Cmd+E; Cmd+B stays Herdr's sidebar toggle), or turn lines into bullets. The buttons sit in Options and in the note's editor. Typing `**bold**`, `_italic_`, `~~strike~~` or `` `code` `` works too.
- Search notes, or filter by tag, colour or "Linked to Linear", from the bar above the board; clicking a tag on a note filters by it too.
- Deleting a note or a tag, or clearing Done, shows Undo for 10 seconds.
- At 9:00 and 15:00 Herdr shows a reminder when notes are due today or overdue, and the Dock icon counts them.
- An issue in "Order of play" with notes linked to it shows a small post-it with their count; hover to read them, click to open the board.

What each part does is in [RECIPE.md](RECIPE.md).
