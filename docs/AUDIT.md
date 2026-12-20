# Audit: night-shift-agents

Date: 2026-12-20. Agent repo at `f894dc8`, sandbox repo at `f7027ba`. Assessment only: no code was changed in either repo.

**Summary.** The build is green, but nothing runs end to end. `src/` holds seven library modules that only tests and the plug-test call. There is no planner, worker, narrator, budget or Omega integration. Several existing modules would give wrong answers in a real run, and SonarQube's quality gate is currently failing on both `main` branches.

**Sources.** `docs/BRIEF.md` and `CONTEXT.md` are not in the repo. This audit uses the brief supplied in chat, `CONTRACTS.md` and `README.md`. "Probed" means the real module was run against temporary files or a mocked `fetch`.

## 1. Inventory

### Source

| File | What it does | Matches the contract? |
|---|---|---|
| `src/core/events.ts` | Event type, step id formatter, validator | Signatures yes. Behaviour partly: see H5, M1 |
| `src/core/eventLog.ts` | Appends to and reads `events.jsonl` | Signatures yes. Loses an event after a crash: H4 |
| `src/core/jobState.ts` | Job states and legal transitions | Signatures yes. Brief no: no retry, no return from `deferred`: H1 |
| `src/core/jobStore.ts` | Saves the queue to `queue.json` by temp file and rename | Signatures yes. Brief no: resume and one-PR rule have holes: C3, H2, H3 |
| `src/core/triage.ts` | Six-clause AUTO / PROPOSE / REFUSE policy | Signature yes. Brief no: security issues can reach AUTO: C2 |
| `src/core/adapter.ts` | Loads and validates the language adapter | Yes, with a hardcoded error hint: M5 |
| `src/sonar/client.ts` | Issue search, gate status, issue-resolved check | Signatures yes. Brief no: verification fails open: C1 |

### Config and scripts

| File | What it does | Matches the brief? |
|---|---|---|
| `adapters/typescript.json` | Install, test, coverage, sensitive paths, overrides | Right shape, but the test command fails: C4 |
| `config/triage.json` | Security and unused tag lists | Too narrow: C2 |
| `scripts/plug-test.mjs` | Kills and restarts a simulated queue | Partly: H6 |
| `scripts/check-scaffold.ts` | Fails while generated tool stubs remain | Works; currently fails, correctly |
| `quickstart.ts` | Runs the generated agent on the echo model | Scaffold, not project code |
| `tools.ts` | Three generated tool stubs | Stubs: H7 |
| `skills.ts` | One generated skill | Scaffold |
| `omega.*.json`, `.omega/**` | Generated agent, workflow, eval, simulation, framework files | Generic scaffold; no planner, worker or narrator: H7 |
| `.github/workflows/sonarcloud.yml` | Tests and scans pushes to `main` | Partly: H8 |
| `eslint.config.js`, `tsconfig.json`, `vitest.config.ts` | Strict lint, types, coverage thresholds | Yes; `plug-test.mjs` is excluded from lint |
| `sonar-project.properties` | Scans `src`, with `test` as tests | Yes; root files and `scripts/` are not scanned |

### Tests

| File | Can it catch a real fault? |
|---|---|
| `test/core/events.test.ts` | Yes |
| `test/core/eventLog.test.ts` | Yes, but never appends after a torn line |
| `test/core/jobState.test.ts` | Yes; it also locks in the missing retry path |
| `test/core/jobStore.test.ts` | Yes, but has no concurrency, cross-run or PR-overwrite case |
| `test/core/triage.test.ts` | Yes, but its security case uses only the one configured tag |
| `test/core/adapter.test.ts` | Partly: tests a copied manifest, not the shipped file |
| `test/sonar/client.test.ts` | Partly: expected values come from a copy of the implementation (M3) |
| `test/fixtures/fixtures.test.ts` | Only if a fixture is edited: it checks hand-written data (M4) |

## 2. Build state

A `verify` script exists: typecheck, lint, test, plug-test. It passes.

`npm install`:

```text
added 214 packages, and audited 215 packages in 54s
7 vulnerabilities (5 moderate, 2 critical)
```

`npm run verify` (blank lines removed):

```text
> typecheck
> tsc --noEmit
> lint
> eslint . --ignore-pattern scripts/plug-test.mjs
> test
> vitest run --coverage
 RUN  v3.2.7 C:/Users/HP/Desktop/nightshift/night-shift-agents
      Coverage enabled with v8
 ✓ test/core/triage.test.ts (6 tests) 314ms
 ✓ test/core/jobStore.test.ts (8 tests) 233ms
 ✓ test/sonar/client.test.ts (7 tests) 756ms
 ✓ test/core/jobState.test.ts (6 tests) 50ms
 ✓ test/core/eventLog.test.ts (5 tests) 190ms
 ✓ test/core/adapter.test.ts (4 tests) 163ms
 ✓ test/core/events.test.ts (8 tests) 19ms
 ✓ test/fixtures/fixtures.test.ts (4 tests) 33ms
 Test Files  8 passed (8)
      Tests  48 passed (48)
All files     |    87.1 |    76.51 |    93.4 |    87.1 |
> plug-test
> node scripts/plug-test.mjs
plug-test OK: 10 jobs, 80 events, run2 first on J-1
verify exit code: 0
```

`npm run check:scaffold` (not part of `verify`):

```text
Scaffold capability stubs are still present.
- tools.ts: replaceBeforeProduction: true
- tools.ts: omega-init-scaffold
- omega.capabilities.json: scaffoldStatus
check:scaffold exit code: 1
```

Other state, read on 2026-12-20:

- **Agent repo gate: ERROR.** New-code reliability is rated 4 (must be 1). Coverage is 84.5%. Seven issues are open: two S2871 bugs at `src/core/triage.ts:61-62`, S8786 at `src/sonar/client.ts:98`, and four S2699 in `test/core/eventLog.test.ts`.
- **Sandbox gate: ERROR.** Reliability 3, security 2.
- **GitHub Actions is green on both**, because the workflow does not check the gate.
- **The `omega` command is not installed here**, so the `validate`, `workflow` and `framework` scripts cannot run.

## 3. Gaps against the build order

| Step | State |
|---|---|
| 1. Scaffold, Sonar, green gate | Scaffold and scan exist. Gate is red |
| 2. Sandbox with three buckets | Built, but only 3 issues are open: 2 REFUSE, 1 PROPOSE, **0 AUTO** |
| 3. State machine, checkpoint, resume | Partial: library exists, resume does not work for in-flight jobs |
| 4. Fetch and triage | Partial: no planner joins them, and nothing parses coverage |
| 5. Tirion worker, tests, push, gate, verify, PR | **Missing** |
| 6. Budgets, modes, routing, downshift, deferral | **Missing** |
| 7. Narrator, report page, voicemail, Discord | **Missing** |
| 8. Six-hour unattended run | **Missing**; its logs would also be git-ignored (H8) |
| 9. Demo video | Not in the repo |
| 10. README, licence, secret scan, posts | MIT licence exists with no holder named; README is generated text |

Also missing: any use of Omega inside `src/`.

## 4. Defects, by severity

### Critical

**C1. Verification says "fixed" when it knows nothing.** `src/sonar/client.ts:253-267`, `:85-91`
An empty or malformed `200` response counts as zero issues. Probed: `isIssueResolved("NO-SUCH-KEY")` on `{}` returns `true`. Only `OPEN` is queried (`:24`, `:260`), so a `CONFIRMED` or `REOPENED` issue also counts as resolved. The call accepts no branch or pull request.

**C2. Security issues can reach AUTO.** `config/triage.json:2`, `src/core/triage.ts:93-98`, `:100-119`, `:183-187`
Clause order is right for the literal tag `security`, and that is the only tag listed. Probed, all with an `unused` tag on a code smell:

- tags `cwe`, `owasp-a3` or `Security`: AUTO
- an issue whose Sonar impact is `SECURITY`: AUTO, because the client drops `impacts`
- files `auth/login.ts`, `src/auth.ts`, `src/Auth/login.ts`, `src/middleware/authMiddleware.ts`, `src/permissions/x.ts`: AUTO
- a rule with a `REFUSE` override (S1763): AUTO, because clause 4 runs before the overrides in clause 5

`src/sonar/client.ts:35-41` also turns unknown types, including `SECURITY_HOTSPOT`, into `BUG`, which reaches PROPOSE.

**C3. A second PR for one issue is possible.** `src/core/jobStore.ts:197`, `:244-264`, `:285-289`
The guard works only inside one folder, after the URL is saved. Probed:

- a new run folder accepts the same key again
- `apply(..., { prUrl })` overwrites a recorded URL, and a patch can even change `issueKey`
- a job reaches `done` with `prUrl: null`

A crash after GitHub creates the PR but before the URL is saved also leaves no record.

**C4. The adapter's test command always fails on the sandbox.** `adapters/typescript.json:5`
`npm test -- --coverage` passes the flag to the last command in the sandbox's script, `tsc`. Run on a throwaway clone: all 15 tests pass, then `error TS5023: Unknown compiler option '--coverage'`, exit 1. The worker would discard every fix. Plain `npm test` exits 0.

**C5. The planned gate order may not work on this Sonar plan.** `src/sonar/client.ts:231-251`
The brief pushes a branch, waits for its gate, then opens a PR. SonarQube Cloud's Free plan analyses only `main` and pull requests into `main`. The client has no `pullRequest` option, and the sandbox workflow runs only on pushes to `main`. The organisation's plan was not confirmed.
PR analysis also reports only issues the PR introduces, so the original key can stay open on `main` until merge. Step 7 of the brief needs a defined check for that.

### High

**H1. A failed job is stuck.** `src/core/jobState.ts:35-44`, `:48-57`, `:67`
There is no transition back to `queued`, so a second attempt is impossible. `deferred` is terminal, so nothing returns tomorrow. Quarantine is fixed at two attempts, while Thrifty needs one and Overdrive three.

**H2. Restart abandons in-flight jobs and ignores new issues.** `src/core/jobStore.ts:161-180`, `:274-276`
Probed: with jobs in `patched` and `gate_pending`, `claimNext()` returns `null`. An existing queue file also discards newly fetched issues, and duplicate keys are accepted.

**H3. Concurrent writes lose state.** `src/core/jobStore.ts:21-23`, `:134-149`, `:278-283`
Each write is atomic, but all share one temp file and none are serialised. Probed with two simultaneous `apply` calls: one rejected with `ENOENT`, and memory and disk disagreed on both jobs.

**H4. The first event after a crash can be lost.** `src/core/eventLog.ts:23-34`
A torn last line has no newline, so the next event is glued to it and both are skipped. Probed: after a torn S-02, appending S-03 and S-04 reads back only S-01 and S-04.

**H5. The `change` rule matches substrings.** `src/core/events.ts:51`
"dispatch job" is rejected because it contains "patch". "edit file" with no `change` is accepted. The plug-test works around this by writing `pp` for `patched` (`scripts/plug-test.mjs:95-103`).

**H6. The plug-test does not test the product's resume path.** `scripts/plug-test.mjs`
It picks jobs with its own loop, never calling `claimNext` or `recordPrOpened`. It adds an attempt on every transition (`:160`), which hides the quarantine rule. Step ids restart at `S-1` after the crash (`:165`), so they repeat. It never asserts that the kill landed mid-job. `runParent` (`:174-269`) is unused duplicate code.

**H7. The Omega layer is placeholder output.** `tools.ts:116-128`, `omega.eval.json:37`, `quickstart.ts:7`
Every tool returns a canned receipt, and `create_ticket` is labelled read-only. Each eval and simulation checks only for `Echo:`, which the echo model always prints, so they cannot fail.

**H8. Required evidence cannot be produced.** `.gitignore:9`, `.github/workflows/sonarcloud.yml:3-7`
`runs/*` is ignored, so the six-hour log and report would not be committed. CI does not run on pull requests, check the gate, or run typecheck, lint or the plug-test.

### Medium

- **M1.** `src/core/events.ts:36-58`: accepts step id `banana`, timestamp `nonsense`, and a PR URL with a failed gate. `formatStepId(NaN)` gives `S-NaN` (`:22`).
- **M2.** `src/sonar/client.ts:162-166`: dropped connections and timeouts are never retried. Backoff starts at 50 ms, so three retries finish in 350 ms, and `Retry-After` is ignored.
- **M3.** `test/sonar/client.test.ts:27-51`: helpers duplicate the implementation, so a shared mistake passes. `getGateStatus` and `isIssueResolved` have no tests, and `gate-status.json` is unused.
- **M4.** `test/fixtures/*.jsonl`: events contradict the brief. The planner has commits, budget stops are `refused` instead of `deferred`, and a twice-failed job is `refused`. A narrator built on them would learn the wrong model.
- **M5.** `src/core/adapter.ts:119-121`: the missing-adapter message always names `typescript.json`, even for a Python repo. `:107-117` hides every file error as "not found".
- **M6.** Type assertions on unvalidated API data: `src/sonar/client.ts:44`, `:72-73`, `:86`, `:243-245`. There is no `any` or `ts-ignore` in `src/`.
- **M7.** The sandbox tracks `coverage/`, and one test run changed 30 tracked files. The worker must stage only its target file. The lcov paths are absolute, so they need converting before triage can use them.
- **M8.** `test/core/adapter.test.ts:9-12` leaves eight folders in `runs/` per run, and `eventLog.test.ts:123` leaves one.

### Low

- **L1.** `test/fixtures/sonar/*.json` contain a committer's email address in a public repo.
- **L2.** Node versions differ: `.nvmrc` 22.24.0, CI 22.18.0, this machine 22.22.2.
- **L3.** `LICENSE` names no copyright holder. The sandbox's `MIT LICENSE` file is not recognised by GitHub.

### Checked and clean

- **Themed strings:** none in `src/`, the fixtures or the log.
- **Secrets:** no live credential found in the history of the source, test, fixture, script, config and workflow paths scanned in both repos. `.env.example` has no values. `SECRET_TOKEN_123` is a test dummy, and the sandbox's hardcoded secret is deliberate debt. Lockfiles and a few root config files were not scanned. No `runs/` file is tracked.
- **Atomic checkpoint:** a single write is synced and renamed correctly. H3 is about overlapping writes.

## 5. Verdicts

| Module | Verdict | Reason |
|---|---|---|
| `events.ts` | Repair | Sound shape; replace the substring rule and validate formats |
| `eventLog.ts` | Repair | One missing recovery step |
| `jobState.ts` | Repair | Clean table; needs retry, requeue and a strike limit |
| `jobStore.ts` | Repair | Good atomic write; needs a lock, resume, merge and PR ledger |
| `triage.ts` + `config/triage.json` | Repair | Good structure; policy data and clause order are unsafe |
| `adapter.ts` | Keep | Works; fix the hint in passing |
| `adapters/typescript.json` | Repair | Wrong test command, narrow sensitive paths |
| `sonar/client.ts` | Repair | Must fail closed and support pull requests |
| `plug-test.mjs` | Rewrite | Tests its own loop, not the product |
| `tools.ts`, `skills.ts`, `quickstart.ts`, `omega.*.json` | Rewrite | Generated placeholders |
| `check-scaffold.ts` | Keep | Does its job |
| `client.test.ts`, fixtures | Repair | Expected values must be independent and realistic |
| Other tests | Keep | Real assertions; extend with the probed cases |
| CI workflow | Repair | Needs PR runs and the full verify |

## 6. Plan

1. **State and recovery** (`fix/state`): H1-H6, C3, M1, M4, M8, and the ignored run logs in H8.
2. **Sonar and triage** (`fix/triage`): C1, C2, C4, the client side of C5, M2, M3, M5, M6, L1, the two gate-blocking bugs, and CI.
3. **Worker tools** (`feat/worker`): new files for the Tirion runner, test runner, git and pull requests.
4. Merge all three, update `CONTRACTS.md`, and confirm the agent repo's gate is green.
5. In the sandbox, with the owner's approval: run the scan on pull requests and seed AUTO-class debt that Sonar really reports. Today there are no AUTO jobs.
6. Wire planner and worker together as Omega agents, with a planner that parses coverage.
7. Run one real issue end to end, then kill and restart it at every state.
8. Add budgets and modes, then the narrator and plain report.
9. Start the six-hour run as soon as step 7 is stable. Add Sitcom mode, voicemail and Discord while it runs.
10. README, demo video and submission.

Steps 1-3 touch separate files and can run in parallel.

**Proposed answer to C5:** open a draft PR once tests pass, read the gate through `pullRequest=<number>`, and mark it ready only after verification. This still allows one PR per issue and works on the Free plan.
