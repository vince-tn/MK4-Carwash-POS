import { payWeek } from "./payroll.js";
import { scheduleFor } from "./terms.js";

/*
 * The Vale / Cash Advance report (client, 2026-12-14): one line per person
 * for a pay week, with what comes off their pay on its payday, what they
 * have paid so far and what is left. Secretaries have no payslip, so this is
 * how the office keeps track of theirs; it covers workers too.
 *
 * It works from the same paydays and skips as the payslips (lib/terms), so
 * the two always agree. Only forms that are open that week count: approved
 * ones with something due that payday, skipped that payday or still to pay
 * after it, and pending ones (waiting for approval, so nothing comes off
 * yet). Forms dated after the week, rejected ones and ones paid off before
 * it are left out.
 */

const cents = (value) => Math.round((Number(value) || 0) * 100);

export function valeReport(requests, weekStart, roleOf = () => "") {
  const { end } = payWeek(weekStart);
  const people = new Map();

  for (const request of requests) {
    if (!request.workerId || request.requestDate > end || request.status === "rejected") continue;

    let line;

    if (request.status === "pending") {
      line = { request, pending: true, due: 0, skipped: false, paid: 0, left: cents(request.amount) };
    } else if (request.status === "approved") {
      const schedule = scheduleFor(request);
      const week = schedule.find((item) => item.weekStart === weekStart) || null;
      const paid = schedule
        .filter((item) => !item.skipped && item.weekStart <= weekStart)
        .reduce((sum, item) => sum + cents(item.amount), 0);
      const due = week && !week.skipped ? cents(week.amount) : 0;
      const left = cents(request.amount) - paid;

      if (!due && !left && !week?.skipped) continue;
      line = { request, pending: false, due, skipped: Boolean(week?.skipped), paid, left, week };
    } else {
      continue;
    }

    const person =
      people.get(request.workerId) ||
      {
        workerId: request.workerId,
        name: request.workerName,
        role: roleOf(request.workerId),
        vale: 0,
        cashAdvance: 0,
        paid: 0,
        left: 0,
        pending: 0,
        skipped: 0,
        forms: [],
      };

    if (line.pending) {
      person.pending += line.left;
    } else {
      if (request.kind === "vale") person.vale += line.due;
      else person.cashAdvance += line.due;
      person.paid += line.paid;
      person.left += line.left;
      if (line.skipped) person.skipped += 1;
    }

    person.forms.push(line);
    people.set(request.workerId, person);
  }

  return [...people.values()]
    .map((person) => ({
      ...person,
      vale: person.vale / 100,
      cashAdvance: person.cashAdvance / 100,
      total: (person.vale + person.cashAdvance) / 100,
      paid: person.paid / 100,
      left: person.left / 100,
      pending: person.pending / 100,
      forms: person.forms
        .map((line) => ({ ...line, due: line.due / 100, paid: line.paid / 100, left: line.left / 100 }))
        .sort((a, b) => a.request.requestDate.localeCompare(b.request.requestDate)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// The sums of the report's lines.
export function reportTotals(rows) {
  const sum = (field) => rows.reduce((total, row) => total + cents(row[field]), 0) / 100;
  return {
    vale: sum("vale"),
    cashAdvance: sum("cashAdvance"),
    total: sum("total"),
    paid: sum("paid"),
    left: sum("left"),
    pending: sum("pending"),
  };
}
