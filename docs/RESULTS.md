# Results and limits

## Real runs

From the logs in `runs/`, all on the one sandbox repo:

| Run | Result | Reported Tirion cost |
|---|---|---|
| `2026-12-20` | 1 issue quarantined, 2 refused | $0.113 |
| `2026-12-20-2` | 1 PR passed the gate (`PROPOSE`, since merged), 2 refused | $0.055 |
| `2026-12-20-3` | That fix confirmed gone from `main`, 2 refused | none |
| `2026-12-21` | 2 refused | none |
| `2026-12-21-2` | 2 refused, summary sent to Discord | none |
| `2026-12-21-3` | 2 refused, started from the control page | none |
| `2026-12-21-4` | 2 refused; Discord skipped, the terminal did not have the webhook | none |
| `2026-12-21-5` | 2 refused, summary sent to Discord using the saved webhook | none |

## Limits

- Exercised on one TypeScript sandbox repo, on Windows.
- Real runs so far fixed one `PROPOSE` issue. No `AUTO` fix yet: the sandbox profile does not report unused imports.
- Gate polling is limited (`gate.maxPolls`); no gate result for the pushed commit counts as a failed attempt.
- Cost estimates are rough.
- The pull-the-plug test uses fakes for SonarQube, GitHub and Tirion. A kill during a real job has not been tried.
- The 6-hour unattended run has not been done.
- Report links open only on the computer that ran the night, while `npm run ui` is running.
