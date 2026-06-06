import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = JSON.parse(fs.readFileSync(path.join(root, "plans.json"), "utf8"));

const INCLUDED_CATEGORIES = new Set([
  "Popular Plans",
  "True 5G Unlimited Plans",
  "True Unlimited Upgrade",
  "Youth & Gaming",
  "Entertainment Plans",
  "Annual Plans",
  "Data Packs",
  "Value",
]);

const EXCLUDED_IDS = new Set([
  "1031654", // BSNL ICR: MP and Chhattisgarh only
  "1031655",
]);

const regulatoryFacts = {
  "1019025": [
    "Regulatory voucher document confirms ₹319, calendar-month validity, 1.5 GB/day, unlimited domestic voice, and 100 SMS/day.",
    "Regulatory tariff availability is at least 180 days from enrolment; benefits require a ₹319 recharge each calendar month.",
  ],
  "1019050": [
    "Regulatory voucher document confirms ₹355, 30-day validity, 25 GB bulk data, unlimited domestic voice, and 100 SMS/day.",
    "Regulatory document states this voucher is available only to Jio Prime subscribers.",
  ],
};

const stripHtml = (value = "") =>
  value
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/li>/gi, ". ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const numeric = (value) => {
  const match = String(value ?? "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) : null;
};

const dataToGb = (value) => {
  const text = String(value ?? "");
  const match = text.match(/(\d+(?:\.\d+)?)\s*(GB|MB)/i);
  if (!match) return null;
  const amount = Number(match[1]);
  return match[2].toUpperCase() === "MB" ? amount / 1000 : amount;
};

const unique = (values) => [...new Set(values.filter(Boolean))];

const subscriptionAliases = [
  ["YouTube Premium", /youtube premium/i],
  ["Prime Video Mobile", /amazon (?:prime video|pvme)|prime video mobile/i],
  ["Netflix", /netflix/i],
  ["JioHotstar", /jiohotstar|hotstar/i],
  ["Sony LIV", /sony\s*liv/i],
  ["ZEE5", /zee5/i],
  ["Lionsgate Play", /lions?gate\s*play/i],
  ["Discovery+", /discovery\+/i],
  ["Sun NXT", /sun\s*nxt/i],
  ["FanCode", /fancode/i],
  ["JioSaavn Pro", /jiosaavn pro/i],
  ["JioGames", /jiogames?/i],
  ["Snapchat+", /snapchat\+/i],
  ["Google Gemini", /google gemini/i],
  ["Swiggy One", /swiggy one/i],
  ["JioTV", /jiotv/i],
  ["JioAICloud", /jio(?:ai)?cloud/i],
  ["Hoichoi", /hoichoi/i],
  ["Chaupal", /chaupal/i],
  ["Planet Marathi", /planet marathi/i],
  ["Tarang Plus", /tarang plus/i],
  ["Times Play", /times play/i],
];

const canonicalSubscription = (name) => {
  const alias = subscriptionAliases.find(([, pattern]) => pattern.test(name));
  return alias?.[0] ?? name.trim();
};

const catchSeverity = (text) => {
  if (/continuously|within 48 hours|another recharge|base plan validity|active base plan|requires? .*active/i.test(text)) {
    return "cost-changing";
  }
  if (
    /only (?:work|valid|applicable|available)|eligible subscribers|5g supported|family matching|subject to device/i.test(
      text,
    )
  ) {
    return "blocking";
  }
  if (/claim|coupon|redeem|activate|login|myjio|same jio number/i.test(text)) {
    return "benefit-risk";
  }
  return "limitation";
};

const shouldKeepCatch = (text) =>
  /64\s*Kbps|active (?:base )?plan|base plan validity|eligible|only|applicable|continuously|48 hours|claim|coupon|redeem|activate|login|same jio number|via JioTV|mobile edition|sports excluded|data benefits|FUP|5G supported|latched|family matching/i.test(
    text,
  );

const grouped = new Map();

for (const category of source.planCategories ?? []) {
  if (!INCLUDED_CATEGORIES.has(category.type)) continue;
  for (const subcategory of category.subCategories ?? []) {
    for (const plan of subcategory.plans ?? []) {
      if (EXCLUDED_IDS.has(plan.id)) continue;
      const current = grouped.get(plan.id) ?? {
        raw: plan,
        categories: [],
        subcategories: [],
      };
      current.categories.push(category.type);
      current.subcategories.push(subcategory.type);
      grouped.set(plan.id, current);
    }
  }
}

const plans = [...grouped.values()].map(({ raw, categories, subcategories }) => {
  const details = Object.fromEntries(
    (raw.misc?.details ?? []).map((item) => [item.header.toLowerCase(), item.value]),
  );
  const detailEntries = Object.entries(details).map(([key, value]) => ({
    label: key.replace(/\b\w/g, (char) => char.toUpperCase()),
    value,
  }));
  const detail = (pattern) =>
    Object.entries(details).find(([header]) => pattern.test(header))?.[1] ?? null;

  const validityText =
    detail(/pack validity|plan validity/) ?? raw.filterKeys?.validity ?? "Not stated";
  let validityKind = "fixed";
  let validityDays = null;
  let validityHours = null;
  if (/calendar/i.test(validityText)) {
    validityKind = "calendar";
  } else if (/active plan|base plan/i.test(validityText)) {
    validityKind = "active-plan";
  } else if (/hour/i.test(validityText)) {
    validityKind = "fixed";
    validityHours = numeric(validityText);
    validityDays = validityHours ? validityHours / 24 : null;
  } else {
    validityDays = numeric(validityText);
  }

  const highSpeedText = detail(/data at high speed|4g data/) ?? "";
  const totalDataText = detail(/total data/) ?? "";
  const dailyMatch = highSpeedText.match(/(\d+(?:\.\d+)?)\s*GB\s*\/\s*Day/i);
  const dailyDataGb = dailyMatch ? Number(dailyMatch[1]) : null;
  const extraMatch = highSpeedText.match(/\+\s*(\d+(?:\.\d+)?)\s*GB/i);
  const extraDataGb = extraMatch ? Number(extraMatch[1]) : 0;
  let totalDataGb = dataToGb(totalDataText);
  if (totalDataGb === null && !dailyDataGb) totalDataGb = dataToGb(highSpeedText);

  const voiceText = detail(/^voice$/) ?? "";
  const smsText = detail(/^sms$/) ?? "";
  const allText = [
    raw.description,
    ...(raw.misc?.notes ?? []),
    ...(raw.misc?.star ?? []),
    ...detailEntries.map((item) => `${item.label}: ${item.value}`),
  ]
    .map(stripHtml)
    .join(" ");

  const categoriesUnique = unique(categories);
  const subcategoriesUnique = unique(subcategories);
  const isUpgrade = categoriesUnique.includes("True Unlimited Upgrade");
  const dataOnly =
    /only data benefits/i.test(allText) ||
    (categoriesUnique.includes("Data Packs") && !/unlimited/i.test(voiceText));
  const kind = /unlimited/i.test(voiceText) && !isUpgrade && !dataOnly ? "standalone" : "addon";
  const usageModel =
    kind === "standalone" && !dailyDataGb && !totalDataGb
      ? "voice-only"
      : dailyDataGb
        ? "daily"
        : "bulk";

  const subscriptions = unique([
    ...(raw.misc?.subscriptions ?? []).map((item) => canonicalSubscription(item.title)),
    ...subscriptionAliases.filter(([, pattern]) => pattern.test(allText)).map(([name]) => name),
  ]).sort();

  const catchTexts = unique(
    [...(raw.misc?.notes ?? []), ...(raw.misc?.star ?? [])]
      .map(stripHtml)
      .filter(shouldKeepCatch),
  );
  if (kind === "addon" && !catchTexts.some((item) => /active (?:base )?plan/i.test(item))) {
    catchTexts.unshift(
      "Requires an active standalone prepaid plan under Jio's general STV eligibility rule.",
    );
  }

  const catches = catchTexts.map((text) => ({
    severity: catchSeverity(text),
    text,
  }));

  let dataConflict = null;
  if (dailyDataGb && validityDays && totalDataGb !== null) {
    const expected = dailyDataGb * validityDays + extraDataGb;
    if (Math.abs(expected - totalDataGb) > 0.11) {
      dataConflict = `Daily quota implies ${expected} GB, while stated total is ${totalDataGb} GB.`;
    }
  }

  const true5g =
    /\btrue5g\b/i.test(raw.filterKeys?.ott ?? "") ||
    /unlimited 5g/i.test(raw.description ?? "") ||
    detail(/^5g data$/) === "Unlimited";

  const regulatory = regulatoryFacts[raw.id] ?? [];

  return {
    id: raw.id,
    name: raw.planName,
    price: Number(raw.amount),
    kind,
    usageModel,
    categories: categoriesUnique,
    subcategories: subcategoriesUnique,
    validity: {
      kind: validityKind,
      label: validityText,
      days: validityDays,
      hours: validityHours,
    },
    data: {
      dailyGb: dailyDataGb,
      totalGb: totalDataGb,
      extraGb: extraDataGb,
      highSpeedLabel: highSpeedText || null,
      conflict: dataConflict,
    },
    voice: voiceText || null,
    sms: smsText || null,
    true5g,
    subscriptions,
    catches,
    compatibility: {
      confidence: isUpgrade ? "explicit" : kind === "addon" ? "general-rule" : null,
      rule: isUpgrade
        ? stripHtml((raw.misc?.notes ?? []).join(" "))
        : kind === "addon"
          ? "Active standalone prepaid plan required; Jio states STVs are available with all plans unless specified otherwise."
          : null,
    },
    details: detailEntries,
    description: stripHtml(raw.description),
    regulatoryFacts: regulatory,
    provenance: {
      catalog: true,
      regulatoryDocument: regulatory.length > 0,
      inferred: true,
    },
  };
});

plans.sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));

const output = {
  meta: {
    uniqueVouchers: plans.length,
    regulatoryDocumentDate: "2026-04-30",
    excludedFamilies: [
      "International roaming, ISD, in-flight, and international Wi-Fi calling",
      "4G feature-phone plans and add-ons",
      "BSNL regional ICR plans",
      "JioSaavn-only subscriptions",
      "Top-up vouchers",
      "JioLink vouchers",
    ],
  },
  plans,
};

const outputPath = path.join(root, "src", "data", "plans.generated.json");
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`);

const counts = plans.reduce((acc, plan) => {
  acc[plan.kind] = (acc[plan.kind] ?? 0) + 1;
  return acc;
}, {});
console.log(`Generated ${plans.length} vouchers: ${JSON.stringify(counts)}`);
