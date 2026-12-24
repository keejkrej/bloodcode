# Chat pane status

Code: `desktop/src/chat`, its demo in `desktop/src/chat/demo`, its place in the window in
`desktop/src/shell/pane.blood`. Checked on 2026-12-24 against our own server (`out/t3`), and on
2026-12-23 against the official one, 0.1.18-nightly.20261222.6627.

## Try it

```sh
. tools/dev-env.sh f3
blood build chatdemo.main -o out/chatdemo
out/chatdemo --headless-render chat.png --state timeline    # add --light or --size 900x860
out/chatdemo --measure                                      # frame times on 5,000 entries
blood build desktop -o out/t3desktop
desktop/src/shell/menu_check.sh out/t3desktop T3_PROGRAM 48906 out/chat   # menus and drafts, no message sent
desktop/src/shell/chat_check.sh out/t3desktop T3_PROGRAM 48904 out/chat   # real provider, two short turns
desktop/src/shell/work_check.sh out/t3desktop T3_PROGRAM 48905 out/chat   # queue, steer, live output; real provider
desktop/src/shell/past_check.sh out/t3desktop T3_PROGRAM 48907 out/past launch   # worktree launches, no model
desktop/src/shell/past_check.sh out/t3desktop T3_PROGRAM 48908 out/past past     # changes, rewinds, pictures, no model
```

Give absolute paths. The two parts of `past_check.sh` can run side by side; each takes about 25 seconds.
In them `shell/stand_in_claude.mjs` takes the place of the `claude` program: it speaks its protocol and
writes only the files that a message like `WRITE a.txt one` names.

States: `timeline running steps scrolled others draft long files commands models modes approval answers
question chosen several offline diff split unfolded nowrap terminal queue editing paused paused-edit retry skills family crew agents
aside fork side`.

The checks use homes of their own and a temp project. The two with a provider run on Claude Haiku and
keep to rule 6 of the plan (`shell/live_guard.blood`): the thread is supervised before anything is
sent, only the exact expected command is approved, and anything else is declined, stops the turn and
fails the check. The guard has stopped a run for real: Claude reached for a T3 tool outside the test.

## How it fits together

- `chat.blood` is the entrance: `draw`, `on`, `draw_diff`, and `State`, documented at its top. `on`
  returns `model.Action`s and effects for the host. Views do no I/O.
- `rows.blood` turns entries into rows, `timeline.blood` lays out and draws only the rows in view,
  `entries.blood` and `markdown.blood` draw one row.
- `dock.blood` is everything below the timeline: composer, menus, approvals, questions. `editor.blood`
  is the text field, `trigger.blood` finds `@`, `/` and `$` and ranks what they offer.
- `picker.blood` is the menu of models: a rail with every account and the favorites, the chosen one's models, the
  switches and the permissions below. `hero.blood` is the screen of a new thread. `marks.blood` has the providers'
  marks and the accounts' letters.
- `effort.blood` is the model menu's second column, with the effort and the other options of the model, and how the
  button tells them.
- `queue.blood` is the list of waiting messages, `keep.blood` what a draft is made of on disk.
- `place.blood` is where a new thread will work (current checkout or new worktree, and its base branch)
  and the card that shows the worktree being made ready.
- `turns.blood` is "Edit from here" and what a turn changed. `pictures.blood` shows attached pictures.
- `family.blood` is forks, side chats and agents: see [forks-and-agents.md](forks-and-agents.md).
- `asks.blood` goes through the questions of one request, `notes.blood` draws what happened to a conversation and lists
  an approval's answers, `now.blood` says at the end of the timeline what goes on beside it.
- `meta.blood` is the line below a message, `sent.blood` one's own message with its files, `plan_card.blood` a plan,
  `code_block.blood` and `table_block.blood` those blocks, `shine.blood` the light over words of work in progress.
- `find.blood` finds words in the open thread, `rail.blood` is the rail with the thread's own messages.
- `refs.blood` is the menu of branches, `notice.blood` the update an account needs, `tip.blood` the tooltip on a view.
- `diffs.blood` is the diff panel, `terminal.blood` the terminal pane.
- The shell holds one `State` for all threads; drafts, open rows and scroll places are kept per thread in it.
  `shell/drafts.blood` writes the drafts to disk.
- `taste.blood` is what the user chose about the pane (`Env.taste`): width, times, visible steps, the send key, diffs.
- The shell binds the keys. With `Env.host_keys` the chat leaves stop, model and permission keys to it.

## Works

| What | Checked how |
| --- | --- |
| New thread with the caret in the composer, typing, model menu by keyboard, send, answer, idle again | Real window, official server, Claude Haiku |
| Supervised mode: approval card, Approve clicked, the command ran and wrote its file | Real window, official server |
| After reconnect, pending requests outside the visible history page appear once at the live end. Loading their page puts them back in order. A lost approval reply leaves the restored request actionable. | Bounded thread snapshots, pagination, resolution events and a headless click after reconnect |
| Timeline: grouped work, folding, "Scroll to end", older pages keep the visible entry in place | Tests and PNGs |
| Streaming: one answer arrived in 7 pieces, from 272 to 1,987 characters | Real window, official server |
| Staying at the end, not moving when scrolled up | Tests, `--measure` |
| While a turn runs: queue or steer (`followUpBehavior`, Cmd+Enter for the other), move, edit, remove, send first; the next one starts by itself | Real window, official server; tests and PNGs |
| After recovery, inspect all messages marked `queueHeld`, edit or remove them and deliberately choose Resume queue. The original model, files and context stay with each message. Resume sends the displayed thread’s `snapshotSequence` and ordered `expectedHeldRunIds` so the server can reject concurrent changes. | Simulated snapshots and events, headless clicks at 360 and 900 pt, light and dark PNGs. Server restart still needs an integrated check. |
| A draft keeps its text and attachments when the selected provider becomes unavailable. If the catalog changes after Send, Retry holds the launch until that provider returns. | Headless editor test and simulated provider refresh before upload |
| Sending saves the provider, model, options and destination before upload or reconnect. A message or side chat waiting on a provider change proceeds only after acceptance or `OrchestratorProviderSelectionBusyError`. After refusal or a lost reply, choose the original provider and options again, then press Retry. A later model choice stays intact. | Client tests with delayed uploads, failures, retries and out-of-order replies |
| Messages go in submission order per thread. Stop prevents uploads from dispatching later. A stopped or failed submission has its own Retry and Discard controls alongside the next draft. The open client keeps the original text, model, options and file references in memory. An uncertain retry keeps its command ID. A confirmed refusal requires a fresh command ID. | Simulated uploads, disconnects, failed launches and side chats, headless clicks at 360 and 900 pt. Local files must still be available for uploads. |
| Stop stays available after a completed or failed turn while the thread has background work. On servers that support `thread.stop`, use the button beside Send or press Escape in an empty composer. | Simulated snapshots and task changes, headless button and shortcut tests |
| Stop during the first launch reaches the server as soon as the receipt or the thread listing confirms creation. A full listing after reconnect replaces the matching draft and lets the client subscribe to the accepted thread. | Simulated launch receipts, early Stop, lost replies, full snapshots and the older run interrupt command |
| Downloads replace the destination atomically with private permissions after a complete HTTP 200 response. Closing the connection or timing out before a signed URL arrives frees the destination. | Local loopback and simulated disconnects. Responses ending only at EOF are refused because completeness cannot be checked. |
| Command output grows while the command runs, and is complete afterwards | Real window, official server |
| Output and diffs the server leaves out load when opened | Output: real server. Diffs: tests only |
| `/` offers the provider's commands and skills, `$` the skills, `@` the files of the thread's own folder | Real window, official server |
| The model's effort and its other options, as the server lists them: told beside the model (as bars with `effortDisplay`), picked in the model menu or with their keys, kept per thread, and given to every turn, also a waiting one, one right after a change of model or provider, and one in a fork | In the browser with our server and stand-in agents, read from its database (`web/steps_options.mjs`); tests and PNGs |
| Drafts, and threads never sent, survive quitting with text, mentions, model and permissions | Real window, two runs of the app |
| Typing while nothing has focus goes to the composer | Real window; tests |
| New thread in a new worktree: base branch from a searched list, start from origin, default from `defaultThreadEnvMode`; stages with the setup script's output; Stop; Try again | Real window, our server, files looked at on disk; start from origin: tests only |
| "Edit from here": asks first, says what is lost, conversation only or with the files. The text returns to the composer, and a draft that is there stays | Real window, our server: files right after a rewind, unchanged after a refusal and after Escape |
| What one turn changed, and the whole thread, from the server's checkpoints, with "+N −M" | Real window, our server; without a checkpoint the list of edits is shown as before (tests) |
| Attached pictures small in the composer and in messages; files dropped on the window | Real window, our server, dropped through the app's own drop code; not by hand |
| Markdown: lists, tasks, tables, quotes, links, highlighted code, copy | Tests and PNGs |
| Composer: wrapping, selection, undo, input methods, paste, attachments | Tests and PNGs |
| Questions: one choice, several, own text; back and forth through a request, whose answers go together after the last one; one that nothing waits for can be dismissed | Tests and PNGs |
| Approvals with the provider's own answers and warnings, and why it asks in spite of full access | Tests and PNGs |
| An empty composer goes on after a stopped turn, or one at a usage limit (`manualContinuationOfRunId`) | Tests on both sides; PNG |
| Work beside the turns: what runs or waits, since when, details and Stop; an agent or side chat that needs an answer | Tests and PNGs |
| Find in the thread; the rail with one's own messages; what the context holds, and compacting a long rest first | Tests and PNGs |
| A new thread without a project; its branch, worktree and machine below the composer, also a new branch | Tests and PNGs |
| Every button that is only an icon has a tooltip with its keys after half a second, none on touch | Tests and PNGs |
| Diff panel: unified, split, wrapped, folded; opens from a file or with its key | Tests and PNGs |
| Terminal pane: colors, wide characters, keys, paste, scrolling | Real shells (see [shell.md](shell.md)); tests and PNGs |
| Light and dark equal the shell's palette; narrow window; sidebar collapsed | Tests and PNGs |

Times on 5,000 entries (1,878 rows), 900 x 860 pt at 2x, plain `blood build`:

| | Median | p95 | Worst |
| --- | --- | --- | --- |
| Scrolling, whole frame | 1.99 ms | 2.39 ms | 4.65 ms |
| Streaming, whole frame | 1.95 ms | 2.37 ms | 3.27 ms |

Opening it takes 3.6 ms of layout and a first frame of 42.7 ms.

## Not checked

- Questions on a live server. Declining is seen only through the guard, not as a step of its own.
- Opening a left-out diff on a live server: the guard allows no file edits.
- A rewind of a Codex thread, and one refused because of submodules, a shared folder or a running turn,
  in a window. The refusal seen there was a locked Git index; all of them take the same way.
- A drag from Finder by hand.
- Dictation and input methods by hand, VoiceOver.

## Missing compared with the original

- Menus: `#` pull requests; threads, machines, models and projects under `@`; `:` to insert a skill's
  text; the original's own `/secret` and `/clear`. Skills stay plain text
  instead of chips. Models that only one folder has are ignored.
- Queue: editing a waiting message changes neither its model nor its files.
- Model options: other lists are shown whole, not as
  menus beside it. The descriptions of choices are not shown. What was picked for a model comes back when that model
  is picked again, until the app closes; the original remembers it for good.
- Another provider picked during a turn: the server changes none then, so the choice waits and the next message takes
  it along, as in the original. If the app closes before that message, the thread keeps its old provider; the original
  keeps the choice. Between turns the change goes to the server at once, which the original leaves to the message.
- A usage limit says when it ends if the server knows; there is no "Resume at reset", because our server schedules none.
- No notice when the checkout left the branch a thread worked on, and no line for a provider's goal.
- Messages of guests, schedules and other agents look like one's own. No Mermaid drawings, no citations, and no cards
  for tools of MCP apps, secrets, links and handoffs. Tables copy as Markdown, CSV and HTML, not as a picture.
- Files have one icon for all types. A code block has no button that runs it in the terminal.
- A plan can be copied and downloaded, not saved into the workspace.
- Launches: no "Work locally" on the card, no percentage from our server, and `defaultThreadEnvMode` in a
  project's own `t3.json` is not read.
- Changes cover one repository. A thread cannot go back to the start of a change of provider, because
  the server refuses it.
- A log has no "copy path" button. A subagent's long prompt and result stay cut off.
- Drafts of answers to questions, and of edits to waiting messages, are not kept. Drafts of the official app are not taken over.
- A click on a picture opens it in the user's own app; there is no large view here. SVG files show a sign
  instead of the picture. Pictures dragged out of a browser, which are not files, are not taken.
- Text in the diff panel cannot be selected; a file's path can be copied.

## Known limits

- `@` shows the server's best 80 files. Its search forgives typing mistakes, so loose matches can follow.
- Typing without focus works for ASCII only.
- Unchanged lines in a diff open only when the whole file is known, which the model does not carry yet.
- The caret can sit in the wrong place in right-to-left text.
- For a frame after switching threads, a late update can show the old thread's entries.
