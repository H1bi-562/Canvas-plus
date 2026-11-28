// UC16 – `pnpm --filter @canvasplus/jobs trace`: read what happened to a job from the
// terminal while chasing a bug. It reads the "Job" and "JobEvent" rows straight from the
// database (DATABASE_URL), operator details included: which worker ran each attempt, how
// long it took, and the stack of every failure. Students never see those; this is for us.
//
//   trace <job id>        one job: its fields and every event, timed from when it was queued
//   trace --failed [N]    the N most recently failed jobs (default 10), newest first
//   trace --recent [N]    the N most recently updated jobs of any status

import { listRecentJobs, traceJob } from "@canvasplus/database/queries/jobs";

export const USAGE = `Usage:
  pnpm --filter @canvasplus/jobs trace <job id>       everything that happened to one job
  pnpm --filter @canvasplus/jobs trace --failed [N]   the N most recently failed jobs (default 10)
  pnpm --filter @canvasplus/jobs trace --recent [N]   the N most recently updated jobs`;

export interface TraceEvent {
  event: string;
  attempt: number;
  message: string | null;
  data: Record<string, unknown> | null;
  at: string | Date;
}

export interface TracedJob {
  id: string;
  userID: string;
  type: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  payload: unknown;
  result: unknown;
  lastError: string | null;
  createdAt: string | Date;
  runAt: string | Date;
  lockedBy: string | null;
  lockedUntil: string | Date | null;
  events: TraceEvent[];
}

export interface JobSummary {
  id: string;
  type: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  updatedAt: string | Date;
}

const iso = (value: string | Date) => new Date(value).toISOString();
const json = (value: unknown) => JSON.stringify(value);
const OPERATOR_KEYS = new Set(["workerID", "previousWorkerID", "stack", "durationMs"]);

/** One job and its timeline, as plain text. */
export function formatTrace(job: TracedJob): string {
  const lines = [
    `Job ${job.id}  ${job.type}  ${job.status}  (attempt ${job.attempts} of ${job.maxAttempts})`,
    `  user     ${job.userID}`,
    `  payload  ${json(job.payload)}`,
    `  created  ${iso(job.createdAt)}`
  ];
  if (job.status === "queued" && job.attempts > 0) lines.push(`  retry at ${iso(job.runAt)}`);
  if (job.lockedBy) lines.push(`  leased   ${job.lockedBy} until ${job.lockedUntil ? iso(job.lockedUntil) : "?"}`);
  if (job.result !== null && job.result !== undefined) lines.push(`  result   ${json(job.result)}`);
  if (job.lastError) lines.push(`  error    ${job.lastError}`);
  lines.push("");

  const start = job.events.length ? new Date(job.events[0].at).getTime() : 0;
  for (const event of job.events) {
    const offset = `+${((new Date(event.at).getTime() - start) / 1000).toFixed(3)}s`.padStart(10);
    const data = event.data ?? {};
    const details = [
      typeof data.workerID === "string" ? `worker ${data.workerID}` : null,
      typeof data.previousWorkerID === "string" ? `took over from ${data.previousWorkerID}` : null,
      typeof data.durationMs === "number" ? `${data.durationMs}ms` : null
    ].filter(Boolean);
    const extra = Object.fromEntries(Object.entries(data).filter(([key]) => !OPERATOR_KEYS.has(key)));
    lines.push(
      `${offset}  ${event.event.padEnd(15)} #${event.attempt}  ${event.message ?? ""}` +
      (Object.keys(extra).length ? `  ${json(extra)}` : "") +
      (details.length ? `  [${details.join(", ")}]` : "")
    );
    if (typeof data.stack === "string") {
      for (const line of data.stack.split("\n")) lines.push(`             | ${line}`);
    }
  }
  if (!job.events.length) lines.push("  (no events recorded)");
  return lines.join("\n");
}

/** A short table of jobs, one per line. */
export function formatJobList(jobs: JobSummary[], empty: string): string {
  if (!jobs.length) return empty;
  return jobs.map((job) =>
    `${iso(job.updatedAt)}  ${job.id}  ${job.type.padEnd(22)} ${job.status.padEnd(9)} ${job.attempts}/${job.maxAttempts}` +
    (job.lastError ? `  ${job.lastError.split("\n")[0].slice(0, 120)}` : "")
  ).join("\n");
}

/** Parse the arguments, run the query, and write the answer. Resolves to the exit code. */
export async function runTrace(args: string[], write: (text: string) => void): Promise<number> {
  const [first, second] = args.filter((arg) => arg !== "--");
  const count = second === undefined ? 10 : Number(second);

  if (first === "--failed" || first === "--recent") {
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      write(`N must be a whole number from 1 to 100.\n${USAGE}\n`);
      return 2;
    }
    const jobs = await listRecentJobs({ status: first === "--failed" ? "failed" : undefined, limit: count });
    write(formatJobList(jobs, first === "--failed" ? "No failed jobs." : "No jobs yet.") + "\n");
    return 0;
  }

  if (!first || first.startsWith("-") || second !== undefined) {
    write(`${USAGE}\n`);
    return 2;
  }
  const job = await traceJob(first);
  if (!job) {
    write(`No job with id ${first}.\n`);
    return 1;
  }
  write(formatTrace(job) + "\n");
  return 0;
}
