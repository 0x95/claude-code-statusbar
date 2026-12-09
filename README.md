# claude-code-statusbar

A small [Claude Code](https://code.claude.com) mod that puts useful info in the prompt footer instead of leaving it empty: the session's title (as the terminal tab shows it) and folder, the model, its effort, how full the context is (against the auto-compact window, if you set one with `/autocompact`), and your plan's 5-hour and weekly limits with when they reset.

![screenshot](docs/screenshot.png)

In a narrow terminal the right side gives things up instead of wrapping onto extra lines. The limits row first shortens the reset times to the countdown, then halves the bars, then drops the reset times, then the bars, and then the weekly limit. The model row drops the context's window, then the context, and then the effort.

To know how much room it has, the mod counts the hint line under the prompt. Claude Code hands mods that line without its permission mode label, so the mod adds the label's width itself, from the English names Claude Code draws ("⏵⏵ auto mode on", "⏸ manual mode on"...). If your Claude Code draws them differently, in another language or under a new name, the right side can still be a few columns too wide and drop under the hint line. The mode is known from your last prompt or the end of the last turn. Until the first one, and for a mode it doesn't know, the mod counts the longest label. A mode changed with shift+tab is counted from the next prompt. Other things Claude Code adds to the footer, such as a pull request link or a notice, aren't counted.

## Install

> [!WARNING]
> Don't paste install prompts from the internet into an AI agent without reading them first, this one included. They run with your permissions. Read the prompt and the mod's code ([`hooks/register.tsx`](hooks/register.tsx), one file), or at least tell Claude to show you every command and change before it makes it.

Paste this into Claude Code:

```text
Install the Claude Code mod from https://github.com/0x95/claude-code-statusbar:

1. Clone it to ~/.claude/mods/claude-code-statusbar.
2. In ~/.claude/settings.json, add "CLAUDE_CODE_PLUGIN_DIRS" to "env",
   set to the clone's absolute path.
3. In the same file, set "statusLine" to:
   {
     "type": "command",
     "command": "jq -j '(.model.display_name // .model.id), \"\\t\", (.effort.level // \"-\"), \"\\t\", (.session_name // \"-\" | gsub(\"[[:space:]]+\"; \" \")), \"\\t\", (.workspace.current_dir // .cwd // \"-\" | gsub(\"[[:cntrl:]]\"; \" \"))'",
     "padding": 0
   }
4. Make sure jq is installed, then run `claude plugin validate` on the clone.
```

Then restart Claude Code. Needs `jq` (`brew install jq`, `apt install jq`, or on Windows `winget install jqlang.jq`).

On Windows, the status line command is the same: Claude Code runs it in Git Bash, which it needs there anyway. Paths are shortened at their backslashes, and `~` in `exportFile` is your user profile.

The status line is how the mod learns the effort, the session's title and its folder: Claude Code reruns it whenever one changes, and the mod has no other way to read them. The mod draws only the title and the folder from it, in place of the status line, so it takes the status line over: it can't be combined with another status line command, and another mod drawing there is hidden while this one's output is shown. Any other output is drawn as Claude Code would.

## Options

Set in `~/.claude/settings.json`, under `pluginConfigs.statusbar.options`:

| Option | Default | Description |
|---|---|---|
| `contextWindow` | `"live"` | When to look up the auto-compact window the context is drawn against. `"live"`: after every response (about 10 ms). `"startup"`: when the session starts and when the model changes, so an `/autocompact` in between shows after a restart or `/reload-plugins`. |
| `showTitle` | `true` | Show the session's title (as the terminal tab shows it) on the left. |
| `showFolder` | `true` | Show the folder the session works in on the left. |
| `resetTime` | `"both"` | What follows each limit bar. `"both"`: the time it resets and how long until then, `19:00 (2h14m)`, `Fri 10:00 (2d07h)`. `"clock"`: the time only. `"countdown"`: how long only. `"none"`: nothing. The countdown moves once a minute. |
| `modelColors` | `true` | Draw the model's name in its family's colour: Haiku sand, Sonnet peach, Opus clay, Fable terracotta; any other model grey. `false`: all grey. |
| `exportFile` | `""` | See [Export](#export). |
| `exportCommand` | `""` | See [Export](#export). |

## Export

The limits can be exported for a status bar or anything else. In `~/.claude/settings.json`:

```json
"pluginConfigs": {
  "statusbar": {
    "options": {
      "exportFile": "~/.cache/claude-limits.json",
      "exportCommand": "sketchybar --trigger claude_usage_update"
    }
  }
}
```

`exportFile` is rewritten after every report:

```json
{"five_hour":{"used_percentage":17,"resets_at":1796766000},"seven_day":{"used_percentage":11,"resets_at":1797159600},"updated_at":1796750000}
```

`exportCommand` runs only when a figure changes, in `/bin/sh`, or on Windows in PowerShell (`powershell.exe -NoProfile -Command`). Claude Code takes these options only from your own settings (user, `--settings` or managed), never from a project's `.claude/settings.json`, so a cloned repo cannot set the command.

## License

[MIT](LICENSE)
