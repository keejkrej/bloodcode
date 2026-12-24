# Pull requests: client status

The panel for a thread's pull requests, in the code that the desktop app and the web client share.
Checked on 2026-12-24 against our own server with stand-ins for `gh`, `claude` and `codex`. Nothing here was
ever tried against the real GitHub.

- `desktop/src/model/pulls.blood`: what the screens get and what they can ask for.
- `desktop/src/client/pulls.blood`: links, reading, the folder's state, and the git work. Tests beside it.
- `desktop/src/shell/pulls.blood` and `pulls_view.blood`: the panel, its menu and its commands. Tests beside them.

```sh
. tools/dev-env.sh f3
web/build out/client
STEPS=$PWD/web/steps_pulls.mjs web/check.sh /ABSOLUTE/t3 48902 out/pulls out/client    # "Seen live", 36 s
out/t3desktop --headless-render "$PWD/x.png" --state pulls    # also pulls-none pulls-branch pulls-narrow pull pull-files
```

The steps make their own home, search path, sign-in and repositories (`tools/stand-ins.mjs`), so no real
account can be reached even when a stand-in is missing.

## What there is

| What | Checked how |
| --- | --- |
| The button in the header, "Open pull requests" in the palette, and the panel on the right with the thread's pull requests: title, branch, state, checks, review, conflicts, size | Live |
| Linking by address; opening on the host, copying the address, unlinking, waking the agent on news | Linking live; the rest in tests |
| Reading one: description, checks, reviewers, labels, commits, conversation with remarks on lines | Live, except the conversation, which has tests |
| Its changes, in the diff panel, a page of files at a time | Live; pages in tests |
| Making one: commits what is open, onto a new branch when on the default one, pushes and creates | Live: one order, on its own pushed branch, linked to the thread |
| An open pull request is brought up to date with "Push" | Tests |
| Nothing is sent twice: not after a double press, a lost socket or a reload. A lost answer is said to be unknown | Tests; the reload live |
| The branch or the changes differ from what was on screen: nothing is done, and the panel says so | Tests |

It shows when the server announces `threadPullRequests`. Only "Create", "Commit and create" and "Push" write to
the host, and each needs a press of its own.

## Missing compared with the original

- Merging, closing, marking ready, commenting, reviewing, asking for reviewers, rerunning checks. The server has them.
- The list of all pull requests, stacks, and issues.
- The sidebar's mark on threads with a pull request does not open the panel.
- Text in the panel cannot be selected. Addresses in it can be opened.
- Pictures in a description show as links.
- Hosts other than GitHub: links to them are kept and shown, but the server cannot read them.
- On the phone the panel does not exist, and the changes could not be fetched there: its bridge takes no job
  that posts text.
