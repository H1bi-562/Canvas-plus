import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import RewardRollModal from "@/components/RewardRollModal";
import { TIER_EFFECTS, rewardEffects } from "@/components/RewardReveal";
import type { RarityTier, RewardRoll } from "@/lib/rewardsApi";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const TIERS: RarityTier[] = ["Common", "Uncommon", "Rare", "Epic", "Legendary"];
// One drop chance inside each tier (see rarityTier).
const CHANCE: Record<RarityTier, number> = { Common: 80, Uncommon: 50, Rare: 25, Epic: 10, Legendary: 2 };

const roll = (extra: Partial<RewardRoll> = {}): RewardRoll => ({
  id: "r", trigger: "assignment", rewardID: "x", rewardName: "Boba run", rewardDescription: null,
  rarityPercent: 25, rolledAt: "2026-11-18T18:00:00Z", claimedAt: null, ...extra
});

/** Open the modal for this roll and skip straight to the result. */
function reveal(r: RewardRoll) {
  render(<RewardRollModal darkMode={false} roll={r} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  const dialog = screen.getByRole("dialog");
  return {
    effects: dialog.querySelector("[data-reward-effects]")?.getAttribute("data-reward-effects") ?? null,
    sparks: dialog.querySelectorAll(".cp-reward-spark").length,
    prize: dialog.querySelector("svg.lucide-gift")!.getAttribute("class")!,
    text: screen.getByText("Boba run").parentElement!.className
  };
}

test("a rarer tier never gets less ceremony than a commoner one", () => {
  for (let i = 1; i < TIERS.length; i++) {
    const [less, more] = [TIER_EFFECTS[TIERS[i - 1]], TIER_EFFECTS[TIERS[i]]];
    expect(more.sparks).toBeGreaterThanOrEqual(less.sparks);
    expect(Number(more.glow)).toBeGreaterThanOrEqual(Number(less.glow));
    expect(Number(more.shine)).toBeGreaterThanOrEqual(Number(less.shine));
    expect(Number(more.entrance === "pop")).toBeGreaterThanOrEqual(Number(less.entrance === "pop"));
  }
});

test.each([
  ["Common", { effects: null, sparks: 0, entrance: "cp-reward-fade" }],
  ["Uncommon", { effects: null, sparks: 0, entrance: "cp-reward-pop" }],
  ["Rare", { effects: "glow pulse", sparks: 0, entrance: "cp-reward-pop" }],
  ["Epic", { effects: "glow pulse", sparks: 12, entrance: "cp-reward-pop" }],
  ["Legendary", { effects: "glow pulse shine", sparks: 20, entrance: "cp-reward-pop" }]
] as const)("a %s reward lands with its tier's effects", (tier, expected) => {
  const shown = reveal(roll({ rarityPercent: CHANCE[tier] }));
  expect(shown.effects).toBe(expected.effects);
  expect(shown.sparks).toBe(expected.sparks);
  expect(shown.prize).toContain(expected.entrance);
  expect(shown.text).toContain(expected.entrance);
});

test("the glow and sparks use the tier's colour", () => {
  reveal(roll({ rarityPercent: CHANCE.Epic }));
  const layer = screen.getByRole("dialog").querySelector<HTMLElement>("[data-reward-effects]")!;
  expect(layer.style.getPropertyValue("--cp-reward-color")).toBe(TIER_EFFECTS.Epic.color);
  const spark = screen.getByRole("dialog").querySelector<HTMLElement>(".cp-reward-spark")!;
  expect(spark.style.getPropertyValue("--cp-spark-color")).toBe(TIER_EFFECTS.Epic.color);
});

test("nothing shows while the dice are still rolling: no spoilers", () => {
  render(<RewardRollModal darkMode={false} roll={roll({ rarityPercent: CHANCE.Legendary })} onClose={() => {}} />);
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector("[data-reward-effects]")).toBeNull();
  expect(dialog.querySelectorAll(".cp-reward-spark")).toHaveLength(0);
});

test("an empty roll gets no celebration", () => {
  render(<RewardRollModal darkMode={false} roll={roll({ rewardID: null, rewardName: null, rarityPercent: null })} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector("[data-reward-effects]")).toBeNull();
  expect(dialog.querySelectorAll(".cp-reward-spark")).toHaveLength(0);
});

test("with reduced motion, nothing moves, but a rare reward still shows its tier ring", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
  render(<RewardRollModal darkMode={false} roll={roll({ rarityPercent: CHANCE.Legendary })} onClose={() => {}} />);
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector("[data-reward-effects]")!.getAttribute("data-reward-effects")).toBe("glow");
  expect(dialog.querySelector(".cp-reward-pulse, .cp-reward-shine-bar, .cp-reward-pop, .cp-reward-fade")).toBeNull();
  expect(dialog.querySelectorAll(".cp-reward-spark")).toHaveLength(0);
  expect(rewardEffects("Common", true)).toEqual({ entranceClass: "", ring: null, sparks: 0, shine: false, color: TIER_EFFECTS.Common.color });
});

test("the effects are decoration only: hidden from screen readers and from clicks", () => {
  reveal(roll({ rarityPercent: CHANCE.Legendary }));
  for (const layer of screen.getByRole("dialog").querySelectorAll("[data-reward-effects], [data-sparks]")) {
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    expect(layer.className).toContain("pointer-events-none");
  }
  // The close and confirm buttons still work with the effects on top.
  expect(screen.getByRole("button", { name: "Nice!" })).toBeTruthy();
});

test("a won reward with no known rarity just fades in", () => {
  expect(reveal(roll({ rarityPercent: null }))).toMatchObject({ effects: null, sparks: 0 });
  expect(rewardEffects(null, false).entranceClass).toBe("cp-reward-fade");
});
