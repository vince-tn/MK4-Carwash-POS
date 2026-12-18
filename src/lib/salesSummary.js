import { amountFor, laterPaid, laterPayments } from "./totals.js";

// The shop's daily sheet, as the Summary tab in Sales Records: cars per
// service and add-on, most availed first, and the money as it stood on the
// day of each sale.
//
// - Cash / GCash / Credit / Bank: what was paid at the sale.
// - Charge: what was left owing at the sale (the customer pays later). Paying
//   it later does not move it out of the day it was charged.
// - Payments: later payments received in the period, by the day they came
//   in, whatever day the sale was. They are money collected, not new sales,
//   so they are not in Total Sales.
// Total Sales is the same figure as in Sales Records (lib/totals).

const AT_SALE = ["cash", "gcash", "credit", "bank"];

// YYYY-MM-DD in Manila for a timestamp, the shop's day (orders are dated the
// same way, supabase/15).
const manilaDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function paymentDay(paidAt) {
  const date = new Date(paidAt);
  return Number.isNaN(date.getTime()) ? "" : manilaDay.format(date);
}

function inRange(day, { from = "", to = "" } = {}) {
  return Boolean(day) && (!from || day >= from) && (!to || day <= to);
}

const round2 = (value) => Math.round(value * 100) / 100;

// What a sale was left owing when it was made: what it owes now plus what
// was paid on it later. Never below zero (an overpaid sale owes nothing).
export function chargedAtSale(order) {
  return Math.max((Number(order?.balance) || 0) + laterPaid(order), 0);
}

function atSale(order, method) {
  return amountFor(order, method) - laterPaid(order, method);
}

function addOnNames(order) {
  if (order.addOnLines?.length) return order.addOnLines.map((line) => line.name);
  return order.selectedAddOns || [];
}

// One row per name: every name in the catalog (even at 0, as on the sheet)
// and any name a sale was recorded with that the catalog no longer has.
// Most cars first; a tie keeps the catalog's order.
function countRows(catalog, orders, namesOf) {
  const counts = new Map(catalog.map((name) => [name, 0]));
  for (const order of orders) {
    // A car counts once per service even if it was put on twice.
    for (const name of new Set(namesOf(order).filter(Boolean))) {
      counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  const order = [...counts.keys()];
  return [...counts.entries()]
    .map(([name, cars]) => ({ name, cars }))
    .sort((a, b) => b.cars - a.cars || order.indexOf(a.name) - order.indexOf(b.name));
}

/*
 * orders: the active sales (archived ones are out of every report).
 * range: { from, to } days, both included; empty means no limit.
 * catalog: { services: [category names], addOns: [add-on names] }, from the
 * Services page.
 */
export function salesSummary(orders = [], range = {}, catalog = {}) {
  const sales = orders.filter((order) => inRange(order.date, range));

  const money = { cash: 0, gcash: 0, credit: 0, bank: 0, charge: 0 };
  for (const order of sales) {
    for (const method of AT_SALE) money[method] += atSale(order, method);
    money.charge += chargedAtSale(order);
  }

  const payments = { total: 0, count: 0, cash: 0, gcash: 0, credit: 0, bank: 0 };
  for (const order of orders) {
    for (const payment of laterPayments(order)) {
      if (!inRange(paymentDay(payment.paidAt), range)) continue;
      const amount = Number(payment.amount) || 0;
      payments.total += amount;
      payments.count += 1;
      if (payment.method in payments) payments[payment.method] += amount;
    }
  }

  for (const key of Object.keys(money)) money[key] = round2(money[key]);
  for (const key of Object.keys(payments)) payments[key] = round2(payments[key]);

  return {
    cars: sales.length,
    services: countRows(
      catalog.services || [],
      sales,
      (order) => (order.services || []).map((service) => service.category)
    ),
    addOns: countRows(catalog.addOns || [], sales, addOnNames),
    sales: round2(money.cash + money.gcash + money.credit + money.bank + money.charge),
    ...money,
    payments,
  };
}
