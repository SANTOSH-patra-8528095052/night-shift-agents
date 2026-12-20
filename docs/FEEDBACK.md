# Feedback notes (draft, not submitted)

Notes from building, for the Tirion and Omega feedback form. Facts only.

## Tirion
- `tirion --prompt - --format jsonl --result-file` with `--allow-tool` and `fail-on-ask` worked well as a headless worker. The result file gave tokens and a price per run, which made cost-per-fix measurable (one real fix cost about $0.05 to $0.15).
- Inside a shell sandbox, Tirion and vitest fail with `spawn EPERM`; real runs needed to run outside it.
- `tirion pr watch` reported "`gh` is not installed" because `gh` was not on its PATH, although it is installed.
- `tirion doctor` showed a telemetry store "Access is denied" error under the sandbox.

## Omega
- `AgentWorkflowRunner` checkpoints each superstep and `resume` skips finished nodes, which made the pull-the-plug test straightforward. One caveat found by testing: a checkpoint taken after a failed tool must not be saved, or a resume skips that step.
- The generated scaffold (stub tools, echo-only evals) cannot fail; replacing it with real tools was necessary for `check:scaffold` to mean anything.
- `omega eval` only drives the echo provider, so evals of rule-based agents were not possible; vitest and the plug test cover behaviour instead.
- Many exports and a long declaration surface; finding the runner and checkpoint API took reading `.d.ts` files.

## SonarQube
- The default "Sonar way core" profile does not activate S1128 (unused imports), so no `AUTO` issue existed until the profile is changed.
- Pull request analysis reports only issues a PR introduces; the original issue stays open on `main` until merge, so a fix can only be confirmed after merging and rescanning.
- The gate caught real new issues in this project's own pull requests (a sort without compare function, a test without an assertion, taint findings).
