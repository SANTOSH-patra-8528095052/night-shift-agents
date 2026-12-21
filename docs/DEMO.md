# Demo video script (3 minutes)

Record in a terminal at the repo root. Nothing here is staged: show the real output, and say "fake" where a fake is used.

## Before recording

```
npm ci
```

For the voicemail, put `piper` and `ffmpeg` on `PATH` and set `PIPER_VOICE_DIR` to the folder holding `en_GB-alan-medium.onnx`.

## Beats

| Time | On screen | Command | Say |
|---|---|---|---|
| 0:00-0:20 | README top | none | "SonarQube says what is wrong, Tirion fixes it, Omega keeps it running. The agents never merge." |
| 0:20-0:45 | Tirion building the project: a recording of a real session, and the history | `git log --oneline` | "Tirion wrote this repo, and the work reached main through pull requests." |
| 0:45-1:15 | The agents working | `npm run night -- --mode balanced` | "The planner fetches and triages. It refuses what is unsafe and writes why." |
| 1:15-2:10 | **Pull the plug** | `npm run plug-test` | "Ten kills, ten restarts. No finished step runs twice and each issue has one PR. SonarQube, GitHub and Tirion are fakes here; git and Omega are real." |
| 2:10-2:45 | The report: Plain, then Adventure, then the audio | `npm run report -- 2026-12-20-2` then open `runs/2026-12-20-2/report.html` and `report.mp3` | "One real fix, two refusals, $0.055. Every line has a step id from the log." |
| 2:45-3:00 | Sandbox pull request #2 | open https://github.com/SANTOSH-patra-8528095052/night-shift-sandbox/pull/2 | "The gate passed, a person merged it, and a later night confirmed the issue was gone." |

## Notes

- `plug-test` takes a few minutes. Record it in full and speed up that section, with the speed-up labelled.
- A live `night` run today finds only refused issues. That is the true result; do not seed a fake one.
