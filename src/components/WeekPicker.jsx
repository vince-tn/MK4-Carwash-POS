import { addDays, payWeek } from "../lib/payroll";
import { localDateString, longDate } from "../lib/reportUtils";

// The pay week, Monday to Sunday, paid the next Monday (Payslips and the
// Vale / Cash Advance report).

export default function WeekPicker({ start, onChange }) {
  const { end, payday } = payWeek(start);
  const thisWeek = payWeek(localDateString()).start;

  return (
    <div className="week-picker no-print">
      <button type="button" className="ghost-btn" onClick={() => onChange(addDays(start, -7))}>
        ← Previous
      </button>
      <label>
        <span className="field-hint">Pay week holding</span>
        <input
          type="date"
          value={start}
          onChange={(e) => e.target.value && onChange(payWeek(e.target.value).start)}
        />
      </label>
      <button
        type="button"
        className="ghost-btn"
        onClick={() => onChange(addDays(start, 7))}
        disabled={start >= thisWeek}
      >
        Next →
      </button>
      <span className="week-picker-label">
        {longDate(start)} – {longDate(end)} • paid {longDate(payday)}
      </span>
    </div>
  );
}
