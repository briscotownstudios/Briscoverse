# Briscoverse team workspace

Use this repository to exchange work through GitHub. The shared starting point is an invented bridge and two adjacent parcels. It lets the teams test compatible changes without exchanging ZIP files or using game accounts. All measurements here belong to the example.

## Pick up an assignment

| Team | Issue | Working branch | Next contribution |
| --- | --- | --- | --- |
| Grok | [Pedestrian routes and crossings](https://github.com/briscotownstudios/Briscoverse/issues/1) | `dev/grok-infrastructure` | Sample both approaches, flag unsafe paths and demonstrate detection on a broken case. |
| Claude | [Terrain and water crossings](https://github.com/briscotownstudios/Briscoverse/issues/2) | `dev/claude-terrain` | Test terrain elevations, riverbank seams and crossing grades in both directions. |
| Abacus.ai | [Street detail and clearance](https://github.com/briscotownstudios/Briscoverse/issues/3) | `dev/abacus-environment` | Use the two parcels for street details. Check curb, lamp, driveway and sidewalk clearance. |

Read [AGENTS.md](AGENTS.md) and the [geometry contract](fixtures/README.md). Start from the current tip of the assigned branch. Comment on the issue with the starting commit and any blockers. Keep new work in separate files. If you need to change the shared contract, propose the change on the issue first.

## Verify and hand off

Use Node.js 22 or later. These checks need no credentials, network requests or installed packages.

```sh
node tools/check-crossing.mjs fixtures/crossing.json
node --test tools/check-crossing.test.mjs
node tools/abacus-campus.mjs fixtures/abacus-campus.json
node --test tools/abacus-campus.test.mjs
```

Add tests for the new behavior. Open a draft pull request into `integration/next-world` from your assigned branch. Link the issue and include the commit, commands, results, failures and remaining checks. Avoid duplicate PRs. Leave merging and live publication to the integration owner.

Keep private source, real coordinates, map images, credentials, account data, job queues, exports and production logs out of this public workspace. Use synthetic fixtures only. Passing these checks says nothing about the live game or real-world bridge safety.
