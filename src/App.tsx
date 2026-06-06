import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  BarChart3,
  CalendarDays,
  Check,
  ChevronDown,
  CircleDollarSign,
  Database,
  ExternalLink,
  Filter,
  Gauge,
  Info,
  Layers3,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import rawDataset from "./data/plans.generated.json";
import {
  bulkDailyAverage,
  calendarDailyRange,
  combinationDataGb,
  combinationNormalizedCost,
  combinationOverlapDays,
  combinationServiceDays,
  combinationUpfrontPrice,
  comparableDays,
  findCombinationAdvantage,
  findDominator,
  finiteDataGb,
  matchesExplicitUpgrade,
  normalizedCost,
  rupeesPerGb,
} from "./lib/plan-math";
import type {
  CatchSeverity,
  CostPeriod,
  OttMode,
  Plan,
  PlanDataset,
  UsageModel,
  ValuePriority,
} from "./types";

const dataset = rawDataset as PlanDataset;
const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const decimalCurrency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});

type SortKey = "cost" | "price" | "validity" | "data";

interface Filters {
  includeStandalone: boolean;
  includeCombinations: boolean;
  priority: ValuePriority;
  usage: UsageModel;
  includeBulk: boolean;
  minDaily: number;
  minValidity: number;
  maxBudget: number;
  true5g: boolean;
  ottMode: OttMode;
  ott: string;
  search: string;
  period: CostPeriod;
  sort: SortKey;
}

const defaultFilters: Filters = {
  includeStandalone: true,
  includeCombinations: true,
  priority: "ongoing",
  usage: "daily",
  includeBulk: false,
  minDaily: 0,
  minValidity: 0,
  maxBudget: 5000,
  true5g: false,
  ottMode: "ignore",
  ott: "",
  search: "",
  period: "month",
  sort: "cost",
};

const parseFilters = (): Filters => {
  const params = new URLSearchParams(window.location.search);
  const readNumber = (key: string, fallback: number) => {
    const raw = params.get(key);
    if (raw === null || raw === "") return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  return {
    ...defaultFilters,
    includeStandalone: params.get("standalone") !== "0",
    includeCombinations: params.get("combinations") !== "0",
    priority: (["ongoing", "upfront", "data"].includes(params.get("priority") ?? "")
      ? params.get("priority")
      : defaultFilters.priority) as ValuePriority,
    usage: (["daily", "bulk", "voice-only"].includes(params.get("usage") ?? "")
      ? params.get("usage")
      : defaultFilters.usage) as UsageModel,
    includeBulk: params.get("bulk") === "1",
    minDaily: readNumber("data", defaultFilters.minDaily),
    minValidity: readNumber("validity", defaultFilters.minValidity),
    maxBudget: readNumber("budget", defaultFilters.maxBudget),
    true5g: params.get("5g") === "1",
    ottMode: (["required", "nice", "ignore"].includes(params.get("ottMode") ?? "")
      ? params.get("ottMode")
      : defaultFilters.ottMode) as OttMode,
    ott: params.get("ott") ?? "",
    search: params.get("q") ?? "",
    period: (["day", "week", "month", "year"].includes(params.get("period") ?? "")
      ? params.get("period")
      : defaultFilters.period) as CostPeriod,
    sort: (["cost", "price", "validity", "data"].includes(params.get("sort") ?? "")
      ? params.get("sort")
      : defaultFilters.sort) as SortKey,
  };
};

const periodLabels: Record<CostPeriod, string> = {
  day: "day",
  week: "week",
  month: "avg. month",
  year: "year",
};

const priorityMeta: Record<
  ValuePriority,
  { title: string; detail: string; sort: SortKey }
> = {
  ongoing: {
    title: "Lowest ongoing",
    detail: "Lowest normalized cost for the service period",
    sort: "cost",
  },
  upfront: {
    title: "Lowest upfront",
    detail: "Smallest total recharge today",
    sort: "price",
  },
  data: {
    title: "Most data",
    detail: "Largest finite high-speed allowance",
    sort: "data",
  },
};

const severityMeta: Record<
  CatchSeverity,
  { label: string; className: string; icon: typeof ShieldAlert }
> = {
  blocking: { label: "May not work", className: "danger", icon: ShieldAlert },
  "cost-changing": { label: "Changes real cost", className: "cost", icon: CircleDollarSign },
  "benefit-risk": { label: "Claim risk", className: "risk", icon: AlertTriangle },
  limitation: { label: "Limitation", className: "muted", icon: Info },
};

const planLabel = (plan: Plan) => {
  if (plan.usageModel === "voice-only") return `Unlimited voice · ${plan.validity.label}`;
  if (plan.data.dailyGb) {
    return `${plan.data.dailyGb} GB/day${plan.data.extraGb ? ` + ${plan.data.extraGb} GB` : ""} · ${plan.validity.label}`;
  }
  if (plan.true5g && plan.validity.kind === "active-plan") {
    return `Unlimited 5G upgrade · ${plan.validity.label}`;
  }
  return `${plan.data.totalGb ?? "Data"} GB · ${plan.validity.label}`;
};

const costLabel = (plan: Plan, period: CostPeriod) => {
  const cost = normalizedCost(plan, period);
  if (cost === null) return "Depends on base plan";
  return `${decimalCurrency.format(cost)} / ${periodLabels[period]}`;
};

const formatData = (plan: Plan) => {
  if (plan.usageModel === "voice-only") return "No mobile data";
  if (plan.data.dailyGb) {
    return `${plan.data.dailyGb} GB/day${plan.data.extraGb ? ` + ${plan.data.extraGb} GB` : ""}`;
  }
  return plan.data.totalGb ? `${plan.data.totalGb} GB bulk` : "Not stated";
};

interface CombinationResult {
  base: Plan;
  addon: Plan;
  benchmark: Plan;
  delta: number;
}

interface SelectedOption {
  plan: Plan;
  basePlan: Plan | null;
  benchmark?: Plan;
  priority?: ValuePriority;
}

type RankedOption =
  | { kind: "standalone"; plan: Plan }
  | { kind: "combination"; result: CombinationResult };

const formatGb = (value: number) =>
  `${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })} GB`;

const formatDuration = (days: number | null) => {
  if (days === null) return "unknown";
  if (days < 1) {
    const hours = Math.round(days * 24);
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  const roundedDays = Math.round(days);
  return `${roundedDays} ${roundedDays === 1 ? "day" : "days"}`;
};

const combinedSubscriptions = (base: Plan, addon: Plan) => [
  ...new Set([...base.subscriptions, ...addon.subscriptions]),
];

const matchesDataProfile = (plan: Plan, filters: Filters) => {
  const modelMatches =
    plan.usageModel === filters.usage ||
    (filters.usage === "daily" && filters.includeBulk && plan.usageModel === "bulk");
  if (!modelMatches) return false;

  if (filters.usage === "daily" && filters.minDaily > 0) {
    if (plan.usageModel === "daily" && (plan.data.dailyGb ?? 0) < filters.minDaily) {
      return false;
    }
    if (
      plan.usageModel === "bulk" &&
      (!filters.includeBulk || (bulkDailyAverage(plan) ?? 0) < filters.minDaily)
    ) {
      return false;
    }
  }
  return true;
};

const optionPrice = (option: RankedOption) =>
  option.kind === "standalone"
    ? option.plan.price
    : combinationUpfrontPrice(option.result.base, option.result.addon);

const optionDays = (option: RankedOption) =>
  option.kind === "standalone"
    ? comparableDays(option.plan)
    : combinationServiceDays(option.result.base);

const optionData = (option: RankedOption) =>
  option.kind === "standalone"
    ? finiteDataGb(option.plan)
    : combinationDataGb(option.result.base, option.result.addon);

const optionCost = (option: RankedOption, period: CostPeriod) =>
  option.kind === "standalone"
    ? normalizedCost(option.plan, period)
    : combinationNormalizedCost(option.result.base, option.result.addon, period);

const optionHasSubscription = (option: RankedOption, subscription: string) =>
  option.kind === "standalone"
    ? option.plan.subscriptions.includes(subscription)
    : combinedSubscriptions(option.result.base, option.result.addon).includes(subscription);

const advantageReason = (
  result: CombinationResult,
  priority: ValuePriority,
  period: CostPeriod,
) => {
  if (priority === "upfront") {
    return `${currency.format(result.delta)} less upfront than ₹${result.benchmark.price} standalone`;
  }
  if (priority === "data") {
    return `${formatGb(result.delta)} more than the best standalone at this spend`;
  }
  const combinationCost = combinationNormalizedCost(result.base, result.addon, period) ?? 0;
  const benchmarkCost = normalizedCost(result.benchmark, period) ?? 0;
  return `${decimalCurrency.format(benchmarkCost - combinationCost)} less / ${periodLabels[period]} than ₹${result.benchmark.price} standalone`;
};

function App() {
  const [filters, setFilters] = useState<Filters>(parseFilters);
  const [selectedOption, setSelectedOption] = useState<SelectedOption | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const standalones = useMemo(
    () => dataset.plans.filter((plan) => plan.kind === "standalone"),
    [],
  );
  const addons = useMemo(() => dataset.plans.filter((plan) => plan.kind === "addon"), []);

  const subscriptions = useMemo(
    () =>
      [...new Set(dataset.plans.flatMap((plan) => plan.subscriptions))]
        .filter((name) => !["JioTV", "JioAICloud"].includes(name))
        .sort(),
    [],
  );

  useEffect(() => {
    const params = new URLSearchParams();
    if (!filters.includeStandalone) params.set("standalone", "0");
    if (!filters.includeCombinations) params.set("combinations", "0");
    if (filters.priority !== defaultFilters.priority) params.set("priority", filters.priority);
    if (filters.usage !== defaultFilters.usage) params.set("usage", filters.usage);
    if (filters.includeBulk) params.set("bulk", "1");
    if (filters.minDaily) params.set("data", String(filters.minDaily));
    if (filters.minValidity) params.set("validity", String(filters.minValidity));
    if (filters.maxBudget !== defaultFilters.maxBudget) {
      params.set("budget", String(filters.maxBudget));
    }
    if (filters.true5g) params.set("5g", "1");
    if (filters.ottMode !== defaultFilters.ottMode) params.set("ottMode", filters.ottMode);
    if (filters.ott) params.set("ott", filters.ott);
    if (filters.search) params.set("q", filters.search);
    if (filters.period !== defaultFilters.period) params.set("period", filters.period);
    if (filters.sort !== defaultFilters.sort) params.set("sort", filters.sort);
    const query = params.toString();
    window.history.replaceState(null, "", query ? `?${query}` : window.location.pathname);
  }, [filters]);

  const standaloneMatches = useMemo(() => {
    const query = filters.search.trim().toLowerCase();

    const result = standalones.filter((plan) => {
      if (!matchesDataProfile(plan, filters)) return false;

      const days = comparableDays(plan);
      if (filters.minValidity && (!days || days < filters.minValidity)) return false;
      if (plan.price > filters.maxBudget) return false;
      if (filters.true5g && !plan.true5g) return false;
      if (
        filters.ottMode === "required" &&
        filters.ott &&
        !plan.subscriptions.includes(filters.ott)
      ) {
        return false;
      }
      if (
        query &&
        ![
          plan.name,
          planLabel(plan),
          plan.description,
          plan.subscriptions.join(" "),
          plan.catches.map((item) => item.text).join(" "),
        ]
          .join(" ")
          .toLowerCase()
          .includes(query)
      ) {
        return false;
      }
      return true;
    });

    return result.sort((a, b) => {
      if (
        filters.ottMode === "nice" &&
        filters.ott &&
        a.subscriptions.includes(filters.ott) !== b.subscriptions.includes(filters.ott)
      ) {
        return a.subscriptions.includes(filters.ott) ? -1 : 1;
      }
      if (filters.sort === "price") return a.price - b.price;
      if (filters.sort === "validity") {
        return (comparableDays(b) ?? 0) - (comparableDays(a) ?? 0);
      }
      if (filters.sort === "data") {
        const aData = finiteDataGb(a) ?? 0;
        const bData = finiteDataGb(b) ?? 0;
        return bData - aData || a.price - b.price;
      }
      const aCost = normalizedCost(a, filters.period);
      const bCost = normalizedCost(b, filters.period);
      return (aCost ?? Number.MAX_VALUE) - (bCost ?? Number.MAX_VALUE);
    });
  }, [filters, standalones]);

  const combinationResults = useMemo(() => {
    if (!filters.includeCombinations) return [];
    const query = filters.search.trim().toLowerCase();
    const results: CombinationResult[] = [];

    for (const base of standalones) {
      if (base.usageModel === "voice-only") continue;
      if (!matchesDataProfile(base, filters)) continue;
      const serviceDays = combinationServiceDays(base);
      if (!serviceDays) continue;
      if (filters.minValidity && serviceDays < filters.minValidity) continue;

      for (const addon of addons) {
        if (!matchesExplicitUpgrade(base, addon)) continue;
        if (combinationUpfrontPrice(base, addon) > filters.maxBudget) continue;
        if (filters.true5g && !base.true5g && !addon.true5g) continue;

        const subscriptionsForCombination = combinedSubscriptions(base, addon);
        if (
          filters.ottMode === "required" &&
          filters.ott &&
          !subscriptionsForCombination.includes(filters.ott)
        ) {
          continue;
        }

        if (
          query &&
          ![
            base.name,
            planLabel(base),
            base.description,
            addon.name,
            planLabel(addon),
            addon.description,
            subscriptionsForCombination.join(" "),
            [...base.catches, ...addon.catches].map((item) => item.text).join(" "),
          ]
            .join(" ")
            .toLowerCase()
            .includes(query)
        ) {
          continue;
        }

        const advantage = findCombinationAdvantage(
          base,
          addon,
          standalones,
          filters.priority,
        );
        if (!advantage) continue;
        results.push({ base, addon, ...advantage });
      }
    }

    const ranked = results.sort((a, b) => {
      if (
        filters.ottMode === "nice" &&
        filters.ott &&
        combinedSubscriptions(a.base, a.addon).includes(filters.ott) !==
          combinedSubscriptions(b.base, b.addon).includes(filters.ott)
      ) {
        return combinedSubscriptions(a.base, a.addon).includes(filters.ott) ? -1 : 1;
      }
      return (
        b.delta - a.delta ||
        combinationUpfrontPrice(a.base, a.addon) -
        combinationUpfrontPrice(b.base, b.addon)
      );
    });
    return ranked.filter(
      (result, index) =>
        ranked.findIndex((candidate) => candidate.addon.id === result.addon.id) === index,
    );
  }, [addons, filters, standalones]);

  const rankedOptions = useMemo(() => {
    const options: RankedOption[] = [
      ...(filters.includeStandalone
        ? standaloneMatches.map((plan): RankedOption => ({ kind: "standalone", plan }))
        : []),
      ...(filters.includeCombinations
        ? combinationResults.map(
            (result): RankedOption => ({ kind: "combination", result }),
          )
        : []),
    ];

    return options.sort((a, b) => {
      if (
        filters.ottMode === "nice" &&
        filters.ott &&
        optionHasSubscription(a, filters.ott) !== optionHasSubscription(b, filters.ott)
      ) {
        return optionHasSubscription(a, filters.ott) ? -1 : 1;
      }
      if (filters.sort === "price") return optionPrice(a) - optionPrice(b);
      if (filters.sort === "validity") {
        return (optionDays(b) ?? 0) - (optionDays(a) ?? 0);
      }
      if (filters.sort === "data") {
        return (
          (optionData(b) ?? 0) - (optionData(a) ?? 0) ||
          optionPrice(a) - optionPrice(b)
        );
      }
      return (
        (optionCost(a, filters.period) ?? Number.MAX_VALUE) -
          (optionCost(b, filters.period) ?? Number.MAX_VALUE) ||
        optionPrice(a) - optionPrice(b)
      );
    });
  }, [combinationResults, filters, standaloneMatches]);

  const standaloneReason = (index: number) =>
    filters.priority === "upfront"
      ? `#${index + 1} lowest upfront option`
      : filters.priority === "data"
        ? `#${index + 1} most finite high-speed data`
        : `#${index + 1} lowest normalized cost per ${periodLabels[filters.period]}`;

  const update = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    setFilters((current) => ({ ...current, [key]: value }));
  };

  const updatePriority = (priority: ValuePriority) => {
    setFilters((current) => ({
      ...current,
      priority,
      sort: priorityMeta[priority].sort,
    }));
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Jio Plan Decoder home">
          <span className="brand-mark"><BarChart3 size={20} /></span>
          <span>PLAN<span className="brand-accent">DECODER</span></span>
        </a>
        <div className="source-pill">
          <Database size={15} />
          Jio catalog snapshot
          <span>{dataset.meta.uniqueVouchers} relevant vouchers</span>
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="hero-copy">
            <p className="eyebrow"><Sparkles size={15} /> PREPAID, WITHOUT THE SALES PITCH</p>
            <h1>Find value.<br /><span>See every catch.</span></h1>
            <p className="hero-lede">
              Compare standalone plans and compatible base + add-on setups in one ranking.
              Eligibility, two-recharge costs, and continuity traps stay visible.
            </p>
          </div>
          <div className="hero-metrics">
            <MetricStat value="41" label="Standalone plans" detail="Default ranking pool" />
            <MetricStat value="25" label="Relevant add-ons" detail="Priced with base plan" />
            <MetricStat value="0" label="Hidden weights" detail="Every metric exposed" />
          </div>
        </section>

        <section className="notice-strip">
          <Info size={18} />
          <p>
            Snapshot, not live inventory. Regulatory document dated <strong>April 30, 2026</strong>.
            Verify availability in MyJio before recharge.
          </p>
          <button onClick={() => document.getElementById("methodology")?.scrollIntoView()}>
            Method <ArrowRight size={15} />
          </button>
        </section>

        <section className="workspace">
          <aside className={`filters-panel ${mobileFiltersOpen ? "mobile-open" : ""}`}>
            <div className="filter-heading">
              <div>
                <p className="section-kicker">YOUR USE CASE</p>
                <h2>Plan profile</h2>
              </div>
              <button
                className="icon-button mobile-only"
                onClick={() => setMobileFiltersOpen(false)}
                aria-label="Close filters"
              >
                <X size={19} />
              </button>
            </div>

            <FilterGroup label="Plan types">
              <label className="toggle-row filter-toggle">
                <span className="filter-toggle-copy">
                  <strong>Standalone plans</strong>
                  <small>One recharge supplies service validity</small>
                </span>
                <input
                  type="checkbox"
                  checked={filters.includeStandalone}
                  onChange={(event) => update("includeStandalone", event.target.checked)}
                />
                <SwitchVisual checked={filters.includeStandalone} />
              </label>
              <label className="toggle-row filter-toggle">
                <span className="filter-toggle-copy">
                  <strong>Base + add-on</strong>
                  <small>Requires 2 recharges to be done together</small>
                </span>
                <input
                  type="checkbox"
                  checked={filters.includeCombinations}
                  onChange={(event) => update("includeCombinations", event.target.checked)}
                />
                <SwitchVisual checked={filters.includeCombinations} />
              </label>
            </FilterGroup>

            <FilterGroup label="What matters most?">
              <div className="choice-stack">
                {(Object.entries(priorityMeta) as Array<
                  [ValuePriority, (typeof priorityMeta)[ValuePriority]]
                >).map(([value, meta]) => (
                  <button
                    key={value}
                    className={`radio-card ${filters.priority === value ? "active" : ""}`}
                    onClick={() => updatePriority(value)}
                  >
                    <span className="radio-dot">
                      {filters.priority === value && <Check size={12} />}
                    </span>
                    <span><strong>{meta.title}</strong><small>{meta.detail}</small></span>
                  </button>
                ))}
              </div>
            </FilterGroup>

            <FilterGroup label="Data style">
              <div className="choice-stack">
                {[
                  ["daily", "Daily quota", "Resets every day"],
                  ["bulk", "Bulk data", "Use anytime"],
                  ["voice-only", "No data", "Voice + SMS only"],
                ].map(([value, title, detail]) => (
                  <button
                    key={value}
                    className={`radio-card ${filters.usage === value ? "active" : ""}`}
                    onClick={() => update("usage", value as UsageModel)}
                  >
                    <span className="radio-dot">{filters.usage === value && <Check size={12} />}</span>
                    <span><strong>{title}</strong><small>{detail}</small></span>
                  </button>
                ))}
              </div>
            </FilterGroup>

            {filters.usage === "daily" && (
              <>
                <FilterGroup label="Minimum daily data">
                  <div className="chip-row">
                    {[0, 1, 1.5, 2, 2.5, 3].map((amount) => (
                      <button
                        key={amount}
                        className={`chip ${filters.minDaily === amount ? "active" : ""}`}
                        onClick={() => update("minDaily", amount)}
                      >
                        {amount === 0 ? "Any" : `${amount} GB`}
                      </button>
                    ))}
                  </div>
                </FilterGroup>
                <label className="toggle-row">
                  <span>
                    <strong>Bulk plans acceptable</strong>
                    <small>Uses average GB/day; no daily guarantee</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={filters.includeBulk}
                    onChange={(event) => update("includeBulk", event.target.checked)}
                  />
                  <SwitchVisual
                    checked={filters.includeBulk}
                    onLabel="On"
                    offLabel="Off"
                  />
                </label>
              </>
            )}

            <label className="toggle-row">
              <span>
                <strong>Require unlimited 5G</strong>
                <small>Still needs eligible device + network</small>
              </span>
              <input
                type="checkbox"
                checked={filters.true5g}
                onChange={(event) => update("true5g", event.target.checked)}
              />
              <SwitchVisual
                checked={filters.true5g}
                onLabel="On"
                offLabel="Off"
              />
            </label>

            <FilterGroup label={`Maximum upfront · ${currency.format(filters.maxBudget)}`}>
              <input
                className="range"
                type="range"
                min="200"
                max="5000"
                step="100"
                value={filters.maxBudget}
                onChange={(event) => update("maxBudget", Number(event.target.value))}
              />
              <div className="range-labels"><span>₹200</span><span>₹5,000</span></div>
            </FilterGroup>

            <FilterGroup label="Minimum validity">
              <div className="select-wrap">
                <select
                  value={filters.minValidity}
                  onChange={(event) => update("minValidity", Number(event.target.value))}
                >
                  <option value="0">Any validity</option>
                  <option value="28">At least 28 days</option>
                  <option value="56">At least 56 days</option>
                  <option value="84">At least 84 days</option>
                  <option value="180">At least 180 days</option>
                  <option value="336">About a year</option>
                </select>
                <ChevronDown size={16} />
              </div>
            </FilterGroup>

            <FilterGroup label="Subscription preference">
              <div className="select-wrap">
                <select
                  value={filters.ottMode}
                  onChange={(event) => update("ottMode", event.target.value as OttMode)}
                >
                  <option value="ignore">Ignore subscriptions</option>
                  <option value="nice">Nice to have</option>
                  <option value="required">Required</option>
                </select>
                <ChevronDown size={16} />
              </div>
              {filters.ottMode !== "ignore" && (
                <div className="select-wrap secondary-select">
                  <select
                    value={filters.ott}
                    onChange={(event) => update("ott", event.target.value)}
                  >
                    <option value="">Choose a service</option>
                    {subscriptions.map((subscription) => (
                      <option key={subscription}>{subscription}</option>
                    ))}
                  </select>
                  <ChevronDown size={16} />
                </div>
              )}
            </FilterGroup>

            <button
              className="reset-button"
              onClick={() => setFilters(defaultFilters)}
            >
              Reset profile
            </button>
          </aside>

          <div className="results-area">
            <div className="results-toolbar">
              <button
                className="mobile-filter-button mobile-only"
                onClick={() => setMobileFiltersOpen(true)}
              >
                <SlidersHorizontal size={17} /> Filters
              </button>
              <div className="search-box">
                <Search size={18} />
                <input
                  value={filters.search}
                  onChange={(event) => update("search", event.target.value)}
                  placeholder="Search plan, benefit, or catch"
                  aria-label="Search plans"
                />
                {filters.search && (
                  <button onClick={() => update("search", "")} aria-label="Clear search">
                    <X size={16} />
                  </button>
                )}
              </div>
              <div className="period-switch" aria-label="Cost period">
                {(["day", "week", "month", "year"] as CostPeriod[]).map((period) => (
                  <button
                    key={period}
                    className={filters.period === period ? "active" : ""}
                    onClick={() => update("period", period)}
                  >
                    {period === "month" ? "Month" : period[0].toUpperCase() + period.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            <div className="result-heading">
              <div>
                <p className="section-kicker">EXPLAINED MATCHES</p>
                <h2>{rankedOptions.length} options fit</h2>
              </div>
              <p>
                {filters.includeCombinations
                  ? "Standalone and base + add-on options ranked together; combinations require 2 recharges"
                  : "Only standalone plans are included"}
              </p>
            </div>

            {rankedOptions.length > 0 ? (
              <div className="match-grid">
                {rankedOptions.slice(0, 3).map((option, index) =>
                  option.kind === "standalone" ? (
                      <MatchCard
                        key={option.plan.id}
                        plan={option.plan}
                        title={priorityMeta[filters.priority].title}
                        reason={standaloneReason(index)}
                        rank={index + 1}
                        period={filters.period}
                        onOpen={() =>
                          setSelectedOption({ plan: option.plan, basePlan: null })
                        }
                      />
                    ) : (
                      <CombinationCard
                        key={`${option.result.base.id}-${option.result.addon.id}`}
                        result={option.result}
                        rank={index + 1}
                        priority={filters.priority}
                        period={filters.period}
                        onOpen={() =>
                          setSelectedOption({
                            plan: option.result.addon,
                            basePlan: option.result.base,
                            benchmark: option.result.benchmark,
                            priority: filters.priority,
                          })
                        }
                      />
                    ),
                )}
              </div>
            ) : (
              <EmptyState onReset={() => setFilters(defaultFilters)} />
            )}

            {rankedOptions.length > 0 && (
              <section className="comparison-section">
                <div className="comparison-heading">
                  <div>
                    <p className="section-kicker">FULL COMPARISON</p>
                    <h2>Every matching option</h2>
                  </div>
                  <div className="sort-control">
                    <Filter size={15} />
                    <select
                      value={filters.sort}
                      onChange={(event) => update("sort", event.target.value as SortKey)}
                    >
                      <option value="cost">Lowest normalized cost</option>
                      <option value="price">Lowest upfront price</option>
                      <option value="validity">Longest validity</option>
                      <option value="data">Most data</option>
                    </select>
                    <ChevronDown size={15} />
                  </div>
                </div>

                <div className="comparison-table-wrap">
                  <table className="comparison-table">
                    <thead>
                      <tr>
                        <th>Plan</th>
                        <th>Real cost</th>
                        <th>High-speed data</th>
                        <th>Validity</th>
                        <th>Notes</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {rankedOptions.map((option) =>
                        option.kind === "standalone" ? (
                            <PlanRow
                              key={option.plan.id}
                              plan={option.plan}
                              period={filters.period}
                              dominator={findDominator(
                                option.plan,
                                standaloneMatches,
                                filters.ottMode,
                                filters.ott ? [filters.ott] : [],
                              )}
                              onOpen={() =>
                                setSelectedOption({ plan: option.plan, basePlan: null })
                              }
                            />
                          ) : (
                            <CombinationRow
                              key={`${option.result.base.id}-${option.result.addon.id}`}
                              result={option.result}
                              priority={filters.priority}
                              period={filters.period}
                              onOpen={() =>
                                setSelectedOption({
                                  plan: option.result.addon,
                                  basePlan: option.result.base,
                                  benchmark: option.result.benchmark,
                                  priority: filters.priority,
                                })
                              }
                            />
                          ),
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        </section>

        <section className="methodology" id="methodology">
          <div>
            <p className="section-kicker">HOW THIS WORKS</p>
            <h2>No magic score.<br />Only inspectable math.</h2>
          </div>
          <div className="method-grid">
            <MethodItem
              icon={CalendarDays}
              title="Time normalized"
              text="28 days is not called a month. Average month uses 365/12 days. Calendar-month plans show a 28–31 day range."
            />
            <MethodItem
              icon={Gauge}
              title="Data kept honest"
              text="Daily quota and bulk data are separate. Unlimited 5G is eligibility, never converted to fictional ₹/GB."
            />
            <MethodItem
              icon={Layers3}
              title="Add-ons priced fully"
              text="A booster is shown with its compatible base plan, combined upfront cost, overlap period, and evidence strength."
            />
            <MethodItem
              icon={ShieldAlert}
              title="Catches stay visible"
              text="Blocking rules, cost-changing continuity, claim steps, and limitations appear in results, not behind fine print."
            />
          </div>
        </section>

        <footer>
          <div className="brand footer-brand">
            <span className="brand-mark"><BarChart3 size={18} /></span>
            <span>PLAN<span className="brand-accent">DECODER</span></span>
          </div>
          <p>Independent comparison from supplied Jio materials. Not affiliated with Reliance Jio.</p>
        </footer>
      </main>

      {selectedOption && (
        <PlanDrawer
          plan={selectedOption.plan}
          period={filters.period}
          basePlan={selectedOption.basePlan}
          benchmark={selectedOption.benchmark}
          priority={selectedOption.priority}
          onClose={() => setSelectedOption(null)}
        />
      )}
    </div>
  );
}

function MetricStat({ value, label, detail }: { value: string; label: string; detail: string }) {
  return (
    <div className="metric-stat">
      <strong>{value}</strong>
      <span>{label}</span>
      <small>{detail}</small>
    </div>
  );
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="filter-group">
      <label>{label}</label>
      {children}
    </div>
  );
}

function SwitchVisual({
  checked,
  onLabel = "Included",
  offLabel = "Excluded",
}: {
  checked: boolean;
  onLabel?: string;
  offLabel?: string;
}) {
  return (
    <span className="plan-filter-switch" aria-hidden="true">
      <Check size={14} />
      {checked ? onLabel : offLabel}
    </span>
  );
}

function MatchCard({
  plan,
  title,
  reason,
  rank,
  period,
  onOpen,
}: {
  plan: Plan;
  title: string;
  reason: string;
  rank: number;
  period: CostPeriod;
  onOpen: () => void;
}) {
  const realCost = normalizedCost(plan, period);
  return (
    <article className={`match-card rank-${rank}`} onClick={onOpen}>
      <div className="match-card-top">
        <span className="match-type">0{rank} · {title}</span>
        {plan.true5g && <span className="five-g"><Zap size={13} /> 5G</span>}
      </div>
      <div className="price-line">
        <span>{currency.format(plan.price)}</span>
        <small>1 recharge</small>
      </div>
      <h3>{planLabel(plan)}</h3>
      <p className="match-reason"><BadgeCheck size={16} /> {reason}</p>
      <div className="card-metrics">
        <div><small>REAL COST</small><strong>{realCost ? `${decimalCurrency.format(realCost)} / ${periodLabels[period]}` : "Base-linked"}</strong></div>
        <div><small>FINITE DATA</small><strong>{rupeesPerGb(plan) ? `${decimalCurrency.format(rupeesPerGb(plan)!)} / GB` : "Not comparable"}</strong></div>
      </div>
      <CatchPreview plan={plan} />
      <button className="card-link">Inspect plan <ArrowRight size={16} /></button>
    </article>
  );
}

function CombinationCard({
  result,
  rank,
  priority,
  period,
  onOpen,
}: {
  result: CombinationResult;
  rank: number;
  priority: ValuePriority;
  period: CostPeriod;
  onOpen: () => void;
}) {
  const upfront = combinationUpfrontPrice(result.base, result.addon);
  const cost = combinationNormalizedCost(result.base, result.addon, period);
  const data = combinationDataGb(result.base, result.addon);
  return (
    <article className={`match-card rank-${rank}`} onClick={onOpen}>
      <div className="match-card-top">
        <span className="match-type">0{rank} · {priorityMeta[priority].title}</span>
        {(result.base.true5g || result.addon.true5g) && (
          <span className="five-g"><Zap size={13} /> 5G</span>
        )}
      </div>
      <div className="price-line">
        <span>{currency.format(upfront)}</span>
        <small>2 recharges</small>
      </div>
      <h3>
        ₹{result.base.price} {planLabel(result.base)} + ₹{result.addon.price}{" "}
        {planLabel(result.addon)} add-on
      </h3>
      <p className="match-reason">
        <BadgeCheck size={16} /> {advantageReason(result, priority, period)}
      </p>
      <div className="card-metrics">
        <div>
          <small>ONGOING COST</small>
          <strong>
            {cost
              ? `${decimalCurrency.format(cost)} / ${periodLabels[period]}`
              : "Not comparable"}
          </strong>
        </div>
        <div>
          <small>COMBINED DATA</small>
          <strong>{data === null ? "Not comparable" : formatGb(data)}</strong>
        </div>
      </div>
      <CatchPreview plan={result.addon} />
      <button className="card-link">Inspect both recharges <ArrowRight size={16} /></button>
    </article>
  );
}

function CatchPreview({ plan }: { plan: Plan }) {
  if (!plan.catches.length) {
    return <div className="clear-catch"><Check size={15} /> No special catch detected</div>;
  }
  const primary = plan.catches[0];
  const meta = severityMeta[primary.severity];
  const Icon = meta.icon;
  return (
    <div className={`catch-preview ${meta.className}`}>
      <Icon size={16} />
      <span><strong>{meta.label}</strong>{primary.text}</span>
      {plan.catches.length > 1 && <em>+{plan.catches.length - 1}</em>}
    </div>
  );
}

function PlanRow({
  plan,
  period,
  dominator,
  onOpen,
}: {
  plan: Plan;
  period: CostPeriod;
  dominator: Plan | null;
  onOpen: () => void;
}) {
  const cost = normalizedCost(plan, period);
  const calendarRange = calendarDailyRange(plan);
  return (
    <tr className={dominator ? "dominated" : ""}>
      <td>
        <div className="table-plan">
          <div className="table-price">{currency.format(plan.price)}</div>
          <div>
            <strong>{planLabel(plan)}</strong>
            <span>
              #{plan.id}
              {plan.true5g && <em className="mini-tag">5G</em>}
              <em className="mini-tag neutral">1 recharge</em>
            </span>
          </div>
        </div>
        {dominator && (
          <div className="dominated-note">
            Better objective match: ₹{dominator.price} · {planLabel(dominator)}
          </div>
        )}
      </td>
      <td>
        <strong>{cost ? decimalCurrency.format(cost) : "Base-linked"}</strong>
        <span>/ {periodLabels[period]}</span>
        {calendarRange && (
          <small>{decimalCurrency.format(calendarRange[0])}–{decimalCurrency.format(calendarRange[1])} / day</small>
        )}
      </td>
      <td>
        <strong>{formatData(plan)}</strong>
        {rupeesPerGb(plan) && <span>{decimalCurrency.format(rupeesPerGb(plan)!)} / GB</span>}
        {plan.usageModel === "bulk" && bulkDailyAverage(plan) && (
          <small>{bulkDailyAverage(plan)!.toFixed(2)} GB/day average, not guaranteed</small>
        )}
      </td>
      <td>
        <strong>{plan.validity.label}</strong>
        <span>{plan.validity.kind === "calendar" ? "Renews same date" : plan.kind === "addon" ? plan.compatibility.confidence?.replace("-", " ") : "Service validity"}</span>
      </td>
      <td><CatchCount plan={plan} /></td>
      <td>
        <button className="inspect-button" onClick={onOpen} aria-label={`Inspect ₹${plan.price} plan`}>
          <ArrowRight size={17} />
        </button>
      </td>
    </tr>
  );
}

function CombinationRow({
  result,
  priority,
  period,
  onOpen,
}: {
  result: CombinationResult;
  priority: ValuePriority;
  period: CostPeriod;
  onOpen: () => void;
}) {
  const upfront = combinationUpfrontPrice(result.base, result.addon);
  const cost = combinationNormalizedCost(result.base, result.addon, period);
  const data = combinationDataGb(result.base, result.addon);
  const overlap = combinationOverlapDays(result.base, result.addon);

  return (
    <tr>
      <td>
        <div className="table-plan">
          <div className="table-price">{currency.format(upfront)}</div>
          <div>
            <strong>₹{result.base.price} base + ₹{result.addon.price} add-on</strong>
            <span>
              #{result.base.id} + #{result.addon.id}
              {(result.base.true5g || result.addon.true5g) && (
                <em className="mini-tag">5G</em>
              )}
              <em className="mini-tag neutral">2 recharges</em>
            </span>
          </div>
        </div>
      </td>
      <td>
        <strong>{cost ? decimalCurrency.format(cost) : "Not comparable"}</strong>
        <span>/ {periodLabels[period]}</span>
        <small>{currency.format(upfront)} paid across both recharges</small>
      </td>
      <td>
        <strong>{data === null ? "Not comparable" : formatGb(data)}</strong>
        <span>
          {formatGb(finiteDataGb(result.base) ?? 0)} base +{" "}
          {formatGb(finiteDataGb(result.addon) ?? 0)} add-on
        </span>
      </td>
      <td>
        <strong>{result.base.validity.label} service</strong>
        <span>Add-on benefit overlaps {formatDuration(overlap)}</span>
      </td>
      <td>
        <strong>{advantageReason(result, priority, period)}</strong>
        <span>
          Benchmark: ₹{result.benchmark.price} · {planLabel(result.benchmark)}
        </span>
      </td>
      <td>
        <button
          className="inspect-button"
          onClick={onOpen}
          aria-label={`Inspect ₹${upfront} combination`}
        >
          <ArrowRight size={17} />
        </button>
      </td>
    </tr>
  );
}

function CatchCount({ plan }: { plan: Plan }) {
  if (!plan.catches.length) return <span className="catch-count clear"><Check size={14} /> Clear</span>;
  const highest =
    plan.catches.find((item) => item.severity === "blocking") ??
    plan.catches.find((item) => item.severity === "cost-changing") ??
    plan.catches[0];
  const meta = severityMeta[highest.severity];
  return (
    <span className={`catch-count ${meta.className}`}>
      {plan.catches.length} {plan.catches.length === 1 ? "catch" : "catches"}
    </span>
  );
}

function EmptyState({ onReset }: { onReset: () => void }) {
  return (
    <div className="empty-state">
      <SlidersHorizontal size={28} />
      <h3>No exact match</h3>
      <p>Current requirements exclude every selected plan type. Relax data, budget, validity, subscription, or plan-type filters.</p>
      <button onClick={onReset}>Reset profile</button>
    </div>
  );
}

function MethodItem({
  icon: Icon,
  title,
  text,
}: {
  icon: typeof CalendarDays;
  title: string;
  text: string;
}) {
  return (
    <div className="method-item">
      <span><Icon size={20} /></span>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}

function PlanDrawer({
  plan,
  period,
  basePlan,
  benchmark,
  priority,
  onClose,
}: {
  plan: Plan;
  period: CostPeriod;
  basePlan: Plan | null;
  benchmark?: Plan;
  priority?: ValuePriority;
  onClose: () => void;
}) {
  const cost = basePlan
    ? combinationNormalizedCost(basePlan, plan, period)
    : normalizedCost(plan, period);
  const upfront = basePlan ? combinationUpfrontPrice(basePlan, plan) : plan.price;
  const data = basePlan ? combinationDataGb(basePlan, plan) : finiteDataGb(plan);
  const dataValue = data ? upfront / data : null;
  const subscriptions = basePlan ? combinedSubscriptions(basePlan, plan) : plan.subscriptions;
  const catches = basePlan
    ? [
        ...basePlan.catches.map((item) => ({ ...item, source: "Base plan" })),
        ...plan.catches.map((item) => ({ ...item, source: "Add-on" })),
      ]
    : plan.catches.map((item) => ({ ...item, source: null }));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    document.body.classList.add("drawer-open");
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("drawer-open");
    };
  }, [onClose]);

  return (
    <div className="drawer-layer" role="dialog" aria-modal="true" aria-label="Plan details">
      <button className="drawer-backdrop" onClick={onClose} aria-label="Close plan details" />
      <aside className="plan-drawer">
        <div className="drawer-header">
          <div>
            <p className="section-kicker">
              {basePlan ? `TWO RECHARGES · #${basePlan.id} + #${plan.id}` : `VOUCHER #${plan.id}`}
            </p>
            <h2>{currency.format(upfront)}</h2>
            <p>
              {basePlan
                ? `${planLabel(basePlan)} + ${formatData(plan)} add-on`
                : planLabel(plan)}
            </p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <X size={20} />
          </button>
        </div>

        {basePlan && (
          <div className="combination-box">
            <Layers3 size={20} />
            <div>
              <strong>Two-recharge setup</strong>
              <p>₹{basePlan.price} base + ₹{plan.price} add-on = ₹{upfront}</p>
              <small>
                Compatibility: {plan.compatibility.confidence?.replace("-", " ")} · overlap{" "}
                {formatDuration(combinationOverlapDays(basePlan, plan))} · base service{" "}
                {basePlan.validity.label}
              </small>
            </div>
          </div>
        )}

        {basePlan && benchmark && priority && (
          <div className="benchmark-box">
            <BadgeCheck size={18} />
            <div>
              <strong>{priorityMeta[priority].title} advantage</strong>
              <p>
                {advantageReason(
                  {
                    base: basePlan,
                    addon: plan,
                    benchmark,
                    delta:
                      priority === "upfront"
                        ? benchmark.price - upfront
                        : priority === "data"
                          ? (data ?? 0) - (finiteDataGb(benchmark) ?? 0)
                          : (normalizedCost(benchmark, "day") ?? 0) -
                            (combinationNormalizedCost(basePlan, plan, "day") ?? 0),
                  },
                  priority,
                  period,
                )}
              </p>
              <small>Compared with ₹{benchmark.price} · {planLabel(benchmark)}</small>
            </div>
          </div>
        )}

        <div className="drawer-metric-grid">
          <div><small>REAL COST</small><strong>{cost ? decimalCurrency.format(cost) : "Not defined"}</strong><span>/ {periodLabels[period]}</span></div>
          <div><small>DATA VALUE</small><strong>{dataValue ? decimalCurrency.format(dataValue) : "N/A"}</strong><span>{dataValue ? "/ combined finite GB" : "Unlimited or uncertain"}</span></div>
          <div><small>HIGH-SPEED DATA</small><strong>{data === null ? formatData(plan) : formatGb(data)}</strong><span>{basePlan ? "Base + add-on total" : plan.true5g ? "Unlimited 5G eligible" : "Finite allowance"}</span></div>
          <div><small>VALIDITY</small><strong>{basePlan ? basePlan.validity.label : plan.validity.label}</strong><span>{basePlan ? `Add-on: ${plan.validity.label}` : plan.validity.kind.replace("-", " ")}</span></div>
        </div>

        <DrawerSection title="Catches and conditions" icon={ShieldAlert}>
          {catches.length ? (
            <div className="catch-list">
              {catches.map((item, index) => {
                const meta = severityMeta[item.severity];
                const Icon = meta.icon;
                return (
                  <div className={`catch-item ${meta.className}`} key={`${item.text}-${index}`}>
                    <Icon size={17} />
                    <div>
                      <strong>
                        {item.source ? `${item.source} · ` : ""}
                        {meta.label}
                      </strong>
                      <p>{item.text}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="drawer-empty"><Check size={16} /> No special catch detected in supplied materials.</p>
          )}
        </DrawerSection>

        <DrawerSection title="Included subscriptions" icon={Sparkles}>
          {subscriptions.length ? (
            <div className="subscription-list">
              {subscriptions.map((subscription) => (
                <span key={subscription}>{subscription}</span>
              ))}
            </div>
          ) : (
            <p className="drawer-empty">No subscription benefit stated.</p>
          )}
          <p className="section-note">No cash value assigned. Access method and continuity conditions remain catches above.</p>
        </DrawerSection>

        <DrawerSection title={basePlan ? "Add-on source facts" : "Source facts"} icon={Database}>
          <div className="source-facts">
            {plan.details.map((detail) => (
              <div key={detail.label}><span>{detail.label}</span><strong>{detail.value}</strong></div>
            ))}
          </div>
          {plan.data.conflict && (
            <div className="conflict-box"><AlertTriangle size={17} /> {plan.data.conflict}</div>
          )}
          {plan.regulatoryFacts.length > 0 && (
            <div className="regulatory-box">
              <strong><BadgeCheck size={16} /> Regulatory document · April 30, 2026</strong>
              {plan.regulatoryFacts.map((fact) => <p key={fact}>{fact}</p>)}
            </div>
          )}
          <p className="section-note">
            Facts labeled from Jio catalog snapshot. Cost classifications and catch severity are stated inferences.
          </p>
        </DrawerSection>

        <a
          className="verify-button"
          href="https://www.jio.com/selfcare/plans/mobility/prepaid-plans-list/"
          target="_blank"
          rel="noreferrer"
        >
          Verify on Jio before recharge <ExternalLink size={16} />
        </a>
      </aside>
    </div>
  );
}

function DrawerSection({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon: typeof ShieldAlert;
  children: React.ReactNode;
}) {
  return (
    <section className="drawer-section">
      <h3><Icon size={18} /> {title}</h3>
      {children}
    </section>
  );
}

export default App;
