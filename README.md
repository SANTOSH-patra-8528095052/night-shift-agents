# Night Shift Crew

Overnight, unattended tech-debt cleanup. **SonarQube** says what is wrong, **Tirion** fixes it, **Omega** keeps it running and picks up after a crash. The agents never merge: every fix is a pull request that passed SonarQube's quality gate, waiting for you.

*The Big Boss has a plan. The Little Guy has concerns. Production has neither.*

## Quick start

You need:

- Node 22.18+ and `git`
- [GitHub CLI](https://cli.github.com), signed in (`gh auth login`) with write access to the target repo
- Tirion on your `PATH` (`tirion --version`), with a model set up

```
git clone https://github.com/SANTOSH-patra-8528095052/night-shift-agents.git
cd night-shift-agents
npm ci
cp .env.example .env     # then fill in what you use
npm run verify           # checks and the pull-the-plug test
npm run ui               # control page at http://127.0.0.1:4173
```

Out of the box it points at this project's sandbox repo, which only its owner can push to. To fix your own code, connect your repo next.

## Connect your own repo

**1. Check the repo.** It must be TypeScript with `package.json` and `tsconfig.json`, and `npm ci` then `npm test` must pass and write `coverage/lcov.info`. Files without test coverage are never touched.

**2. Create the SonarQube Cloud project.** Import the repo at [sonarcloud.io](https://sonarcloud.io), then:

- In the project, **Administration → Analysis Method**, turn automatic analysis off.
- Create a token under **My Account → Security** and add it to the GitHub repo as the Actions secret `SONAR_TOKEN`.
- Under **Administration → Quality Profiles**, pick **Sonar way comprehensive** for TypeScript. Without it unused imports are not reported, so nothing is fixed without your review.

**3. Scan pull requests.** Add `.github/workflows/sonarcloud.yml` to your repo and replace the two names:

```yaml
name: SonarQube Cloud
on:
  push: { branches: [main] }
  pull_request: { branches: [main] }
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - uses: actions/setup-node@v7
        with: { node-version: 22.18.0, cache: npm }
      - run: npm ci
      - run: npm test
      - uses: SonarSource/sonarqube-scan-action@v9.0.0
        env:
          SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
        with:
          args: >-
            -Dsonar.organization=YOUR_ORGANIZATION
            -Dsonar.projectKey=YOUR_PROJECT_KEY
            -Dsonar.sources=src
            -Dsonar.tests=test
            -Dsonar.javascript.lcov.reportPaths=coverage/lcov.info
```

**4. Point the agents at it** in `config/night.json`:

| Field | Value |
|---|---|
| `sonar.organization`, `sonar.projectKey` | From the SonarQube project's **Information** page |
| `target.repository` | `owner/name` |
| `target.remoteUrl` | `https://github.com/owner/name.git` |
| `ghPath` | `gh`, or the full path to it |

If you ran against another repo before, delete the `work/` and `state/` folders first.

## Settings (`.env`)

All optional, and `.env` is never committed.

| Name | What it does |
|---|---|
| `SONAR_TOKEN` | Higher rate limits. Public projects are read without it |
| `DISCORD_WEBHOOK_URL` | Posts the summary and voicemail to a channel |
| `PIPER_VOICE_DIR` | Folder holding the voice for the voicemail |
| `PIPER_BIN_DIR` | Folder holding `piper` and `ffmpeg`, if they are not on your `PATH` |

`.env` is the only place these are read from. The same names set in a terminal or saved in Windows are ignored.

For the voicemail: `pip install piper-tts`, install `ffmpeg`, put both on your `PATH` or name their folder in `PIPER_BIN_DIR`, then `python -m piper.download_voices en_GB-alan-medium` and set `PIPER_VOICE_DIR` to where it was saved.

## Run

```
npm run ui                                             # control page: pick, start, stop
npm run night -- --mode balanced                       # one pass
npm run night -- --mode balanced --hours 6 --every 30  # unattended
npm run report -- 2026-12-21                           # re-render a report
```

For a long run, keep the computer awake and plugged in. If it stops, run the same command again and it continues.

| Mode | Cap | Tries | Real logic changes | Models |
|---|---|---|---|---|
| Thrifty (token saver) | $2 | 1 | wait for another night | haiku |
| Balanced (default) | $5 | 2 | yes | haiku, sonnet |
| Overdrive | $10 | 3 | yes | sonnet, opus |

**Models:** the coding agent is always Tirion, so the night uses whatever Tirion is set up with. The control page lists the models of Tirion's build provider with the projected cost on each; pick one, pass `--model <id>`, or leave it on **Set by mode**. If a mode's Claude model is not there, the closest one of that provider is used, with an estimate scaled by its catalog price. Only Claude has been run so far.

If you stop a run, a report of what was done is still written (Ctrl+C or **Stop**), and the same command continues it. Continue it with another mode (`--mode`, or the control page) and it takes up the same issues under that mode's rules and cap, including ones set aside earlier. Money already spent still counts.

Costs are estimated before each job, a job that does not fit is deferred, and at 80% spent the mode drops a level.

## Reports

Every run gets its own dated folder, `runs/2026-12-21/`, then `-2`, `-3` for later runs that day:

| File | Content |
|---|---|
| `report.html` | Morning report, **Plain** or **Adventure**, light or dark |
| `report.mp3`, `script.txt` | The voicemail (mp3 only with Piper) |
| `events.jsonl` | Every step; the report is built only from this |

Open `report.html` directly, or use the `http://127.0.0.1:4173/report/...` link while `npm run ui` is running. The folders already in a fresh clone are this project's own run logs.

## Live report (optional)

Set `pages.repository` in `config/night.json` to `owner/name` and turn on GitHub Pages for that repository (Settings, Pages, Deploy from a branch, `gh-pages`, `/ (root)`). After each night the latest report is published to `https://owner.github.io/name/`, and Discord gets that link only if it opens. Remove the `pages` entry to skip this. Older reports stay in `runs/` and behind the local link.

## How it works

The **planner** and **worker** are two Omega agents. The planner sorts each issue by fixed rules, not by an LLM's opinion:

| Bucket | Meaning |
|---|---|
| `AUTO` | Unused or redundant code, in a covered file. Fixed unattended |
| `PROPOSE` | Logic changes. The pull request is labelled `needs-human` |
| `REFUSE` | Security issues, auth, payment or concurrency paths, uncovered files. The reason is logged |

The worker takes one job at a time: Tirion edits the one file, the target's tests run, and a draft pull request is opened. It is marked ready only when the quality gate passes for that exact commit. One pull request per issue, ever, and never a force-push.

`npm run plug-test` kills the night shift at ten points and checks that it resumes without repeating a finished step. SonarQube, GitHub and Tirion are fakes in that test; git and Omega are real.

To support another language, add a file beside `adapters/typescript.json`. Only TypeScript is shipped and tried, on Windows.

## More

[Results and limits](docs/RESULTS.md) · [Decisions](docs/DECISIONS.md) · [Contracts](CONTRACTS.md) · MIT licence
