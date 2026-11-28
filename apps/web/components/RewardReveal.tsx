// UC20 – the moment a won reward lands, with more ceremony the rarer it is (Jace Orozco).
//
// This is what happens after the roll; the roll itself (the spin before the result) is
// separate. Effects build up by tier, so a rarer reward always gets at least what a
// commoner one does:
//
//   Common     fades in
//   Uncommon   pops in
//   Rare       pops in, with a pulsing glow in the tier colour around the card
//   Epic       + a burst of sparks from the prize
//   Legendary  + a bigger, gold-and-white burst and a shine sweeping across the card
//
// With reduced motion on, nothing moves: rare rewards keep a still ring in their tier
// colour so the rarity is still visible. The keyframes are in styles/rewards.css.

import type { CSSProperties } from "react";
import type { RarityTier } from "@/lib/rewardsApi";

interface TierEffect {
  entrance: "fade" | "pop";
  glow: boolean;
  sparks: number;
  shine: boolean;
  color: string;
}

export const TIER_EFFECTS: Record<RarityTier, TierEffect> = {
  Common:    { entrance: "fade", glow: false, sparks: 0,  shine: false, color: "#9ca3af" },
  Uncommon:  { entrance: "pop",  glow: false, sparks: 0,  shine: false, color: "#22c55e" },
  Rare:      { entrance: "pop",  glow: true,  sparks: 0,  shine: false, color: "#3b82f6" },
  Epic:      { entrance: "pop",  glow: true,  sparks: 12, shine: false, color: "#a855f7" },
  Legendary: { entrance: "pop",  glow: true,  sparks: 20, shine: true,  color: "#f59e0b" }
};

export interface RewardEffects {
  /** Class for the prize and its text as they appear; empty when nothing should move. */
  entranceClass: string;
  ring: "pulse" | "still" | null;
  sparks: number;
  shine: boolean;
  color: string;
}

/** What to show for a won reward. tier is null when the reward's rarity is unknown. */
export function rewardEffects(tier: RarityTier | null, reducedMotion: boolean): RewardEffects {
  const effect = TIER_EFFECTS[tier ?? "Common"];
  if (reducedMotion) return { entranceClass: "", ring: effect.glow ? "still" : null, sparks: 0, shine: false, color: effect.color };
  return {
    entranceClass: effect.entrance === "pop" ? "cp-reward-pop" : "cp-reward-fade",
    ring: effect.glow ? "pulse" : null,
    sparks: effect.sparks,
    shine: effect.shine,
    color: effect.color
  };
}

const colorVar = (color: string) => ({ "--cp-reward-color": color }) as CSSProperties;

/**
 * The glow ring and shine, spread over the whole card behind its content. Place inside the
 * card's box, which must be relative and isolated (its own stacking context).
 */
export function RewardGlow({ effects }: { effects: RewardEffects }) {
  if (!effects.ring && !effects.shine) return null;
  const names = [effects.ring && "glow", effects.ring === "pulse" && "pulse", effects.shine && "shine"].filter(Boolean).join(" ");
  return (
    <div aria-hidden="true" data-reward-effects={names} className="pointer-events-none absolute inset-0 -z-10 rounded-lg" style={colorVar(effects.color)}>
      {effects.ring && <div className={`absolute inset-0 rounded-lg cp-reward-ring ${effects.ring === "pulse" ? "cp-reward-pulse" : ""}`} />}
      {effects.shine && (
        <div className="absolute inset-0 rounded-lg overflow-hidden">
          <div className="cp-reward-shine-bar" />
        </div>
      )}
    </div>
  );
}

/** A burst of sparks from the centre of its parent (the prize icon's box, which must be relative). */
export function RewardSparks({ effects }: { effects: RewardEffects }) {
  if (!effects.sparks) return null;
  const big = effects.sparks >= 20;
  const reach = big ? [56, 76, 96] : [48, 62, 76];
  return (
    <div aria-hidden="true" data-sparks={effects.sparks} className="pointer-events-none absolute inset-0 -z-10">
      {Array.from({ length: effects.sparks }, (_, i) => (
        <span
          key={i}
          className="cp-reward-spark"
          style={{
            "--cp-spark-angle": `${(i * 360) / effects.sparks + (i % 2) * 9}deg`,
            "--cp-spark-distance": `${reach[i % 3]}px`,
            "--cp-spark-delay": `${(i % 3) * 60}ms`,
            "--cp-spark-color": big && i % 2 ? "#fff7d6" : effects.color
          } as CSSProperties}
        />
      ))}
    </div>
  );
}
