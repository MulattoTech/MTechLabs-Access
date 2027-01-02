# Update MTerm-CLI: one-click Desktop Commander updates

The **Update MTerm-CLI** shortcut on the desktop brings MTerm-CLI and Remote Desktop Commander, the backup way into the PC, to
the newest Desktop Commander. It runs on the PC without any AI.

1. Gets the newest code of this updater from `main`.
2. Downloads the newest release into its own folder, `H:\MTechLabs\MCP\versions\dc-VERSION`. Install scripts from the
   package do not run, and the file must match the checksum that npm lists.
3. Starts that copy behind the managed gateway with a throwaway profile and tries 12 things: files, commands, search.
4. Shows new, removed and changed tools, and tools that have no short text yet. Short texts are bound to the maker's exact
   words, so an outdated one is never shown.
5. Stops if the maker's monthly call counter changed and the maker has it set to anything but counting.
6. Does not switch while an MJobs trial runs. It only looks for the trial's safety guard (any running `guard.ps1` or
   `watch.py --guard`) and never touches it.
   It also says so if programs are still running through the copies that would restart.
7. **Asks.** Nothing switches before a Y. T picks a newer test build (alpha or beta) when there is one, B goes back.
8. Switches in a hidden process of its own, so closing the window does no harm. Then it checks the manager, the version, the
   tools and the way in through Cloudflare. If one fails, it goes back by itself. MTerm-CLI and the backup never restart together:
   the backup's turn comes only after MTerm-CLI has passed its checks, so one way into the PC always stays.
9. Saves the version, tool list and changes in `installed.json` on a new branch, as a draft pull request.

Old versions stay on disk. Logs and the settings from before each switch are in `H:\MTechLabs\MCP\updates`. If the PC goes
down during a switch, the next start offers to put the earlier settings back.

## Cloudflare

An update deploys nothing. The dashboard and `mcp.m-techlabs.com` ask the manager on the PC each time, so they show the new
version and tools right after the switch. ChatGPT keeps its own copy of the tool list until its connector is refreshed.

## The window

The button opens a window, not a terminal: both versions, the five steps, what the updater says, and a button for each
answer. `window.ps1` only shows and passes on clicks; `update.mjs --window` still decides everything. Closing it before the
switch stops the update. During the switch and while the record is saved, closing only minimizes it.

## Other options

Run `"Update MTerm-CLI.cmd" --to 0.3.9` for one exact version, `--back` for the earlier one, and `--check` to download and test
without switching. With an option, the updater runs as text in a terminal. `Install-Shortcut.ps1` makes the shortcut for the clone that it is in.

The button was called **Update MRDC** before. `Update MRDC.cmd` only passes on to the new file, so an old shortcut keeps
working. Run `Install-Shortcut.ps1` once to replace the shortcut.

## What it leaves alone

The gateway's own code in `runtime`, the separate copies of the Desktop Commander Account Manager, and clients that start
Desktop Commander through `npx`. The pins in `upstream-package.json` belong to the [qualification](../qualification/README.md).

## Trying it on a copy

`--mcp DIR --port N --no-rdc --no-cloudflare --no-github` works on a trial folder that has its own `runtime` and `state`.
Only there, `--answer y` answers the question.
