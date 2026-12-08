import { useState } from "react";
import { Calendar, CheckCircle2, ListChecks, Loader2, Sparkles, X } from "lucide-react";

import {
  Assignment,
  FINISHED_STATUSES,
  formatMinutes,
  saveCompleted,
  generateSummary,
  generateSubtasks
} from "@/lib/assignmentsApi";
import { ApiError } from "@/lib/apiClient";
import CompletionBadge from "@/components/CompletionBadge";
import EstimateEditor from "@/components/EstimateEditor";
import GradeImpact from "@/components/GradeImpact";
import { requestRewardRoll } from "@/lib/rewardsApi";


interface AssignmentDetailsProps {
  assignment: Assignment | undefined;
  /** Every assignment, so the grade impact panel can see the rest of the course. */
  assignments: Assignment[];
  darkMode: boolean;
  onClose: () => void;
  getPriorityColor: (priority: string) => string;
  /** Reload assignments after an estimate or completion change. */
  onChanged: () => void;
}

export default function AssignmentDetails({
  assignment,
  assignments,
  darkMode,
  onClose,
  getPriorityColor,
  onChanged
}: AssignmentDetailsProps) {
  const [savingDone, setSavingDone] = useState(false);
  const [doneError, setDoneError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(assignment?.summary ?? null);
  const [summarizing, setSummarizing] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [subtasks, setSubtasks] = useState<string[]>(assignment?.subtasks ?? []);
  const [decomposing, setDecomposing] = useState(false);
  const [subtaskError, setSubtaskError] = useState<string | null>(null);

  async function handleDecompose() {
    if (decomposing || !assignment) return;
    setDecomposing(true);
    setSubtaskError(null);
    try {
      const res = await generateSubtasks(assignment.id);
      setSubtasks(res.subtasks);
      onChanged();
    } catch (err) {
      setSubtaskError(err instanceof ApiError ? err.message : "Could not break this into tasks.");
    } finally {
      setDecomposing(false);
    }
  }

  async function handleSummarize() {
    if (summarizing || !assignment) return;
    setSummarizing(true);
    setSummaryError(null);
    try {
      const res = await generateSummary(assignment.id);
      setSummary(res.summary);
    } catch (err) {
      setSummaryError(err instanceof ApiError ? err.message : "Could not generate a summary.");
    } finally {
      setSummarizing(false);
    }
  }

  if (!assignment) return null;

  const muted = darkMode ? "text-gray-300" : "text-gray-600";
  // Canvas already recorded a submission: "Mark done" would add nothing.
  const submittedInCanvas = assignment.completionStatus === "submitted" ||
    (assignment.completionStatus === "late" && Boolean(assignment.submittedAt)) ||
    assignment.completionStatus === "excused";
  const markedDone = Boolean(assignment.completedAt);

  const estimate = assignment.estimatedMinutes;
  const logged = assignment.loggedMinutes;
  const pct = estimate ? Math.min(100, Math.round((logged / estimate) * 100)) : 0;
  const over = estimate != null && logged > estimate;

  async function toggleDone() {
    if (!assignment || savingDone) return;
    setSavingDone(true);
    setDoneError(null);
    try {
      await saveCompleted(assignment.id, !markedDone);
      // UC20: finishing (not un-finishing) an assignment earns a reward roll.
      if (!markedDone) requestRewardRoll({ trigger: "assignment", sourceID: assignment.id, label: assignment.title });
      onChanged();
    } catch (err) {
      setDoneError(err instanceof ApiError ? err.message : "Could not update this assignment.");
    } finally {
      setSavingDone(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
      <div className={`rounded-lg shadow-xl max-w-2xl w-full max-h-[80vh] overflow-y-auto ${darkMode ? "bg-[var(--cp-card)]" : "bg-white"}`}>
        {/* Panel Header */}
        <div className={`sticky top-0 border-b px-6 py-4 flex items-center justify-between ${
          darkMode ? "bg-[var(--cp-card)] border-gray-700" : "bg-white border-gray-200"
        }`}>
          <div>
            <h2 className={`text-xl font-semibold ${darkMode ? "text-white" : "text-gray-900"}`}>
              {assignment.title}
            </h2>
            {(assignment.courseCode || assignment.points != null) && (
              <p className={`text-sm mt-1 ${muted}`}>
                {[assignment.courseCode, assignment.points != null ? `${assignment.points} pts` : null]
                  .filter(Boolean).join(" · ")}
                {assignment.isDemo && " · Demo"}
              </p>
            )}
          </div>
          <button
            aria-label="Close assignment details"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 transition-colors"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        {/* Panel Content */}
        <div className="px-6 py-6 space-y-6">
          {/* Assignment Info */}
          <div className="space-y-3">
            <div className="flex items-center gap-4">
              <div className={`flex items-center text-sm ${darkMode ? "text-gray-300" : "text-gray-600"}`}>
                <Calendar className="w-4 h-4 mr-2" />
                <span>Due: {assignment.dueLabel}</span>
              </div>
              <span className={`text-sm px-2 py-1 rounded ${getPriorityColor(assignment.priority)}`}>
                {assignment.priority} Priority
              </span>
              <CompletionBadge status={assignment.completionStatus} darkMode={darkMode} />
            </div>

            {/* Progress: estimate vs. time actually logged (UC21) */}
            <div className={`rounded-lg p-4 space-y-4 ${darkMode ? "bg-[var(--cp-page)]" : "bg-gray-50"}`}>
              <div>
                <div className="flex items-baseline justify-between mb-1.5">
                  <h3 className={`font-medium ${darkMode ? "text-white" : "text-gray-900"}`}>Study time</h3>
                  <span className={`text-sm ${muted}`}>
                    {formatMinutes(logged)} logged
                    {estimate != null && <> of ~{formatMinutes(estimate)}</>}
                  </span>
                </div>
                {estimate != null && (
                  <div
                    className={`h-2 rounded-full overflow-hidden ${darkMode ? "bg-gray-700" : "bg-gray-200"}`}
                    role="progressbar"
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div
                      className={`h-full rounded-full ${over ? "bg-amber-500" : "bg-blue-600"}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}
                {over && (
                  <p className={`text-xs mt-1.5 ${darkMode ? "text-amber-300" : "text-amber-700"}`}>
                    {formatMinutes(logged - estimate!)} over your estimate
                  </p>
                )}
              </div>

              <EstimateEditor
                key={assignment.id}
                assignmentID={assignment.id}
                estimatedMinutes={estimate}
                darkMode={darkMode}
                onSaved={onChanged}
                label={estimate == null ? "About how long will this take?" : "Your estimate"}
              />

              <div className="flex items-center justify-between gap-3 pt-1">
                <p className={`text-sm ${muted}`}>
                  {submittedInCanvas
                    ? "Canvas has recorded this as handed in."
                    : markedDone
                      ? "You marked this done."
                      : FINISHED_STATUSES.has(assignment.completionStatus)
                        ? "Finished."
                        : "Handed this in outside Canvas? Mark it done."}
                </p>
                {!submittedInCanvas && (
                  <button
                    type="button"
                    onClick={toggleDone}
                    disabled={savingDone}
                    className={`shrink-0 inline-flex items-center gap-2 text-sm py-2 px-4 rounded-lg transition-colors disabled:opacity-50 ${
                      markedDone
                        ? (darkMode ? "border border-gray-600 text-gray-200 hover:bg-[var(--cp-card)]" : "border border-gray-300 text-gray-700 hover:bg-white")
                        : "bg-green-600 hover:bg-green-700 text-white"
                    }`}
                  >
                    {savingDone ? <Loader2 className="w-4 h-4 animate-spin" /> : !markedDone && <CheckCircle2 className="w-4 h-4" />}
                    {markedDone ? "Mark not done" : "Mark done"}
                  </button>
                )}
              </div>
              {doneError && <p role="alert" className="text-sm text-red-600">{doneError}</p>}
            </div>

            {/* How this assignment moves the course grade, with a what-if score (UC14) */}
            <GradeImpact key={assignment.id} assignment={assignment} assignments={assignments} darkMode={darkMode} />

            {/* Description */}
            <div>
              <h3 className={`font-medium mb-2 ${darkMode ? "text-white" : "text-gray-900"}`}>Description</h3>
              <p className={`leading-relaxed ${darkMode ? "text-gray-300" : "text-gray-700"}`}>
                {assignment.description}
              </p>
            </div>
          </div>

          {/* Action Buttons */}
          <div className={`space-y-3 pt-4 border-t ${darkMode ? "border-gray-700" : "border-gray-200"}`}>
            <div>
              <button
                type="button"
                onClick={handleSummarize}
                disabled={summarizing}
                className="w-full bg-green-600 hover:bg-green-700 text-white py-3 px-4 rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {summarizing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                <span>{summary ? "Regenerate AI Summary" : "AI Summary"}</span>
              </button>
              {summary && (
                <p className={`mt-2 text-sm leading-relaxed ${darkMode ? "text-gray-300" : "text-gray-700"}`}>{summary}</p>
              )}
              {summaryError && <p role="alert" className="mt-2 text-sm text-red-600">{summaryError}</p>}
            </div>

            <div>
              <button
                type="button"
                onClick={handleDecompose}
                disabled={decomposing}
                className="w-full bg-purple-600 hover:bg-purple-700 text-white py-3 px-4 rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {decomposing ? <Loader2 className="w-4 h-4 animate-spin" /> : <ListChecks className="w-4 h-4" />}
                <span>{subtasks.length ? "Regenerate Tasks" : "Break into Tasks"}</span>
              </button>
              {subtasks.length > 0 && (
                <ul className={`mt-2 space-y-1 text-sm ${darkMode ? "text-gray-300" : "text-gray-700"}`}>
                  {subtasks.map((task, i) => (
                    <li key={i} className="flex gap-2">
                      <span className={darkMode ? "text-gray-500" : "text-gray-400"}>{i + 1}.</span>
                      <span>{task}</span>
                    </li>
                  ))}
                </ul>
              )}
              {subtaskError && <p role="alert" className="mt-2 text-sm text-red-600">{subtaskError}</p>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
