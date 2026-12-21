# Decisions

Design choices made while building, with the reason. Newest at the bottom.

## Answers from the owner (preflight, 21 Dec 2026)

- PR #1 and the sandbox setup PR may be merged once their checks pass. If the sandbox gate is red only because of the deliberate debt, merge anyway; the gate itself is never changed.
- The sandbox's SonarQube profile is switched by the owner to "Sonar way comprehensive" (the active "Sonar way core" profile has no S1128, so no AUTO issue can exist until then).
- The Omega CLI, Piper and a voice may be installed.
- Nightly caps: Thrifty $2, Balanced $5, Overdrive $10.
- The owner starts the 6-hour run, on the night of 22 Dec, with one tested command.
- SONAR_TOKEN and the Discord webhook come later. Everything is built to work without them.

## Agents

- **The agents' model is a rule, not an LLM.** `planner` and `worker` are real Omega agents (`omega.agent.json`, `omega.worker.json`), run by Omega's workflow runner with its tools and checkpoints. Their `night-shift-policy` model calls the tool a step names. Reason: the brief wants triage to be configuration, "mechanical, not vibes", and an LLM deciding which function to call would spend tokens and could pick wrong. Tirion is the only paid model.
- **One workflow per job attempt** (`omega.workflow.json`): handoff, claim, patch, test, publish, gate, ready. Each node's checkpoint is saved to `runs/<date>/checkpoints/` and a restart resumes from it. Each step also checks the job store first, so a step that finished before the kill does nothing when it is run again. The store is the truth; the checkpoint saves time.
- **Failure ends the attempt, not the process.** A failed step moves the job back to `queued` (or `quarantined` at the strike limit), and later steps of that workflow skip. A crash in our own code stops the night loudly rather than being swallowed.
- **PROPOSE fixes** follow the same path and get the `needs-human` label; AUTO fixes are marked ready for review. Nothing merges.
- **One PR per issue, ever**, enforced by the PR ledger in `state/pr-ledger.json`, which lives outside the dated run folders so every night sees it.
- **Gate by pull request number.** The gate result counts only when SonarQube reports the analysed commit equal to the commit the worker pushed. Polling is limited (`gate.maxPolls`); running out of polls is a failed attempt, not a pass. This reads SonarQube's public `project_pull_requests/list` endpoint, so it works without a token.
- **After a failed gate** the worker checks out the pushed branch and adds a commit, with the failure reason in the Tirion prompt. It never force-pushes (`gitOps` has no force option).
- **Batching same-file issues in one Tirion call (Thrifty) is not built.** It conflicts with "one PR per issue key, ever". Thrifty instead runs AUTO only, the cheapest model, one strike, and defers big files.
- **The `change` field** is taken from `git diff` of the working tree (`gitOps.describeDiff`), not from what Tirion says it did.
- **Only one worker at a time**: `state/night.lock` holds the process id; a lock from a dead process is replaced.
- **Watch loop for the long run.** `--hours 6 --every 30` keeps the process alive after the queue empties and looks for new issues, merged PRs and closed PRs every 30 minutes, until the deadline. The deadline is saved, so a restart keeps it. The log says plainly when the queue was empty.
- **Resume by run pointer.** `state/current-run.json` names the unfinished run, so a restart after midnight continues the same run folder.

## Budget and modes

- Estimated cost = a base per model plus a rate per thousand file tokens (`config/night.json`, `rates`). The rates are rough: the first real run will show how far off they are, and the report shows only the real, reported costs.
- The estimate is reserved before the Tirion call and replaced by the real cost after. A crash between the two counts the reservation as spent, never as free.
- The wallet is the starting mode's cap. At 80% spent the mode drops one level, once. The wallet is not refilled or shrunk.
- A stopped run continued with a different, named mode takes that mode's rules and cap, and queues deferred jobs again. Spent money carries over, so it is not a fresh wallet. The same command, or one with no `--mode`, continues unchanged.
- Deferred is not failed: no strike, back in the queue next night.
- Models: AUTO uses the cheaper model, PROPOSE the stronger one, by mode.

## Report

- The narrator reads only `events.jsonl`. The run's project, mode and budget are therefore written into events (`start run`, `resume run`, `finish run`).
- A fix is called "fix awaiting confirmation" until a later night sees its PR merged and the issue gone from main (`confirm fix`).

- `npm run report` narrates too, not only a night run. Piper writes WAV only, so `ffmpeg` makes the MP3; if either is missing there is a script and no audio. The voice stays outside `runs/` and is found through `PIPER_VOICE_DIR`.

## Omega checks

- `omega.eval.json`, `omega.simulation.json` and `.omega/framework/` were generated for a placeholder agent and could only check for `Echo:`. They are removed. `omega eval` can only drive the echo model, which cannot run our rule-based agents, so the real evals are the vitest suite and `npm run plug-test`. `npm run validate` checks both agent specs and the workflow with the Omega CLI.
- The scaffold files `tools.ts`, `skills.ts` and `quickstart.ts` are removed; the real tools are in `src/agents/`.

## Sandbox

- Both of the sandbox's projects are public, so SonarQube reads need no token. `SONAR_TOKEN` is read from the environment if present and never printed or stored.
