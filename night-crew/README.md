# Tech Debt Night Crew

An ESM/Node.js 20+ prototype that triages open SonarQube issues, asks Tirion to
fix one issue at a time, verifies the change, and leaves pull requests for a
human reviewer. Its checkpointed run state resumes at the last saved step.
It never merges pull requests automatically.

## Requirements

- Node.js 20 or newer and Git
- A SonarQube Cloud project and token
- A GitHub token with permission to push branches and open/update pull requests
- Tirion installed and available on `PATH`

Copy `.env.example` to `.env` as a reference, then set the values in your
process environment. Node does not load `.env` automatically. Do not commit
`.env` or paste credentials into issue descriptions.

Set `TARGET_REPO_DIR` to a disposable checkout while testing. A live run can
push branches, create or update pull requests, change pull-request labels, and
delete failed branches. Review the target, branch, credentials, and approval
policy before running it.

## Run and verify

From this directory:

```powershell
npm ci
npm test
```

`npm test` runs the `node:test` suite with c8 coverage and enforces at least
80% line coverage across `agents/` and `lib/`. Coverage artifacts are written
under `coverage/`. After a real overnight run, `npm run verify-log` summarizes
the recorded logs and fails if total run time is under six hours.

To start the scheduler immediately, configure the environment first and run:

```powershell
npm start
```

The default nightly window is paced for at least 6.5 hours. For a safe
end-to-end demonstration, use a throwaway GitHub repository and a test
SonarQube project. Do not run it against a real repository until you have
reviewed the generated branch and PR permissions.

## Architecture

- `agents/scout.js` prioritizes open issues and excludes completed/reverted work.
- `agents/fixer.js` creates a scoped branch, invokes Tirion, commits and checks
  the diff, and rejects oversized changes or deleted tests.
- `agents/gatekeeper.js` runs tests, pushes a draft PR, waits for the quality
  gate, and leaves a passing PR for human review.
- `agents/reporter.js` writes a self-contained HTML report and Markdown summary.
- `lib/checkpoint.js` atomically persists state so interrupted work can resume.
- `scheduler.js` paces work, enforces the run window, and writes the morning report.

## SonarQube

`sonar-project.properties` and the repository-root `.github/workflows/sonar.yml`
configure the crew scan and require the SonarQube quality gate to pass. Replace the
`YOUR_ORG` project-key and organization placeholders, then configure the
repository's `SONAR_TOKEN` secret. The workflow runs tests and coverage before
the scan on pushes to `main` and pull requests.

## Assumptions

- The crew uses Omega's documented `agent`, `tool`, `createOmega`, and
  `defineCrew` interfaces; it does not install any `@omega/*` packages.
- SonarQube Cloud and GitHub actions require credentials and network access;
  unit tests use injected fetch functions and do not contact those services.
- Pull requests remain drafts until the quality gate passes, then are marked
  ready and labeled for human review. They are never merged by the crew.
