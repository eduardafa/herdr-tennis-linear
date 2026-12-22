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
2. Store it. In a terminal, run this and paste the key when asked:
   - macOS, in the Keychain (it asks twice):
     ```
     security add-generic-password -s herdr-linear -a linear -w
     ```
   - Linux, in the keyring (GNOME Keyring or KWallet). Needs `libsecret-tools`, and `wl-clipboard` or `xclip` for copying:
     ```
     secret-tool store --label="Herdr Linear" service herdr-linear account linear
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
- Click a player, or an agent in the left panel, to jump to that agent; from any other page this brings back the Terminals page.
- Hover over a player to see its model, program, what it's doing, its branch and when it started.
- Right-click a player, or an agent in the left panel, for its menu: go to it, peek at it, rename it, pin it to the top, split a shell beside it, or close it. A renamed agent shows its new name everywhere; renaming it to nothing goes back to its space's name.
- Agents in Rally and Challenge show how long they've been in that status in the left panel.
- Your name and a settings button sit under the Spaces list.
- The left panel groups your agents into Rally (working), Challenge (needs you), Ready and Point (finished). Each space below shows the same marker for its busiest agent.
- Click a section header, the Spaces header or a repo's arrow to fold it.
- "Order of play" groups your issues by status or by project. By project, sub-issues fold under their parent (click "N sub-issues" to show them); by status, each issue stays under its own status and shows its parent's ID.
- In "Order of play", click an issue to open it in Linear, or right-click it to serve it, change its status, priority or title, comment, or see its parent and sub-issues. Copy branch copies its Linear branch name. The arrow in the header folds the panel.
- The gear at the right end of the tab bar picks which views show as tabs (TERMINALS always does) and whether tabs show their counts. Hiding the tab you're on goes back to Terminals; your choice is remembered.

## Pull requests

The PRS view shows your open pull requests from the GitHub CLI (`gh`, signed in with `gh auth login`), in three tabs.

When a pull request you wrote, are assigned or are asked to review shows up while you are on another page, the PRS tab turns green with a pulsing "N NEW" badge. Opening the view clears it and marks those pull requests NEW until you leave. Bot pull requests don't count.

When one of your pull requests (not a draft) has merge conflicts or failing checks, the PRS tab shows a red "N TO FIX" badge until it's fixed; hover it to see which ones and why. A new problem also turns the PRS label red and makes the badge's dot pulse until you open the view.

- **My PRs**: the PRs you wrote and the ones assigned to you, grouped by repository, most recently updated first. Each shows whether it's approved, has changes requested or is waiting on reviewers, its open review threads, merge conflicts, merge queue or auto-merge, and "Assigned to you" when someone else wrote it.
- **Review requests**: PRs waiting on your review, grouped by repository. People's PRs come first, longest waiting at the top; bot PRs (dependabot) fold under "N bot PRs". A "Code owner" badge marks the ones you were asked to review as a code owner. It also lists PRs you already reviewed that need another look, even though GitHub doesn't ask you again: "Your approval was dismissed" (a new push dismissed it) or "Updated since you requested changes" (new commits after your changes request). They drop off once the PR is approved, and Herdr notifies you when one appears.
- **Merged**: the PRs you merged in the last 14 days, newest first, loaded when you open the tab (and on Refresh). Each shows where its change is now: **In production** (with the release), **In staging** (the release it ships with) or **On main, not released yet**, read from the Releases page's pipelines. Click one to open its review.
- The tabs group PRs by account (an organization or your own user), then by repository. Click Order to choose which accounts come first; the order is saved on each machine, so a work laptop can put the company first and a personal one your own repos.
- Ready PRs are solid cards with a green stripe on the left; drafts are faded, with a dashed outline and no stripe.
- Every PR shows its number, how long it has waited or when it was last updated, its size, its checks ("14/14 checks", red when any failed, amber while running) and labels. Click it to open its review beside the list (below); Copy branch copies its branch name.
- **Waiting times**: a review request waiting more than a day turns amber, more than two days red. On your own PRs, "Waiting on N reviewers" adds how long the oldest has been asked, and the Reviewers tab shows each pending reviewer's wait in the same colours.
- **Linear issue**: when a PR's branch names an issue (like `you/team-123-fix-login`), its card shows the issue ID and status; click it to open the issue in Linear.
- **Bots**: a bot's failing check ("Sonar: Quality Gate failed") shows as a badge on the card; the panel lists each bot's latest result and its open review threads. The bots are set in the layout (`bots`: a name, the check it reports as, and the account that leaves its review threads).
- **Repos**: when your PRs span more than one repository, buttons next to the tabs show all of them or just one; the choice is remembered.
- **Fix with Claude**: on your PRs, drafts included, with merge conflicts or failing checks (on the card and in the panel), and on each open review thread of your PRs (next to Resolve conversation, in the diff and on Comments), it opens the branch's worktree with a new Claude session told what to fix and to check its own change (confirm the problem, run the tests, review the diff) before showing it to you (for a thread, it also drafts a reply and posts it after the push, leaving the thread open), and switches to the terminals. Without a worktree for the branch, Herdr's New worktree dialog makes one first. The repo must be one the Worktrees page knows.
- **Keyboard**: after clicking a PR or a tab, the up and down arrows move through the list (switching the open review when one is open), Enter opens or closes the review, and Esc closes it.
- The VIEW switch counts your PRs, then review requests from people and from bots. It refreshes every 3 minutes, and Herdr notifies you when a person asks for a new review.
- When someone @mentions you (or a team you're on) on a pull request, Herdr shows a notification within a minute with who it was and what they wrote. Unread mentions also sit in a MENTIONS box at the top of the Pull requests view; click one to open it and mark it read.
- Your own PRs show their checks. The Checks button on each card ("2 failing", "1 running", "Checks passed") unfolds them: failing and running workflows, with the passed ones folded into one line; a failed workflow's jobs, where **Show log** shows the lines before the first error and the errors, with Copy and Open job; **Re-run failed jobs**; **Cancel** for a running run, after asking; and, for a PR in the merge queue, its position, the estimated time to merge and the queue's own checks. Failing PRs and PRs in the merge queue start unfolded. When a workflow runs more than once on the same commit, the latest run counts; if GitHub still shows the PR as failing because of an older run a later one replaced, the card says so.
- **Needs fixing**, next to the tabs, shows only your PRs with merge conflicts or failing checks (the merge queue's own checks count too; drafts don't). Those cards get a red outline. The VIEW switch adds a red count of failing PRs, and Herdr notifies you when a PR's checks finish and when one of your PRs gets merge conflicts. Checks refresh every 30 seconds while any are running, else every minute.

**Reviewing a PR:** clicking a PR opens it in a panel on the right, on its Diff tab; the tabs are Diff, Description, Comments, Reviewers, Checks and Guide (the Checks tab shows a green check with the number passed, amber while some run, red with the number failing), and the list narrows to compact rows (click the open PR again, or the x, to close it). The thin bar between them hides the list so the review takes the whole width, and shows it again; the choice is remembered. The arrow keys still move between PRs while it's hidden.

- The panel shows the PR's title, repository, author, branch, size and review state, with **Open on GitHub** and **Open in Linear** (Linear Reviews, with Linear's own Guide tab). On your own PRs, **Ready for review** marks a draft ready (GitHub then asks its reviewers), and **Convert to draft** turns it back into a draft.
- **Merging your PR**: the panel says where it stands (ready to merge, behind its base, blocked, conflicts, or its place in the merge queue) and offers **Merge when ready** (joins the merge queue once reviews and checks pass; **Enable auto-merge** on repos without a queue) or its Cancel, **Add to merge queue** when it's ready now, **Remove from merge queue**, and **Update branch** when it's behind (never while it's in the queue). Each asks first, and GitHub refuses if someone pushed since the panel loaded.
- **Labels**: the PR's labels sit under its title; where you can edit them, the x removes one and **+ Label** opens a searchable list of the repo's labels.
- **Approve**, **Request changes** and **Comment** (on PRs you didn't write that aren't drafts) open a dialog naming the PR, with a comment box (required to request changes or comment). It warns when approving may merge the PR (auto-merge on, or in the merge queue). Just before sending, it checks the PR's latest commit: if someone pushed since you loaded the diff, it doesn't send, reloads the diff and asks you to look again. Your latest review shows next to the review state ("You approved").
- **Diff**: every changed file with its diff, up to 1000 lines a file. Open review threads show under their lines. Click a line to comment on it, and Shift-click another line in the same hunk to cover everything between them (a multi-line comment, as on GitHub): **Comment now** posts it on its own right away; **Add to review** keeps it (amber, with Remove) until you click Approve, Request changes or Comment, and posts it with that review, like GitHub's "Start a review". On your own PR, held comments go out with **Post N comments**. Kept comments are lost if Herdr restarts before you send them. When you reviewed an earlier commit, **Since your review** shows only what changed in the PR's own files since then (changes that came in with the base branch are left out); it's chosen at first when the PR came back to you, and **All changes** goes back to the full diff for commenting. A force push since your review is called out instead.
- **Description**: the PR's description, as written on GitHub, with Edit on GitHub. Checklists show as checkboxes with a count of how many are done.
- **Comments**: open review threads, each with the last lines of the diff it's about (file and line, or "outdated" when later commits moved it), the conversation and reviews, then resolved threads. Bot comments (CodeRabbit, Sonar, GitHub Actions) are folded; click one to read it.
- **Your comments** (in the diff and in Comments) have a pencil button to **edit** (a box with Save and Cancel) and a trash button to **delete** (it asks "Delete it for good?" first). A review's own summary can't be edited or deleted here. Comments held for your review can be edited or removed too.
- **Resolve conversation** on a thread (under its line in the diff, and in Comments) resolves it on GitHub; resolved threads leave the diff and move to RESOLVED THREADS in Comments, where **Unresolve** reopens them.
- **Reviewers** tab: a count of each state, then a list of everyone who reviewed or was asked to, with their initial, name, a purple Code owner tag (Team and Bot tags in grey), when, and where they stand as a coloured pill: Changes requested (red), Approved (green), Waiting (amber; "Asked again" after an earlier review), Commented (blue, a review with comments only: it neither approves nor blocks) or Dismissed (grey). A later comment doesn't hide an earlier approval or change request.
- On your own PRs, **Request a review** opens a searchable list of the repo's people (GitHub's suggestions first) and teams; click one to ask them. People who already reviewed are marked and get asked again. The x on a pending request removes it.
- **Checks**: on your own PRs, the same checks as on the card, with Show log, Re-run and the merge queue. On other PRs, the checks on the latest commit, failed and running first, passed and skipped folded, each with how long it took (or "so far") and an Open button, under a line with the total time from first start to last finish and the longest check. Click a job (here or on your own PRs) to see its steps, each with its state and time. Compact rows show the checks count too.
- **Guide**: click **Generate guide** and Claude (Sonnet, through the `claude` CLI, about 15 seconds) reads the PR's description and diff and splits the change into sections in reading order: a summary, then the core parts, then supporting changes (tests, docs, config, dead code). Each section says why it exists and what to check, with the first 40 lines of each file's diff under it (Show more for up to 400); supporting sections start folded. Guides are saved per commit in `~/.config/herdr-app/review-guides/`, so a guide is made once and again only after a new push; a purple Guide tag marks PRs that have one. **Make again** writes a new one. After a new push the last guide stays, with an amber note saying which commit it was made for and how many files changed again since (tagged "Changed since the guide"), and a button to make one for the latest commit. The summary shows what each guide took: tokens in and out and how long it ran (hover for the cache breakdown and what it would cost at API prices), and the tab row shows how many guides were made this month and their tokens. On a Claude subscription guides aren't billed; they count toward your plan's usage limits. The guide is Claude's reading of the diff, not Linear's: it doesn't know your codebase beyond the PR.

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

## Linear

The LINEAR view is a board of Linear issues: everything not done or cancelled, plus what was finished in the last 14 days.

- **Mine** shows your issues plus everyone's Triage in the teams your open issues are in, so new requests nobody has picked up show too. The other buttons (one per team you're in, like DEVOPS) show that whole team's board. **Unassigned** narrows any board to issues nobody has.
- Cards that aren't yours show who has them, or "Unassigned" in amber with **Take it**, which assigns the issue to you. The issue panel has **Assign to me** too, or **Unassign me** on your own issues; hovering one of your cards also shows **Unassign** in its top row. The VIEW switch counts your issues in progress and to do, and in amber the unassigned ones in Triage.

- Columns follow your teams' statuses: Triage (when it has issues), Backlog (folded to a strip at first; click a column's header to fold or unfold it), Todo, In Progress, In Review and Done. Cards sort by priority, then by last update; Done shows the most recently finished first.
- The header shows each team's active cycle with its progress and days left, or "No active cycle", then how many issues are in progress and how many you finished. The search box narrows the board by ID, title, project, status, team or label. **Labels** opens a list of the labels on the current board with how many issues have each; tick one or more to show only issues with any of them (Clear removes them). Cards show up to three of their labels.
- Each card shows the work behind it: its worktree, the agents in it (click one to go to it), and its pull requests with their state and checks (click to open them). A card of yours with no work in Todo or In Progress offers **Serve**, the same menu as in "Order of play".
- Drag a card to another column to change its status in Linear. The "Order of play" panel follows.
- Click a card to open the issue beside the board: status, priority, team, project, parent and labels; Open in Linear, Copy branch and Serve; its work; the description; parent and sub-issues; and the comments, with a box to add one.

**Projects and initiatives**, the switch next to the title, shows Linear's open projects. **Group by** picks how: **Status** (at first) lists them under In Progress, Paused, Committed and Backlog (folded), each row tagged with its initiatives (click a tag to open the initiative); **Initiative** lists them under each initiative.

- **My teams** shows the projects of the teams you're in, and any you lead or belong to. One button per team narrows it to that team, and **All** shows every open project and initiative, including initiatives with no open project yet.
- Grouped by initiative, each initiative is a header with its status, health, project count, owner and target date. Active initiatives start open and the others folded; click a header to fold or unfold it. A project in two initiatives shows under both, and projects with none are under "No initiative".
- Each project row shows its health, status, progress, lead, target date and teams. Backlog projects stay behind "Show N backlog projects" until you click it.
- Click a project to open it beside the list: its latest update, milestones, description and open issues (yours marked "You"; click one to open it in Linear). An initiative's **Details** shows its latest update, description and every project in it, open or finished; click a project there to open it.
- The search box finds projects by name, lead, status, team or initiative, and initiatives by name. The list reloads every 5 minutes while this mode is picked, and on Refresh.

## Releases

The RELEASES view shows each of your Linear release pipelines side by side, like one for the web app and one for its API.

- **In production:** the latest released version, when it went out, its commit and its issue count. Click its header to unfold its issues and the PRs it shipped since the release before it.
- **In staging, ships next:** the pipeline's open release as one list: each issue (yours marked) with the PRs merged for it since production underneath, matched by the issue ID in the PR title or by Linear's link to the PR. Issues with no PR in the range say "no PR here"; changes with no issue fold into one line at the bottom ("6 changes without an issue, all from dependabot"). Long lists show 8 issues first; click "Show all" for the rest.
- **Release cut:** a green line in the staging box names the build the release would ship if it ran now, worked out the way the scheduled release does: the newest main build of the staging deploy workflow whose commit has a green staging smoke and a tested API v2 pair. It shows the commit, when the smoke went green (click it to open the run) and the API v2 commit it was tested with; the API v2 pipeline shows that same API v2 commit as its cut. In the list below it, the PR at the cut and its issue carry a green "RELEASE CUT" tag, and that issue moves to the top (if the cut has no issue, the "changes without an issue" line carries the tag). The line also says when production already runs that build, when Linear's open release points at a different commit, and which newer builds were passed over and why. When the staging circuit breaker is open, the pipeline says the release won't run.
- **On main, not in staging yet:** changes merged after the cut, grouped the same way. Each platform change is tagged with its staging smoke: "testing on staging", "smoke failed" or "waiting for its staging build" (click a tag to open the run).
- The cut settings live in the layout, in both Releases blocks' props: `"cut": { "pipeline": "Platform", "workflow": "<staging deploy workflow file>", "smoke": "smoke/staging", "pair": "api-v2/staging", "pairPipeline": "API v2", "breaker": "breaker/staging" }`. Without them, the page uses Linear's open release commit as before.
- Click a box's header (or its arrow) to fold or unfold it. Staging and waiting start open, production and earlier releases folded; your choice is remembered.
- The expected release time comes from the schedule in the layout (the `tennis-releases` block's props, `"schedule": { "days": ["Tue", "Thu"], "time": "10:30" }`, in UTC), shown in your local time. Without one, it's guessed from when recent releases went out.
- The header shows whether automatic releases are on: the GitHub Actions variable named in the props' `"autoRelease": { "variable": "AUTO_RELEASE_ENABLED", "pipeline": "Platform" }`, read from that pipeline's repo (or set `"repo"`). When it isn't `true`, each pipeline says no release is expected. A pill for each entry in `"flags"` shows another variable the same way, here `RELEASES_TEAMS_ANNOUNCEMENTS_ENABLED` as "Teams announcements on" or "off" (whether releases are posted to Teams). Click a pill to open the repo's Actions variables. Earlier releases are listed at the bottom; click one to unfold its issues and PRs (loaded when you open it), or its issue count to open it in Linear.
- Each pipeline's GitHub repo is found by looking for its release commit in your local checkouts. The VIEW switch counts the changes that ship next, and in amber those not in staging yet. It refreshes every 5 minutes.

## Resume Claude sessions

Press `cmd-shift-r` (or "Resume a Claude session" in the palette) for your recent Claude Code sessions with their title, last prompt, folder, branch and when they were last active. Enter or a click resumes one in its own new space; Shift+Enter or As a tab adds it as a tab to the space already open on its folder. A running one takes you to it.

After your laptop restarts, Herdr notices the tabs that were running Claude and offers to resume them right where they were (Resume here, or Resume all).

## Post-its

Sticky notes for the things you'd otherwise stick on your laptop, kept in `~/.config/herdr-app/post-its.json`.

- Switch between your terminals and the notes board with the VIEW switch above the tabs, `cmd-shift-y`, or "Toggle Post-its" in the command palette. TERMINALS counts the agent sessions and plain terminals in the space you're in; POST-ITS counts urgent and other open notes, and overdue ones.
- Drag a view tab to put the views in the order you want; Herdr remembers it.
- Click **New post-it** (at the right of the Post-its title, next to the filters) to write one in a window over the whole screen, then press Enter or Add. The window also offers details, due date (Today, Tomorrow, Friday, Next Mon or a calendar), whether it repeats, colour and a Linear issue from your assigned ones, or type any issue ID.
- Urgent notes are coral and priority notes orange; other notes take the colour you pick. Manage tags adds, renames and deletes your own tags.
- Delete and Clear ask first in a small window. After you confirm, Undo brings the notes back for 10 seconds.
- Drag a note onto another to put it before or after it; dropping it in Pinned pins it. Drag a note's bottom-right corner to resize it (double-click the corner for the normal size); a resized note that hides some text ends in "... more".
- Click the pin in a note's top-right corner (or Pin in its editor) to keep it in a Pinned section at the top. The board groups the other notes into Overdue, Today, This week, Later and No date. Click a note to edit it in a window over the whole screen (Esc or a click outside saves and closes it), its box to mark it done.
- In a note's editor: add details (several lines; lines starting with `-` show as bullets), set it to repeat (every day, weekdays, every week or every month; finishing it makes the next one), or create a Linear issue from it in the team you pick, assigned to you and linked back.
- Format a note's text and details: select words and click B, I, S or </> (or press Cmd+Shift+B, Cmd+I, Cmd+Shift+X, Cmd+E; Cmd+B stays Herdr's sidebar toggle), or turn lines into bullets. The buttons sit in the New post-it window and in the note's editor. Typing `**bold**`, `_italic_`, `~~strike~~` or `` `code` `` works too.
- Search notes, or filter by tag, colour or "Linked to Linear", from the bar above the board; clicking a tag on a note filters by it too.
- Deleting a note or a tag, or clearing Done, shows Undo for 10 seconds.
- At 9:00 and 15:00 Herdr shows a reminder when notes are due today or overdue, and the Dock icon counts them.
- An issue in "Order of play" with notes linked to it shows a small post-it with their count; hover to read them, click to open the board.

What each part does is in [RECIPE.md](RECIPE.md).
