import type { CostPeriod, OttMode, Plan, ValuePriority } from "../types";

export const AVERAGE_MONTH_DAYS = 365 / 12;

export function comparableDays(plan: Plan): number | null {
  if (plan.validity.kind === "calendar") return AVERAGE_MONTH_DAYS;
  return plan.validity.days;
}

export function normalizedCost(plan: Plan, period: CostPeriod): number | null {
  const days = comparableDays(plan);
  if (!days || plan.validity.kind === "active-plan") return null;
  const multipliers: Record<CostPeriod, number> = {
    day: 1,
    week: 7,
    month: AVERAGE_MONTH_DAYS,
    year: 365,
  };
  return (plan.price / days) * multipliers[period];
}

export function calendarDailyRange(plan: Plan): [number, number] | null {
  if (plan.validity.kind !== "calendar") return null;
  return [plan.price / 31, plan.price / 28];
}

export function rupeesPerGb(plan: Plan): number | null {
  if (!plan.data.totalGb || plan.data.conflict) return null;
  return plan.price / plan.data.totalGb;
}

export function bulkDailyAverage(plan: Plan): number | null {
  const days = comparableDays(plan);
  if (plan.usageModel !== "bulk" || !days || !plan.data.totalGb) return null;
  return plan.data.totalGb / days;
}

export function finiteDataGb(plan: Plan): number | null {
  if (plan.data.conflict) return null;
  if (plan.data.totalGb !== null) return plan.data.totalGb;
  const days = comparableDays(plan);
  if (!plan.data.dailyGb || !days) return null;
  return plan.data.dailyGb * days + plan.data.extraGb;
}

export function combinationUpfrontPrice(base: Plan, addon: Plan): number {
  return base.price + addon.price;
}

export function combinationServiceDays(base: Plan): number | null {
  return comparableDays(base);
}

export function combinationOverlapDays(base: Plan, addon: Plan): number | null {
  const baseDays = combinationServiceDays(base);
  if (addon.validity.kind === "active-plan") return baseDays;
  const addonDays = comparableDays(addon);
  if (!baseDays) return addonDays;
  if (!addonDays) return baseDays;
  return Math.min(baseDays, addonDays);
}

export function combinationNormalizedCost(
  base: Plan,
  addon: Plan,
  period: CostPeriod,
): number | null {
  const days = combinationServiceDays(base);
  if (!days) return null;
  const multipliers: Record<CostPeriod, number> = {
    day: 1,
    week: 7,
    month: AVERAGE_MONTH_DAYS,
    year: 365,
  };
  return (combinationUpfrontPrice(base, addon) / days) * multipliers[period];
}

export function combinationDataGb(base: Plan, addon: Plan): number | null {
  const baseData = finiteDataGb(base);
  const addonData = finiteDataGb(addon);
  if (baseData === null || addonData === null) return null;
  return baseData + addonData;
}

export interface CombinationAdvantage {
  benchmark: Plan;
  delta: number;
}

function hasComparableValidity(candidate: Plan, base: Plan): boolean {
  const candidateDays = comparableDays(candidate);
  const baseDays = comparableDays(base);
  if (!candidateDays || !baseDays) return false;
  return Math.abs(candidateDays - baseDays) <= Math.max(3, Math.min(candidateDays, baseDays) * 0.1);
}

export function findCombinationAdvantage(
  base: Plan,
  addon: Plan,
  plans: Plan[],
  priority: ValuePriority,
): CombinationAdvantage | null {
  const combinationDays = combinationServiceDays(base);
  const combinationData = combinationDataGb(base, addon);
  if (!combinationDays || combinationData === null) return null;

  const combinationPrice = combinationUpfrontPrice(base, addon);
  const requiresTrue5g = base.true5g || addon.true5g;
  const candidates = plans.filter(
    (plan) =>
      plan.kind === "standalone" &&
      plan.usageModel !== "voice-only" &&
      hasComparableValidity(plan, base) &&
      (!requiresTrue5g || plan.true5g) &&
      finiteDataGb(plan) !== null,
  );

  if (priority === "data") {
    const benchmark = candidates
      .filter((plan) => plan.price <= combinationPrice)
      .sort(
        (a, b) =>
          (finiteDataGb(b) ?? 0) - (finiteDataGb(a) ?? 0) ||
          a.price - b.price,
      )[0];
    if (!benchmark) return null;
    const delta = combinationData - (finiteDataGb(benchmark) ?? 0);
    return delta > 0 ? { benchmark, delta } : null;
  }

  const equivalentCandidates = candidates.filter(
    (plan) => (finiteDataGb(plan) ?? 0) >= combinationData,
  );
  const benchmark = equivalentCandidates.sort((a, b) => {
    if (priority === "upfront") return a.price - b.price;
    return (
      (normalizedCost(a, "day") ?? Number.MAX_VALUE) -
        (normalizedCost(b, "day") ?? Number.MAX_VALUE) ||
      a.price - b.price
    );
  })[0];
  if (!benchmark) return null;

  const delta =
    priority === "upfront"
      ? benchmark.price - combinationPrice
      : (normalizedCost(benchmark, "day") ?? 0) -
        (combinationNormalizedCost(base, addon, "day") ?? 0);
  return delta > 0 ? { benchmark, delta } : null;
}

function serviceAtLeast(candidate: Plan, target: Plan): boolean {
  if (target.usageModel !== candidate.usageModel) return false;
  if (target.true5g && !candidate.true5g) return false;
  if (target.usageModel === "daily") {
    if ((candidate.data.dailyGb ?? 0) < (target.data.dailyGb ?? 0)) return false;
    if ((candidate.data.totalGb ?? 0) < (target.data.totalGb ?? 0)) return false;
  }
  if (target.usageModel === "bulk") {
    if ((candidate.data.totalGb ?? 0) < (target.data.totalGb ?? 0)) return false;
  }
  if (/unlimited/i.test(target.voice ?? "") && !/unlimited/i.test(candidate.voice ?? "")) {
    return false;
  }
  return true;
}

export function findDominator(
  target: Plan,
  candidates: Plan[],
  ottMode: OttMode,
  requiredOtt: string[],
): Plan | null {
  const targetDays = comparableDays(target);
  if (!targetDays || target.kind !== "standalone") return null;

  return (
    candidates.find((candidate) => {
      if (candidate.id === target.id || candidate.kind !== "standalone") return false;
      const candidateDays = comparableDays(candidate);
      if (!candidateDays || candidate.price > target.price || candidateDays < targetDays) return false;
      if (!serviceAtLeast(candidate, target)) return false;
      if (candidate.catches.length > target.catches.length) return false;

      if (ottMode !== "ignore") {
        const subscriptionsToKeep =
          ottMode === "required" ? requiredOtt : target.subscriptions;
        if (
          subscriptionsToKeep.some(
            (subscription) => !candidate.subscriptions.includes(subscription),
          )
        ) {
          return false;
        }
      }

      return (
        candidate.price < target.price ||
        candidateDays > targetDays ||
        (candidate.data.totalGb ?? 0) > (target.data.totalGb ?? 0) ||
        candidate.catches.length < target.catches.length
      );
    }) ?? null
  );
}

export function matchesExplicitUpgrade(base: Plan, addon: Plan): boolean {
  if (addon.compatibility.confidence !== "explicit") return true;
  const rule = addon.compatibility.rule ?? "";
  const daily = base.data.dailyGb ?? 0;
  const days = comparableDays(base) ?? 0;

  if (addon.id === "1019111") return daily === 1.5 && days <= AVERAGE_MONTH_DAYS + 1;
  if (addon.id === "1019112") {
    return daily === 1 || (daily === 1.5 && days > AVERAGE_MONTH_DAYS && days <= 93);
  }
  if (addon.id === "1019113") return daily === 1.5 && days > 60 && days <= 93;

  return rule.length === 0;
}
