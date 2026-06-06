export type CatchSeverity = "blocking" | "cost-changing" | "benefit-risk" | "limitation";
export type PlanKind = "standalone" | "addon";
export type UsageModel = "daily" | "bulk" | "voice-only";
export type ValidityKind = "fixed" | "calendar" | "active-plan";

export interface PlanCatch {
  severity: CatchSeverity;
  text: string;
}

export interface Plan {
  id: string;
  name: string;
  price: number;
  kind: PlanKind;
  usageModel: UsageModel;
  categories: string[];
  subcategories: string[];
  validity: {
    kind: ValidityKind;
    label: string;
    days: number | null;
    hours: number | null;
  };
  data: {
    dailyGb: number | null;
    totalGb: number | null;
    extraGb: number;
    highSpeedLabel: string | null;
    conflict: string | null;
  };
  voice: string | null;
  sms: string | null;
  true5g: boolean;
  subscriptions: string[];
  catches: PlanCatch[];
  compatibility: {
    confidence: "explicit" | "general-rule" | null;
    rule: string | null;
  };
  details: Array<{ label: string; value: string }>;
  description: string;
  regulatoryFacts: string[];
  provenance: {
    catalog: boolean;
    regulatoryDocument: boolean;
    inferred: boolean;
  };
}

export interface PlanDataset {
  meta: {
    uniqueVouchers: number;
    regulatoryDocumentDate: string;
    excludedFamilies: string[];
  };
  plans: Plan[];
}

export type CostPeriod = "day" | "week" | "month" | "year";
export type OttMode = "required" | "nice" | "ignore";
export type ValuePriority = "ongoing" | "upfront" | "data";
