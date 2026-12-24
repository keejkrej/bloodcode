# Scheduled tasks: client status

The settings page for prompts that the server sends by itself, in the code that the desktop app and the web
client share. Checked on 2026-12-24 against our own server with a stand-in for `claude`.

- `desktop/src/model/tasks.blood`: what the screens get and what they can ask for.
- `desktop/src/client/tasks.blood`: the list, saving, and the orders for one task. Tests beside it.
- `desktop/src/shell/tasks.blood`, `tasks_view.blood`: the page and its form. Tests beside them.
- `desktop/src/shell/zones.blood`: reads and writes a day and time by this machine's clock, over the change to
  summer time. `desktop/src/chat/textbox.blood`: a field of several lines, made from the composer's editor.

```sh
. tools/dev-env.sh f3
web/build out/client
STEPS=$PWD/web/steps_tasks.mjs web/check.sh /ABSOLUTE/t3 48911 out/tasks out/client    # "Live" below, 28 s; also uses the next port
STEPS=$PWD/web/steps_task_due.mjs web/check.sh /ABSOLUTE/t3 48904 out/task-due out/client    # a run by the clock, 30 to 90 s
out/t3desktop --headless-render "$PWD/x.png" --state tasks    # also tasks-none task task-new task-narrow fleet-tasks
```

## What there is

| What | Checked how |
| --- | --- |
| The page, which is there only when the server announces one of `oneTimeSchedules`, `scheduledTaskThreadModes`, `scheduledTaskSendMode`, `scheduledTaskGateScripts`; "New scheduled task" in the palette | Live; tests |
| The list: schedule, next run, how the last run ended and why it failed | Live; the failure in tests |
| Making one, with a prompt of several lines | Live, against the server's database |
| Starting from one of the original's three templates, while there are no tasks yet | Live |
| The model's options, such as its effort, as the server lists them. Another model starts without any | Live, in the server's database; tests |
| A task starts because its time has come, with the page closed: its thread appears in the list by itself, once | Live |
| Changing one, also after a refusal | Live |
| The note about a missing field goes as soon as the field is filled | Live; tests |
| Pausing, going on, deleting after a question | Live |
| Running at once: one press, one run, never repeated by itself | Live: counted in the database; tests |
| A new thread for each run, in a new worktree, also in a project without a remote | Live |
| One thread for all runs, going on in it, and opening it from the menu | Live |
| One thread with a fresh session each run; steering or queueing; a gate script; a folder of one's own | Tests |
| At a time on chosen days, once, or every so many minutes | Minutes live; the others in tests |
| With several machines the page has the tasks of one, chosen at its top as in the settings; a form goes away with its machine | Live, with two of our servers; tests |
| A task that is saved again after a lost answer stays one task | Tests |

Runs have full access, as in the original, and the form says so. The list is asked for only while the page shows.

## Missing compared with the original

- Webhook tasks are shown and can be changed, paused or deleted, but not made, and their webhook stays as it
  is: our server does not receive webhooks, and the form says so. The official server does, but it announces
  nothing that would tell the two apart, so the form does not offer it there either.
- An option of a model whose values are not in the server's list is kept, but not shown.
- The menu of threads has the 14 latest of the project, without a search. The base branch is typed, not picked.
- "New scheduled task" in the palette makes one for the machine the settings show, not for the open thread's.
- No calendar for the day of a single run.
- A form that was not saved is gone after "Cancel", without a question.
- The page does not exist on the phone.
