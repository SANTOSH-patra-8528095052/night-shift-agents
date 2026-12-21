# Blocked

Things that wait on a person, as of 21 Dec 2026. Each says what to do. Nothing here was worked around.

## Your morning step

| # | Item | What you must do | Why it is held |
|---|---|---|---|
| 1 | `SONAR_TOKEN` | Optional. Create it at sonarcloud.io, My Account, Security, then set it as a Windows user environment variable. Never paste it in chat | Reads work without it. A token only raises rate limits |
| 2 | `DISCORD_WEBHOOK_URL` | Set it as a Windows user environment variable (channel settings, Integrations, Webhooks, New Webhook, Copy URL) | Discord delivery is built and tested with a fake until then |
| 3 | Merge the `final/overnight` pull request | Review and merge it | Agents never merge |

## Still open

| # | Item | What you must do | Why it is held |
|---|---|---|---|
| 4 | Sandbox quality profile | In SonarQube Cloud, open the sandbox project, Administration, Quality Profiles, TypeScript, and pick **Sonar way comprehensive** | Checked 21 Dec: still **Sonar way core**, S1128 not active, so no issue can be sent to `AUTO` and no `AUTO` debt was seeded. The gate on its `main` reads `ERROR` |
| 5 | 6-hour unattended run | Run `npm run night -- --mode balanced --hours 6 --every 30`, or approve the permission card | The automatic reviewer held the background start and asked for your confirmation. It was not run |
| 6 | Real kill-and-resume | After item 4, merge a sandbox change that adds a fixable issue, then kill a night run mid-job and start it again | Both open sandbox issues are refused by triage, so no job exists to kill. Only `plug-test` (with fakes) shows resume |
| 7 | `report-sitcom.png` | Screenshot the Sitcom view if you want it | Headless Edge wrote no file for it |
| 8 | Brief items not built | Decide whether they matter before submitting; the demo video, social posts and feedback form are yours to publish | Not built: `tonight.plan`, the Sitcom report's `APPROVE` / `SNOOZE` buttons, status strip with budget meter and coloured verdict edges. Same-file batching in Thrifty is left out on purpose (see DECISIONS) |
