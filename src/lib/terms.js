/*
 * Vale and Cash Advance paid back over several paydays (client, 2026-12-07;
 * supabase/32).
 *
 * Whoever files a form chooses how many paydays to pay it back over, within
 * the shop's terms: an amount at or below fullPayMax is paid in one payday;
 * above it, each payday takes at least minPercent of the amount (10% → at
 * most 10 paydays). The first payday is the one for the week the form is
 * dated. Each takes an equal part, the last any centavos left over. A
 * skipped week takes nothing, and the part moves on to the next week, so the
 * schedule ends one week later. Nothing is stored per week: the schedule is
 * worked out here from the form, the same way for the office and the worker.
 *
 * Weeks are named by their Monday, as YYYY-MM-DD.
 */

import { addDays, payWeek } from "./payroll.js";

export const DEFAULT_TERMS = { fullPayMax: 500, minPercent: 10 };

const cents = (value) => Math.round((Number(value) || 0) * 100);

// The most paydays an amount can be paid over (as public.max_paydays).
export function maxPaydays(amount, terms = DEFAULT_TERMS) {
  const value = Number(amount) || 0;
  const fullPayMax = Number(terms?.fullPayMax ?? DEFAULT_TERMS.fullPayMax);
  const minPercent = Number(terms?.minPercent) || DEFAULT_TERMS.minPercent;

  if (value <= fullPayMax) return 1;
  return Math.max(1, Math.floor(100 / minPercent + 1e-6));
}

// Each payday's part, in pesos: equal parts, the last with what is left.
export function parts(amount, paydays) {
  const count = Math.max(1, Math.round(Number(paydays) || 1));
  const total = cents(amount);
  const each = Math.floor(total / count);

  return Array.from({ length: count }, (_, i) => (i === count - 1 ? total - each * (count - 1) : each) / 100);
}

/*
 * The form's paydays, week by week:
 *   [{ weekStart, skipped, number, of, amount, balance }]
 * A skipped week has amount 0 and the number of the payday it pushed back.
 * balance is what is left after that week.
 */
export function scheduleFor(request) {
  const amounts = parts(request.amount, request.paydays);
  const skips = new Set(request.skips || []);
  const first = payWeek(request.requestDate).start;
  const weeks = [];
  let balance = cents(request.amount);
  let number = 0;

  for (let week = first; number < amounts.length; week = addDays(week, 7)) {
    if (skips.has(week)) {
      weeks.push({ weekStart: week, skipped: true, number: number + 1, of: amounts.length, amount: 0, balance: balance / 100 });
      continue;
    }

    balance -= cents(amounts[number]);
    number += 1;
    weeks.push({ weekStart: week, skipped: false, number, of: amounts.length, amount: amounts[number - 1], balance: balance / 100 });
  }

  return weeks;
}

// What an approved form takes off the payday for the week starting weekStart,
// or null when it takes nothing that week (not started, or paid off).
export function deductionFor(request, weekStart) {
  if (request.status !== "approved") return null;
  return scheduleFor(request).find((week) => week.weekStart === weekStart) || null;
}

// How far along a form is on a day: paydays already passed (a week's payday
// is the Monday after it), and what is left.
export function progressOn(request, day) {
  const schedule = scheduleFor(request);
  const passed = schedule.filter((week) => !week.skipped && addDays(week.weekStart, 7) <= day);
  const last = passed[passed.length - 1];

  return {
    paid: passed.length,
    of: schedule.length ? schedule[schedule.length - 1].of : 1,
    balance: last ? last.balance : Number(request.amount) || 0,
    done: Boolean(last && last.balance === 0),
    lastPayday: schedule.length ? addDays(schedule[schedule.length - 1].weekStart, 7) : null,
  };
}
