# How to record the demo video

Limit: 3 minutes. It must show Tirion building the project, the agents working, and the pull-the-plug test. Nothing staged: record real output, and say "fake" where a fake is used. Replace every `[N]` with the number on your screen.

## 1. Before you record (once)

1. Merge the open pull requests, including sandbox pull request #3, and wait for its scan.
2. Optional but worth it: pick **Sonar way comprehensive** for the sandbox's TypeScript profile.
3. In the project folder: `git pull`, `npm ci`, and fill in `.env`.
4. Start `npm run ui` in one terminal and keep a second one free.
5. Run one pass so there is a fresh report with real fixes. It opens real pull requests and spends up to the mode's cap.
6. Close other tabs and notifications. **Never show `.env`, tokens or the webhook URL.**

## 2. What to record

Record each clip separately and join them. Zoom the terminal to about 16pt or larger.

| Clip | Time | Screen | Do |
|---|---|---|---|
| A. Problem | 0:00-0:20 | README, then the SonarQube issue list | Scroll slowly |
| B. Built with Tirion | 0:20-0:45 | A Tirion session working on this repo, then the merged pull requests on GitHub | Screen-record a real session, for example asking it to explain `src/agents/night.ts` or make a small change |
| C. Agents working | 0:45-1:20 | Control page, then the terminal | Choose a mode, tick the box, press **Start**; show `REFUSE` and `Claimed` lines, then a draft pull request |
| D. Pull the plug | 1:20-2:10 | Terminal | See section 4 |
| E. Morning report | 2:10-2:45 | Report: Plain, Adventure, voicemail, Discord | Toggle the views, press play |
| F. Close | 2:45-3:00 | A pull request the agents opened, gate passed | End on the gate result |

## 3. What to say

**A.** "Every codebase collects small problems nobody has time for. SonarQube finds them. This night crew fixes the safe ones while you sleep, and never merges anything itself."

**B.** "We built it with Tirion. It wrote the agents, the tests and this report, and the work reached main through pull requests that SonarQube checked."

**C.** "Two Omega agents. The planner reads the open issues and sorts them by fixed rules. Security, payments and untested files are refused, with a written reason. The worker takes one job, asks Tirion to change one file, runs the tests, and opens a draft pull request. It is marked ready only if the quality gate passes."

**D.** "Now we pull the plug. [While it runs] The process is killed in the middle of a job. We start the same command again. It reads its checkpoint and carries on. No finished step runs twice, and there is still one pull request per issue."

**E.** "In the morning there is one report. Plain for the facts, Adventure for the fun, both built only from the event log. Last night: [N] fixed, [N] refused, [N] deferred, [N] dollars reported. It also leaves a voicemail and posts to Discord."

**F.** "Real issues, real pull requests, a gate that was never weakened, and a human who still decides. That is Night Shift."

## 4. Pull the plug

**Real kill (strongest, rehearse it first):**

1. `npm run night -- --mode balanced`
2. When the control page or `runs/<date>/events.jsonl` shows `Claimed`, press **Ctrl+C**.
3. Run the same command again.
4. Show the `Resumed` line, then GitHub: still one pull request for that issue.

**Fallback, always works:**

```
npm run plug-test
```

Ten kills and ten restarts. Say: "SonarQube, GitHub and Tirion are fakes in this test; git and Omega are real." It takes a few minutes, so speed that part up and label it "sped up".

## 5. Editing

- Add a caption on each clip: *Built with Tirion*, *Agents working*, *Pull the plug*, *Morning report*.
- Cut waiting time, but keep commands and results in one shot.
- Check the total is under 3:00, then watch it once looking only for secrets.

The 6-hour run log is a separate submission item: run `npm run night -- --mode balanced --hours 6 --every 30` and commit its `runs/` folder.
