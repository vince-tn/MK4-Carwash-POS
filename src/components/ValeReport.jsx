import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { payWeek } from "../lib/payroll";
import { downloadCSV, localDateString, longDate, peso } from "../lib/reportUtils";
import { reportTotals, valeReport } from "../lib/valeReport";
import WeekPicker from "./WeekPicker";

/*
 * The Report tab of the Vale / Cash Advance page (admins and secretaries;
 * client, 2026-12-14; lib/valeReport). One line per person for a pay week:
 * what comes off their pay on its payday, what they have paid so far and
 * what is left. Secretaries have no payslip, so their part is taken off
 * their salary by hand from this; workers' is on their payslips too.
 */

const KIND_LABEL = { vale: "Vale", cash_advance: "Cash Advance" };
const GROUPS = [
  { value: "all", label: "Everyone" },
  { value: "Secretary", label: "Secretaries" },
  { value: "Worker", label: "Workers" },
];

function formLine(line) {
  const { request } = line;
  const head = `${KIND_LABEL[request.kind]} ${peso.format(request.amount)} (${request.requestDate})`;

  if (line.pending) return `${head}: waiting for approval`;
  if (line.skipped) return `${head}: skipped this payday, ${peso.format(line.left)} left`;
  return `${head}: ${line.week ? `${line.week.number} of ${line.week.of}` : "not started"}, ${peso.format(
    line.left
  )} left`;
}

export default function ValeReport({ requests, roleOf, listState }) {
  const [start, setStart] = useState(() => payWeek(localDateString()).start);
  const [group, setGroup] = useState("all");
  const { payday } = payWeek(start);

  const rows = useMemo(() => {
    const all = valeReport(requests, start, roleOf);
    return group === "all" ? all : all.filter((row) => (row.role || "Worker") === group);
  }, [requests, start, roleOf, group]);

  const totals = reportTotals(rows);

  function exportCsv() {
    downloadCSV(
      `vale-cash-advance-report-${start}.csv`,
      [
        "Name",
        "Role",
        "Payday",
        "Vale this payday",
        "Cash Advance this payday",
        "Total this payday",
        "Paid so far",
        "Left after this payday",
        "Waiting for approval",
        "Forms",
      ],
      rows.map((row) => [
        row.name,
        row.role,
        payday,
        row.vale.toFixed(2),
        row.cashAdvance.toFixed(2),
        row.total.toFixed(2),
        row.paid.toFixed(2),
        row.left.toFixed(2),
        row.pending.toFixed(2),
        row.forms.map(formLine).join("; "),
      ])
    );
  }

  return (
    <div className="chart-card vale-report">
      <div className="report-controls">
        <h3>Vale / Cash Advance report</h3>
        <div className="toggle-group">
          {GROUPS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={group === option.value ? "active" : ""}
              onClick={() => setGroup(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <WeekPicker start={start} onChange={setStart} />

      <p className="report-hint">
        What comes off each person&apos;s pay on payday {longDate(payday)}. Secretaries have no
        payslip: take theirs off their salary by hand. Workers&apos; is also on their payslips.
      </p>

      {listState === "loading" && <p className="empty">Loading forms...</p>}
      {listState === "error" && <p className="empty danger-text">Could not load the forms. Reload to try again.</p>}
      {listState === "ready" && rows.length === 0 && (
        <p className="empty">Nothing to pay back or waiting for approval this payday.</p>
      )}

      {listState === "ready" && rows.length > 0 && (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Vale</th>
                  <th>Cash Advance</th>
                  <th>This payday</th>
                  <th>Paid so far</th>
                  <th>Left after</th>
                  <th>Waiting for approval</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.workerId}>
                    <td>
                      <strong>{row.name}</strong>
                      {row.role && <span className="vale-report-role"> {row.role}</span>}
                      <ul className="vale-report-forms">
                        {row.forms.map((line) => (
                          <li key={line.request.id}>{formLine(line)}</li>
                        ))}
                      </ul>
                    </td>
                    <td>{peso.format(row.vale)}</td>
                    <td>{peso.format(row.cashAdvance)}</td>
                    <td>
                      <strong>{peso.format(row.total)}</strong>
                      {row.skipped > 0 && <span className="vale-report-role"> {row.skipped} skipped</span>}
                    </td>
                    <td>{peso.format(row.paid)}</td>
                    <td>{peso.format(row.left)}</td>
                    <td>{row.pending ? peso.format(row.pending) : "—"}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>Total ({rows.length})</th>
                  <th>{peso.format(totals.vale)}</th>
                  <th>{peso.format(totals.cashAdvance)}</th>
                  <th>{peso.format(totals.total)}</th>
                  <th>{peso.format(totals.paid)}</th>
                  <th>{peso.format(totals.left)}</th>
                  <th>{totals.pending ? peso.format(totals.pending) : "—"}</th>
                </tr>
              </tfoot>
            </table>
          </div>

          <button type="button" className="secondary-btn no-margin" onClick={exportCsv}>
            <Download size={16} /> Download CSV
          </button>
        </>
      )}
    </div>
  );
}
