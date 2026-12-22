# Results and limits

## Real runs

From the logs in `runs/`, all on the one sandbox repo:

| Run | Result | Reported Tirion cost |
|---|---|---|
| `2026-12-20` | 1 issue quarantined, 2 refused | $0.113 |
| `2026-12-20-2` | 1 PR passed the gate (`PROPOSE`, since merged), 2 refused | $0.055 |
| `2026-12-20-3` | That fix confirmed gone from `main`, 2 refused | none |
| `2026-12-21` to `2026-12-21-5` | 2 refused each; Discord delivery tried | none |
| `2026-12-21-6` | Stopped by hand part-way; its report says it did not finish | see report |
| `2026-12-21-7` | The unattended run: 198 events over 6.5 hours, finished, after one restart following an error | see report |

## Limits

- Exercised on one TypeScript sandbox repo, on Windows.
- No `AUTO` fix yet: the sandbox profile does not report unused imports.
- Only Claude models have been run; other providers are covered by tests only.
- Gate polling is limited (`gate.maxPolls`); no gate result for the pushed commit counts as a failed attempt.
- Cost estimates are rough.
- The pull-the-plug test uses fakes for SonarQube, GitHub and Tirion. A real run was also stopped by hand and continued.
- The local report link opens only on the computer that ran the night, while `npm run ui` is running. The live link (GitHub Pages) always shows the latest report.
