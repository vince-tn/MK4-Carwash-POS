import { useCallback, useEffect, useMemo, useState } from "react";
import * as db from "../lib/db";
import { localDateString, peso } from "../lib/reportUtils";
import { signatureUrl, uploadSignature } from "../lib/signatures";
import { payWeek } from "../lib/payroll";
import { DEFAULT_TERMS, maxPaydays, parts, progressOn } from "../lib/terms";
import SignaturePad from "./SignaturePad";
import ValeReport from "./ValeReport";

/*
 * The Vale form and the Cash Advance form (client revision, 2026-11-13;
 * kept apart at the client's request, 2026-11-18; supabase/27, 29).
 *
 * Two forms laid out the same: the date, whose it is, the amount, a reason
 * and a signature, as on paper. Each has its own tab, and each tab lists only
 * its own forms. A worker files for themself (on the shared worker login,
 * choosing their name), dated today or up to 7 days back. Admins and
 * secretaries file for any active worker, and approve or reject; approved
 * ones come off that week's payslip (Payslips). A worker on a login of their
 * own sees their own forms; the shared worker login sees none, as everyone
 * uses it.
 *
 * Terms (client, 2026-12-07; supabase/32, lib/terms): the form also says how
 * many paydays to pay it back over, within the shop's terms, which an admin
 * sets here. Whoever approves can change it.
 */

const FORMS = [
  { kind: "vale", label: "Vale" },
  { kind: "cash_advance", label: "Cash Advance" },
];

const KIND_LABEL = Object.fromEntries(FORMS.map((form) => [form.kind, form.label]));
const STATUS_LABEL = { pending: "Pending", approved: "Approved", rejected: "Rejected" };
const FILTERS = ["pending", "approved", "rejected", "all"];

const when = (value) => (value ? new Date(value).toLocaleString() : "");

function blankForm(workers) {
  return {
    workerId: workers.length === 1 ? workers[0].id : "",
    requestDate: localDateString(),
    amount: "",
    paydays: 1,
    reason: "",
  };
}

const paydayWord = (count) => (count === 1 ? "payday" : "paydays");

// "4 paydays, ₱500.00 each" or "1 payday, in full".
function termsLabel(amount, paydays) {
  const split = parts(amount, paydays);
  if (split.length === 1) return "1 payday, in full";

  const same = split.every((part) => part === split[0]);
  return `${split.length} paydays, ${peso.format(split[0])} each${same ? "" : ` (last ${peso.format(split[split.length - 1])})`}`;
}

// The choices for paying an amount back: 1 up to the most the terms allow
// (and the form's own, if the terms changed since).
function PaydaysSelect({ amount, value, terms, onChange, disabled, label }) {
  const most = Math.max(maxPaydays(amount, terms), Number(value) || 1);

  return (
    <select value={value} onChange={(e) => onChange(Number(e.target.value))} disabled={disabled} aria-label={label}>
      {Array.from({ length: most }, (_, i) => i + 1).map((count) => (
        <option key={count} value={count}>
          {Number(amount) > 0 ? termsLabel(amount, count) : `${count} ${paydayWord(count)}`}
        </option>
      ))}
    </select>
  );
}

function termsHint(terms) {
  const most = maxPaydays(Number.MAX_SAFE_INTEGER, terms);
  return `${peso.format(terms.fullPayMax)} or less is paid back in one payday. More than that: at least ${
    terms.minPercent
  }% of it each payday, so up to ${most} ${paydayWord(most)}. The first payday is the one for the week of the form's date.`;
}

// Admins only: the shop's terms (supabase/32). Applies to forms filed after.
function TermsSettings({ terms, onSaved }) {
  const [draft, setDraft] = useState({ fullPayMax: terms.fullPayMax, minPercent: terms.minPercent });
  const [state, setState] = useState(null);
  const most = maxPaydays(Number.MAX_SAFE_INTEGER, { minPercent: Number(draft.minPercent) || 0, fullPayMax: 0 });

  async function save(event) {
    event.preventDefault();
    const fullPayMax = Number(draft.fullPayMax);
    const minPercent = Number(draft.minPercent);

    if (!(fullPayMax >= 0)) return setState({ error: true, text: "Enter the one-payday limit, ₱0 or more." });
    if (!(minPercent > 0 && minPercent <= 100)) return setState({ error: true, text: "Enter a share between 1 and 100%." });

    setState({ busy: true });
    try {
      onSaved(await db.savePayTerms({ fullPayMax, minPercent }));
      setState({ error: false, text: "Terms saved. They apply to forms filed from now on." });
    } catch (error) {
      console.error("Could not save the terms", error);
      setState({ error: true, text: `Could not save the terms: ${error.message}` });
    }
  }

  return (
    <details className="chart-card terms-settings">
      <summary>
        <strong>Terms for paying back</strong>
        <span className="field-hint">
          {" "}
          Up to {peso.format(terms.fullPayMax)} in one payday; otherwise at least {terms.minPercent}% each payday
        </span>
      </summary>

      <form onSubmit={save}>
        <div className="form-grid">
          <label>
            Paid in one payday up to (₱)
            <input
              type="number"
              min="0"
              step="1"
              inputMode="decimal"
              value={draft.fullPayMax}
              onChange={(e) => setDraft((prev) => ({ ...prev, fullPayMax: e.target.value }))}
              disabled={state?.busy}
            />
          </label>
          <label>
            Least taken off each payday (% of the amount)
            <input
              type="number"
              min="1"
              max="100"
              step="1"
              inputMode="decimal"
              value={draft.minPercent}
              onChange={(e) => setDraft((prev) => ({ ...prev, minPercent: e.target.value }))}
              disabled={state?.busy}
            />
            <span className="field-hint">
              So at most {most} {paydayWord(most)}. Example: {peso.format(10000)} →{" "}
              {termsLabel(10000, maxPaydays(10000, { fullPayMax: Number(draft.fullPayMax) || 0, minPercent: Number(draft.minPercent) || 100 }))}
            </span>
          </label>
        </div>

        <p className="field-hint">
          Forms already filed keep their paydays. Last changed by {terms.updatedBy || "—"}
          {terms.updatedAt ? `, ${when(terms.updatedAt)}` : ""}.
        </p>

        {state?.text && (
          <p className={state.error ? "form-message danger-text" : "form-message success-text"} role="status">
            {state.text}
          </p>
        )}

        <button type="submit" className="secondary-btn no-margin" disabled={state?.busy}>
          {state?.busy ? "Saving..." : "Save terms"}
        </button>
      </form>
    </details>
  );
}

// Where an approved form is: paydays passed and what is left.
function progressText(request, today) {
  if (request.status !== "approved") return "";
  const progress = progressOn(request, today);

  if (progress.done) return "Paid off";
  if (progress.paid === 0) return `First payday ${payWeek(request.requestDate).payday}`;
  return `${progress.paid} of ${progress.of} paid, ${peso.format(progress.balance)} left`;
}

function Signature({ path }) {
  const [url, setUrl] = useState(null);
  const [state, setState] = useState("idle");

  async function show() {
    setState("loading");
    const signed = await signatureUrl(path);
    setUrl(signed);
    setState(signed ? "shown" : "failed");
  }

  if (state === "shown") return <img className="signature-image" src={url} alt="Signature" />;

  return (
    <button type="button" className="link-btn" onClick={show} disabled={state === "loading"}>
      {state === "failed" ? "Could not open. Try again" : state === "loading" ? "Opening..." : "View signature"}
    </button>
  );
}

function ReviewActions({ request, onReview, busy, terms }) {
  const [note, setNote] = useState(request.reviewNote);
  const [paydays, setPaydays] = useState(request.paydays);
  const label = `${request.workerName}'s ${KIND_LABEL[request.kind]}`;

  return (
    <div className="request-review">
      <PaydaysSelect
        amount={request.amount}
        value={paydays}
        terms={terms}
        onChange={setPaydays}
        disabled={busy}
        label={`Paydays to pay back ${label}`}
      />
      <input
        type="text"
        placeholder="Note (optional)"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        aria-label={`Note on ${label}`}
        disabled={busy}
      />
      {request.status !== "approved" && (
        <button type="button" className="secondary-btn no-margin" onClick={() => onReview(request, "approved", note, paydays)} disabled={busy}>
          Approve
        </button>
      )}
      {request.status === "approved" && paydays !== request.paydays && (
        <button type="button" className="secondary-btn no-margin" onClick={() => onReview(request, "approved", note, paydays)} disabled={busy}>
          Save paydays
        </button>
      )}
      {request.status !== "rejected" && (
        <button type="button" className="small-danger-btn" onClick={() => onReview(request, "rejected", note)} disabled={busy}>
          Reject
        </button>
      )}
      {request.status !== "pending" && (
        <button type="button" className="ghost-btn" onClick={() => onReview(request, "pending", "")} disabled={busy}>
          Back to pending
        </button>
      )}
    </div>
  );
}

const NO_ROLE = () => "";

// workers: whose a form can be (the office: active workers and secretaries).
// roleOf: an employee's role by id, for the Report tab.
export default function Requests({
  workers = [],
  roleOf = NO_ROLE,
  staffOnDuty = [],
  canReview = false,
  canSeeReport = false,
  ownLogin = false,
  canSetTerms = false,
}) {
  const [kind, setKind] = useState("vale");
  // "form" (the Vale or Cash Advance tab) or "report" (admins only).
  const [view, setView] = useState("form");
  const [terms, setTerms] = useState(DEFAULT_TERMS);
  const [termsReady, setTermsReady] = useState(false);
  const [form, setForm] = useState(() => blankForm(workers));
  // Kept between forms: the same person stays on duty for the shift.
  const [onDutyId, setOnDutyId] = useState(() => (staffOnDuty.length === 1 ? staffOnDuty[0].id : ""));
  const [signature, setSignature] = useState(null);
  const [padKey, setPadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [requests, setRequests] = useState([]);
  const [listState, setListState] = useState(canReview || ownLogin ? "loading" : "none");
  const [filter, setFilter] = useState("pending");
  const [reviewing, setReviewing] = useState(null);

  const label = KIND_LABEL[kind];
  const today = localDateString();
  const earliest = useMemo(() => {
    const date = new Date(`${today}T00:00:00`);
    date.setDate(date.getDate() - 7);
    return localDateString(date);
  }, [today]);

  const load = useCallback(async () => {
    if (!canReview && !ownLogin) return;

    try {
      setRequests(canReview ? await db.fetchRequests() : await db.fetchMyRequests());
      setListState("ready");
    } catch (error) {
      console.error("Could not load the forms", error);
      setListState("error");
    }
  }, [canReview, ownLogin]);

  useEffect(() => {
    // Loads once on opening; the list then changes only through this page.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  useEffect(() => {
    let current = true;

    db.fetchPayTerms()
      .then((loaded) => {
        if (!current) return;
        setTerms(loaded);
        setTermsReady(true);
      })
      .catch((error) => console.error("Could not load the terms; using the shop's defaults", error));

    return () => {
      current = false;
    };
  }, []);

  // Never more paydays than the amount allows, as the amount changes.
  const most = maxPaydays(form.amount, terms);
  const paydays = Math.min(form.paydays, most);

  // Another form starts clean: nothing typed or signed for one is filed as
  // the other.
  function chooseForm(next) {
    setView("form");
    if (next === kind) return;
    setKind(next);
    setForm(blankForm(workers));
    setSignature(null);
    setPadKey((key) => key + 1);
    setMessage(null);
  }

  function update(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  async function submit(event) {
    event.preventDefault();
    setMessage(null);

    if (staffOnDuty.length && !onDutyId) return setMessage({ error: true, text: "Choose the staff on duty." });
    if (!form.workerId) return setMessage({ error: true, text: "Choose whose form this is." });
    if (!(Number(form.amount) > 0)) return setMessage({ error: true, text: "Enter an amount above zero." });
    if (!form.requestDate) return setMessage({ error: true, text: "Choose the date." });
    if (!signature) return setMessage({ error: true, text: "Sign inside the box." });

    setBusy(true);

    try {
      const signaturePath = await uploadSignature(signature);
      const saved = await db.fileRequest({
        ...form,
        paydays,
        kind,
        signaturePath,
        onDutyId: staffOnDuty.length ? onDutyId : null,
      });

      setForm(blankForm(workers));
      setSignature(null);
      setPadKey((key) => key + 1);
      setMessage({
        error: false,
        text: `${label} of ${peso.format(Number(form.amount))} for ${saved.worker_name} filed, paid back over ${termsLabel(
          form.amount,
          paydays
        )}. ${
          canReview ? "Approve it below." : "The office will approve or reject it."
        }`,
      });
      await load();
    } catch (error) {
      console.error("Could not file the form", error);
      setMessage({ error: true, text: `Could not file the form: ${error.message}` });
    } finally {
      setBusy(false);
    }
  }

  async function review(request, status, note, paydays) {
    setReviewing(request.id);

    try {
      await db.reviewRequest(request.id, status, note, paydays);
      await load();
    } catch (error) {
      console.error("Could not update the form", error);
      alert(`Could not update the form: ${error.message}`);
    } finally {
      setReviewing(null);
    }
  }

  const ofThisKind = requests.filter((request) => request.kind === kind);
  const shown = ofThisKind.filter((request) => filter === "all" || request.status === filter);
  const pendingOf = (k) => requests.filter((request) => request.kind === k && request.status === "pending");
  const pending = pendingOf(kind);
  const pendingTotal = pending.reduce((sum, request) => sum + request.amount, 0);

  return (
    <section className="dashboard requests-page">
      {canSetTerms && termsReady && <TermsSettings terms={terms} onSaved={setTerms} />}

      <div className="toggle-group form-tabs" role="tablist" aria-label="Forms">
        {FORMS.map((option) => (
          <button
            key={option.kind}
            type="button"
            role="tab"
            aria-selected={view === "form" && kind === option.kind}
            className={view === "form" && kind === option.kind ? "active" : ""}
            onClick={() => chooseForm(option.kind)}
          >
            {option.label} Form
            {canReview && pendingOf(option.kind).length ? ` (${pendingOf(option.kind).length})` : ""}
          </button>
        ))}
        {canSeeReport && (
          <button
            type="button"
            role="tab"
            aria-selected={view === "report"}
            className={view === "report" ? "active" : ""}
            onClick={() => setView("report")}
          >
            Report
          </button>
        )}
      </div>

      {canSeeReport && view === "report" && <ValeReport requests={requests} roleOf={roleOf} listState={listState} />}

      {view === "form" && (
      <>

      <form className="form-card" onSubmit={submit} aria-label={`${label} form`}>
        <div className="section-heading">
          <div>
            <span className="eyebrow">{label} Form</span>
            <h2>File a {label}</h2>
          </div>
        </div>

        <div className="form-grid">
          <label>
            Date
            <input
              type="date"
              value={form.requestDate}
              max={today}
              min={canReview ? undefined : earliest}
              onChange={(e) => update("requestDate", e.target.value)}
              disabled={busy}
            />
          </label>

          {staffOnDuty.length > 0 && (
            <label>
              Staff on Duty
              <select value={onDutyId} onChange={(e) => setOnDutyId(e.target.value)} disabled={busy}>
                {staffOnDuty.length !== 1 && (
                  <option value="" disabled>
                    Select your name
                  </option>
                )}
                {staffOnDuty.map((staff) => (
                  <option key={staff.id} value={staff.id}>
                    {staff.name}
                  </option>
                ))}
              </select>
              <span className="field-hint">Shown as &quot;Filed by&quot; on the form.</span>
            </label>
          )}

          <label>
            Name
            <select value={form.workerId} onChange={(e) => update("workerId", e.target.value)} disabled={busy}>
              {workers.length !== 1 && (
                <option value="" disabled>
                  {canReview ? "Select the name" : "Select your name"}
                </option>
              )}
              {workers.map((worker) => (
                <option key={worker.id} value={worker.id}>
                  {worker.name}
                  {worker.role === "Secretary" ? " (Secretary)" : ""}
                </option>
              ))}
            </select>
          </label>

          <label>
            Amount (₱)
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={form.amount}
              onChange={(e) => update("amount", e.target.value)}
              disabled={busy}
            />
          </label>

          <label>
            Pay back over
            <PaydaysSelect
              amount={form.amount}
              value={paydays}
              terms={terms}
              onChange={(value) => update("paydays", value)}
              disabled={busy}
            />
            <span className="field-hint">{termsHint(terms)}</span>
          </label>

          <label>
            Reason (optional)
            <input type="text" value={form.reason} onChange={(e) => update("reason", e.target.value)} disabled={busy} />
          </label>

          <div className="wide-field">
            <span className="field-label">Signature</span>
            <SignaturePad key={padKey} onChange={setSignature} disabled={busy} />
          </div>
        </div>

        {message && (
          <p className={message.error ? "form-message danger-text" : "form-message success-text"} role="status">
            {message.text}
          </p>
        )}

        <button type="submit" className="submit-btn" disabled={busy}>
          {busy ? "Filing..." : `File ${label}`}
        </button>
      </form>

      {listState !== "none" && (
        <div className="chart-card">
          <div className="report-controls">
            <h3>{canReview ? `${label} forms` : `My ${label} forms`}</h3>
            {canReview && (
              <div className="toggle-group">
                {FILTERS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={filter === value ? "active" : ""}
                    onClick={() => setFilter(value)}
                  >
                    {value === "all" ? "All" : STATUS_LABEL[value]}
                    {value === "pending" && pending.length ? ` (${pending.length})` : ""}
                  </button>
                ))}
              </div>
            )}
          </div>

          {canReview && pending.length > 0 && (
            <p className="report-hint">
              {pending.length} waiting for approval, {peso.format(pendingTotal)} in all.
            </p>
          )}

          {listState === "loading" && <p className="empty">Loading forms...</p>}
          {listState === "error" && <p className="empty danger-text">Could not load the forms. Reload to try again.</p>}
          {listState === "ready" && shown.length === 0 && <p className="empty">No {label} forms here.</p>}

          {listState === "ready" && shown.length > 0 && (
            <ul className="request-list">
              {shown.map((request) => (
                <li key={request.id} className={`request-item is-${request.status}`}>
                  <div className="request-main">
                    <strong>
                      {KIND_LABEL[request.kind]} • {peso.format(request.amount)}
                    </strong>
                    <span className={`request-status is-${request.status}`}>{STATUS_LABEL[request.status]}</span>
                  </div>

                  <div className="request-meta">
                    {request.requestDate}
                    {canReview && ` • ${request.workerName}`}
                    {request.reason && ` • ${request.reason}`}
                  </div>

                  <div className="request-meta request-terms">
                    {termsLabel(request.amount, request.paydays)}
                    {request.status === "approved" && ` • ${progressText(request, today)}`}
                    {request.skips.length > 0 &&
                      ` • ${request.skips.length} ${paydayWord(request.skips.length)} skipped`}
                  </div>

                  <div className="request-meta">
                    {canReview && request.filedBy && `Filed by ${request.filedBy}, ${when(request.filedAt)}`}
                    {request.reviewedBy &&
                      ` • ${STATUS_LABEL[request.status]} by ${request.reviewedBy}, ${when(request.reviewedAt)}`}
                    {request.reviewNote && ` • "${request.reviewNote}"`}
                  </div>

                  {canReview && (
                    <>
                      <Signature path={request.signaturePath} />
                      <ReviewActions
                        key={`${request.id}|${request.paydays}|${request.status}`}
                        request={request}
                        onReview={review}
                        busy={reviewing === request.id}
                        terms={terms}
                      />
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      </>
      )}
    </section>
  );
}
