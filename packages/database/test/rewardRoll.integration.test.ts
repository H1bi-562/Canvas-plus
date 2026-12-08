import { afterAll, beforeAll, expect, test } from "vitest";
import { db, pool } from "../src/client";
import { assignment, course, reward, studySession, user } from "../src/schema";
import { isEligible, pickReward, rollForReward } from "../src/queries/rewardRoll.js";

// UC20: the roll -- which rewards can drop, how the drop chances are applied, and that
// each finished assignment or study session is rolled for once.
let student: string, other: string, courseID: string;

beforeAll(async () => {
  const rows = await db.insert(user).values([
    { name: "Roller", email: `roll-${crypto.randomUUID()}@example.invalid` },
    { name: "Other", email: `roll-other-${crypto.randomUUID()}@example.invalid` }
  ]).returning();
  [student, other] = rows.map(row => row.id);
  courseID = (await db.insert(course).values({ name: "Roll course", canvasBaseURL: "test://roll", canvasCourseID: crypto.randomUUID() }).returning())[0].id;
});
afterAll(async () => {
  await pool.query('DELETE FROM "User" WHERE id = ANY($1)', [[student, other]]);
  await pool.query('DELETE FROM "Course" WHERE id = $1', [courseID]);
  await pool.end();
});

const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3600000);
/** A finished assignment: marked done before (on time) or after (late) its due date. */
async function finishedAssignment(owner = student, { late = false } = {}) {
  const [row] = await db.insert(assignment).values({
    userID: owner, courseID, title: "Essay", dueAt: hoursFromNow(late ? -2 : 24), completedAt: hoursFromNow(-1)
  }).returning();
  return row.id;
}
async function endedSession(minutes: number, status = "completed") {
  return (await db.insert(studySession).values({ userID: student, status, durationSeconds: minutes * 60 }).returning())[0].id;
}
async function newReward(extra: Partial<typeof reward.$inferInsert> = {}, owner = student) {
  return (await db.insert(reward).values({ userID: owner, name: "Boba run", rarityPercent: 25, ...extra }).returning())[0];
}
const clearRewards = () => pool.query('DELETE FROM "Reward" WHERE "userID" = ANY($1)', [[student, other]]);

test("a reward drops for the kind of work it names, or for either with trigger any", () => {
  const forAny = { trigger: "any", requireOnTime: false, minStudyMinutes: null };
  expect(isEligible(forAny, { trigger: "assignment", onTime: true })).toBe(true);
  expect(isEligible(forAny, { trigger: "study_session", minutes: 5 })).toBe(true);
  expect(isEligible({ ...forAny, trigger: "assignment" }, { trigger: "study_session", minutes: 90 })).toBe(false);
  expect(isEligible({ ...forAny, trigger: "study_session" }, { trigger: "assignment", onTime: true })).toBe(false);
});

test("on-time and minimum-length requirements apply only to their own kind of work", () => {
  const onTime = { trigger: "any", requireOnTime: true, minStudyMinutes: null };
  expect(isEligible(onTime, { trigger: "assignment", onTime: true })).toBe(true);
  expect(isEligible(onTime, { trigger: "assignment", onTime: false })).toBe(false);
  expect(isEligible(onTime, { trigger: "study_session", minutes: 1 })).toBe(true);
  const longSession = { trigger: "any", requireOnTime: false, minStudyMinutes: 45 };
  expect(isEligible(longSession, { trigger: "study_session", minutes: 45 })).toBe(true);
  expect(isEligible(longSession, { trigger: "study_session", minutes: 44.9 })).toBe(false);
  expect(isEligible(longSession, { trigger: "assignment", onTime: false })).toBe(true);
});

test("each reward owns a slice of 0-100 as wide as its chance; the rest is an empty roll", () => {
  const rare = { id: "rare", rarityPercent: 5 }, common = { id: "common", rarityPercent: 30 };
  expect(pickReward([rare, common], 0)?.id).toBe("rare");
  expect(pickReward([rare, common], 4.99)?.id).toBe("rare");
  expect(pickReward([rare, common], 5)?.id).toBe("common");
  expect(pickReward([rare, common], 34.99)?.id).toBe("common");
  expect(pickReward([rare, common], 35)).toBeNull();
  expect(pickReward([rare, common], 99.99)).toBeNull();
  expect(pickReward([], 0)).toBeNull();
});

test("chances adding up past 100 are shrunk to fit, so every roll wins something", () => {
  const a = { id: "a", rarityPercent: 80 }, b = { id: "b", rarityPercent: 80 };
  expect(pickReward([a, b], 49.99)?.id).toBe("a");
  expect(pickReward([a, b], 50)?.id).toBe("b");
  expect(pickReward([a, b], 99.99)?.id).toBe("b");
});

test("over many rolls, rewards drop about as often as their chances say", () => {
  const rewards = [{ id: "rare", rarityPercent: 10 }, { id: "common", rarityPercent: 40 }];
  const counts: Record<string, number> = { rare: 0, common: 0, none: 0 };
  for (let i = 0; i < 10000; i++) counts[pickReward(rewards, i / 100)?.id ?? "none"]++;
  expect(counts).toEqual({ rare: 1000, common: 4000, none: 5000 }); // every hundredth of the range once
});

test("finishing an assignment rolls among the student's eligible rewards and records the result", async () => {
  await clearRewards();
  const prize = await newReward({ name: "Movie night", description: "Popcorn too", rarityPercent: 20, trigger: "assignment" });
  await newReward({ name: "Long-session treat", rarityPercent: 20, trigger: "study_session" }); // wrong kind of work
  await newReward({ name: "Retired", rarityPercent: 50, active: false });
  await newReward({ name: "Someone else's", rarityPercent: 100 }, other);
  const work = await finishedAssignment();

  const { roll } = await rollForReward(student, { trigger: "assignment", sourceID: work }, { random: () => 19.99 });
  expect(roll).toMatchObject({ trigger: "assignment", rewardID: prize.id, rewardName: "Movie night", rewardDescription: "Popcorn too", rarityPercent: 20, claimedAt: null });
  const stored = await pool.query('SELECT "rewardID", "rewardName", "assignmentID" FROM "RewardRoll" WHERE id = $1', [roll!.id]);
  expect(stored.rows[0]).toEqual({ rewardID: prize.id, rewardName: "Movie night", assignmentID: work });
});

test("a roll that lands past every reward's slice is an empty roll, and is recorded too", async () => {
  await clearRewards();
  await newReward({ rarityPercent: 20 });
  const work = await finishedAssignment();
  const { roll } = await rollForReward(student, { trigger: "assignment", sourceID: work }, { random: () => 20 });
  expect(roll).toMatchObject({ rewardID: null, rewardName: null, rewardDescription: null, rarityPercent: null });
  expect((await pool.query('SELECT COUNT(*)::int AS n FROM "RewardRoll" WHERE "assignmentID" = $1', [work])).rows[0].n).toBe(1);
});

test("the same work is rolled for once: marking it done again earns nothing extra", async () => {
  await clearRewards();
  await newReward({ rarityPercent: 100 });
  const work = await finishedAssignment();
  await rollForReward(student, { trigger: "assignment", sourceID: work });
  await expect(rollForReward(student, { trigger: "assignment", sourceID: work })).rejects.toMatchObject({ status: 409, message: "This assignment was already rolled for" });
  const session = await endedSession(30);
  await rollForReward(student, { trigger: "study_session", sourceID: session });
  await expect(rollForReward(student, { trigger: "study_session", sourceID: session })).rejects.toMatchObject({ status: 409 });
});

test("with no reward that can drop, nothing is rolled or recorded", async () => {
  await clearRewards();
  await newReward({ trigger: "assignment", requireOnTime: true, rarityPercent: 100 });
  const late = await finishedAssignment(student, { late: true });
  expect(await rollForReward(student, { trigger: "assignment", sourceID: late })).toEqual({ roll: null });
  expect((await pool.query('SELECT COUNT(*)::int AS n FROM "RewardRoll" WHERE "assignmentID" = $1', [late])).rows[0].n).toBe(0);
});

test("a study session's length decides which long-session rewards can drop", async () => {
  await clearRewards();
  const long = await newReward({ name: "Long session", trigger: "study_session", minStudyMinutes: 45, rarityPercent: 100 });
  expect(await rollForReward(student, { trigger: "study_session", sourceID: await endedSession(30) })).toEqual({ roll: null });
  const { roll } = await rollForReward(student, { trigger: "study_session", sourceID: await endedSession(50) });
  expect(roll?.rewardID).toBe(long.id);
});

test("only finished work, owned by this student, can be rolled for", async () => {
  await clearRewards();
  await newReward({ rarityPercent: 100 });
  const unfinished = (await db.insert(assignment).values({ userID: student, courseID, title: "Not yet", dueAt: hoursFromNow(24) }).returning())[0].id;
  await expect(rollForReward(student, { trigger: "assignment", sourceID: unfinished })).rejects.toMatchObject({ status: 409 });
  await expect(rollForReward(student, { trigger: "study_session", sourceID: await endedSession(30, "paused") })).rejects.toMatchObject({ status: 409 });
  await expect(rollForReward(student, { trigger: "assignment", sourceID: await finishedAssignment(other) })).rejects.toMatchObject({ status: 404 });
  await expect(rollForReward(student, { trigger: "study_session", sourceID: crypto.randomUUID() })).rejects.toMatchObject({ status: 404 });
});

test("a malformed request is a 400", async () => {
  await expect(rollForReward(student, { trigger: "raffle", sourceID: crypto.randomUUID() })).rejects.toMatchObject({ status: 400 });
  await expect(rollForReward(student, { trigger: "assignment", sourceID: "nope" })).rejects.toMatchObject({ status: 400 });
  await expect(rollForReward(student, {})).rejects.toMatchObject({ status: 400 });
});

test("with the real random roll, a 100% reward always drops", async () => {
  await clearRewards();
  const rolls = await Promise.all(Array.from({ length: 5 }, async () => {
    await newReward({ rarityPercent: 100 });
    return rollForReward(student, { trigger: "assignment", sourceID: await finishedAssignment() });
  }));
  expect(rolls.every(({ roll }) => roll?.rewardName === "Boba run")).toBe(true);
});
