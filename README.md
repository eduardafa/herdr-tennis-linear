# Tennis + Linear for Herdr

The [Tennis](https://github.com/eduardafa/herdr-tennis) layout for the [Herdr app](https://herdr.dev), with your Linear issues beside it: see which issue each agent is playing, change issues without leaving Herdr, and serve one to a new agent in a fresh worktree.

![Tennis + Linear](preview.png?v=2)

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
- Click a player, or an agent in the left panel, to jump to that agent; from Post-its this brings back the Terminals page.
- Hover over a player to see its model, program, what it's doing, its branch and when it started.
- Right-click a player, or an agent in the left panel, for its menu: go to it, peek at it, rename it, pin it to the top, split a shell beside it, or close it. A renamed agent shows its new name everywhere; renaming it to nothing goes back to its space's name.
- Agents in Rally and Challenge show how long they've been in that status in the left panel.
- Your name and a settings button sit under the Spaces list.
- The left panel groups your agents into Rally (working), Challenge (needs you), Ready and Point (finished). Each space below shows the same marker for its busiest agent.
- Click a section header, the Spaces header or a repo's arrow to fold it.
- "Order of play" groups your issues by status or by project. By project, sub-issues fold under their parent (click "N sub-issues" to show them); by status, each issue stays under its own status and shows its parent's ID.
- In "Order of play", click an issue to open it in Linear, or right-click it to serve it, change its status, priority or title, comment, or see its parent and sub-issues. Copy branch copies its Linear branch name. The arrow in the header folds the panel.

## Post-its

Sticky notes for the things you'd otherwise stick on your laptop, kept in `~/.config/herdr-app/post-its.json`.

- Switch between your terminals and the notes board with the VIEW switch above the tabs, `cmd-shift-y` (which also puts the cursor in the add box), or "Toggle Post-its" in the command palette. TERMINALS counts the agent sessions and plain terminals in the space you're in; POST-ITS counts urgent and other open notes, and overdue ones.
- Type a note and press Enter. Click Options to pick its tags, due date (Today, Tomorrow, Friday, Next Mon or a calendar), whether it repeats, colour and a Linear issue from your assigned ones, or type any issue ID.
- Urgent notes are coral and priority notes orange; other notes take the colour you pick. Manage tags adds, renames and deletes your own tags.
- Click the pin in a note's top-right corner (or Pin in its editor) to keep it in a Pinned section at the top. The board groups the other notes into Overdue, Today, This week, Later and No date. Click a note to edit it, its box to mark it done.
- In a note's editor: add details (several lines), set it to repeat (every day, weekdays, every week or every month; finishing it makes the next one), or create a Linear issue from it in the team you pick, assigned to you and linked back.
- Search notes, or filter by tag, colour or "Linked to Linear", from the bar above the board; clicking a tag on a note filters by it too.
- Deleting a note or a tag, or clearing Done, shows Undo for 10 seconds.
- At 9:00 and 15:00 Herdr shows a reminder when notes are due today or overdue, and the Dock icon counts them.
- An issue in "Order of play" with notes linked to it shows a small post-it with their count; hover to read them, click to open the board.

What each part does is in [RECIPE.md](RECIPE.md).
