# How to record the demo video

Limit: 3 minutes in total, recorded in two splits.

- **Split 1, the night before:** the problem, Tirion, start, pull the plug, start again for 6 hours.
- **Split 2, the next morning:** the log, the report, Discord and a pull request.

Nothing staged: record real output, and say "fake" where a fake is used. Replace every `[N]` with the number on your screen.

## Before split 1 (off camera)

1. Merge the open pull requests in the agents repo.
2. In the project folder, get the latest code: `git pull origin main`.
3. Check `.env` has `DISCORD_WEBHOOK_URL`, `PIPER_VOICE_DIR` and `PIPER_BIN_DIR`. **Never show `.env`, tokens or the webhook URL on screen.**
4. Set aside any stopped run, so recording starts a new one:

   ```powershell
   Move-Item state\current-run.json state\current-run.old.json -Force -ErrorAction SilentlyContinue
   ```

5. Windows Settings, System, Power & sleep: set **Sleep** to **Never** while plugged in, and plug in. Pause Windows Update.
6. Open two PowerShell windows in the project folder. In the first run `npm run ui`. **Leave it open until split 2 is recorded.**
7. Open tabs for the README, the SonarQube issue list, the sandbox pull requests and the control page. Close everything else and turn notifications off.

The run opens real pull requests and spends real money, up to $5 in Balanced. Do not rehearse on the live run.

## Split 1: the night before (0:00 to 1:45)

| Clip | Time | Screen | Do |
|---|---|---|---|
| A. Problem | 0:00-0:20 | README, then the SonarQube issue list | Scroll slowly |
| B. Built with Tirion | 0:20-0:45 | A Tirion session on this repo, then the merged pull requests | Record a real session, for example asking it to explain `src/agents/night.ts` |
| C. Start | 0:45-1:10 | Control page | Mode **Balanced**, Length **One pass**, tick the box, press **Start** |
| D. Pull the plug | 1:10-1:25 | Control page | When the status box shows a `Claimed` line, press **Stop the run** |
| E. Start again | 1:25-1:45 | Second PowerShell window | Wait for `Report written for run ...` on the page, then run the command below |

```powershell
npm run night -- --mode balanced --hours 6.5 --every 30
```

Keep recording until a `Resumed` line appears in the log. To show it, open a third window:

```powershell
$run = (Get-Content state\current-run.json | ConvertFrom-Json).runId
Select-String -Path runs\$run\events.jsonl -Pattern 'Resumed run'
```

The command asks for 6.5 hours on purpose. A run stops looking for work when its next 30-minute check would pass the deadline, so `--hours 6` can end up to 30 minutes short of 6 hours. The control page's **6 hours** choice has the same limit, so use the terminal here.

**Say:**

- **A.** "Every codebase collects small problems nobody has time for. SonarQube finds them. This night crew fixes the safe ones while you sleep, and never merges anything itself."
- **B.** "We built it with Tirion. It wrote the agents, the tests and the reports, and the work reached main through pull requests that SonarQube checked."
- **C.** "Two Omega agents. The planner reads the open issues and sorts them by fixed rules. Security, payments and untested files are refused, with a written reason. The worker takes one job, asks Tirion to change one file, runs the tests and opens a draft pull request."
- **D.** "Now we pull the plug. The process is killed in the middle of a job. It still reports what it had done."
- **E.** "We start it again for the night. It reads its checkpoint and carries on. No finished step runs twice, and each issue still gets one pull request. Good night."

**Before you go to bed:** leave both windows open, do not press Ctrl+C, and keep the lid open.

## Split 2: the next morning (1:45 to 3:00)

Wait until the second window prints `report ready` and `Discord: sent`.

| Clip | Time | Screen | Do |
|---|---|---|---|
| F. The log | 1:45-2:05 | Second window | Run the command below |
| G. The report | 2:05-2:35 | The `Report:` link: **Plain**, then **Adventure** | Show the counts, the crash panel and the refusals, then play the voicemail |
| H. Discord | 2:35-2:45 | Discord channel | Show the "stopped before finishing" message, then the morning one. Crop out channel settings |
| I. Close | 2:45-3:00 | A pull request from the night | Show the passed quality gate and the unmerged state |

```powershell
$run = (Get-Content state\current-run.json | ConvertFrom-Json).runId
$log = Get-Content runs\$run\events.jsonl | ForEach-Object { $_ | ConvertFrom-Json }
$log | Where-Object { $_.action -in 'start run', 'resume run', 'finish run' } | ForEach-Object { "$($_.stepId) $($_.ts) $($_.change)" }
$from = [datetime]($log | Where-Object action -eq 'resume run' | Select-Object -First 1).ts
"Unattended: {0:N1} hours" -f (([datetime]$log[-1].ts) - $from).TotalHours
```

**Say:**

- **F.** "Good morning. One log holds the whole night: the start, the restart after we pulled the plug, and the finish [N] hours later."
- **G.** "One report, built only from that log. Plain for the facts, Adventure for the fun. [N] fixes ready for review, [N] refused, [N] deferred, [N] dollars reported. And it left a voicemail."
- **H.** "The same summary arrived on Discord."
- **I.** "Real issues, real pull requests, a gate that was never weakened, and a human who still decides. That is Night Shift."

If the queue emptied early, say so: the log shows it waiting and checking again every 30 minutes.

## After recording

1. Join the clips and put a "next morning" title between the splits. Cut waiting time only.
2. Add captions: *Built with Tirion*, *Agents working*, *Pull the plug*, *Morning report*.
3. Check the total is under 3:00, then watch once looking only for secrets.
4. Submit the run log, unedited. Then open the pull request from the link that `git push` prints:

   ```powershell
   git fetch origin
   git switch --no-track -c run/six-hour origin/main
   git add runs
   git commit -m "Add the unattended run log"
   git push -u origin run/six-hour
   ```

## If something goes wrong

- **No `Claimed` line appears:** the queue may have nothing Balanced can fix. Check the control page's issue count before going on.
- **The restart says another night shift is running:** the page has not finished writing the stopped report. Wait, then run the command again.
- **You want a new take of split 1:** stop the run, repeat step 4 of the setup and start again. Issues that already have a pull request are skipped.
- **The live pull-the-plug clip fails:** record `npm run plug-test` instead and say "SonarQube, GitHub and Tirion are fakes in this test; git and Omega are real."
