import { afterAll, expect, test } from "vitest";
import { pool } from "@canvasplus/database";
import { auth } from "@canvasplus/auth/server";
import { POST as createAssignment } from "../app/api/assignments/route";
import { PATCH as completion } from "../app/api/assignments/[id]/completion/route";
import { POST as roll } from "../app/api/rewards/roll/route";

// UC20: the roll over HTTP, the way the dashboard does it -- mark an assignment done,
// then ask for a roll for it.
afterAll(() => pool.end());
const req = (method: string, cookie: string, body?: object) => new Request("http://localhost:3000/api/test", { method, headers: { Cookie: cookie, Origin: "http://localhost:3000", "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

async function register() {
  const response = await auth.handler(new Request("http://localhost:3000/api/auth/sign-up/email", { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify({ name: "Test", email: `${crypto.randomUUID()}@example.invalid`, password: "Regression-password-2026!" }) }));
  expect(response.ok).toBe(true);
  return { cookie: response.headers.getSetCookie().map(value => value.split(";")[0]).join("; "), user: (await response.json()).user };
}

test("marking an assignment done, then rolling for it, wins the student's reward once", async () => {
  const alice = await register();
  const bob = await register();
  await pool.query("INSERT INTO \"Reward\" (\"userID\", name, \"rarityPercent\") VALUES ($1, 'Boba run', 100)", [alice.user.id]);
  const created = await (await createAssignment(req("POST", alice.cookie, { title: "Essay", courseID: crypto.randomUUID(), courseName: "Course", dueAt: new Date(Date.now() + 86400000).toISOString() }))).json();
  const asked = { trigger: "assignment", sourceID: created.id };

  expect((await roll(req("POST", "", asked))).status).toBe(401);
  expect((await roll(req("POST", alice.cookie, asked))).status).toBe(409); // not finished yet
  expect((await completion(req("PATCH", alice.cookie, { completed: true }), params(created.id))).status).toBe(200);

  expect((await roll(req("POST", bob.cookie, asked))).status).toBe(404); // not Bob's assignment
  const won = await roll(req("POST", alice.cookie, asked));
  expect(won.status).toBe(201);
  expect(await won.json()).toMatchObject({ roll: { trigger: "assignment", rewardName: "Boba run", rarityPercent: 100, claimedAt: null } });

  // Mark not done, then done again: still only the one roll.
  await completion(req("PATCH", alice.cookie, { completed: false }), params(created.id));
  await completion(req("PATCH", alice.cookie, { completed: true }), params(created.id));
  expect((await roll(req("POST", alice.cookie, asked))).status).toBe(409);
  expect((await roll(req("POST", alice.cookie, { trigger: "raffle", sourceID: created.id }))).status).toBe(400);
});

test("a student with no rewards gets { roll: null } and nothing is recorded", async () => {
  const { cookie, user } = await register();
  const created = await (await createAssignment(req("POST", cookie, { title: "Quiz", courseID: crypto.randomUUID(), courseName: "Course" }))).json();
  await completion(req("PATCH", cookie, { completed: true }), params(created.id));
  const response = await roll(req("POST", cookie, { trigger: "assignment", sourceID: created.id }));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ roll: null });
  expect((await pool.query('SELECT COUNT(*)::int AS n FROM "RewardRoll" WHERE "userID" = $1', [user.id])).rows[0].n).toBe(0);
});
