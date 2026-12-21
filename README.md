# Night Shift Crew

Overnight, unattended tech-debt cleanup. **SonarQube** says what is wrong, **Tirion** fixes it, **Omega** keeps the whole thing running and picks up after a crash. The agents never merge: every change is a pull request that SonarQube's quality gate has passed.

*The Big Boss has a plan. The Little Guy has concerns. Production has neither.*

## What it does

Two real Omega agents hand work to each other: the **planner** (`omega.agent.json`) and the **worker** (`omega.worker.json`), run through `omega.workflow.json`.

1. **Fetch** open issues from SonarQube Cloud for the target repo.
2. **Triage** each with a fixed policy (below). Most are refused, with a written reason.
3. **Queue** the safe ones, one job per issue key, saved to disk.
4. **Fix**: the worker runs `tirion --prompt` on the one file.
5. **Test** with the target's own tests. A failing change is discarded.
6. **Commit, push, open a draft PR**, then read the quality gate for that PR number and that exact commit.
7. A failed gate adds a commit to the same PR (never a force-push). At the strike limit the issue is quarantined.
8. A passing gate marks the PR ready. `PROPOSE` fixes also get the `needs-human` label.
9. A later night confirms a merged fix once the issue is gone from `main`. Until then the report says **fix awaiting confirmation**.

The agents' own model is a rule (`night-shift-policy`): the policy is configuration, not an LLM's judgement. Tirion is the only paid model.

## Triage policy

Mechanical, in `config/triage.json` and `adapters/typescript.json`. Order: security, sensitive path, no coverage, rule override, unused/redundant tag, otherwise `PROPOSE`.

| Bucket | Meaning |
|---|---|
| `AUTO` | Code smell tagged `unused` or `redundant`, file has test coverage, no security tag, not a sensitive path. Fixed unattended. |
| `PROPOSE` | Real logic changes. Tirion edits; the PR is labelled `needs-human` and is never auto-merged. |
| `REFUSE` | Vulnerabilities, security-tagged issues, auth/crypto/payment/permission/concurrency paths, files with no coverage. Recorded with the reason. |

## Setup

Needs Node 22.18+, `git`, the GitHub CLI (`gh`, logged in with write access to the target repo) and `tirion`.

```
npm ci
npm run verify   # typecheck, lint, tests with coverage, pull-the-plug test
```

The target and the caps are in `config/night.json`. Optional environment variables (never commit them): `SONAR_TOKEN` (public projects are read without it) and `DISCORD_WEBHOOK_URL` (without it the Discord step reports `not_configured`).

The SonarQube project must scan pull requests, and its TypeScript quality profile must activate unused-import rules (for example "Sonar way comprehensive"), or nothing can reach `AUTO`.

## Run

```
npm run night -- --mode balanced                       # one pass over the queue
npm run night -- --mode balanced --hours 6 --every 30  # the 6-hour unattended run
npm run report -- 2026-12-22                           # re-render a run's report
```

For the voicemail audio, install Piper (`pip install piper-tts`) and `ffmpeg`, download the voice (`python -m piper.download_voices en_GB-alan-medium`), and set `PIPER_VOICE_DIR` to the folder it was saved in. Without them the run still writes `script.txt`.

Keep the PC awake and plugged in. Output goes to `runs/<date>/`: `events.jsonl`, `queue.json`, `budget.json`, `report.html`, `script.txt` (and `report.mp3` when Piper is installed). Only one night shift runs at a time (`state/night.lock`).

### Modes and budget

`npm run ui` opens a control page at http://127.0.0.1:4173. It compares the projected cost of each mode for tonight's open issues, labelled examples or your own numbers, starts and stops a run, and shows its latest steps. It listens on this computer only.

| Mode | Cap | Strikes | PROPOSE | AUTO / PROPOSE model |
|---|---|---|---|---|
| Thrifty | $2 | 1 | deferred | haiku / haiku |
| Balanced (default) | $5 | 2 | yes | haiku / sonnet |
| Overdrive | $10 | 3 | yes | sonnet / opus |

Each job's cost is estimated first and refused if it does not fit the remaining budget. At 80% spent the mode drops one level. Budget-deferred jobs are **deferred, not failed**. Mode and remaining money are saved in `budget.json`, so a restart keeps the same wallet. Model prices in `config/night.json` are rough estimates; the report shows only costs Tirion actually reported.

## The pull-the-plug test

```
npm run plug-test
```

A child process runs the real night shift (Omega workflow and checkpoints, job store, PR ledger, git) and kills itself with `SIGKILL` at ten points: handoff, claim, while Tirion runs, patch, test, PR reserved, PR created, publish, gate, ready. It is restarted each time. The test then checks that every finished step happened once, each issue has one PR, and a second night opens nothing new. SonarQube, GitHub and Tirion are fakes in that test; git and Omega are real.

## The morning report

`report.html` has a **Plain / Adventure** toggle over the same data. The narrator reads only `events.jsonl`; every entry carries its step id and all numbers come from steps. Adventure mode adds an episode title derived from the night, fixed SVG panels, APPROVE links to the PR, a SNOOZE box that only dims a row on the page, and a voicemail script (rendered by Piper when installed). Themed words exist only in the report layer; code and logs use neutral names such as `quarantined`.

## Adding a language

Drop a file in `adapters/`; nothing else changes.

```json
{
  "language": "typescript",
  "detect": ["package.json", "tsconfig.json"],
  "install": "npm ci",
  "test": "npm test",
  "coverage": { "format": "lcov", "path": "coverage/lcov.info" },
  "sensitivePaths": ["*auth*", "*crypt*", "*payment*"],
  "ruleOverrides": { "typescript:S9383": "PROPOSE" }
}
```

Only `typescript.json` ships and is exercised. With no matching adapter the run refuses to start and names the missing file.

## Results so far

From the logs in `runs/`, all on the one sandbox repo:

| Run | Result | Reported Tirion cost |
|---|---|---|
| `2026-12-20` | 1 issue quarantined, 2 refused | $0.113 |
| `2026-12-20-2` | 1 PR passed the gate (`PROPOSE`, since merged), 2 refused | $0.055 |
| `2026-12-20-3` | That fix confirmed gone from `main`, 2 refused | none |
| `2026-12-21` | 2 refused | none |
| `2026-12-21-2` | 2 refused, summary sent to Discord | none |
| `2026-12-21-3` | 2 refused, started from the control page | none |

## Limits

- Exercised on one TypeScript sandbox repo.
- Real runs so far fixed one `PROPOSE` issue. `AUTO` fixes need the sandbox profile to activate unused-import rules.
- Gate polling is limited (`gate.maxPolls`); no gate result for the pushed commit counts as a failed attempt.
- Cost estimates are rough.
- Windows is the tested platform. A real Discord webhook has accepted a run summary (`demo-logs/night-run-discord.log`). Piper and ffmpeg have made real audio (`runs/2026-12-20-2/report.mp3`).
- The pull-the-plug test uses fakes for SonarQube, GitHub and Tirion. A kill during a real job has not been tried.
- The 6-hour unattended run has not been done.

See also `docs/DECISIONS.md`, `docs/BLOCKED.md`, `docs/AUDIT.md`, `CONTRACTS.md`. Licence: MIT.
