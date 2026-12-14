import { creditsOf } from "./credits.js";
import { deductionFor } from "./terms.js";

/*
 * Weekly payslips and the daily quota bonus (client revision, 2026-11-13;
 * supabase/26-28). An estimate, not a payroll system:
 *
 *   pay week   Monday to Sunday, paid the following Monday
 *   commission what the worker earned on the cars they worked on (credits)
 *   bonus      for each day the shop reached its car quota and the worker
 *              worked on at least one car, that day's bonus
 *   deductions what approved Vale and Cash Advance take off this payday: in
 *              full, or one part when paid over several paydays, unless the
 *              office skipped this payday for it (lib/terms, supabase/32)
 *
 * Admins and secretaries build it from the sales on screen (payslipsFor); a
 * worker on their own login gets the same figures from my_pay_week (28) and
 * payslipFromWeek. Both end in buildPayslip, so the two never disagree.
 * Dates are YYYY-MM-DD strings throughout, worked out in UTC so a device's
 * time zone cannot shift a day.
 */

const round2 = (value) => Math.round(value * 100) / 100;

// A YYYY-MM-DD day. Anything after the date is dropped: the database can
// send a day as "2026-12-06T00:00:00+00:00", and read whole that is no date
// at all, so a Saturday stopped counting as a weekend (worker's own payslip,
// fixed 2026-12-14).
export function dayOnly(day) {
  return String(day ?? "").slice(0, 10);
}

function toDate(day) {
  return new Date(`${dayOnly(day)}T00:00:00Z`);
}

export function addDays(day, count) {
  const date = toDate(day);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

export function isWeekend(day) {
  const weekday = toDate(day).getUTCDay();
  return weekday === 0 || weekday === 6;
}

// The pay week holding a day: its Monday, its Sunday, and the payday.
export function payWeek(day) {
  const weekday = toDate(day).getUTCDay();
  const start = addDays(day, -((weekday + 6) % 7));
  return { start, end: addDays(start, 6), payday: addDays(start, 7) };
}

export function weekDays(start) {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export const DEFAULT_QUOTA = {
  effectiveFrom: "2000-01-01",
  weekdayQuota: 60,
  weekendQuota: 80,
  weekdayBonus: 150,
  weekendBonus: 150,
};

// The quota rule in force on a day: the latest effective on or before it.
export function quotaFor(when, settings = []) {
  const day = dayOnly(when);
  const rule =
    [...settings]
      .filter((item) => item.effectiveFrom <= day)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] || DEFAULT_QUOTA;
  const weekend = isWeekend(day);

  return {
    weekend,
    quota: Number(weekend ? rule.weekendQuota : rule.weekdayQuota) || 0,
    bonus: Number(weekend ? rule.weekendBonus : rule.weekdayBonus) || 0,
    rule,
  };
}

/*
 * Each day of a week from the sales: the shop's cars, whether the quota was
 * reached, and per worker their cars and commission. Archived sales are
 * never passed in (the app keeps them out of every list).
 */
/*
 * What a credit was for, as the payslip lists it (and as my_pay_week, 31,
 * names it): "Premium Wash - Medium" with its package detail, an add-on by
 * name, or "Flat per car". An add-on counts by its quantity.
 */
const KIND_ORDER = { service: 1, addon: 2, sale: 3 };

/*
 * A service as the shop's own sheet writes it (client, 2026-12-07): the
 * category and a short size, "Premium Wash L". A size that only repeats the
 * category ("Motor Wash" / "Motorwash") is left off; a size not listed here
 * is kept as typed.
 */
const SIZE_SHORT = {
  "extra small": "XS",
  xs: "XS",
  "xs & small": "XS & S",
  small: "S",
  medium: "M",
  large: "L",
  xlarge: "XL",
  "x-large": "XL",
  "extra large": "XL",
  xl: "XL",
  xxl: "XXL",
};

const squash = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

export function serviceLabel(category, size) {
  const name = String(category || "").trim() || "Service";
  const sized = String(size || "").trim();
  if (!sized || squash(sized) === squash(name)) return name;
  return `${name} ${SIZE_SHORT[sized.toLowerCase().replace(/\s+/g, " ")] || sized}`;
}

// my_pay_week (31) names a service "Category - Size"; the payslip shows it
// the same way as the office's copy.
export function serviceLabelFromDb(label) {
  const at = String(label || "").lastIndexOf(" - ");
  return at < 0 ? String(label || "") : serviceLabel(label.slice(0, at), label.slice(at + 3));
}

function lineFor(order, credit) {
  const trim = (value) => String(value || "").trim();

  if (credit.kind === "service") {
    const service = (order.services || []).find(
      (item, i) => (item.id || `service-${i}`) === credit.serviceId
    );
    return {
      kind: "service",
      label: serviceLabel(service?.category, service?.size),
      process: credit.process || "",
      count: 1,
    };
  }

  if (credit.kind === "addon") {
    const line = (order.addOnLines || []).find(
      (item, i) => (item.id || `addon-${i}`) === credit.addOnId
    );
    return { kind: "addon", label: trim(line?.name) || "Add-on", process: "", count: Number(line?.qty) || 1 };
  }

  return { kind: "sale", label: "Flat per car", process: "", count: 1 };
}

// The lines, in the order the payslip shows them: services, add-ons, flat
// amounts, each by name.
export function sortLines(lines) {
  return [...lines].sort(
    (a, b) =>
      (KIND_ORDER[a.kind] || 9) - (KIND_ORDER[b.kind] || 9) ||
      a.label.localeCompare(b.label) ||
      a.process.localeCompare(b.process)
  );
}

export function weekFromOrders(orders, start) {
  const days = new Map(weekDays(start).map((day) => [day, { day, shopCars: 0, workers: new Map() }]));

  for (const order of orders) {
    const entry = days.get(order.date);
    if (!entry) continue;

    entry.shopCars += 1;
    const seen = new Set();

    for (const credit of creditsOf(order)) {
      if (!credit.workerId) continue;

      const mine = entry.workers.get(credit.workerId) || {
        name: credit.workerName || "",
        cars: 0,
        commission: 0,
        lines: [],
      };
      if (!seen.has(credit.workerId)) {
        mine.cars += 1;
        seen.add(credit.workerId);
      }
      mine.commission += Number(credit.commission) || 0;
      mine.lines.push({ ...lineFor(order, credit), commission: Number(credit.commission) || 0 });
      entry.workers.set(credit.workerId, mine);
    }
  }

  return [...days.values()];
}

/*
 * One worker's payslip from their week:
 *   days      [{ day, shopCars, cars, commission }] for the 7 days
 *   settings  the quota rules
 *   requests  their Vale / Cash Advance forms ({ kind, requestDate, amount,
 *             status, paydays, skips })
 *   lines     what they did ({ kind, label, process, count, commission }),
 *             any number per service: added up by service here
 */
export function buildPayslip({ start, days, settings, requests = [], lines: done = [] }) {
  const week = payWeek(start);
  const inWeek = requests.filter((item) => item.requestDate >= week.start && item.requestDate <= week.end);
  const pending = inWeek.filter((item) => item.status === "pending");
  // Every approved form with a payday this week, skipped or not.
  const deductionLines = requests
    .map((request) => ({ request, due: deductionFor(request, week.start) }))
    .filter((line) => line.due)
    .sort((a, b) => a.request.requestDate.localeCompare(b.request.requestDate))
    .map(({ request, due }) => ({ ...due, request }));
  const approved = deductionLines.map((line) => line.request);

  const lines = days.map((day) => {
    const quota = quotaFor(day.day, settings);
    const reached = quota.quota > 0 && day.shopCars >= quota.quota;
    const bonus = reached && day.cars > 0 ? quota.bonus : 0;

    return {
      day: day.day,
      weekend: quota.weekend,
      shopCars: day.shopCars,
      quota: quota.quota,
      reached,
      cars: day.cars,
      commission: round2(day.commission),
      bonus,
    };
  });

  const sum = (list, field) => round2(list.reduce((total, item) => total + (Number(item[field]) || 0), 0));
  const commission = sum(lines, "commission");
  const bonus = sum(lines, "bonus");
  const vale = sum(deductionLines.filter((line) => line.request.kind === "vale"), "amount");
  const cashAdvance = sum(deductionLines.filter((line) => line.request.kind === "cash_advance"), "amount");

  // The breakdown, as the shop's own sheet lists it (client, 2026-12-07).
  const byLine = new Map();
  for (const line of done) {
    const key = `${line.kind}|${line.label}|${line.process || ""}`;
    const entry = byLine.get(key) || { kind: line.kind, label: line.label, process: line.process || "", count: 0, commission: 0 };
    entry.count += Number(line.count) || 0;
    entry.commission += Number(line.commission) || 0;
    byLine.set(key, entry);
  }
  const breakdown = sortLines([...byLine.values()]).map((line) => ({ ...line, commission: round2(line.commission) }));

  return {
    ...week,
    days: lines,
    breakdown,
    // The worker's total on the sheet: services done. Add-ons are listed
    // apart, so a car with a wash and a Machine is not counted twice.
    breakdownCount: breakdown.filter((line) => line.kind === "service").reduce((total, line) => total + line.count, 0),
    breakdownCommission: round2(breakdown.reduce((total, line) => total + line.commission, 0)),
    cars: lines.reduce((total, day) => total + day.cars, 0),
    commission,
    bonus,
    bonusDays: lines.filter((day) => day.bonus > 0).length,
    gross: round2(commission + bonus),
    vale,
    cashAdvance,
    deductions: round2(vale + cashAdvance),
    net: round2(commission + bonus - vale - cashAdvance),
    // Pay does not cover what comes off: the office decides (skip a payday).
    short: round2(commission + bonus - vale - cashAdvance) < 0,
    deductionLines,
    approved,
    pending,
  };
}

/*
 * Every worker's payslip for a week, for admins and secretaries: anyone who
 * is active, worked that week, has a form dated in it, or has a payday due.
 */
export function payslipsFor({ orders, workers, settings, requests, start }) {
  const week = weekFromOrders(orders, start);
  const { end } = payWeek(start);

  const ids = new Set(
    workers.filter((worker) => worker.status === "Active").map((worker) => worker.id)
  );
  for (const day of week) for (const id of day.workers.keys()) ids.add(id);
  for (const request of requests) {
    if (!request.workerId) continue;
    if ((request.requestDate >= start && request.requestDate <= end) || deductionFor(request, start)) {
      ids.add(request.workerId);
    }
  }

  const byId = new Map(workers.map((worker) => [worker.id, worker]));

  return [...ids]
    .map((id) => {
      const worker = byId.get(id);

      return {
        workerId: id,
        name:
          worker?.name ||
          week.map((day) => day.workers.get(id)?.name).find(Boolean) ||
          requests.find((request) => request.workerId === id)?.workerName ||
          "Unknown",
        status: worker?.status || "",
        ...buildPayslip({
          start,
          settings,
          requests: requests.filter((request) => request.workerId === id),
          days: week.map((day) => ({
            day: day.day,
            shopCars: day.shopCars,
            cars: day.workers.get(id)?.cars || 0,
            commission: day.workers.get(id)?.commission || 0,
          })),
          lines: week.flatMap((day) => day.workers.get(id)?.lines || []),
        }),
      };
    })
    .filter((slip) => slip.status === "Active" || slip.cars > 0 || slip.approved.length || slip.pending.length)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// A worker's own payslip from my_pay_week (supabase/28, 31), already mapped.
export function payslipFromWeek(week) {
  return buildPayslip({
    start: week.start,
    settings: week.quotaSettings,
    requests: week.requests,
    lines: (week.lines || []).map((line) =>
      line.kind === "service" ? { ...line, label: serviceLabelFromDb(line.label) } : line
    ),
    days: week.days.map((day) => ({
      day: dayOnly(day.date),
      shopCars: day.shopCars,
      cars: day.cars,
      commission: day.commission,
    })),
  });
}
