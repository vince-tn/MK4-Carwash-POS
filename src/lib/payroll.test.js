import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPayslip, payWeek, payslipFromWeek, payslipsFor, quotaFor } from "./payroll.js";

// 2026-11-16 is a Monday.
const settings = [
  { effectiveFrom: "2000-01-01", weekdayQuota: 60, weekendQuota: 80, weekdayBonus: 150, weekendBonus: 150 },
  { effectiveFrom: "2026-11-19", weekdayQuota: 2, weekendQuota: 3, weekdayBonus: 200, weekendBonus: 250 },
];

test("a pay week runs Monday to Sunday and is paid the next Monday", () => {
  assert.deepEqual(payWeek("2026-11-16"), { start: "2026-11-16", end: "2026-11-22", payday: "2026-11-23" });
  assert.deepEqual(payWeek("2026-11-22"), { start: "2026-11-16", end: "2026-11-22", payday: "2026-11-23" });
  assert.equal(payWeek("2026-11-23").start, "2026-11-23");
  assert.equal(payWeek("2027-01-01").start, "2026-12-28", "across the new year");
});

test("the quota rule in force: weekdays, weekends, and from its effective date", () => {
  assert.deepEqual(
    [quotaFor("2026-11-18", settings).quota, quotaFor("2026-11-18", settings).bonus],
    [60, 150]
  );
  assert.deepEqual([quotaFor("2026-11-19", settings).quota, quotaFor("2026-11-19", settings).bonus], [2, 200]);
  assert.deepEqual([quotaFor("2026-11-21", settings).quota, quotaFor("2026-11-21", settings).bonus], [3, 250]);
  assert.equal(quotaFor("2026-11-18", []).quota, 60, "the shop's own rule when none is stored");
});

const day = (date, shopCars, cars, commission) => ({ day: date, shopCars, cars, commission });

test("bonus only on days the shop reached its quota and the worker worked", () => {
  const slip = buildPayslip({
    start: "2026-11-16",
    settings,
    days: [
      day("2026-11-16", 60, 3, 225), // reached, worked: 150
      day("2026-11-17", 59, 4, 300), // one short
      day("2026-11-18", 70, 0, 0), // reached, did not work
      day("2026-11-19", 2, 1, 75), // new rule: reached, 200
      day("2026-11-20", 1, 1, 75),
      day("2026-11-21", 3, 2, 150), // weekend under the new rule: 250
      day("2026-11-22", 0, 0, 0),
    ],
    requests: [
      { kind: "vale", requestDate: "2026-11-17", amount: 500, status: "approved" },
      { kind: "cash_advance", requestDate: "2026-11-20", amount: 100, status: "approved" },
      { kind: "vale", requestDate: "2026-11-21", amount: 999, status: "pending" },
      { kind: "vale", requestDate: "2026-11-21", amount: 999, status: "rejected" },
      { kind: "vale", requestDate: "2026-11-23", amount: 999, status: "approved" }, // next week
    ],
  });

  assert.deepEqual(slip.days.map((d) => d.bonus), [150, 0, 0, 200, 0, 250, 0]);
  assert.equal(slip.cars, 11);
  assert.equal(slip.commission, 825);
  assert.equal(slip.bonus, 600);
  assert.equal(slip.bonusDays, 3);
  assert.equal(slip.gross, 1425);
  assert.deepEqual([slip.vale, slip.cashAdvance, slip.deductions], [500, 100, 600]);
  assert.equal(slip.net, 825);
  assert.equal(slip.pending.length, 1);
  assert.equal(slip.payday, "2026-11-23");
});

const order = (date, credits) => ({ date, credits, services: [], addOnLines: [] });
const credit = (workerId, workerName, commission) => ({ kind: "service", workerId, workerName, commission, salesAmount: 1 });

test("from the sales: a shared car counts for each worker, and the shop's cars once", () => {
  const orders = [
    order("2026-11-19", [credit("a", "Anjo", 60), credit("b", "Randy", 40), credit("a", "Anjo", 10)]),
    order("2026-11-19", [credit("a", "Anjo", 75)]),
    order("2026-11-25", [credit("a", "Anjo", 999)]), // next week
  ];
  const workers = [
    { id: "a", name: "Anjo", status: "Active" },
    { id: "b", name: "Randy", status: "Active" },
    { id: "c", name: "Idle", status: "Active" },
    { id: "z", name: "Gone", status: "Inactive" },
  ];
  const requests = [{ workerId: "b", workerName: "Randy", kind: "vale", requestDate: "2026-11-20", amount: 100, status: "approved" }];

  const slips = payslipsFor({ orders, workers, settings, requests, start: "2026-11-16" });
  const by = Object.fromEntries(slips.map((slip) => [slip.name, slip]));

  assert.deepEqual(Object.keys(by), ["Anjo", "Idle", "Randy"], "inactive with nothing that week is left out");
  assert.equal(by.Anjo.cars, 2);
  assert.equal(by.Anjo.commission, 145);
  assert.equal(by.Anjo.days[3].shopCars, 2);
  assert.equal(by.Anjo.bonus, 200, "2 cars reached the new quota of 2");
  assert.equal(by.Randy.cars, 1);
  assert.equal(by.Randy.bonus, 200);
  assert.equal(by.Randy.net, 40 + 200 - 100);
  assert.equal(by.Idle.bonus, 0, "did not work that day");
});

test("a worker's own week from the database gives the same payslip", () => {
  const slip = payslipFromWeek({
    start: "2026-11-16",
    quotaSettings: settings,
    requests: [{ kind: "cash_advance", requestDate: "2026-11-16", amount: 50, status: "approved" }],
    days: [
      { date: "2026-11-16", shopCars: 61, cars: 1, commission: 75 },
      ...["17", "18", "19", "20", "21", "22"].map((d) => ({ date: `2026-11-${d}`, shopCars: 0, cars: 0, commission: 0 })),
    ],
  });

  assert.deepEqual([slip.commission, slip.bonus, slip.cashAdvance, slip.net], [75, 150, 50, 175]);
});

test("the breakdown lists what each worker did, like the shop's sheet", async () => {
  const { payslipsFor: slipsFor, payslipFromWeek: fromWeek } = await import("./payroll.js");
  const wash = (id, size) => ({ id, category: "Premium Wash", size, price: 250 });
  const credit = (fields) => ({ workerName: "Abner", share: 1, salesAmount: 1, ...fields });
  const orders = [
    {
      date: "2026-11-16",
      services: [wash("s1", "Medium"), { id: "s2", category: "Full Package", size: "Large", price: 5000 }],
      addOnLines: [{ id: "x1", name: "Machine", qty: 2, price: 1000 }],
      credits: [
        credit({ kind: "service", serviceId: "s1", workerId: "ab", commission: 75 }),
        credit({ kind: "service", serviceId: "s2", workerId: "ab", process: "Interior", commission: 500 }),
        { kind: "service", serviceId: "s2", workerId: "ra", workerName: "Randy", process: "Exterior", share: 0.5, salesAmount: 1, commission: 500 },
        credit({ kind: "addon", addOnId: "x1", workerId: "ab", commission: 100 }),
      ],
    },
    {
      date: "2026-11-18",
      services: [wash("s3", "Medium ")],
      addOnLines: [],
      credits: [credit({ kind: "service", serviceId: "s3", workerId: "ab", commission: 75 })],
    },
  ];
  const workers = [
    { id: "ab", name: "Abner", status: "Active" },
    { id: "ra", name: "Randy", status: "Active" },
  ];

  const abner = slipsFor({ orders, workers, settings: [], requests: [], start: "2026-11-16" }).find((s) => s.name === "Abner");
  assert.deepEqual(
    abner.breakdown.map((l) => [l.label, l.process, l.count, l.commission]),
    [
      ["Full Package L", "Interior", 1, 500],
      ["Premium Wash M", "", 2, 150],
      ["Machine", "", 2, 100],
    ],
    "services by name (a stray space does not split a line), then add-ons by quantity; only their own detail"
  );
  assert.equal(abner.breakdownCount, 3, "services only: add-ons are listed apart");
  assert.equal(abner.commission, 750);
  assert.equal(abner.breakdownCommission, abner.commission, "the breakdown adds up to the commission");

  const own = fromWeek({
    start: "2026-11-16",
    quotaSettings: [],
    requests: [],
    days: ["16", "17", "18", "19", "20", "21", "22"].map((d) => ({ date: `2026-11-${d}`, shopCars: 0, cars: 0, commission: 0 })),
    lines: [{ kind: "service", label: "Premium Wash - Medium", process: "", count: 2, commission: 150 }],
  });
  assert.deepEqual(own.breakdown.map((l) => [l.label, l.count]), [["Premium Wash M", 2]]);
});

test("services are named as the shop's sheet writes them", async () => {
  const { serviceLabel, serviceLabelFromDb } = await import("./payroll.js");
  assert.equal(serviceLabel("Premium Wash", "Large"), "Premium Wash L");
  assert.equal(serviceLabel("Premium Wash", "XLarge"), "Premium Wash XL");
  assert.equal(serviceLabel("Premium Wash", "XS & Small"), "Premium Wash XS & S");
  assert.equal(serviceLabel("Motor Wash", "Motorwash"), "Motor Wash", "a size that repeats the name is left off");
  assert.equal(serviceLabel("Ceramic", "Sedan"), "Ceramic Sedan", "an unknown size is kept as typed");
  assert.equal(serviceLabel("Glass", ""), "Glass");
  assert.equal(serviceLabelFromDb("Wash and Wax - Large"), "Wash and Wax L");
});

// Regression (2026-12-14): my_pay_week sent each day with a time attached
// ("2026-12-05T00:00:00+00:00"), so a worker's own payslip took weekends as
// weekdays: quota 60 instead of 80, and a bonus on a 60-79 car weekend.
const shopRules = [{ effectiveFrom: "2000-01-01", weekdayQuota: 60, weekendQuota: 80, weekdayBonus: 150, weekendBonus: 150 }];

test("a day with a time attached is still its own day: weekends stay weekends", () => {
  for (const stamp of ["2026-12-05T00:00:00+00:00", "2026-12-06T00:00:00", "2026-12-06T00:00:00+08:00"]) {
    const quota = quotaFor(stamp, shopRules);
    assert.equal(quota.weekend, true, stamp);
    assert.equal(quota.quota, 80, stamp);
  }
  assert.equal(quotaFor("2026-12-04T00:00:00+00:00", shopRules).quota, 60, "a Friday");
});

test("the worker's own payslip matches the admin's when the database adds a time", () => {
  // Mon 2026-11-30 to Sun 2026-12-06. Saturday: 70 shop cars, under the
  // weekend quota of 80, so no bonus. Monday: 65, over the weekday 60.
  const shop = [65, 10, 10, 10, 10, 70, 10];
  const plainDays = shop.map((shopCars, i) => ({
    day: `2026-12-0${i}`.replace("2026-12-00", "2026-11-30"),
    shopCars,
    cars: 3,
    commission: 100,
  }));
  const admin = buildPayslip({ start: "2026-11-30", days: plainDays, settings: shopRules });

  const own = payslipFromWeek({
    start: "2026-11-30",
    quotaSettings: shopRules,
    requests: [],
    lines: [],
    days: plainDays.map((day) => ({
      date: `${day.day}T00:00:00+00:00`,
      shopCars: day.shopCars,
      cars: day.cars,
      commission: day.commission,
    })),
  });

  assert.deepEqual(
    own.days.map((line) => [line.day, line.quota, line.bonus]),
    admin.days.map((line) => [line.day, line.quota, line.bonus])
  );
  assert.equal(own.days[5].day, "2026-12-05", "the day itself, no time");
  assert.equal(own.days[5].quota, 80, "Saturday");
  assert.equal(own.days[5].bonus, 0, "70 cars is under the weekend quota");
  assert.equal(own.days[0].bonus, 150, "Monday: 65 is over the weekday quota");
  assert.equal(own.bonus, admin.bonus);
  assert.equal(own.net, admin.net);
});
