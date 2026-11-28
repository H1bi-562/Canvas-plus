import { api } from "@/lib/server/api";
import { rollForReward } from "@canvasplus/database/queries/rewardRoll";

// UC20: roll for a reward after finishing an assignment or a study session.
// Body: { trigger: "assignment" | "study_session", sourceID }. 201 with { roll } (rewardName is
// null on an empty roll), or { roll: null } when none of the student's rewards can drop for it.
// 409 if that assignment or session was already rolled for.
export const POST = api(async ({ user, body }) => rollForReward(user.id, body), { status: 201 });
