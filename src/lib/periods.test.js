import { test } from "node:test";
import assert from "node:assert/strict";
import { isCurrentOrLater, periodLabel, periodRange, stepPeriod } from "./periods.js";

// 2026-12-17 is a Thursday; its week runs Monday 12-14 to Sunday 12-20.

test("a day is just that day", () => {
  assert.deepEqual(periodRange("day", "2026-12-17"), { from: "2026-12-17", to: "2026-12-17" });
});

test("a week runs Monday to Sunday, like the pay week", () => {
  assert.deepEqual(periodRange("week", "2026-12-17"), { from: "2026-12-14", to: "2026-12-20" });
  assert.deepEqual(periodRange("week", "2026-12-20"), { from: "2026-12-14", to: "2026-12-20" });
  assert.deepEqual(periodRange("week", "2026-12-14"), { from: "2026-12-14", to: "2026-12-20" });
});

test("a month runs from the 1st to its own last day", () => {
  assert.deepEqual(periodRange("month", "2026-12-17"), { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(periodRange("month", "2026-02-10"), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(periodRange("month", "2028-02-10"), { from: "2028-02-01", to: "2028-02-29" });
  assert.deepEqual(periodRange("month", "2026-11-30"), { from: "2026-11-01", to: "2026-11-30" });
});

test("all has no range", () => {
  assert.deepEqual(periodRange("all", "2026-12-17"), { from: "", to: "" });
});

test("previous and next move a whole period, across months and years", () => {
  assert.equal(stepPeriod("day", "2026-12-01", -1), "2026-11-30");
  assert.equal(stepPeriod("week", "2026-12-17", -1), "2026-12-07");
  assert.equal(stepPeriod("week", "2026-12-31", 1), "2027-01-04");
  assert.equal(stepPeriod("month", "2026-12-17", 1), "2027-01-01");
  assert.equal(stepPeriod("month", "2026-01-31", -1), "2025-12-01");
  assert.equal(stepPeriod("month", "2026-03-31", -1), "2026-02-01");
});

test("labels read as a day, a week and a month", () => {
  assert.equal(periodLabel("day", "2026-12-17"), "Thu, Dec 17, 2026");
  assert.equal(periodLabel("week", "2026-12-17"), "Dec 14 – Dec 20, 2026");
  assert.equal(periodLabel("week", "2026-12-31"), "Dec 28, 2026 – Jan 3, 2027");
  assert.equal(periodLabel("month", "2026-12-17"), "December 2026");
});

test("Next stops at the period holding today", () => {
  assert.equal(isCurrentOrLater("day", "2026-12-16", "2026-12-17"), false);
  assert.equal(isCurrentOrLater("day", "2026-12-17", "2026-12-17"), true);
  assert.equal(isCurrentOrLater("week", "2026-12-14", "2026-12-17"), true);
  assert.equal(isCurrentOrLater("month", "2026-11-17", "2026-12-17"), false);
});
