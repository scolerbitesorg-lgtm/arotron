# Arow 2 — orchestrator design

Status: proposal, nothing built yet. Arow 1 keeps running untouched.

## What Arow 1 is today

One Node process on nova (`/root/arotron`, `node start.mjs`), 223 tools, four channels (HTTP hook,
Telegram bot, web chat, voice), one browser engine (CDP for the live view, Playwright for forms),
the phone relay, a memory file in a private repo, a job queue and a 30-second watchdog.
It answers a message, picks tools, runs them in the same process, and replies. That works and stays.

Its limits: every task shares one process, one browser profile and one context; a long browser job
blocks chat; nothing splits a big task into parts that run in parallel or in a different risk class.

## What Arow 2 adds

A second, always-on process that owns work instead of conversations:

- **owns the queue** — every task gets an id, a state, an owner and a deadline
- **spawns workers** — each worker is its own process with its own tool set and its own temp root
- **routes by intent and risk** — cheap reads stay in one worker, anything touching accounts,
  money or outbound messages stops at the orchestrator for the owner's word
- **collects results** — a worker returns a contract, not prose (see below)
- **never drives the browser itself** — it has no browser tools, so the owner's rule
  ("Arow does every signup and form fill") is enforced by the tool set, not by good behaviour

Port 8790, same box, same keys directory, started by the same watchdog.

## Agents and their tool sets

| Agent | Job | Tools it has | Tools it must not have |
|---|---|---|---|
| **orchestrator** (Arow 2) | queue, routing, escalation, summaries | `task_create`, `task_update`, `spawn`, `worker_status`, `memory_read`, `memory_write_summary`, `report_owner` | browser, shell, git, keys |
| **browser** | pages, forms, signups, captcha, downloads | `browser_open`, `click`, `type`, `key`, `screenshot`, `read_page`, `form_fill`, `captcha_solve`, `relay_status`, `relay_toggle` | shell, git, keys, memory write |
| **research** | read the web, compare, cite | `web_search`, `http_get`, `read_page`, `extract`, `save_note` | browser forms, shell, git |
| **code** | repo work, tests, push | `fs_read`, `fs_write` (repo only), `run_tests`, `git_commit`, `git_push` | browser, shell outside repo, keys |
| **media** | video, images, voice | `ffmpeg`, `image`, `tts`, `video_gen` | browser, git, keys |
| **ops** | service, disk, logs, keys | `shell`, `service_restart`, `disk_report`, `disk_sweep`, `log_tail`, `keyset` | browser, git push to public |

Every worker gets `work/tmp/<task_id>/` as its only writable scratch space, deleted when the task
ends. Promotion out of temp is an explicit call, so nothing leaks.

## Routing rule

1. Explicit tool need wins: the task names a browser, a repo, media or the shell.
2. Otherwise match intent: read/compare → research; fill/click/login → browser; build/push → code;
   render/speak → media; service/disk → ops.
3. Risk gate before spawn: money, credentials, keys, outbound messages to other people, deletes
   outside `work/tmp` → orchestrator stops and asks the owner. A worker never asks the owner directly.
4. A worker that hits a missing tool returns `needs_tool`; the orchestrator grants it, reroutes, or
   escalates. It never improvises a tool it was not given.
5. One owner per resource, always: browser profile → browser agent, repo worktree → code agent,
   keys → ops agent, queue and memory summaries → orchestrator. Everyone else requests through the queue.

## Result contract

Every worker returns this JSON and nothing else:

```
{
  "task_id": "...", "agent": "browser", "status": "ok | failed | blocked",
  "started_at": "2026-12-12T20:31:28+05:30", "ended_at": "...", "seconds": 92,
  "steps": [{ "step": "open reset page", "start": "...", "end": "...", "seconds": 6 }],
  "evidence": [{ "type": "url | file | log", "ref": "https://... or /work/keep/x.png" }],
  "text": "the exact text the screen showed",
  "blocker": { "step": "captcha click", "reason": "grid read returned 0 cells" },
  "next": "what should happen now, one line"
}
```

Rules that make it usable: `status: ok` requires at least one evidence item; a failure names the step
that broke; `text` is copied, never summarised; timings come from the worker's own clock, and the
orchestrator records its own timings for the same task so a stalled worker is visible.

## Shared data rule

One writer per store, no exceptions:

- **queue** (`data/queue.json`) — orchestrator only, atomic write (tmp file + rename)
- **memory** (`mem.js` repo file) — orchestrator writes summaries; workers read a snapshot
- **keys** (`/root/keys`) — ops agent only, through `/api/keyset`, never echoed
- **browser profile** — browser agent only; two workers never share a profile
- **repo** — code agent only; it commits private first, then the sanitised public mirror
- **work/tmp** — one root per task, owned by that task, removed on end

Cross-store reads are fine. Cross-store writes are a bug. A `.lock` file with pid and timestamp
guards the two places that cannot be atomic (repo worktree, keys directory); a stale lock older than
10 minutes is broken by ops and logged.

## What gets built first

1. `worker.js` with the contract above and a tool allowlist per agent (no browser in the orchestrator)
2. the queue with atomic writes and one writer
3. browser + research workers (the two that carry today's work)
4. code and ops workers
5. media worker last
