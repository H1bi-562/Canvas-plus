import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  MAX_PENDING_AGE_MS, MAX_PENDING_JOBS, flushPendingJobs, queuePendingJob, readPendingJobs, submitJobOrQueue, usePendingJobSync
} from "@/lib/offlineJobs";

// The real ApiError (so status checks behave as in the app); only the network call is fake.
const request = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock("@/lib/apiClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/apiClient")>()), ...request }));
const { ApiError } = await import("@/lib/apiClient");

const ALICE = "alice", BOB = "bob";
const TYPE = "schedule.assignments";
const offline = () => new ApiError("Could not reach the server. Make sure the backend is running.", 0);
const sent = () => request.apiRequest.mock.calls.map(([, , body]) => (body as { payload: unknown }).payload);

let online = true;
beforeEach(() => {
  localStorage.clear();
  online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
});
afterEach(() => { vi.restoreAllMocks(); request.apiRequest.mockReset(); });

test("online, a job is submitted straight away and nothing is stored", async () => {
  request.apiRequest.mockResolvedValueOnce({ id: "j1", status: "queued", deduplicated: false });
  expect(await submitJobOrQueue(ALICE, TYPE, { dailyStartHour: 8 })).toMatchObject({ status: "submitted", job: { id: "j1" } });
  expect(request.apiRequest).toHaveBeenCalledWith("/api/jobs", "POST", { type: TYPE, payload: { dailyStartHour: 8 } });
  expect(readPendingJobs(ALICE)).toEqual([]);
});

test("while the browser says it is offline, the job is stored without even trying the network", async () => {
  online = false;
  const outcome = await submitJobOrQueue(ALICE, TYPE, { dailyStartHour: 8 });
  expect(outcome).toMatchObject({ status: "queued", pending: { type: TYPE, payload: { dailyStartHour: 8 } } });
  expect(request.apiRequest).not.toHaveBeenCalled();
  expect(readPendingJobs(ALICE)).toHaveLength(1);
  expect(readPendingJobs(BOB)).toEqual([]); // stored for this student only
});

test("a request that cannot reach the server is stored; one the server refuses is not", async () => {
  request.apiRequest.mockRejectedValueOnce(offline());
  expect(await submitJobOrQueue(ALICE, TYPE, {})).toMatchObject({ status: "queued" });

  request.apiRequest.mockRejectedValueOnce(new ApiError("dailyStartHour must be a whole hour from 0 to 24", 400));
  await expect(submitJobOrQueue(ALICE, TYPE, { dailyStartHour: 30 })).rejects.toMatchObject({ status: 400 });
  request.apiRequest.mockRejectedValueOnce(new ApiError("Too many jobs are already waiting.", 429));
  await expect(submitJobOrQueue(ALICE, TYPE, { dailyStartHour: 7 })).rejects.toMatchObject({ status: 429 });
  expect(readPendingJobs(ALICE)).toHaveLength(1);
});

test("asking again for something already waiting stores it once, whatever the key order", () => {
  const first = queuePendingJob(ALICE, TYPE, { dailyStartHour: 8, dailyEndHour: 20 });
  expect(queuePendingJob(ALICE, TYPE, { dailyEndHour: 20, dailyStartHour: 8 })).toEqual(first);
  queuePendingJob(ALICE, TYPE, { dailyStartHour: 9 });
  expect(readPendingJobs(ALICE).map((p) => p.payload)).toEqual([{ dailyStartHour: 8, dailyEndHour: 20 }, { dailyStartHour: 9 }]);
});

test("the waiting list is capped, dropping the oldest", () => {
  for (let hour = 0; hour < MAX_PENDING_JOBS + 3; hour++) queuePendingJob(ALICE, TYPE, { windowStart: `2026-11-${10 + (hour % 10)}T00:00:00Z`, dailyStartHour: hour % 24, dailyEndHour: hour });
  const pending = readPendingJobs(ALICE);
  expect(pending).toHaveLength(MAX_PENDING_JOBS);
  expect(pending[0].payload).toMatchObject({ dailyEndHour: 3 });
});

test("if the browser will not store anything, the student hears about it instead of losing the request", async () => {
  online = false;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("QuotaExceededError"); });
  await expect(submitJobOrQueue(ALICE, TYPE, {})).rejects.toMatchObject({ status: 0 });
});

test("hand-edited or corrupt storage reads as nothing waiting, keeping any valid entries", () => {
  localStorage.setItem("canvasplus:pending-jobs:alice", "{not json");
  expect(readPendingJobs(ALICE)).toEqual([]);
  localStorage.setItem("canvasplus:pending-jobs:alice", JSON.stringify([
    { id: "ok", type: TYPE, payload: {}, queuedAt: new Date().toISOString() },
    { id: "bad-date", type: TYPE, payload: {}, queuedAt: "whenever" },
    { id: "bad-payload", type: TYPE, payload: [1], queuedAt: new Date().toISOString() },
    null, "nope"
  ]));
  expect(readPendingJobs(ALICE).map((p) => p.id)).toEqual(["ok"]);
});

test("back online, waiting requests are sent oldest first and cleared", async () => {
  queuePendingJob(ALICE, TYPE, { dailyStartHour: 1 });
  queuePendingJob(ALICE, TYPE, { dailyStartHour: 2 });
  queuePendingJob(BOB, TYPE, { dailyStartHour: 3 });
  request.apiRequest.mockResolvedValue({ id: "j", status: "queued" });

  expect(await flushPendingJobs(ALICE)).toEqual({ submitted: 2, dropped: [], remaining: 0, stoppedBy: null });
  expect(sent()).toEqual([{ dailyStartHour: 1 }, { dailyStartHour: 2 }]); // never Bob's
  expect(readPendingJobs(BOB)).toHaveLength(1);
});

test("a flush stops at the first request that cannot go yet and keeps the rest, in order", async () => {
  for (const hour of [1, 2, 3]) queuePendingJob(ALICE, TYPE, { dailyStartHour: hour });
  request.apiRequest.mockResolvedValueOnce({}).mockRejectedValueOnce(offline());
  expect(await flushPendingJobs(ALICE)).toMatchObject({ submitted: 1, remaining: 2, stoppedBy: "offline" });
  expect(readPendingJobs(ALICE).map((p) => p.payload)).toEqual([{ dailyStartHour: 2 }, { dailyStartHour: 3 }]);

  for (const [error, stoppedBy] of [[new ApiError("You are not signed in.", 401), "signed-out"], [new ApiError("Request failed", 500), "server"],
    [new ApiError("Too many jobs", 429), "server"], [new Error("odd failure"), "server"]] as const) {
    request.apiRequest.mockRejectedValueOnce(error);
    expect(await flushPendingJobs(ALICE)).toMatchObject({ submitted: 0, remaining: 2, stoppedBy });
  }
});

test("a request the server refuses is dropped with its reason, and the flush carries on", async () => {
  queuePendingJob(ALICE, TYPE, { dailyStartHour: 1 });
  queuePendingJob(ALICE, TYPE, { dailyStartHour: 2 });
  request.apiRequest.mockRejectedValueOnce(new ApiError("Unknown job type", 400)).mockResolvedValueOnce({});
  const result = await flushPendingJobs(ALICE);
  expect(result).toMatchObject({ submitted: 1, remaining: 0, stoppedBy: null });
  expect(result.dropped).toEqual([{ pending: expect.objectContaining({ payload: { dailyStartHour: 1 } }), reason: "Unknown job type" }]);
});

test("a request older than a week is dropped instead of sent", async () => {
  queuePendingJob(ALICE, TYPE, { dailyStartHour: 1 });
  const later = Date.now() + MAX_PENDING_AGE_MS + 1000;
  const result = await flushPendingJobs(ALICE, { now: () => later });
  expect(request.apiRequest).not.toHaveBeenCalled();
  expect(result).toMatchObject({ submitted: 0, remaining: 0, dropped: [{ reason: "Waited more than 7 days to be sent" }] });
});

test("two flushes at once send each request once", async () => {
  queuePendingJob(ALICE, TYPE, { dailyStartHour: 1 });
  queuePendingJob(ALICE, TYPE, { dailyStartHour: 2 });
  request.apiRequest.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({}), 5)));
  const [a, b] = await Promise.all([flushPendingJobs(ALICE), flushPendingJobs(ALICE)]);
  expect(a).toBe(b);
  expect(request.apiRequest).toHaveBeenCalledTimes(2);
});

test("a request that cannot be removed after sending is not sent over and over", async () => {
  queuePendingJob(ALICE, TYPE, { dailyStartHour: 1 });
  request.apiRequest.mockResolvedValue({});
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("QuotaExceededError"); });
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new DOMException("SecurityError"); });
  expect(await flushPendingJobs(ALICE)).toMatchObject({ submitted: 1, stoppedBy: "storage" });
  expect(request.apiRequest).toHaveBeenCalledTimes(1);
});

test("the dashboard hook sends waiting requests on open and again when the browser comes back online", async () => {
  queuePendingJob(ALICE, TYPE, { dailyStartHour: 1 });
  request.apiRequest.mockRejectedValueOnce(offline());
  const { result } = renderHook(() => usePendingJobSync(ALICE));
  await waitFor(() => expect(request.apiRequest).toHaveBeenCalledTimes(1));
  expect(result.current).toBe(1); // still waiting: the first try found no connection

  request.apiRequest.mockResolvedValueOnce({});
  act(() => { window.dispatchEvent(new Event("online")); });
  await waitFor(() => expect(result.current).toBe(0));
  expect(request.apiRequest).toHaveBeenCalledTimes(2);
});

test("the hook's count follows requests stored in this tab and in another", async () => {
  online = false;
  const { result } = renderHook(() => usePendingJobSync(ALICE));
  await act(async () => { await submitJobOrQueue(ALICE, TYPE, { dailyStartHour: 1 }); });
  expect(result.current).toBe(1);

  const fromOtherTab = JSON.stringify([...readPendingJobs(ALICE), { id: "x", type: TYPE, payload: { dailyStartHour: 2 }, queuedAt: new Date().toISOString() }]);
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "canvasplus:pending-jobs:alice", newValue: fromOtherTab })); });
  expect(result.current).toBe(2);
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "canvasplus:pending-jobs:bob", newValue: "[]" })); });
  expect(result.current).toBe(2);
});
