// UC16 – the worker's console log: one JSON object per line, so a job can be followed
// with `grep <job id>` and the lines can be parsed by whatever collects them later.
// The same steps are also stored per job in "JobEvent" (queries/jobs.js); this is the
// view across jobs, in the order the worker actually did things.

type Fields = Record<string, unknown>;

export function formatLog(level: "info" | "error", event: string, fields: Fields = {}, now = new Date()) {
  return JSON.stringify({ time: now.toISOString(), level, source: "jobs", event, ...fields });
}

export const log = {
  info: (event: string, fields?: Fields) => console.log(formatLog("info", event, fields)),
  error: (event: string, fields?: Fields) => console.error(formatLog("error", event, fields))
};

const MAX_STACK_LINES = 15;

/** An error as log fields: its message, and the top of its stack when it has one. */
export function errorFields(error: unknown): { error: string; stack?: string } {
  if (error instanceof Error) {
    const stack = error.stack?.split("\n").slice(0, MAX_STACK_LINES).join("\n");
    return { error: error.message, ...(stack ? { stack } : {}) };
  }
  return { error: String(error) };
}
