# Working on Briscoverse

Read the open issue and the existing branch before editing. Use the latest branch tip and submit changes by pull request. Do not replace the project with an older export or apply two versions of a delivery. Keep changes reversible.

| Branch | Work | Boundaries |
| --- | --- | --- |
| `dev/claude-terrain` | Claude • North Reach, roads, water and crossings | Own terrain modules. Agree on changes to shared collision and route code with integration. |
| `dev/abacus-environment` | Abacus.ai • houses, trees, curbs, lamps, signs, surfaces | Additive abacus-* files only. Preserve rights of way, sightlines and existing buildings. |
| `dev/grok-infrastructure` | Grok • pedestrians, road and bridge checks | Additive grok-* files only. Keep analysis separate from real-time movement. |
| `dev/gemini-qa` | Gemini • gameplay regression and performance | Own diagnostic scripts, repeatable measurements and test reports. No production edits. |
| `dev/horse-range` | Integration • riding, route safety and return | Preserve existing guides, stairs and first-person controls. |
| `dev/dock-layout` | Integration • harbor alignment, deck access and navigable water | Verify the existing port, marina, ships and collision boundaries before connecting harbor geometry. |
| `integration/next-world` | Integration • combined testing and coordinated shared files | Resolve overlaps, record baseline failures, supply visual evidence before release. |

## Constraints

- No live publication, direct changes to main, external uploads, paid services, asset generation, or credential requests. Keep Meshy queues, accounts, jobs and models separate. Do not commit personal data, access tokens or environment files.
- Leave server identity, Founder privileges, database, deployment settings, billing, and other teams' files alone. The integration owner coordinates edits to main.js, district.js, swim.js, route graphs, shared collisions and the map.
- Preserve the current map. Use one world unit per meter and the existing car, horse, person and door as checks. Keep the 14 m crest and existing mansion placement unless the owner approves a change. No global rescaling. Maintain both Fast and Ultra modes and day/night behavior.
- Run the README checks and the tests for the changed behavior. Report failures by filename. Do not remove tests to obtain a passing count. Provide measured distance, blocker or geometry checks, and matching before/after views where applicable. State what was not verified.
- Leave generated output and dependencies untracked. Keep a pull request in draft until shared boundaries, asset needs and missing checks have been reviewed.
