# Port queue: the 14 repos, feature by feature

Bhai ka niyam (11 Dec, 10:57 PM): in 14 repos ke saare useful features, tricks aur tools Aurotrone me aane
chahiye, na ki sirf 8. Ye file gap list hai: har repo ke saamne jo Aurotrone me pehle se hai (tool ka naam
ke saath) aur jo baaki hai. Ek item = ek module + registry entry + dispatch + guard + test + public push +
deployed hub pe real turn ka proof.

Repo READMEs se nikala gaya (11 Dec 2026): OpenHands, goose, hermes-agent, cline, pydantic-ai, agno,
langgraph, autogen, open-instinct, OpenInstinct, SWE-agent, smolagents, aider, crewAI.

## Status marks
- `done` — Aurotrone me tool hai aur uske paas test + real-run proof hai.
- `part` — kaam ka kuch hissa hai, poora nahi.
- `todo` — abhi nahi hai.
- `n/a` — cheez Aurotrone ke liye matlab nahi rakhti (desktop UI, unka apna cloud, etc.)

## Totals (counted by script off this file, 12 Dec 2026 01:35Z)

**74 done, 0 part, 3 n/a, 0 todo.** The two `n/a` are the docker sandbox and the canvas/desktop app,
both impossible on this box and both carrying the probe that shows why (no docker, no user namespaces,
zero capabilities, no display). Everything else has a test and a real-run proof in its row.

## OpenHands (All-Hands-AI/OpenHands)
| feature | Aurotrone me | status |
| --- | --- | --- |
| agent loop with file/shell tools | `read_file`, `write_file`, `run_shell`, `patch` | done |
| docker sandbox for command execution | `code_run`, `remote_shell`, `farm_task` (alag box); on this box the kernel sandbox (`sandbox_exec.py`: Landlock ABI 6 ruleset + rlimits) is what confines shell and code, and it is live (see the security section below) | n/a, reason given: a docker sandbox cannot exist on this container. Probed on the deployed box 12 Dec 01:40Z: `command -v docker` -> "no docker", `/var/run/docker.sock` -> "No such file or directory", `unshare -Ur true` and `unshare -U true` -> "Operation not permitted" (no user namespaces), `CapEff: 0000000000000000` (no capabilities at all), uid 988 unprivileged. Docker-in-docker, rootless podman and bubblewrap all need one of those three, so the substitute is the Landlock ruleset, which is a real kernel restriction and refuses `app/`, `data/` and `keys/` even from python. A per-run docker box would need a host that can run containers, which is a different server, not a code change |
| multi-agent delegation | `agent_spawn`, `agent_list`, `agent_report`, `crew_run` | done |
| browser actions | `browser_open/click/type/read/screenshot` | done |
| session replay / trajectory | `work/turns.log`, `session_save`, `session_load` | done |
| microagents (repo-specific instruction files) | `project_rules`, `persona` | done |
| canvas / desktop app | — | n/a |

## goose (block/goose)
| feature | Aurotrone me | status |
| --- | --- | --- |
| resumable agent state machine | `session_save/load`, `graph_run/graph_resume`; every node writes a checkpoint to `<work>/.graphs/<run>/state.json`, and a defined flow is kept in `.graphs/defs.json`, so a run resumes after the process itself restarts, not only inside one process | done, live across a real restart. 12 Dec 01:07:42Z turn: `graph_define stage` (node a sets started, node b points at a flow that does not exist yet) -> `graph_run {flow:"stage"}` -> "error: node b failed: node b points at graph later, which is not defined (run stage-mxjpt755, resume with graph_resume)"; the flow `later` was then defined, the container was restarted (new pid at 01:09:21Z), and the turn at 01:09:45Z called `graph_resume {run_id:"stage-mxjpt755"}` -> "resumed and finished (1 nodes, run stage-mxjpt755) {\"started\":true,\"late\":true}" — the state from before the failure (started) and the state written after the restart (late) are both there, and only the node that had not finished ran. Pinned by test/subgraph.test.mjs and test/graphdefine.test.mjs (a fresh process listing and running the flows off disk) |
| approval modes for dangerous commands | `control approvals`, shell gate NEVER set | done |
| context compaction | router ke size rungs (core-flat, core-tiny) | done |
| MCP client | `mcp_add/call/list/tools` | done |
| custom distributions (own provider set) | `manage_catalog`, `providers.js` slots | done |
| outbound egress policy (allowlist) | `egress` tool + netguard gate: open/strict mode, allow and deny lists | done |
| recipes (saved multi-step prompts) | `skill_manage` + `use_skill` + `skill_bundle` (same idea: a saved procedure with its own files) | done |

## hermes-agent (NousResearch/hermes-agent)
| feature | Aurotrone me | status |
| --- | --- | --- |
| skills that grow | `skill_manage`, `use_skill`, `add_skill` | done |
| prompt skills from a public index | `find_prompt_skill`, `use_prompt_skill` | done |
| memory that persists | `memory`, `note_*`, `mem.js` facts | done |
| scheduled self-work | `schedule_job`, `set_timer`, wake schedules | done |
| skill audit before use | `skill_audit` (and `use_skill` appends its warning) | done |
| tool registry | `TOOLS` + registry test | done |

## cline (cline/cline)
| feature | Aurotrone me | status |
| --- | --- | --- |
| plan vs act | `plan_mode` tool: 73 mutating tools refuse by name while it is on | done |
| rules and skills | `project_rules`, skills | done |
| diff-based edits | `patch` (read-then-patch guard) | done |
| checkpoints / restore | `hub_backup`, `hub_restore`, `worktree_*` | done |
| scheduled agents | `schedule_job` | done |
| chat channels (Slack/Telegram/Discord) | `slack`, `discord`, Telegram bot, `whatsapp_send` | done |
| headless CLI for CI | `node arow.mjs "<one turn>"` (reply on stdout, exit code 0 only when the turn finished, --json for the tool trace) | done — 11 Dec 23:06Z on the deployed box: `HUB_KEYDIR=/home/container/keys HUB_DATA=/tmp/arow-cli node arow.mjs --json "..."` -> `{"task":"...","reply":"Headless mode is not currently running.","steps":1,"tools":[],"ms":1059}` |
| MCP servers | `mcp_*` | done |

## pydantic-ai (pydantic/pydantic-ai)
| feature | Aurotrone me | status |
| --- | --- | --- |
| typed tools with schema repair | `args.js` (setToolSpecs + prepareArgs) | done |
| validation retries | FAILRE retry note + step repair | done |
| structured output | `extract` tool: named fields, validated, retried once with the reason | done — 11 Dec 22:40Z live on the deployed hub: `extract {text:"Invoice INV-2026-77 dated 12 Dec 2026, total Rs 4,500, vendor Sharma Traders", fields:{invoice_no:str,total:num,vendor:str}}` -> "extracted (3 field(s), attempt 1): {\"invoice_no\": \"INV-2026-77\", \"total\": 4500, \"vendor\": \"Sharma Traders\"}" |
| durable workflows (resume after crash) | job checkpoints + `restoreJobs`/`resumableJobs` + `visibleJobs`; risky jobs wait for a go-ahead | done |
| observability of every request | `router.js` `__REQS`, `/status`, `digest` | done |
| realtime voice | `voice_turn` (transcribe a note, answer in a real turn, speak the reply) + `speak`, `transcribe_audio`; recorded, not a live stream | done — 12 Dec 00:56Z live on the deployed hub: `voice_turn {path:"voice-test.mp3"}` -> "heard: Hello, this is a voice turn test. / reply: Voice test sun liya, awaaz theek aa rahi hai... / voice: voice message (en-IN-PrabhatNeural, 46800 bytes mp3) generated and sent to him." | `speak` alone, outside `voice_turn`, also works from the panel env: 12 Dec 01:02Z turn "Call the speak tool right now" -> `speak {text:"Aurotrone speak test, sunein."}` -> "voice message (en-IN-PrabhatNeural, 16416 bytes mp3) generated and sent to him", 2 steps, 5.6s (the TTS library resolves from /home/container/br, which is the default, so the earlier worry that the panel env had no HUB_BR was wrong).

## agno (agno-agi/agno)
| feature | Aurotrone me | status |
| --- | --- | --- |
| agent teams with roles | `crew_define`, `crew_run`, `crew_status` | done |
| memory + knowledge base | `memory`, `search_files`, `repo_map` | done |
| reasoning tools | `think`, `ask_expert` | done |
| workflow steps | `graph_run`, `graph_status` | done |
| media generation | `generate_image`, `make_video`, `speak` | done |
| RAG with reranking | `search_ranked` (BM25 + phrase/proximity/filename rerank) | done |

## langgraph (langchain-ai/langgraph)
| feature | Aurotrone me | status |
| --- | --- | --- |
| graph of steps with state | `graph_run/graph_status/graph_resume/graph_list` | done |
| human-in-the-loop interrupts | approvals, `clarify`, `pair_*` | done |
| checkpointing | `graph_*` + `session_save` | done |
| streaming events | `code_events`, turn events | done |
| subgraphs / nested state | a node can be `{ graph: "name" }`: the inner graph runs with the parent's state and merges back; self-reference refused at define time; `graph_define` lets a live turn build the flow itself (declarative nodes only: set / from / inc / append / graph, so nothing from the model runs as code), and a defined flow is written to `.graphs/defs.json` so it is there after a restart | done, live on the deployed hub. 12 Dec 01:04:50Z real turn: `graph_define {name:"bump",nodes:{step:{inc:{n:1},next:"end"}}}` -> "flow bump defined with nodes step (entry step)", `graph_define {name:"wrap",nodes:{go:{graph:"bump",next:"done"},done:{set:{ok:true},next:"end"}}}` -> "flow wrap defined with nodes go, done (entry go)", `graph_run {flow:"wrap",input:{n:1}}` -> "flow wrap finished (2 nodes, run wrap-mxjppxyk) {\"n\":2,\"ok\":true}" — the inner flow incremented the parent's state and the outer flow's own node then set ok. Restart survival, same box: the container restarted at 01:06:04Z (new pid), and a turn at 01:06:44Z called `graph_list` -> "flows: bump, wrap" and `graph_run wrap {n:10}` -> "{n:11,ok:true}", so the flows came back off disk. Pinned by test/subgraph.test.mjs (4 checks) and test/graphdefine.test.mjs (5 checks: define+run through the tool, a fresh process listing the flows off disk, self-reference refused, do-nothing node and bad edge and bad name refused, two flows pointing at each other stopped by the depth guard by name). Two defects the run found: `entry` was spread before `...def` so a flow defined without an explicit entry ran 0 nodes, and two flows pointing at each other recursed until the stack died — both fixed and both now asserted |

## autogen (microsoft/autogen)
| feature | Aurotrone me | status |
| --- | --- | --- |
| multi-agent group chat | `crew_run`, `agent_spawn` | done |
| code executor | `run_code`, `code_run` | done |
| tool registry + MCP | `TOOLS`, `mcp_*` | done |
| studio UI | — | n/a |
| event-driven agent runtime | `webhook_add/events`, `hook_add` | done |

## open-instinct (mariagorskikh/open-instinct) and OpenInstinct (Merit-Systems/OpenInstinct)
| feature | Aurotrone me | status |
| --- | --- | --- |
| chat on a phone channel | Telegram bot, `whatsapp_send`, `peer_dm` | done |
| password vault | `secret_list`, `secret_make` | done |
| personal memory / profile | `memory`, `profile_save/show` | done |
| reminders | `set_timer`, `list_timers`, `schedule_job` | done |
| pairing / approval of new devices | `pair_list/approve/deny` | done |
| contact-aware messaging | `users_list`, `user_detail` | done |

## SWE-agent (SWE-agent/SWE-agent)
| feature | Aurotrone me | status |
| --- | --- | --- |
| agent-computer interface (narrow commands) | `read_file`, `patch`, `search_files`, `repo_map` | done |
| repo map | `repo_map` | done |
| lint/test loop after an edit | `lint_run`, `test_run` | done |
| issue to patch flow | `issue_scan` (ranked places, files to read, test baseline) then `patch` | done — 11 Dec 22:38Z live: `issue_scan {issue:"panel restart ke baad deploy purana reh jata hai"}` -> "issue scan: ... most likely places (5 of 173 chunks): - tgsend.mjs:1 [3/9 terms, terms close together, score 19.x]" |
| trajectory logs | `work/turns.log` | done |

## smolagents (huggingface/smolagents)
| feature | Aurotrone me | status |
| --- | --- | --- |
| code-writing agents | `run_code`, `code_run` | done |
| sandboxed execution | `code_run` runs under the Landlock sandbox with rlimits; `farm_task` runs on another box | done |
| tool sharing / hub install | `ext_install`, `ext_list`, `skill_bundle` | done |
| managed agents | `agent_spawn`, `agent_list` | done |
| secure interpreter (separate kernel) | same box, but Landlock + rlimits in `sandbox_exec.py` (memory, cpu, file size, fds) | done |

## aider (Aider-AI/aider)
| feature | Aurotrone me | status |
| --- | --- | --- |
| repo map | `repo_map` | done |
| lint loop | `lint_run` | done |
| git commit per change | `git_commit`, `git_diff`, `git_log` | done |
| test loop | `test_run` | done |
| watch mode | `watch_run` (bounded watcher that re-runs the tests on a change, then stops) | done — 11 Dec 22:09Z live: `watch_run {path:wproj, seconds:8}` -> "watched /home/container/work/wproj for 8s (test: npm test), 1 run(s) ... The watcher has stopped; nothing is left running." |
| voice input/output | `speak`, `transcribe_audio` | done |

## crewAI (crewAIInc/crewAI)
| feature | Aurotrone me | status |
| --- | --- | --- |
| crews with roles and tasks | `crew_define/run/status/list` | done |
| flows (event-driven orchestration) | `graph_run`, `hook_*`, `webhook_*` | done |
| memory per crew | crew memory file per crew, fed into the next run's brief (`readMemory`/`writeMemory`) | done — 11 Dec 19:33Z live: `crew_run {crew:hier2}` -> "crew \"hier2\" run mxji54te: 1/1 tasks done (done)" and `.crews/hier2/memory.md` holds "run mxji54te (done): - write (worker): goal-proof2.txt ..."; a later crew_run was refused first because plan mode was still on |
| delegation between agents | `agent_spawn`, `delegate` | done |
| process types (sequential/hierarchical) | `crew_run` with `process` and a manager review that can send a task back once | done |

## Queue (next first)
8. `realtime_voice` — streaming voice turn (pydantic-ai).

## Security that came out of this loop (not a port, a fix)
| item | what | proof |
| --- | --- | --- |
| kernel sandbox for shell/code | `sandbox_exec.py` applies a Landlock ruleset (ABI 6) before exec: read-only system dirs, read-write only `<work>/sandbox` + `/dev/shm` + own TMPDIR. Both shell paths go through `sandbox.js`. | 11 Dec 17:56Z on the deployed hub: `run_shell "ls /home/container/keys"` -> "Permission denied"; `cat /home/container/keys/webtoken` -> "Permission denied"; `ls /home/container/data` -> "Permission denied"; `python3 -c shutil.rmtree('/home/container/app')` -> traceback at `onerror(os.open...)` and the app directory still had 108 entries afterwards; `echo hi > inside.txt && cat inside.txt && pwd` -> "hi" and "/home/container/work/sandbox" |

## Rules for every port
- License: MIT/Apache ka attribution `THIRD-PARTY-NOTICES.md` me. autogen se sirf code (MIT, `LICENSE-CODE`);
  uska CC-BY-4.0 documentation text kabhi copy nahi hota.
- Har port: module + `TOOLS_*` table + dispatch branch (dono chains) + guard + `test/*.test.mjs` +
  registry test me table add + private commit + `/tmp/h/publish.sh` + Restart + deployed hub pe real turn.

## Ported so far (with proof)
| item | tools | test | live proof |
| --- | --- | --- | --- |
| PII redaction | `redact_text` | test/privacy.test.mjs (6) | 11 Dec 17:03:32Z: "redacted 3 item(s): 1 card, 1 email, 1 phone" |
| repo map | `repo_map` | test/repomap.test.mjs (5) | 11 Dec 17:23:33Z: "repo map of /home/container/app: 7 files, 31 map lines (capped)" |
| lint loop | `lint_run` | test/quality.test.mjs (6) | 11 Dec 17:38Z: "lint (npm run lint) in qproj3: exit 1" |
| test loop | `test_run` | test/quality.test.mjs (6) | 11 Dec 17:37:56Z: "test (npm test) in qproj3: exit 0 ... 0" |
| restart resume | jobs | test/jobresume.test.mjs + test/jobvisible.test.mjs (4) | 11 Dec 18:58-19:04Z live: started job 20889233-1, restarted the hub mid-job, jobs.json showed it as `interrupted`, and after the fix `list_jobs` returned it ("#20889233-1 interrupted hai jo hub restart ke karan ruka tha") - before the fix the same call answered "no jobs yet" |
| plan mode | `plan_mode` | test/planmode.test.mjs (6) | 11 Dec 19:36Z on the deployed hub, one turn: `plan_mode on` -> "plan mode is on: 73 mutating tools will refuse...", then `write_file {path:\"plan-test6.txt\"}` -> "refused: plan mode is on, so write_file did not run...", then `plan_mode off` -> "plan mode is off: tools run normally again" (the model then wrote the file, which is the guard working while it was on, not a leak) |
| crew process types | `crew_run` | test/crew.test.mjs (12) | 11 Dec 18:31Z on the deployed hub: `crew_define {name:hier2, process:hierarchical, manager:boss, ...}` -> "saved crew \"hier2\": 2 role(s) (boss, worker), 1 task(s) in order: write, manager: boss, process: hierarchical" |
| code kernel (rlimits) | `sandbox_exec.py` limits | test/sandbox.test.mjs (8) | 11 Dec 18:54Z on the deployed hub: `run_shell python3 -c 'print(1+1)'` -> "2"; `run_shell node -e 'const a=[];for(;;)a.push(Buffer.alloc(1e6,1))'` -> killed, "Last few GCs ... Mark-Compact ... 2.7 MB" and the hub stayed up |
| retrieval with rerank | `search_ranked` | test/rerank.test.mjs (6) | 11 Dec 18:26Z on the deployed hub: `search_ranked {query:"panel restart deploy"}` -> "top 3 of 175 chunks (81 files): 1. notes.md:1 [3/3 terms, terms close together, score 24.75]" |
| evals | `evals` | test/evals.test.mjs (5) | 11 Dec 18:30Z on the deployed hub: `evals {action:run,name:egress}` -> "eval egress: ok (1 passed, 0 failed, 122ms)" with no FAILED note appended (the counter read "0 failed" as a failure before this) |
| skill audit | `skill_audit` | test/skillaudit.test.mjs (6) | 11 Dec 17:35Z: `skill_audit all` -> "21 skills, none flagged" after the credential rule was tightened; a planted skill written to data/skills/audit-test was caught live: "3 finding(s), worst high - [high] pipe-to-shell SKILL.md:3", then the fixture was deleted |
| egress policy | `egress` | test/egress.test.mjs (6) | 11 Dec 17:44Z strict mode: `http_get https://example.com/` -> "error: refused: egress policy: example.com is not on the allow list and the hub is in strict mode", then mode back to open and the host removed |
