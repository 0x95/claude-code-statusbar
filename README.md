# claude-code-statusbar

A small [Claude Code](https://code.claude.com) mod that puts useful info in the prompt footer instead of leaving it empty: the session's title (as the terminal tab shows it) and folder, the model, its effort, how full the context is (against the auto-compact window, if you set one with `/autocompact`), and your plan's 5-hour and weekly limits with when they reset.

![screenshot](docs/screenshot.png)

In a narrow terminal the right side drops details instead of wrapping onto more lines.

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

## Limitations

- **Status line:** the mod takes it over to read the effort, title and folder. You can't use another status line command, and another mod drawing there is hidden.
- **Limits:** they show only with a Claude plan (not an API key), after the first response.
- **Narrow terminal:** the width of the mode label ("⏵⏵ auto mode on") is taken from Claude Code's English text. In another language the right side can still wrap.
- **Permission mode:** the mod learns it from your prompts, so a change with shift+tab counts from the next prompt.
- **Hidden footer in fullscreen:** with `/tui fullscreen`, Claude Code keeps a blank row for the status line even when the footer is hidden.
- **Other footer items:** a pull request link or a notice in the footer isn't counted and can push the right side down.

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
| `sessionCommand` | `""` | See [Session export](#session-export). |
| `footer` | `"shown"` | `"hidden"`: don't draw the footer, leave it to what `sessionCommand` feeds. `CLAUDE_STATUSBAR_FOOTER` in the environment (`shown` or `hidden`) overrides it. |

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

## Session export

`sessionCommand` gets everything the footer shows, so another app can show it instead. It runs whenever something changes, at most once at a time, with the JSON in `CLAUDE_STATUSBAR` and on stdin:

```json
{"v":1,"session":"…","model":"Opus 5.5","effort":"xhigh","mode":"auto","title":"Fix footer layout","folder":"/Users/me/project","context":{"tokens":241700,"window":400000},"five_hour":{"used_percentage":17,"resets_at":1796766000},"seven_day":{"used_percentage":11,"resets_at":1797159600}}
```

Anything not known yet is `null`, and past `resets_at` a limit has reset (the footer shows 0%). A run that exits non-zero is tried again with the next change. When the session ends, the command runs once more with `CLAUDE_STATUSBAR` empty. It runs only in interactive sessions, not for `claude -p`. For example, to put it on a herdr terminal as a label and hide the footer there:

```json
"sessionCommand": "[ -z \"$HC_TERMINAL_ID\" ] || hc label \"$HC_TERMINAL_ID\" \"claude.statusbar=$CLAUDE_STATUSBAR\""
```

and `export CLAUDE_STATUSBAR_FOOTER=hidden` in the shell of herdr's terminals.

## License

[MIT](LICENSE)
