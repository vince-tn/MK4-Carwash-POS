import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPayslip, payslipsFor } from "./payroll.js";
import { deductionFor, maxPaydays, parts, progressOn, scheduleFor } from "./terms.js";

// 2026-11-16 is a Monday.
const terms = { fullPayMax: 500, minPercent: 10 };

test("terms: ₱500 or less in one payday; above it at least 10%, so up to 10 paydays", () => {
  assert.equal(maxPaydays(300, terms), 1);
  assert.equal(maxPaydays(500, terms), 1);
  assert.equal(maxPaydays(500.01, terms), 10);
  assert.equal(maxPaydays(2000, terms), 10);
  assert.equal(maxPaydays(10000, terms), 10);
  assert.equal(maxPaydays(2000, { fullPayMax: 500, minPercent: 25 }), 4);
  assert.equal(maxPaydays(2000, { fullPayMax: 500, minPercent: 30 }), 3, "30% → 3 paydays (3 × 30% covers it)");
  assert.equal(maxPaydays(2000, { fullPayMax: 3000, minPercent: 10 }), 1);
});

test("parts: equal, the last takes the centavos left", () => {
  assert.deepEqual(parts(2000, 4), [500, 500, 500, 500]);
  assert.deepEqual(parts(1000, 3), [333.33, 333.33, 333.34]);
  assert.deepEqual(parts(750, 1), [750]);
  assert.equal(parts(10000, 10).reduce((a, b) => a + b, 0), 10000);
});

const ca = (extra = {}) => ({
  id: "ca",
  workerId: "a",
  workerName: "Anjo",
  kind: "cash_advance",
  requestDate: "2026-11-18", // a Wednesday: its first payday is the week of 11-16
  amount: 2000,
  paydays: 4,
  skips: [],
  status: "approved",
  ...extra,
});

test("schedule: from the week of the form's date, one part a week", () => {
  const weeks = scheduleFor(ca());
  assert.deepEqual(
    weeks.map((w) => [w.weekStart, w.number, w.amount, w.balance]),
    [
      ["2026-11-16", 1, 500, 1500],
      ["2026-11-23", 2, 500, 1000],
      ["2026-11-30", 3, 500, 500],
      ["2026-12-07", 4, 500, 0],
    ]
  );
});

test("a skipped week takes nothing and the rest moves back a week", () => {
  const weeks = scheduleFor(ca({ skips: ["2026-11-23"] }));
  assert.deepEqual(
    weeks.map((w) => [w.weekStart, w.skipped, w.number, w.amount, w.balance]),
    [
      ["2026-11-16", false, 1, 500, 1500],
      ["2026-11-23", true, 2, 0, 1500],
      ["2026-11-30", false, 2, 500, 1000],
      ["2026-12-07", false, 3, 500, 500],
      ["2026-12-14", false, 4, 500, 0],
    ]
  );
  assert.equal(deductionFor(ca({ skips: ["2026-11-23"] }), "2026-12-21"), null, "paid off");
  assert.equal(deductionFor(ca(), "2026-11-09"), null, "not started");
  assert.equal(deductionFor(ca({ status: "pending" }), "2026-11-16"), null, "only approved forms");
});

test("progress: paydays passed (the Monday after each week)", () => {
  assert.deepEqual(
    [progressOn(ca(), "2026-11-22").paid, progressOn(ca(), "2026-11-23").paid, progressOn(ca(), "2026-11-23").balance],
    [0, 1, 1500]
  );
  assert.equal(progressOn(ca(), "2026-12-14").done, true);
});

const days = (start, commission) =>
  Array.from({ length: 7 }, (_, i) => ({
    day: `2026-11-${String(Number(start.slice(8)) + i).padStart(2, "0")}`,
    shopCars: 0,
    cars: i === 0 ? 1 : 0,
    commission: i === 0 ? commission : 0,
  }));

test("payslip: one part comes off; a form filed before 32 (one payday) comes off in full", () => {
  const slip = buildPayslip({
    start: "2026-11-23",
    settings: [],
    days: days("2026-11-23", 1000),
    requests: [
      ca(),
      { id: "v", kind: "vale", requestDate: "2026-11-24", amount: 300, status: "approved" }, // no paydays: 1
      { id: "old", kind: "vale", requestDate: "2026-11-17", amount: 300, status: "approved" }, // last week's
    ],
  });

  assert.deepEqual(
    slip.deductionLines.map((line) => [line.request.id, line.number, line.of, line.amount, line.balance]),
    [
      ["ca", 2, 4, 500, 1000],
      ["v", 1, 1, 300, 0],
    ]
  );
  assert.deepEqual([slip.cashAdvance, slip.vale, slip.deductions, slip.net, slip.short], [500, 300, 800, 200, false]);
});

test("payslip: a short week is flagged; skipping that payday clears it", () => {
  const base = { start: "2026-11-23", settings: [], days: days("2026-11-23", 300) };
  const short = buildPayslip({ ...base, requests: [ca()] });
  assert.deepEqual([short.net, short.short], [-200, true]);

  const skipped = buildPayslip({ ...base, requests: [ca({ skips: ["2026-11-23"] })] });
  assert.deepEqual([skipped.net, skipped.short, skipped.cashAdvance], [300, false, 0]);
  assert.equal(skipped.deductionLines[0].skipped, true, "still listed, as skipped");
});

test("everyone's payslips: a worker with a payday due shows even without work that week", () => {
  const slips = payslipsFor({
    orders: [],
    workers: [{ id: "a", name: "Anjo", status: "Inactive" }],
    settings: [],
    requests: [ca()],
    start: "2026-11-30",
  });

  assert.equal(slips.length, 1);
  assert.deepEqual([slips[0].cashAdvance, slips[0].net, slips[0].short], [500, -500, true]);
});
