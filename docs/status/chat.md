# Chat pane status

Code: `desktop/src/chat`, its demo in `desktop/src/chat/demo`, its place in the window in
`desktop/src/shell/pane.blood`. Checked on 2026-12-23 against the official server
0.1.18-nightly.20261222.6627.

## Try it

```sh
. tools/dev-env.sh f3
blood build chatdemo.main -o out/chatdemo
out/chatdemo --headless-render chat.png --state timeline    # add --light or --size 900x860
out/chatdemo --measure                                      # frame times on 5,000 entries
blood build desktop -o out/t3desktop
desktop/src/shell/chat_check.sh out/t3desktop T3_PROGRAM 48900 out/chat   # real window, real provider
```

States: `timeline running steps scrolled others draft long files commands models modes approval answers
question chosen several offline diff split unfolded nowrap terminal`.

`chat_check.sh` spends two short turns on Claude Haiku. It uses its own home and a temp project.

## How it fits together

- `chat.blood` is the entrance: `draw`, `on`, `draw_diff`, and `State`, documented at its top. `on`
  returns `model.Action`s and effects for the host. Views do no I/O.
- `rows.blood` turns entries into rows, `timeline.blood` lays out and draws only the rows in view,
  `entries.blood` and `markdown.blood` draw one row.
- `dock.blood` is everything below the timeline: composer, menus, approvals, questions. `editor.blood`
  is the text field, `trigger.blood` finds `@` and `/`.
- `diffs.blood` is the diff panel, `terminal.blood` the terminal pane.
- The shell holds one `State` for all threads; drafts, open rows and scroll places are kept per thread in it.
- The shell binds the keys. With `Env.host_keys` the chat leaves stop, model and permission keys to it.

## Works

| What | Checked how |
| --- | --- |
| New thread with the caret in the composer, typing, model menu by keyboard, send, answer, idle again | Real window, official server, Claude Haiku |
| Supervised mode: approval card, Approve clicked, the command ran and wrote its file | Real window, official server |
| Timeline: grouped work, folding, "Scroll to end", older pages keep the visible entry in place | Tests and PNGs |
| Streaming text, staying at the end, not moving when scrolled up | Tests, `--measure` |
| Markdown: lists, tasks, tables, quotes, links, highlighted code, copy | Tests and PNGs |
| Composer: wrapping, selection, undo, input methods, paste, attachments, `@` files, `/` commands | Tests and PNGs |
| Questions: one choice, several, own text | Tests and PNGs |
| Diff panel: unified, split, wrapped, folded; opens from a file or with its key | Tests and PNGs |
| Terminal pane: colors, wide characters, keys, paste, scrolling | Tests and PNGs, invented output |
| Light and dark equal the shell's palette; narrow window; sidebar collapsed | Tests and PNGs |

Times on 5,000 entries (1,878 rows), 900 x 860 pt at 2x, plain `blood build`:

| | Median | p95 | Worst |
| --- | --- | --- | --- |
| Scrolling, whole frame | 1.99 ms | 2.39 ms | 4.65 ms |
| Streaming, whole frame | 1.95 ms | 2.37 ms | 3.27 ms |

Opening it takes 3.6 ms of layout and a first frame of 42.7 ms.

## Not checked

- Text arriving piece by piece from a live server: the live answer was "OK", which came whole.
- Declining an approval, and questions, on a live server.
- Dictation and input methods by hand, VoiceOver.

## Needed from other areas

- Client: set `Question.multi` from the server's `multiSelect`. Until then every question takes one choice.
- Model and client: a terminal. The pane is finished but only the demo shows it.
- Model: an approval's own options. The card offers the standard four decisions.

## Missing compared with the original

- Provider slash commands, `$` skills and `#` pull requests in the composer: not in the model.
- Choosing between queueing and steering while a turn runs.
- Output the server leaves out shows "(The server holds this output.)" and cannot be loaded.
- Attached images show as named chips, not as thumbnails. Files cannot be dropped on the window.
- Drafts are lost when the app quits.
- Typing while nothing has focus does not go to the composer.
- Text in the diff panel cannot be selected; a file's path can be copied.

## Known limits

- `@` lists the project's folder, not a thread's worktree, up to 30,000 files. It skips well-known
  generated folders instead of reading `.gitignore`.
- Unchanged lines in a diff open only when the whole file is known, which the model does not carry yet.
- The caret can sit in the wrong place in right-to-left text.
- For a frame after switching threads, a late update can show the old thread's entries.
