# @toreroflow/contracts

The shared contracts folder from the workflow split plan (`shared/contracts`
in SPLIT-PLAN.md lives here, as a workspace package). Backend writes it,
frontend only imports it: `import { QueueItemSchema } from "@toreroflow/contracts"`.

- `src/workflow.ts`: the upload queue and the workflow platforms.
- `src/ideas.ts`: monthly report, merged insights and failed-post retry.
- `src/permissions.ts`: roles, bot identities and full access.
- `src/index.ts`: every export plus `ENDPOINTS`, the method, path and schemas of each route.
