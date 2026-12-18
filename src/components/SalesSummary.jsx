import { useMemo } from "react";
import { salesSummary } from "../lib/salesSummary";
import { downloadCSV, peso } from "../lib/reportUtils";

const METHODS = [
  ["cash", "Cash"],
  ["gcash", "GCash"],
  ["bank", "Bank"],
  ["credit", "Credit"],
];

// The Summary tab in Sales Records: the shop's daily sheet (lib/salesSummary).
export default function SalesSummary({ orders, range, label, pricingData = [], addOns = [] }) {
  const catalog = useMemo(
    () => ({
      services: pricingData.map((category) => category.category).filter(Boolean),
      addOns: addOns.map((addOn) => addOn.name).filter(Boolean),
    }),
    [pricingData, addOns]
  );

  const summary = useMemo(
    () => salesSummary(orders, range, catalog),
    [orders, range, catalog]
  );

  const paymentsBy = METHODS.filter(([method]) => summary.payments[method] > 0)
    .map(([method, name]) => `${name} ${peso.format(summary.payments[method])}`)
    .join(" · ");

  const moneyRows = [
    ["Total Sales", summary.sales, "grand"],
    ["Total Cash", summary.cash],
    ["Total GCash", summary.gcash],
    ["Total Bank (BDO)", summary.bank],
    ["Total Credit", summary.credit],
    ["Total Charge (unpaid)", summary.charge, summary.charge > 0 ? "owed" : ""],
  ];

  function exportCSV() {
    const rows = [
      ["Period", label],
      [],
      ["Total Cars", summary.cars],
      ...summary.services.map((row) => [row.name, row.cars]),
      [],
      ["Add-ons", "Cars"],
      ...summary.addOns.map((row) => [row.name, row.cars]),
      [],
      ...moneyRows.map(([name, amount]) => [name, amount.toFixed(2)]),
      ["Payments received", summary.payments.total.toFixed(2)],
      ...METHODS.map(([method, name]) => [`  by ${name}`, summary.payments[method].toFixed(2)]),
    ];
    const slug = range.from ? (range.from === range.to ? range.from : `${range.from}_to_${range.to}`) : "all-time";
    downloadCSV(`mk4-sales-summary-${slug}.csv`, ["Item", "Value"], rows);
  }

  return (
    <div className="sales-summary">
      <div className="sales-summary-actions no-print">
        <button type="button" className="secondary-btn no-margin" onClick={exportCSV}>
          Download CSV
        </button>
        <button type="button" className="ghost-btn" onClick={() => window.print()}>
          Print
        </button>
      </div>

      <h3 className="sales-summary-title">Sales Summary · {label}</h3>

      <div className="sales-summary-grid">
        <div className="sales-summary-card">
          <table>
            <tbody>
              <tr className="sales-summary-total">
                <th scope="row">Total Cars</th>
                <td>{summary.cars}</td>
              </tr>
              {summary.services.map((row) => (
                <tr key={`s-${row.name}`} className={row.cars ? "" : "is-zero"}>
                  <th scope="row">{row.name}</th>
                  <td>{row.cars}</td>
                </tr>
              ))}
              {summary.addOns.length > 0 && (
                <tr className="sales-summary-section">
                  <th scope="row">Add-ons</th>
                  <td>Cars</td>
                </tr>
              )}
              {summary.addOns.map((row) => (
                <tr key={`a-${row.name}`} className={row.cars ? "" : "is-zero"}>
                  <th scope="row">{row.name}</th>
                  <td>{row.cars}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="sales-summary-card sales-summary-money">
          <table>
            <tbody>
              {moneyRows.map(([name, amount, kind]) => (
                <tr key={name} className={kind ? `sales-summary-${kind}` : ""}>
                  <th scope="row">{name}</th>
                  <td>{peso.format(amount)}</td>
                </tr>
              ))}
              <tr className="sales-summary-payments">
                <th scope="row">
                  Payments
                  <small>
                    {summary.payments.count
                      ? `${summary.payments.count} received${paymentsBy ? `: ${paymentsBy}` : ""}`
                      : "None received"}
                  </small>
                </th>
                <td>{peso.format(summary.payments.total)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <p className="sales-summary-note">
        A car with two services counts once in each. Cash, GCash, Bank and
        Credit are what was paid at the sale; Charge is what was left owing.
        A charge paid later stays on the day of the sale and shows under
        Payments on the day the money came in, so Payments is not part of
        Total Sales. Sales Records adds later payments to the sale&apos;s own
        day instead, so its Cash and GCash can differ from these for the same
        day; Total Sales is the same in both.
      </p>
    </div>
  );
}
