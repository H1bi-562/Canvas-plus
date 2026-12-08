import { useState } from "react";
import { submitJob, waitForJob } from "@/lib/jobsApi";
import type { CalendarAssignment } from "./WeekView";

// UC8: the Calendar page's "Run Smart Scheduler" button. It queues the UC16
// schedule.assignments job, waits for the worker to finish, and lists what was placed.
// The study blocks themselves are saved as CalendarEvent rows by the scheduler.

interface ScheduleResult {
  scheduled: { assignmentID: string; eventStart: string; eventEnd: string }[];
  unscheduled: { assignmentId: string; reason: string }[];
}

type State =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "done"; result: ScheduleResult }
  | { kind: "error"; message: string };

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default function SmartSchedulerButton({ darkMode, assignments }: { darkMode: boolean; assignments: CalendarAssignment[] }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const title = (id: string) => assignments.find(a => a.id === id)?.title ?? "An assignment";

  const run = async () => {
    setState({ kind: "running" });
    try {
      const queued = await submitJob("schedule.assignments");
      const job = await waitForJob<ScheduleResult>(queued.id);
      if (job.status === "failed" || !job.result) {
        setState({ kind: "error", message: job.lastError || "The scheduler could not finish. Try again in a minute." });
      } else {
        setState({ kind: "done", result: job.result });
      }
    } catch (err) {
      setState({ kind: "error", message: err instanceof Error && err.message ? err.message : "Could not start the scheduler." });
    }
  };

  const text = darkMode ? "text-gray-200" : "text-gray-700";
  return (
    <div className="flex flex-col items-center gap-4">
      <button
        type="button"
        onClick={run}
        disabled={state.kind === "running"}
        className="bg-gradient-to-r from-yellow-500 to-orange-500 hover:from-yellow-600 hover:to-orange-600 disabled:opacity-60 text-white py-4 px-12 rounded-lg shadow-lg transition-all transform hover:scale-105 text-lg font-semibold"
      >
        {state.kind === "running" ? "Scheduling…" : "Run Smart Scheduler"}
      </button>
      <div role="status" aria-live="polite" className={`text-sm ${text} max-w-xl w-full`}>
        {state.kind === "error" && <p className="text-red-500">{state.message}</p>}
        {state.kind === "done" && (
          <>
            <p className="font-medium">
              {state.result.scheduled.length === 0
                ? "No new study blocks were needed."
                : `Scheduled ${state.result.scheduled.length} study block${state.result.scheduled.length === 1 ? "" : "s"}.`}
            </p>
            <ul className="mt-2 space-y-1">
              {state.result.scheduled.map(block => (
                <li key={`${block.assignmentID}-${block.eventStart}`}>{title(block.assignmentID)}: {when(block.eventStart)} to {when(block.eventEnd)}</li>
              ))}
              {state.result.unscheduled.map(item => (
                <li key={`u-${item.assignmentId}`} className="opacity-80">Not scheduled: {title(item.assignmentId)} ({item.reason})</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
