# Blocked

Things that wait on a person. Each says what to do. Nothing here was worked around.

| # | Item | What you must do | Why it is held |
|---|---|---|---|
| 1 | Merge PR #1 (agent repo) | Merge https://github.com/SANTOSH-patra-8528095052/night-shift-agents/pull/1 (all checks passed, gate OK), or approve the permission card for `gh pr merge 1` | You authorised it in preflight; the automatic reviewer held the merge call because it could not see that answer. Not retried. Later work is stacked on top of it |
| 2 | Sandbox PR | Merge https://github.com/SANTOSH-patra-8528095052/night-shift-sandbox/pull/1 once its checks have run | Same authorisation. It adds the pull request scan, which the agents' gate polling needs |
| 3 | Sandbox quality profile | In SonarQube Cloud, open the sandbox project, Administration, Quality Profiles, TypeScript, and pick **Sonar way comprehensive** | Without it S1128 (unused imports) is not active, so no issue can be sent to AUTO. Only you can change the profile |
| 4 | `SONAR_TOKEN` | Optional. Create it at sonarcloud.io, My Account, Security, then set it as a Windows user environment variable. Never paste it in chat | Reads work without it. A token only raises rate limits |
| 5 | Discord webhook | Set `DISCORD_WEBHOOK_URL` as a Windows user environment variable (channel settings, Integrations, Webhooks, New Webhook, Copy URL) | Discord delivery is built and tested with a fake until then |
| 6 | Piper and a voice | Install after the narrator is done (`pip install piper-tts`, voice downloads on first use) | See the status in the final report |
