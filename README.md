# claude-code-statusbar

A small [Claude Code](https://code.claude.com) mod that puts useful info in the prompt footer instead of leaving it empty: the model, its effort, how full the context is, and your plan's 5-hour and weekly limits.

![screenshot](docs/screenshot.png)

## Install

Paste this into Claude Code:

```text
Install the Claude Code mod from https://github.com/0x95/claude-code-statusbar:

1. Clone it to ~/.claude/mods/claude-code-statusbar.
2. In ~/.claude/settings.json, add "CLAUDE_CODE_PLUGIN_DIRS" to "env",
   set to the clone's absolute path.
3. In the same file, set "statusLine" to:
   {
     "type": "command",
     "command": "jq -j '(.model.display_name // .model.id), \"\\t\", (.effort.level // \"-\")'",
     "padding": 0
   }
4. Make sure jq is installed, then run `claude plugin validate` on the clone.
```

Then restart Claude Code. Needs `jq`.

The status line is how the mod learns the effort: Claude Code reruns it whenever the effort changes, and the mod has no other way to read it. The mod hides its output.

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

`exportCommand` runs (via `/bin/sh`) only when a figure changes. Claude Code takes these options only from your own settings (user, `--settings` or managed), never from a project's `.claude/settings.json`, so a cloned repo cannot set the command.

## License

[MIT](LICENSE)
