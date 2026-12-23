# target-app

The deliberately flawed app the **Tech Debt Night Crew** fixes overnight.
It is a separate SonarQube Cloud project in the Tech Debt Night Crew
repository. The root GitHub Actions workflow runs its tests and scan
independently from `night-crew/`.

## Seeded issues (the night crew's work queue)

The active static-analysis seeds are catalogued in [`SEEDS.md`](SEEDS.md).
The inventory and pricing regressions found by the test suite have been fixed;
those modules are no longer part of the seeded work queue.

Every seeded issue has an existing test around it in `test/` (one test file
per module), so the crew's rule holds: fixes must keep behavior identical
and keep the tests green.

The hardcoded "secrets" are planted fakes with no value.

## Layout

- `src/` — the flawed modules
- `test/` — node:test coverage around every seeded issue
- `SEEDS.md` — active seeded findings and their intended scope
- `sonar-project.properties` — this project's SonarQube Cloud project
- root `.github/workflows/sonar.yml` — runs this project's tests and scan

## Commands

- `npm test` — run the test suite
- `npm run test:coverage` — tests with c8 lcov output for Sonar
