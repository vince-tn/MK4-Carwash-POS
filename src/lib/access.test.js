import { test } from "node:test";
import assert from "node:assert/strict";
import { accessFor, isSalesWorker, isStarterAccount } from "./access.js";

const legacy = { installed: false, role: null };
const role = (name) => ({ installed: true, role: name });

test("each role opens exactly the pages the client specified", () => {
  const cases = [
    ["still checking", null, false, [], null],
    ["before roles, signed out", legacy, false, ["form", "login"], "form"],
    ["before roles, signed in", legacy, true, ["form", "dashboard", "records", "workers", "services"], "dashboard"],
    ["signed out", role(null), false, ["login"], "login"],
    ["admin", role("admin"), true, ["dashboard", "records", "commissions", "workers", "logins", "services", "requests", "payslips", "quota"], "dashboard"],
    ["secretary", role("secretary"), true, ["form", "records", "commissions", "workers", "requests", "payslips"], "records"],
    ["shared worker login", { ...role("worker"), shared: true }, true, ["requests"], "requests"],
    ["a worker's own login", { ...role("worker"), shared: false }, true, ["payslips", "requests"], "payslips"],
    ["login with no active employee", role(null), true, [], null],
  ];

  for (const [name, access, signedIn, pages, home] of cases) {
    const can = accessFor(access, signedIn);
    assert.deepEqual(can.pages, pages, `${name}: pages`);
    assert.equal(can.home, home, `${name}: home page`);
  }
});

test("each role loads and edits only what it can open", () => {
  assert.equal(accessFor(role("admin"), true).pages.includes("form"), false);
  assert.equal(accessFor(role("worker"), true).loadOrders, false);
  assert.equal(accessFor(role("worker"), true).pages.includes("form"), false, "workers record no sales");
  assert.equal(accessFor(role("worker"), true).loadPricing, false);
  assert.equal(accessFor(role("worker"), true).loadWorkers, "mine");
  assert.equal(accessFor(role("worker"), true).seed, false);
  assert.equal(accessFor(role("secretary"), true).editPricing, false);
  assert.equal(accessFor(role("secretary"), true).manageAdmins, false);
  assert.equal(accessFor(role("secretary"), true).editCommission, true);
  assert.equal(accessFor(role("secretary"), true).loadPricing, true);
  assert.equal(accessFor(role("secretary"), true).seed, false);
  assert.equal(accessFor(role(null), false).loadPricing, false);
  assert.equal(accessFor(legacy, false).loadWorkers, "public");
  assert.equal(accessFor(role("worker"), true).reviewRequests, false);
  assert.equal(accessFor(role("secretary"), true).reviewRequests, true);
  assert.equal(accessFor(role("worker"), true).loadQuota, false);
});

test("admins and secretaries are left out of worker lists", () => {
  assert.equal(isSalesWorker({ role: "Worker" }), true);
  assert.equal(isSalesWorker({ role: "Washer" }), true);
  assert.equal(isSalesWorker({ role: "Admin" }), false);
  assert.equal(isSalesWorker({ role: "Secretary" }), false);
});

test("starter accounts: the MK4 placeholders, not real staff", () => {
  assert.equal(isStarterAccount({ name: "MK4 Secretary", role: "Secretary" }), true);
  assert.equal(isStarterAccount({ name: " mk4 worker ", role: "Worker" }), true);
  assert.equal(
    isStarterAccount({ name: "Front Desk", notes: "Starter login. Rename, re-point or remove once real staff are set up." }),
    true,
    "renamed but still the starter"
  );
  assert.equal(isStarterAccount({ name: "Mae", role: "Secretary", notes: "" }), false);
  assert.equal(isStarterAccount({ name: "MK4 Secretary Mae", role: "Secretary" }), false);
});
