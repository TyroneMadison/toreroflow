# @toreroflow/contracts

The shared contracts folder from the workflow split plan (`shared/contracts`
in SPLIT-PLAN.md lives here, as a workspace package). Backend writes it,
frontend only imports it: `import { QueueItemSchema } from "@toreroflow/contracts"`.

- `src/workflow.ts`: the upload queue and the workflow platforms.
- `src/ideas.ts`: monthly report, Trello intake, merged insights, brand kit, Sunra carousel quote, approval links, failed-post retry, assets, repurpose.
- `src/permissions.ts`: roles, bot identities and full access.
- `src/index.ts`: every export plus `ENDPOINTS`, the method, path and schemas of each route.
