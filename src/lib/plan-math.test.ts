import { describe, expect, it } from "vitest";
import dataset from "../data/plans.generated.json";
import type { PlanDataset } from "../types";
import {
  AVERAGE_MONTH_DAYS,
  bulkDailyAverage,
  calendarDailyRange,
  combinationDataGb,
  combinationNormalizedCost,
  combinationOverlapDays,
  combinationUpfrontPrice,
  comparableDays,
  findCombinationAdvantage,
  matchesExplicitUpgrade,
  normalizedCost,
  rupeesPerGb,
} from "./plan-math";

const plans = (dataset as PlanDataset).plans;
const byId = (id: string) => {
  const plan = plans.find((item) => item.id === id);
  if (!plan) throw new Error(`Missing fixture ${id}`);
  return plan;
};

describe("plan metrics", () => {
  it("normalizes a 28-day plan without calling it a calendar month", () => {
    const plan = byId("1018982");
    expect(normalizedCost(plan, "day")).toBeCloseTo(349 / 28, 5);
    expect(normalizedCost(plan, "month")).toBeCloseTo((349 / 28) * AVERAGE_MONTH_DAYS, 5);
  });

  it("shows a range for calendar-month daily cost", () => {
    expect(comparableDays(byId("1019025"))).toBeCloseTo(AVERAGE_MONTH_DAYS, 5);
    expect(calendarDailyRange(byId("1019025"))).toEqual([319 / 31, 319 / 28]);
  });

  it("computes finite data value and bulk daily average", () => {
    expect(rupeesPerGb(byId("1019050"))).toBeCloseTo(355 / 25, 5);
    expect(bulkDailyAverage(byId("1019050"))).toBeCloseTo(25 / 30, 5);
  });

  it("matches explicit 5G upgrade rules", () => {
    expect(matchesExplicitUpgrade(byId("1018966"), byId("1019111"))).toBe(true);
    expect(matchesExplicitUpgrade(byId("1019001"), byId("1019111"))).toBe(false);
    expect(matchesExplicitUpgrade(byId("1019001"), byId("1019112"))).toBe(true);
  });

  it("prices tandem recharges over the standalone service period", () => {
    const base = byId("1018966");
    const addon = byId("1017901");

    expect(combinationUpfrontPrice(base, addon)).toBe(348);
    expect(combinationNormalizedCost(base, addon, "day")).toBeCloseTo(348 / 28, 5);
    expect(combinationOverlapDays(base, addon)).toBe(1);
    expect(combinationDataGb(base, addon)).toBe(67);
  });

  it.each([
    ["upfront", "1032068", 51],
    ["ongoing", "1032068", 399 / 28 - 348 / 28],
    ["data", "1019025", 67 - 1.5 * AVERAGE_MONTH_DAYS],
  ] as const)(
    "finds a standalone benchmark when a combination wins on %s",
    (priority, benchmarkId, delta) => {
      const advantage = findCombinationAdvantage(
        byId("1018966"),
        byId("1017901"),
        plans,
        priority,
      );

      expect(advantage?.benchmark.id).toBe(benchmarkId);
      expect(advantage?.delta).toBeCloseTo(delta, 5);
    },
  );

  it("does not recommend a tandem recharge when the standalone wins", () => {
    expect(
      findCombinationAdvantage(
        byId("1018966"),
        byId("1019111"),
        plans,
        "upfront",
      ),
    ).toBeNull();
  });
});
