import { test } from "node:test";
import assert from "node:assert/strict";
import { chargedAtSale, paymentDay, salesSummary } from "./salesSummary.js";
import { summarise } from "./totals.js";

function sale(date, fields = {}) {
  const pay = fields.pay || {};
  const paymentEnabled = { cash: false, gcash: false, credit: false, bank: false, discount: false };
  for (const method of Object.keys(pay)) paymentEnabled[method] = true;
  return {
    date,
    services: (fields.services || ["Premium Wash"]).map((category) => ({ category })),
    addOnLines: (fields.addOns || []).map((name) => ({ name, qty: 1 })),
    paymentEnabled,
    cash: pay.cash ?? "",
    gcash: pay.gcash ?? "",
    credit: pay.credit ?? "",
    bank: pay.bank ?? "",
    discount: pay.discount ?? "",
    balance: fields.balance ?? 0,
    commission: 0,
    payments: fields.payments || [],
  };
}

const catalog = {
  services: ["Premium Wash", "Wash and Wax", "Underwash", "Sonax Ceramic Coating"],
  addOns: ["Machine", "Clay"],
};
const day = { from: "2026-12-14", to: "2026-12-14" };

test("cars per service, most availed first, every service listed even at 0", () => {
  const orders = [
    sale("2026-12-14", { services: ["Wash and Wax"] }),
    sale("2026-12-14", { services: ["Premium Wash"] }),
    sale("2026-12-14", { services: ["Premium Wash", "Underwash"] }),
    sale("2026-12-14", { services: ["Premium Wash"], addOns: ["Machine"] }),
    sale("2026-12-13", { services: ["Underwash"] }),
  ];
  const s = salesSummary(orders, day, catalog);
  assert.equal(s.cars, 4);
  assert.deepEqual(s.services, [
    { name: "Premium Wash", cars: 3 },
    { name: "Wash and Wax", cars: 1 },
    { name: "Underwash", cars: 1 },
    { name: "Sonax Ceramic Coating", cars: 0 },
  ]);
  assert.deepEqual(s.addOns, [
    { name: "Machine", cars: 1 },
    { name: "Clay", cars: 0 },
  ]);
});

test("a service put on a car twice counts that car once; old names still show", () => {
  const orders = [sale("2026-12-14", { services: ["Package 1", "Package 1"] })];
  const s = salesSummary(orders, day, catalog);
  assert.deepEqual(s.services[0], { name: "Package 1", cars: 1 });
});

test("the sheet's figures: Total Sales is Cash + GCash + Credit + Bank + Charge", () => {
  const orders = [
    sale("2026-12-14", { pay: { cash: 8340 } }),
    sale("2026-12-14", { pay: { gcash: 8700 } }),
    sale("2026-12-14", { balance: 65000 }),
  ];
  const s = salesSummary(orders, day, catalog);
  assert.equal(s.cash, 8340);
  assert.equal(s.gcash, 8700);
  assert.equal(s.charge, 65000);
  assert.equal(s.sales, 82040);
});

test("a charge paid later stays a charge on its own day and is a Payment on the day it came in", () => {
  const charged = sale("2026-12-14", {
    pay: { cash: 100 },
    balance: 100, // 400 owed at the sale, 300 paid since
    payments: [
      { method: "gcash", amount: 200, paidAt: "2026-12-16T02:00:00Z" },
      { method: "cash", amount: 100, paidAt: "2026-12-16T15:30:00Z" }, // Dec 16, 11:30 PM Manila
      { method: "cash", amount: 50, paidAt: "2026-12-16T03:00:00Z", removedAt: "2026-12-16T04:00:00Z" },
    ],
  });
  assert.equal(chargedAtSale(charged), 400);

  const monday = salesSummary([charged], day, catalog);
  assert.equal(monday.cash, 100, "cash at the sale only, not the later cash");
  assert.equal(monday.gcash, 0);
  assert.equal(monday.charge, 400);
  assert.equal(monday.payments.total, 0);

  const wednesday = salesSummary([charged], { from: "2026-12-16", to: "2026-12-16" }, catalog);
  assert.equal(wednesday.cars, 0);
  assert.equal(wednesday.sales, 0);
  assert.deepEqual(
    [wednesday.payments.total, wednesday.payments.count, wednesday.payments.gcash, wednesday.payments.cash],
    [300, 2, 200, 100],
    "a removed payment does not count"
  );
});

test("Total Sales is the same figure Sales Records shows for the same days", () => {
  const orders = [
    sale("2026-12-14", { pay: { cash: 300, discount: 50 } }),
    sale("2026-12-14", { pay: { credit: 500, bank: 200 } }),
    sale("2026-12-14", { pay: { cash: 100 }, balance: 50, payments: [{ method: "bank", amount: 250, paidAt: "2026-12-15T01:00:00Z" }] }),
    sale("2026-12-14", { pay: { cash: 900 }, balance: -100 }), // overpaid
  ];
  const s = salesSummary(orders, day, catalog);
  assert.equal(s.sales, summarise(orders).sales);
  assert.equal(s.charge, 300);
});

test("no range means every sale and every payment", () => {
  const orders = [
    sale("2025-01-02", { pay: { cash: 100 } }),
    sale("2026-12-14", { balance: 100, payments: [{ method: "cash", amount: 100, paidAt: "2026-12-17T01:00:00Z" }] }),
  ];
  const s = salesSummary(orders, {}, catalog);
  assert.equal(s.cars, 2);
  assert.equal(s.payments.total, 100);
});

test("a payment's day is the Manila day", () => {
  assert.equal(paymentDay("2026-12-16T15:59:00Z"), "2026-12-16");
  assert.equal(paymentDay("2026-12-16T16:00:00Z"), "2026-12-17");
  assert.equal(paymentDay("2026-12-17T08:00:00+08:00"), "2026-12-17");
  assert.equal(paymentDay(""), "");
});
