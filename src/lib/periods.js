import { addDays, payWeek } from "./payroll.js";

// The Day / Week / Month tabs in Sales Records. A period is a kind and any
// day inside it; the week runs Monday to Sunday, the same as the pay week.

export const PERIODS = [
  { value: "all", label: "All" },
  { value: "day", label: "Per Day" },
  { value: "week", label: "Per Week" },
  { value: "month", label: "Per Month" },
];

function monthEnd(month) {
  const [year, number] = month.split("-").map(Number);
  // Day 0 of the next month is the last day of this one.
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, "0")}`;
}

// First and last day (YYYY-MM-DD, both included) of the period holding day.
// "all" has no range.
export function periodRange(kind, day) {
  if (kind === "day") return { from: day, to: day };
  if (kind === "week") {
    const { start, end } = payWeek(day);
    return { from: start, to: end };
  }
  if (kind === "month") {
    const month = day.slice(0, 7);
    return { from: `${month}-01`, to: monthEnd(month) };
  }
  return { from: "", to: "" };
}

// A day in the period before (step -1) or after (step 1) the one holding day.
export function stepPeriod(kind, day, step) {
  if (kind === "day") return addDays(day, step);
  if (kind === "week") return addDays(payWeek(day).start, 7 * step);
  if (kind === "month") {
    const [year, month] = day.slice(0, 7).split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1 + step, 1));
    return date.toISOString().slice(0, 10);
  }
  return day;
}

function shortDate(day, withYear = true) {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-PH", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
  });
}

// "Thu, Dec 17, 2026", "Dec 14 – Dec 20, 2026" or "December 2026".
export function periodLabel(kind, day) {
  if (kind === "day") {
    const weekday = new Date(`${day}T00:00:00Z`).toLocaleDateString("en-PH", {
      timeZone: "UTC",
      weekday: "short",
    });
    return `${weekday}, ${shortDate(day)}`;
  }
  if (kind === "week") {
    const { from, to } = periodRange("week", day);
    const sameYear = from.slice(0, 4) === to.slice(0, 4);
    return `${shortDate(from, !sameYear)} – ${shortDate(to)}`;
  }
  if (kind === "month") {
    return new Date(`${day.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-PH", {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
    });
  }
  return "All time";
}

// Whether the period holding day is the one holding today or later, so Next
// stops at the present.
export function isCurrentOrLater(kind, day, today) {
  return periodRange(kind, day).to >= today;
}
