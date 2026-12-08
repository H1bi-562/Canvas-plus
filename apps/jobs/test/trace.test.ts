import { expect, test } from "vitest";
import { formatJobList, formatTrace, type TracedJob } from "../src/trace";
import { errorFields } from "../src/logger";

const at = (seconds: number) => new Date(Date.UTC(2026, 10, 18, 18, 0, 0) + seconds * 1000).toISOString();

const job: TracedJob = {
  id: "j1", userID: "u1", type: "schedule.assignments", status: "completed", attempts: 2, maxAttempts: 3,
  payload: { dailyStartHour: 8 }, result: { scheduled: 1 }, lastError: null,
  createdAt: at(0), runAt: at(31), lockedBy: null, lockedUntil: null,
  events: [
    { event: "queued", attempt: 0, message: "Queued schedule.assignments", data: null, at: at(0) },
    { event: "started", attempt: 1, message: "Started attempt 1", data: { workerID: "host-1" }, at: at(0.5) },
    { event: "retry_scheduled", attempt: 1, message: "Canvas timed out", at: at(1.25),
      data: { retryInSeconds: 30, durationMs: 750, workerID: "host-1", stack: "Error: Canvas timed out\n    at fetchCanvas (canvas.js:10:5)" } },
    { event: "started", attempt: 2, message: "Started attempt 2", data: { workerID: "host-2" }, at: at(31.25) },
    { event: "log", attempt: 2, message: "Scheduled 1, left 0 unscheduled", data: { scheduled: 1, unscheduled: 0 }, at: at(31.5) },
    { event: "completed", attempt: 2, message: "Completed", data: { durationMs: 300, workerID: "host-2" }, at: at(31.55) }
  ]
};

test("a trace shows the job, then every event timed from when it was queued, with stacks", () => {
  expect(formatTrace(job).split("\n")).toEqual([
    "Job j1  schedule.assignments  completed  (attempt 2 of 3)",
    "  user     u1",
    "  payload  {\"dailyStartHour\":8}",
    "  created  2026-11-18T18:00:00.000Z",
    "  result   {\"scheduled\":1}",
    "",
    "   +0.000s  queued          #0  Queued schedule.assignments",
    "   +0.500s  started         #1  Started attempt 1  [worker host-1]",
    "   +1.250s  retry_scheduled #1  Canvas timed out  {\"retryInSeconds\":30}  [worker host-1, 750ms]",
    "             | Error: Canvas timed out",
    "             |     at fetchCanvas (canvas.js:10:5)",
    "  +31.250s  started         #2  Started attempt 2  [worker host-2]",
    "  +31.500s  log             #2  Scheduled 1, left 0 unscheduled  {\"scheduled\":1,\"unscheduled\":0}",
    "  +31.550s  completed       #2  Completed  [worker host-2, 300ms]"
  ]);
});

test("a trace calls out a pending retry, a live lease, a takeover, and the last error", () => {
  const text = formatTrace({
    ...job, status: "queued", result: null, lastError: "Canvas timed out", lockedBy: null,
    events: [{ event: "started", attempt: 2, message: "Started attempt 2 after the previous worker's lease ran out", data: { workerID: "host-2", previousWorkerID: "host-1" }, at: at(0) }]
  });
  expect(text).toContain("  retry at 2026-11-18T18:00:31.000Z");
  expect(text).toContain("  error    Canvas timed out");
  expect(text).toContain("[worker host-2, took over from host-1]");
  expect(formatTrace({ ...job, status: "running", lockedBy: "host-3", lockedUntil: at(300), events: [] }))
    .toContain("  leased   host-3 until 2026-11-18T18:05:00.000Z\n  result   {\"scheduled\":1}\n\n  (no events recorded)");
});

test("the job list is one line per job, with the first line of any error", () => {
  expect(formatJobList([], "No failed jobs.")).toBe("No failed jobs.");
  expect(formatJobList([{ id: "j9", type: "schedule.assignments", status: "failed", attempts: 3, maxAttempts: 3, lastError: "boom\nmore", updatedAt: at(0) }], ""))
    .toBe("2026-11-18T18:00:00.000Z  j9  schedule.assignments   failed    3/3  boom");
});

test("errors become log fields with the top of their stack, and thrown strings still log", () => {
  const fields = errorFields(new Error("boom"));
  expect(fields.error).toBe("boom");
  expect(fields.stack?.split("\n")[0]).toBe("Error: boom");
  expect(fields.stack!.split("\n").length).toBeLessThanOrEqual(15);
  expect(errorFields("plain")).toEqual({ error: "plain" });
});
