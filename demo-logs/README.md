# Demo logs

Saved as produced, not edited. Made on 21 Dec 2026 (IST) at commit `96a43be`.

| File | Command | What it proves | Real or fake |
|---|---|---|---|
| `plug-test.log` | `npm run plug-test` | The night shift was killed at 10 points and restarted each time: 33 events, no finished step repeated, 2 PRs across 2 nights | git and Omega real; SonarQube, GitHub and Tirion **fake** |
| `night-run.log` | `npm run night -- --mode balanced` | One real pass: both open sandbox issues refused with a reason, no PR, $0.00 spent. Events are in `runs/2026-12-21/` | All real. Tirion was not called, because nothing was safe to fix |
| `night-run-discord.log` | `npm run night -- --mode balanced` with both keys set, at commit `9686298` | A second real pass (run `2026-12-21-2`); the Discord webhook accepted the message | All real |
| `report-plain.png` | Headless Edge screenshot of `runs/2026-12-20-2/report.html` | The Plain view of the real run that fixed one issue | Real run |

## Not produced

- **`kill-and-resume.log`.** The real kill test needs a claimed or patched job. The sandbox's only open issues are both refused by triage, so no job exists to kill. The resume behaviour is shown by `plug-test.log`, with fakes, and has not been shown on a real run.
- **`report-sitcom.png`.** Headless Edge wrote no file for the Sitcom view. Open any `runs/<date>/report.html` and press **Sitcom**.
