# Social post drafts (not posted)

Tag @Sonar, @FutureAGI and @WeMakeDevs on both. Add the repo and the SonarQube project links before posting. Add numbers only from `runs/`.

## X

Built "Night Shift Crew" for the Night Shift hackathon: Omega agents read SonarQube issues, refuse most of them with written reasons, hand the safe ones to Tirion, and open a PR only after the quality gate passes. Kill the process mid-job and it resumes without repeating a step. Nothing merges without a human. [repo link]

## LinkedIn

Most "AI fixes your code" demos fix everything. Night Shift Crew is built the other way round: a fixed triage policy refuses vulnerabilities, auth and untested files and says why. Two Omega agents (planner and worker) hand each fix to Tirion, test it, open a draft PR, and wait for SonarQube's gate on that exact commit. A pull-the-plug test kills the process at ten points and checks that no finished step repeats and no second PR appears. Morning report in Plain or Sitcom mode, generated only from the event log. [repo link]
