# CanvasPlus

A pnpm/Turborepo workspace with a Next.js web app and a WXT browser extension.
The extension's toolbar popup shows the student's top priorities in Chrome or Firefox.

## Local setup

Use Node.js 24 and pnpm 10.32.1.
Copy `.env.example` to `.env` at the repository root and supply your fresh PostgreSQL database URL and Better Auth secret.
Generate secrets locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
Use different values for `BETTER_AUTH_SECRET` and `ENCRYPTION_KEY`.

```sh
pnpm install
pnpm db:migrate
pnpm dev
```

Open http://localhost:3000.
Registration creates a Better Auth account and its configuration row.
The new Drizzle migration is for a fresh database; the previous password hashes and JWT sessions are not migrated.
No legacy ORM was present: the old app used `pg` directly.
Drizzle now owns the schema, migrations, Better Auth adapter, and Canvas/configuration queries.
The database package retains parameterized PostgreSQL queries for the existing analytics, sync, layout, and timer transactions.

## Workspace

| Directory | Purpose |
| --- | --- |
| `apps/web` | Next.js pages and authenticated API routes |
| `apps/extension` | WXT toolbar popup with the priority list and a link to the web app |
| `apps/jobs` | Background worker that runs queued jobs (UC16) |
| `packages/auth` | Better Auth server and browser entry points |
| `packages/database` | Drizzle schema, migrations, encrypted secrets, and domain queries |
| `packages/tailwindcss` | Shared Tailwind v4 CSS and PostCSS configuration |
| `packages/ui` | React components and colour themes shared by the web app and extension |
| `packages/eslint` | Base, Next.js, and extension lint configurations |
| `packages/vitest` | Node and React/jsdom test configurations |

Pages live at `/assignments`, `/calendar`, `/focus`, `/analytics`, and `/settings`.
Route-only components and clients live in `_components` and `_api` folders.
Shared components and API types remain in `components` and `lib`; components the extension also renders live in `packages/ui`.
There are no empty `_actions` folders because mutations use HTTP handlers.

### Shared configuration imports

```js
// apps/web/eslint.config.mjs
export { default } from "@canvasplus/eslint/next";
// apps/extension/eslint.config.mjs
export { default } from "@canvasplus/eslint/extension";
// postcss.config.mjs in either app
export { default } from "@canvasplus/tailwindcss/postcss";
```

```css
@import "@canvasplus/tailwindcss/base.css";
@source "../**/*.{js,ts,jsx,tsx}";
```

```ts
import { mergeConfig } from "vitest/config";
import config from "@canvasplus/vitest/react";
// Server packages and the extension use @canvasplus/vitest/node.
export default mergeConfig(config, { test: { include: ["test/**/*.test.tsx"] } });
```

## Checks

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration
pnpm build
```

Integration tests require an explicit `TEST_DATABASE_URL`.
They create and remove a unique schema in that database, with no fallback to `DATABASE_URL`.
Use a disposable database with permission to create schemas.
The original domain regression assertions still run with Node's built-in test runner through Vitest.
CI provides a disposable PostgreSQL service and runs all checks.

ESLint checks double quotes, semicolons, two-space indentation, and no trailing commas without imposing line wrapping.
Prettier and an automatic formatting commit hook are intentionally omitted to honor the requested preservation of code layout.
Prettier cannot enforce two blank lines around every function or preserve arbitrary existing wrapping.
Run `pnpm --filter @canvasplus/web exec eslint . --fix` to apply the selected style rules to the web app.

## Extension

```sh
pnpm --filter @canvasplus/extension dev
pnpm --filter @canvasplus/extension build
pnpm --filter @canvasplus/extension zip
```

Set `WXT_WEB_APP_URL` in `apps/extension/.env` or the build environment to your deployed HTTPS URL.
The default is http://localhost:3000.
This is a public build-time setting; never place secrets in it.
Chrome output is `apps/extension/.output/chrome-mv3`; load it as an unpacked extension in Developer mode.
Firefox output is `apps/extension/.output/firefox-mv2`; load its manifest as a temporary add-on using `about:debugging`.
The only permission is a host permission for that URL's host, so the popup can read the web app's API with the student's session cookie; it needs no storage or tab-reading permissions.
The popup uses the theme saved in the web app and opens an assignment on Canvas when it is clicked.
Set the final Firefox add-on ID before publishing to a store.

## Canvas and existing UI limits

Set `CANVAS_BASE_URL` and `ENCRYPTION_KEY` for personal-token connections.
OAuth additionally requires `CANVAS_CLIENT_ID`, `CANVAS_CLIENT_SECRET`, and `CANVAS_REDIRECT_URI`.
Use `http://localhost:3000/api/canvas/callback` as the local redirect URI.
Stored tokens are encrypted and never returned to the browser.
Demo data controls exist only in development.

## Google Calendar

The Calendar page can show a student's Google Calendar events beside Canvas due dates.
Access is read-only and events are fetched live for the month on screen; nothing is copied into the database.
Students connect from Settings; Better Auth keeps the encrypted grant in the `Account` table and refreshes it.

1. In Google Cloud Console, create a project and enable the **Google Calendar API**.
2. Configure the OAuth consent screen, add the `https://www.googleapis.com/auth/calendar.readonly` scope, and list each tester under **Test users** while the app is in Testing mode.
3. Create an OAuth client of type **Web application** with the redirect URI `http://localhost:3000/api/auth/callback/google`.
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env` and restart `pnpm dev`.

Without these variables the Google toggle is hidden and Settings says Google is not configured.
`calendar.readonly` is a sensitive scope, so a public deployment needs Google's app verification.

## Priority scoring (UC15)

Every open assignment (not submitted, done, or excused, and not locked by Canvas) gets a 0–100 score and a rank against the student's other open work.
The score is 55% urgency (hours until due minus the work left), 30% impact (its share of the course's points), and 15% effort (estimated minutes minus logged study time); the rules are in `packages/database/src/queries/priorityModel.js`.
`GET /api/assignments` returns `priorityScore`, `priorityRank`, and `priorityReason` on each row.
With `?refresh=stale` it first re-syncs Canvas when the stored copy is over 5 minutes old, so a submission made on Canvas drops off the list on its own.
The dashboard asks for that on load, on window focus, and every 5 minutes; the extension asks each time its popup opens.

## Grade impact (UC14)

Canvas sync also stores each course's assignment groups (grading categories) and their weights in `AssignmentGroup`, whether the course weights them (`Course.applyGroupWeights`), and the student's score on each assignment.
Assignments Canvas leaves out of the final grade get no group, so they never count.
The assignment details panel shows the assignment's category, its share of the final grade, and the current course grade, and lets the student type or drag a what-if score to see the projected course grade; nothing is saved.
The math follows Canvas's current grade and lives in `apps/web/lib/gradeImpact.ts`; it ignores drop-lowest rules.
Run `pnpm db:migrate` after pulling: the list query reads the new columns.

AI Summary (UC13) and Break into Tasks (UC10) work without a key using a built-in, deterministic method; with an AI key saved in Settings they call an OpenAI-compatible model (`OPENAI_BASE_URL`, `OPENAI_MODEL`, default gpt-4o-mini) and summaries are cached per assignment content so the same text is not sent twice.
Website blocking (UC9) is done by the extension: the Focus page sends the block list to it, and it blocks those sites with `declarativeNetRequest` while Focus Mode is on.
The Calendar page's Run Smart Scheduler button queues the UC8 `schedule.assignments` job and lists the study blocks it placed; those blocks are saved as `CalendarEvent` rows and are not yet copied to Google Calendar.
Notification toggles are still presentation-only.
Password reset needs a mail provider and reset-email integration; the UI now states that it is unconfigured instead of claiming an email was sent.

Before/after screenshots and visual verification notes are in `docs/refactor-baseline`.

## Job queue (UC16)

Work that should not hold up a request is queued as a row in `Job` and run by the worker in `apps/jobs`.
PostgreSQL is the queue, so there is nothing extra to install: run `pnpm dev:jobs` next to `pnpm dev` (it reads the same `.env`), and start more than one if you like, because a job is claimed with `FOR UPDATE SKIP LOCKED` and only ever goes to one worker.

- `POST /api/jobs` with `{ "type": "schedule.assignments", "payload": {} }` answers 202 with the queued job. The same request while the first is still open returns that job with `deduplicated: true`.
- `GET /api/jobs/:id` returns the status (`queued`, `running`, `completed`, `failed`), the result or last error, and the job's event trail. `GET /api/jobs?status=failed` lists the student's own jobs.
- A failed attempt is retried after 30 seconds, then 1 minute, doubling up to an hour, for `maxAttempts` (3) tries. A worker that dies mid-job loses its lease after 5 minutes and another worker takes the job over.

The queue rules are in `packages/database/src/queries/jobs.js`.
To add a job type, add it to `JOB_TYPES` there with a payload check and give it a handler in `apps/jobs/src/handlers.ts`; a test fails until both exist.
To trace a job, run `pnpm --filter @canvasplus/jobs trace <job id>`: it prints the job and every event, timed from when it was queued, with the worker that ran each attempt, how long it took, and the stack of any failure.
`trace --failed` lists the most recent failed jobs and `trace --recent` the most recent jobs of any status; both read `DATABASE_URL` from `.env` and see every student's jobs, so they are for the team, not for students.
Students see the same trail through `events` on `GET /api/jobs/:id`, without worker names or stacks.
The worker also logs one JSON line per step, stack included on a failure, so `grep <job id>` over its output tells the same story.

Offline mode: `submitJobOrQueue` (`apps/web/lib/offlineJobs.ts`) submits a job, or, when the browser has no connection, keeps it in `localStorage` for that student.
The dashboard sends what is waiting when it opens and whenever the connection comes back, oldest first; a request the server refuses is dropped with its reason, and one waiting more than 7 days is dropped unsent.
Only job submissions are held this way, because the queue's dedupe makes sending one twice harmless.
`schedule.assignments` runs the UC8 scheduler (`queries/scheduler.js`).

## Custom rewards (UC20)

`Reward` holds the rewards a student writes for themselves: a name, a rarity (`rarityPercent`, the drop chance), and requirements (`trigger`, `minStudyMinutes`, `requireOnTime`).
`RewardRoll` records every roll, including empty ones, and its unique indexes allow one roll per assignment and per study session.
Marking an assignment done or ending a study session calls `requestRewardRoll` (`apps/web/lib/rewardsApi.ts`); `RewardRollHost` posts to `/api/rewards/roll` and shows the outcome in `RewardRollModal`.
The roll (`packages/database/src/queries/rewardRoll.js`) picks at most one of the student's active rewards whose trigger and requirements the finished work meets. Each reward gets a slice of 0–100 as wide as its drop chance and the rest is an empty roll; if the chances add up past 100 they are shrunk to fit. Each assignment and study session can be rolled for once.
A won reward lands with more ceremony the rarer it is (`apps/web/components/RewardReveal.tsx`, keyframes in `apps/web/styles/rewards.css`): Common fades in, Uncommon pops, Rare adds a glow in its tier colour, Epic a burst of sparks, Legendary a bigger burst and a shine. With reduced motion on, nothing moves and rare rewards keep a still ring in their colour.
