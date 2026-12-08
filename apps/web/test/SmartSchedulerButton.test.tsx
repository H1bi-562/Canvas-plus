import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import SmartSchedulerButton from "../app/(dashboard)/calendar/_components/SmartSchedulerButton";

const jobs = vi.hoisted(() => ({ submitJob: vi.fn(), waitForJob: vi.fn() }));
vi.mock("@/lib/jobsApi", () => jobs);
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const assignments = [
  { id: "a1", title: "Essay draft", dueDate: "", dueAt: null, priority: "high" },
  { id: "a2", title: "Lab report", dueDate: "", dueAt: null, priority: "low" }
] as never[];

test("running the scheduler queues the UC8 job and lists what was placed and what was not", async () => {
  jobs.submitJob.mockResolvedValue({ id: "j1", deduplicated: false });
  jobs.waitForJob.mockResolvedValue({
    id: "j1",
    status: "completed",
    lastError: null,
    result: {
      scheduled: [{ assignmentID: "a1", eventStart: "2026-12-09T17:00:00.000Z", eventEnd: "2026-12-09T18:30:00.000Z" }],
      unscheduled: [{ assignmentId: "a2", reason: "no time estimate set" }]
    }
  });
  render(<SmartSchedulerButton darkMode={false} assignments={assignments} />);
  fireEvent.click(screen.getByRole("button", { name: "Run Smart Scheduler" }));
  expect(await screen.findByText("Scheduled 1 study block.")).toBeTruthy();
  expect(jobs.submitJob).toHaveBeenCalledWith("schedule.assignments");
  expect(jobs.waitForJob).toHaveBeenCalledWith("j1");
  expect(screen.getByText(/^Essay draft:/)).toBeTruthy();
  expect(screen.getByText("Not scheduled: Lab report (no time estimate set)")).toBeTruthy();
});

test("a failed job shows its error instead of a result", async () => {
  jobs.submitJob.mockResolvedValue({ id: "j2", deduplicated: false });
  jobs.waitForJob.mockResolvedValue({ id: "j2", status: "failed", lastError: "Database unavailable", result: null });
  render(<SmartSchedulerButton darkMode={false} assignments={assignments} />);
  fireEvent.click(screen.getByRole("button", { name: "Run Smart Scheduler" }));
  expect(await screen.findByText("Database unavailable")).toBeTruthy();
});
