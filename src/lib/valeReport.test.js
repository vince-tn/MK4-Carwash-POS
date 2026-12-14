import { test } from "node:test";
import assert from "node:assert/strict";
import { reportTotals, valeReport } from "./valeReport.js";

// 2026-11-16 is a Monday.
const form = (extra = {}) => ({
  id: "f",
  workerId: "m",
  workerName: "Mae",
  kind: "cash_advance",
  requestDate: "2026-11-18",
  amount: 2000,
  paydays: 4,
  skips: [],
  status: "approved",
  ...extra,
});

const roles = { m: "Secretary", a: "Worker" };
const roleOf = (id) => roles[id] || "";

test("report: what comes off this payday, paid so far and what is left", () => {
  const [mae] = valeReport([form()], "2026-11-23", roleOf);

  assert.equal(mae.name, "Mae");
  assert.equal(mae.role, "Secretary");
  assert.equal(mae.cashAdvance, 500);
  assert.equal(mae.vale, 0);
  assert.equal(mae.total, 500);
  assert.equal(mae.paid, 1000, "two paydays by the end of this one");
  assert.equal(mae.left, 1000);
});

test("report: before the form's week it is not there; after it is paid off it is gone", () => {
  assert.deepEqual(valeReport([form()], "2026-11-09", roleOf), []);
  assert.equal(valeReport([form()], "2026-12-07", roleOf)[0].left, 0, "the last payday still shows");
  assert.deepEqual(valeReport([form()], "2026-12-14", roleOf), []);
});

test("report: a skipped payday takes nothing and is counted", () => {
  const [mae] = valeReport([form({ skips: ["2026-11-23"] })], "2026-11-23", roleOf);

  assert.equal(mae.total, 0);
  assert.equal(mae.skipped, 1);
  assert.equal(mae.paid, 500);
  assert.equal(mae.left, 1500);
});

test("report: pending forms are listed apart; rejected ones are left out", () => {
  const rows = valeReport(
    [
      form({ id: "p", kind: "vale", amount: 300, paydays: 1, status: "pending" }),
      form({ id: "r", status: "rejected" }),
    ],
    "2026-11-16",
    roleOf
  );

  assert.equal(rows.length, 1);
  assert.equal(rows[0].pending, 300);
  assert.equal(rows[0].total, 0);
  assert.equal(rows[0].left, 0);
});

test("report: one line per person, by name, with totals", () => {
  const rows = valeReport(
    [
      form(),
      form({ id: "v", kind: "vale", amount: 400, paydays: 1, requestDate: "2026-11-24" }),
      form({ id: "w", workerId: "a", workerName: "Anjo", kind: "vale", amount: 1000, paydays: 2, requestDate: "2026-11-23" }),
    ],
    "2026-11-23",
    roleOf
  );

  assert.deepEqual(rows.map((row) => row.name), ["Anjo", "Mae"]);
  assert.equal(rows[1].vale, 400);
  assert.equal(rows[1].cashAdvance, 500);
  assert.equal(rows[1].forms.length, 2);

  const totals = reportTotals(rows);
  assert.equal(totals.total, 1400);
  assert.equal(totals.left, 1000 + 500);
});
