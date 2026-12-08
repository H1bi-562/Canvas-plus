// UC16 – offline mode for the job queue (Jace Orozco).
//
// A job submitted while the browser has no connection is kept in localStorage and sent,
// oldest first, once the connection comes back (usePendingJobSync, mounted once in the
// dashboard). Only job submissions are held this way, because the queue deduplicates them
// on the server (packages/database/src/queries/jobs.js): if a replay races another tab, or
// the first send reached the server just before the connection dropped, the student still
// ends up with one job, not two.
//
// Callers use submitJobOrQueue instead of submitJob and get back either the queued job or
// { status: "queued" } with the stored request, so they can tell the student it will be
// sent later.

import { useEffect, useState } from "react";
import { ApiError } from "@/lib/apiClient";
import { submitJob, type Job, type JobPayloads, type JobType } from "@/lib/jobsApi";

export interface PendingJob<T extends JobType = JobType> {
  id: string;
  type: T;
  payload: JobPayloads[T];
  /** When it was stored, as an ISO date. */
  queuedAt: string;
}

/** At most this many requests wait per student; past it the oldest is dropped. */
export const MAX_PENDING_JOBS = 50;
/** A request older than this is dropped instead of sent: a week-old "schedule my week" is no longer what the student wants. */
export const MAX_PENDING_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Per user, so a shared computer never sends one student's requests as another.
const keyFor = (userId: string) => `canvasplus:pending-jobs:${userId}`;
// The storage event only reaches other tabs; this tells the tab that made the change.
const CHANGE_EVENT = "canvasplus:pending-jobs-changed";

/** The same request, whatever order its payload's keys were written in. */
function sameRequest(a: { type: string; payload: object }, b: { type: string; payload: object }) {
  const canonical = (payload: object) => JSON.stringify(Object.entries(payload).sort(([x], [y]) => (x < y ? -1 : 1)));
  return a.type === b.type && canonical(a.payload) === canonical(b.payload);
}

/** localStorage can be full, disabled, or hand-edited: anything malformed is left out. */
function parse(raw: string | null): PendingJob[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is PendingJob =>
      item !== null && typeof item === "object" &&
      typeof item.id === "string" && typeof item.type === "string" &&
      item.payload !== null && typeof item.payload === "object" && !Array.isArray(item.payload) &&
      typeof item.queuedAt === "string" && !Number.isNaN(Date.parse(item.queuedAt)));
  } catch {
    return [];
  }
}

export function readPendingJobs(userId: string): PendingJob[] {
  try {
    return parse(localStorage.getItem(keyFor(userId)));
  } catch {
    return [];
  }
}

/** False when the browser would not store it (private mode, full quota). */
function writePendingJobs(userId: string, pending: PendingJob[]): boolean {
  try {
    if (pending.length) localStorage.setItem(keyFor(userId), JSON.stringify(pending));
    else localStorage.removeItem(keyFor(userId));
  } catch {
    return false;
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: userId }));
  return true;
}

function removePendingJob(userId: string, id: string): boolean {
  return writePendingJobs(userId, readPendingJobs(userId).filter((pending) => pending.id !== id));
}

/**
 * Store a request to send later. Asking again for something already waiting returns the
 * stored one rather than a copy. Null when the browser cannot store anything.
 */
export function queuePendingJob<T extends JobType>(userId: string, type: T, payload: JobPayloads[T]): PendingJob<T> | null {
  const pending = readPendingJobs(userId);
  const waiting = pending.find((item) => sameRequest(item, { type, payload }));
  if (waiting) return waiting as PendingJob<T>;
  const entry: PendingJob<T> = { id: crypto.randomUUID(), type, payload, queuedAt: new Date().toISOString() };
  return writePendingJobs(userId, [...pending, entry].slice(-MAX_PENDING_JOBS)) ? entry : null;
}

/** True when a request failed because there was no connection, not because the server said no. */
export function isOfflineError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0;
}

const browserIsOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

export type SubmitOutcome<T extends JobType> =
  | { status: "submitted"; job: Job & { deduplicated: boolean } }
  | { status: "queued"; pending: PendingJob<T> };

/**
 * Submit a job now, or keep it for later when there is no connection. Anything the server
 * itself refuses (a bad payload, too many jobs) still rejects, since sending it again later
 * could not go differently. Rejects with the connection error if it cannot be kept either.
 */
export async function submitJobOrQueue<T extends JobType>(userId: string, type: T, payload: JobPayloads[T] = {} as JobPayloads[T]): Promise<SubmitOutcome<T>> {
  let offline: unknown = new ApiError("You are offline.", 0);
  if (!browserIsOffline()) {
    try {
      return { status: "submitted", job: await submitJob(type, payload) };
    } catch (error) {
      if (!isOfflineError(error)) throw error;
      offline = error;
    }
  }
  const pending = queuePendingJob(userId, type, payload);
  if (!pending) throw offline;
  return { status: "queued", pending };
}

export interface FlushResult {
  /** How many were accepted by the server (a deduplicated one counts: it is in the queue). */
  submitted: number;
  /** Removed without being sent again: refused by the server, or too old. */
  dropped: { pending: PendingJob; reason: string }[];
  /** Still waiting after this flush. */
  remaining: number;
  /** Why it stopped before the end, if it did; the rest is tried on the next flush. */
  stoppedBy: "offline" | "signed-out" | "server" | "storage" | null;
}

type Submit = (type: JobType, payload: JobPayloads[JobType]) => Promise<unknown>;

// One flush at a time per student in this tab; other tabs are kept out with a Web Lock where
// the browser has them (and where it does not, the server's dedupe still prevents doubles).
const inFlight = new Map<string, Promise<FlushResult>>();

function withLock<T>(name: string, work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  // request() resolves to whatever the callback resolves to; its typings wrap that in a second Promise.
  return locks?.request ? (locks.request(name, work) as unknown as Promise<T>) : work();
}

async function flushNow(userId: string, submit: Submit, now: () => number): Promise<FlushResult> {
  const result: FlushResult = { submitted: 0, dropped: [], remaining: 0, stoppedBy: null };
  const seen = new Set<string>();

  for (;;) {
    // Re-read each time: another tab may have added one, or already sent this one.
    const [next] = readPendingJobs(userId);
    if (!next) break;
    // Seeing one again means it could not be removed; stop rather than send it forever.
    if (seen.has(next.id)) { result.stoppedBy = "storage"; break; }
    seen.add(next.id);

    if (now() - Date.parse(next.queuedAt) > MAX_PENDING_AGE_MS) {
      result.dropped.push({ pending: next, reason: "Waited more than 7 days to be sent" });
      removePendingJob(userId, next.id);
      continue;
    }

    try {
      await submit(next.type, next.payload);
      result.submitted++;
      removePendingJob(userId, next.id);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : null;
      if (status === 0) result.stoppedBy = "offline";
      else if (status === 401) result.stoppedBy = "signed-out"; // sent after the student signs in again
      else if (status === null || status === 429 || status >= 500) result.stoppedBy = "server";
      else {
        // The server looked at it and said no; asking again cannot change that.
        result.dropped.push({ pending: next, reason: error instanceof Error ? error.message : "Refused by the server" });
        removePendingJob(userId, next.id);
        continue;
      }
      break;
    }
  }

  result.remaining = readPendingJobs(userId).length;
  return result;
}

/** Send this student's waiting requests, oldest first, stopping at the first one that cannot go yet. */
export function flushPendingJobs(userId: string, { submit = submitJob as Submit, now = Date.now }: { submit?: Submit; now?: () => number } = {}): Promise<FlushResult> {
  const running = inFlight.get(userId);
  if (running) return running;
  const run = withLock(`canvasplus-pending-jobs-${userId}`, () => flushNow(userId, submit, now))
    .finally(() => inFlight.delete(userId));
  inFlight.set(userId, run);
  return run;
}

/** Fires with the new list whenever this student's waiting requests change, in this tab or another. */
export function subscribePendingJobs(userId: string, onChange: (pending: PendingJob[]) => void) {
  const fromThisTab = (event: Event) => {
    if ((event as CustomEvent<string>).detail === userId) onChange(readPendingJobs(userId));
  };
  const fromOtherTab = (event: StorageEvent) => {
    if (event.key === keyFor(userId)) onChange(parse(event.newValue));
  };
  window.addEventListener(CHANGE_EVENT, fromThisTab);
  window.addEventListener("storage", fromOtherTab);
  return () => {
    window.removeEventListener(CHANGE_EVENT, fromThisTab);
    window.removeEventListener("storage", fromOtherTab);
  };
}

/**
 * Keep this student's waiting requests moving: send them when the dashboard opens and
 * again whenever the browser comes back online. Returns how many are still waiting, for
 * an "N changes will sync when you're back online" notice.
 */
export function usePendingJobSync(userId: string): number {
  const [waiting, setWaiting] = useState(0);

  useEffect(() => {
    setWaiting(readPendingJobs(userId).length);
    const unsubscribe = subscribePendingJobs(userId, (pending) => setWaiting(pending.length));
    const flush = () => {
      flushPendingJobs(userId).catch((error) => console.error("Could not send requests saved while offline:", error));
    };
    flush();
    window.addEventListener("online", flush);
    return () => {
      unsubscribe();
      window.removeEventListener("online", flush);
    };
  }, [userId]);

  return waiting;
}
