// queries/rewardRoll.js
// UC20 Custom Reward System -- the roll (POST /api/rewards/roll). After a student finishes
// an assignment or a study session, the web app asks for a roll: at most one of their own
// active rewards is picked at random by drop chance, and the result (won or empty) is
// recorded in "RewardRoll". The rewards themselves are managed in rewards.js.
//
// Which rewards can drop for a roll:
//   trigger          "any", or the kind of work just finished
//   requireOnTime    an assignment roll only counts if it was finished on time
//   minStudyMinutes  a study session roll only counts if the session was at least this long
//   active           retired rewards never drop
//
// Each assignment and each study session is rolled for once: the unique indexes on
// "RewardRoll" refuse a second roll, so re-marking an assignment done earns nothing extra.

import crypto from "node:crypto";
import { pool } from "../client";
import { HttpError } from "../errors.js";
import { completionStatus } from "./assignmentProgress.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINISHED = new Set(["done", "submitted", "late"]);

/** A roll between 0 (inclusive) and 100 (exclusive), in hundredths like the drop chances. */
const randomRoll = () => crypto.randomInt(0, 10000) / 100;

/**
 * Pure. Can this reward drop for this finished work?
 * source: { trigger: "assignment", onTime } or { trigger: "study_session", minutes }.
 */
export function isEligible(reward, source) {
  if (reward.trigger !== "any" && reward.trigger !== source.trigger) return false;
  if (source.trigger === "assignment") return !reward.requireOnTime || source.onTime;
  return reward.minStudyMinutes == null || source.minutes >= reward.minStudyMinutes;
}

/**
 * Pure. Which reward a roll (0 <= roll < 100) wins, or null for an empty roll.
 *
 * Each reward owns a slice of 0-100 as wide as its drop chance, in the order given, and
 * the rest of the range is empty. So while the chances add up to 100 or less, every
 * reward drops exactly as often as its rarityPercent says. If they add up to more, the
 * slices shrink in proportion to fit, and every roll wins something.
 */
export function pickReward(rewards, roll) {
  const total = rewards.reduce((sum, reward) => sum + reward.rarityPercent, 0);
  const scale = total > 100 ? 100 / total : 1;
  let edge = 0;
  for (const reward of rewards) {
    edge += reward.rarityPercent * scale;
    if (roll < edge) return reward;
  }
  return null;
}

/** The finished work being rolled for, as isEligible reads it. 404 if it is not this student's. */
async function findSource(userID, trigger, sourceID) {
  if (trigger === "assignment") {
    const { rows } = await pool.query(
      `SELECT "dueAt", "submittedAt", "submissionState", late, missing, excused, "completedAt"
         FROM "Assignment"
        WHERE id = $1 AND "userID" = $2`,
      [sourceID, userID]
    );
    if (rows.length === 0) throw new HttpError(404, "Assignment not found");
    const status = completionStatus(rows[0]);
    if (!FINISHED.has(status)) throw new HttpError(409, "Finish the assignment before rolling for a reward");
    return { trigger, onTime: status !== "late" };
  }

  const { rows } = await pool.query(
    "SELECT status, \"durationSeconds\" FROM \"StudySession\" WHERE id = $1 AND \"userID\" = $2",
    [sourceID, userID]
  );
  if (rows.length === 0) throw new HttpError(404, "Study session not found");
  if (rows[0].status !== "completed") throw new HttpError(409, "End the study session before rolling for a reward");
  return { trigger, minutes: rows[0].durationSeconds / 60 };
}

/**
 * Roll for a reward for one finished assignment or study session.
 * body: { trigger: "assignment" | "study_session", sourceID }.
 * Resolves to { roll } -- rewardName is null when the roll came up empty -- or to
 * { roll: null } when none of the student's rewards can drop for this work (nothing is
 * recorded then). 409 if this work was already rolled for.
 *
 * @param {string} userID
 * @param {Record<string, unknown>} body
 * @param {{ random?: () => number }} [options] random returns 0 <= roll < 100; for tests
 */
export async function rollForReward(userID, body = {}, { random = randomRoll } = {}) {
  const { trigger, sourceID } = body ?? {};
  if (trigger !== "assignment" && trigger !== "study_session") throw new HttpError(400, "trigger must be assignment or study_session");
  if (typeof sourceID !== "string" || !UUID.test(sourceID)) throw new HttpError(400, "sourceID must be the id of the finished assignment or study session");

  const source = await findSource(userID, trigger, sourceID);

  // Rarest first, so the order of the slices does not depend on when rewards were added.
  const { rows: rewards } = await pool.query(
    `SELECT id, name, description, "rarityPercent", trigger, "minStudyMinutes", "requireOnTime"
       FROM "Reward"
      WHERE "userID" = $1 AND active
      ORDER BY "rarityPercent", "createdAt", id`,
    [userID]
  );
  const eligible = rewards.filter((reward) => isEligible(reward, source));
  if (eligible.length === 0) return { roll: null };

  const won = pickReward(eligible, random());
  try {
    const { rows: [row] } = await pool.query(
      `INSERT INTO "RewardRoll" ("userID", "rewardID", "rewardName", trigger, "assignmentID", "studySessionID")
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, "rolledAt", "claimedAt"`,
      [userID, won?.id ?? null, won?.name ?? null, trigger,
        trigger === "assignment" ? sourceID : null, trigger === "study_session" ? sourceID : null]
    );
    return {
      roll: {
        id: row.id, trigger, rewardID: won?.id ?? null, rewardName: won?.name ?? null,
        rewardDescription: won?.description ?? null, rarityPercent: won?.rarityPercent ?? null,
        rolledAt: row.rolledAt, claimedAt: row.claimedAt
      }
    };
  } catch (err) {
    // 23505 = the unique index on "RewardRoll": this work was rolled for already.
    if (err.code === "23505") throw new HttpError(409, `This ${trigger === "assignment" ? "assignment" : "study session"} was already rolled for`);
    throw err;
  }
}
