import {
  Fragment,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { supabase } from "../lib/supabaseClient";
import { laterPaid, laterPayments, summarise } from "../lib/totals";
import { isSalesWorker } from "../lib/access";
import LaterPayments from "./LaterPayments";
import AddToSale from "./AddToSale";
import SalesSummary from "./SalesSummary";
import { workedOn, workerNames, workerParts } from "../lib/credits";
import {
  PERIODS,
  isCurrentOrLater,
  periodLabel,
  periodRange,
  stepPeriod,
} from "../lib/periods";
import { localDateString } from "../lib/reportUtils";

const METHOD_LABEL = { cash: "Cash", gcash: "GCash", credit: "Credit", bank: "Bank" };

// A later payment in a few words: method, amount and reference.
function laterPaymentShort(payment) {
  return `${METHOD_LABEL[payment.method] || payment.method} ${peso.format(
    payment.amount
  )}${payment.reference ? ` (ref ${payment.reference})` : ""}`;
}

// The same with its date, for the table and the CSV.
function laterPaymentLabel(payment) {
  return `${laterPaymentShort(payment)} on ${new Date(
    payment.paidAt
  ).toLocaleDateString()}`;
}

const peso = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
});

// Rows drawn at a time. A year of sales is over 20,000 rows, and drawing
// them all at once froze phones, so more are drawn as the end of the table
// scrolls into view. The count, the totals and the CSV still cover every
// matching sale.
const ROWS_STEP = 100;

// The same ordering as String.localeCompare, without setting it up again on
// every comparison.
const collator = new Intl.Collator();

function csvSafe(value) {
  const stringValue = String(value ?? "");
  return `"${stringValue.replaceAll('"', '""')}"`;
}

// Orders created before references were split per payment method only carry a
// single `referenceNo`, so fall back to it for those.
function refSummary(order) {
  const parts = [];

  if (order.gcashRef) parts.push(`GCash: ${order.gcashRef}`);
  if (order.creditRef) parts.push(`Credit: ${order.creditRef}`);
  if (order.bankRef) parts.push(`Bank: ${order.bankRef}`);
  if (!parts.length && order.referenceNo) parts.push(order.referenceNo);

  return parts.length ? parts.join(" / ") : "—";
}

// Proof images live in a private bucket, so they need a short-lived signed URL.
async function openProof(order) {
  const { data, error } = await supabase.storage
    .from("payment-proofs")
    .createSignedUrl(order.photoPath, 60);

  if (error) {
    console.error("Could not sign proof URL", error);
    alert(`Could not open the proof image: ${error.message}`);
    return;
  }

  window.open(data.signedUrl, "_blank", "noopener");
}

// An order's add-ons with what was charged. Orders that only carry names
// (from the localStorage import) fall back to the name alone.
function addOnLinesOf(order) {
  return (
    order.addOnLines ||
    (order.selectedAddOns || []).map((name) => ({ name, price: null }))
  );
}

function addOnLabel(line) {
  const name = line.qty > 1 ? `${line.qty} x ${line.name}` : line.name;
  return line.details ? `${name}: ${line.details}` : name;
}

/*
 * The commission behind the total: each service, any flat per-order amount,
 * and each add-on. Sales recorded before per-line commission was stored have
 * no lines, and show their total only, as they always did.
 */
function commissionBreakdown(order) {
  const services = (order.services || []).filter(
    (service) => service.commission !== null && service.commission !== undefined
  );
  const addOns = addOnLinesOf(order).filter(
    (line) => line.commission !== null && line.commission !== undefined
  );

  if (!services.length && !addOns.length) return [];

  const lineTotal =
    services.reduce((sum, service) => sum + Number(service.commission), 0) +
    addOns.reduce((sum, line) => sum + Number(line.commission), 0);
  const perOrder = Math.round((Number(order.commission || 0) - lineTotal) * 100) / 100;

  return [
    ...services.map((service) => ({
      key: `service-${service.id}`,
      label: `${service.category} - ${service.size}`,
      amount: Number(service.commission),
    })),
    ...(perOrder > 0
      ? [{ key: "per-order", label: "Per sales order", amount: perOrder }]
      : []),
    ...addOns.map((line, index) => ({
      key: `addon-${line.id || index}`,
      label: `${addOnLabel(line)} (${Number(line.commissionRate) || 0}%)`,
      amount: Number(line.commission),
    })),
  ].filter((line) => line.amount > 0);
}

// Services and add-ons added after the sale was recorded (supabase/24),
// oldest first, for the History panel.
function linesAddedLater(order) {
  return [
    ...(order.services || [])
      .filter((service) => service.addedBy)
      .map((service) => ({
        key: `service-${service.id}`,
        label: `${service.category} - ${service.size}`,
        price: service.price,
        addedAt: service.addedAt,
        addedBy: service.addedBy,
      })),
    ...addOnLinesOf(order)
      .filter((line) => line.addedBy)
      .map((line) => ({
        key: `addon-${line.id}`,
        label: `${addOnLabel(line)} (add-on)`,
        price: line.price,
        addedAt: line.addedAt,
        addedBy: line.addedBy,
      })),
  ].sort((a, b) => String(a.addedAt).localeCompare(String(b.addedAt)));
}

function getPaymentMethods(order) {
  const methods = [];

  if (order.paymentEnabled?.cash) methods.push("cash");
  if (order.paymentEnabled?.gcash) methods.push("gcash");
  if (order.paymentEnabled?.credit) methods.push("credit");
  if (order.paymentEnabled?.bank) methods.push("bank");
  if (order.paymentEnabled?.discount) methods.push("discount");

  laterPayments(order).forEach((payment) => {
    if (!methods.includes(payment.method)) methods.push(payment.method);
  });

  return methods;
}

function sortOrders(orders, sortBy) {
  const sorted = [...orders];

  if (sortBy === "newest" || sortBy === "oldest") {
    // Each sale's time is read once, not twice per comparison.
    const time = new Map(
      orders.map((order) => [order, new Date(order.createdAt).getTime()])
    );
    const direction = sortBy === "newest" ? -1 : 1;

    return sorted.sort((a, b) => direction * (time.get(a) - time.get(b)));
  }

  if (sortBy === "highest_total") {
    return sorted.sort((a, b) => Number(b.total || 0) - Number(a.total || 0));
  }

  if (sortBy === "lowest_total") {
    return sorted.sort((a, b) => Number(a.total || 0) - Number(b.total || 0));
  }

  if (sortBy === "plate_az") {
    return sorted.sort((a, b) =>
      collator.compare(String(a.plateNumber), String(b.plateNumber))
    );
  }

  if (sortBy === "worker_az") {
    return sorted.sort((a, b) =>
      collator.compare(String(a.washerName), String(b.washerName))
    );
  }

  return sorted;
}

// Each worker's commission on a sale, with the steps they did, when more
// than one worker shared it (supabase/25).
function commissionByWorker(order) {
  const parts = workerParts(order);
  if (parts.length < 2) return [];

  return parts.map((part) => ({
    key: part.key,
    label: part.processes.length ? `${part.name} (${part.processes.join(", ")})` : part.name,
    amount: part.commission,
  }));
}

function PaymentEditModal({
  order,
  onClose,
  onSave,
  onAddPayment,
  onRemovePayment,
  onAddToSale,
  workers,
  helpers,
  pricingData,
  addOns,
  commissionSettings,
}) {
  const [paymentForm, setPaymentForm] = useState({
    paymentEnabled: {
      cash: Boolean(order.paymentEnabled?.cash),
      gcash: Boolean(order.paymentEnabled?.gcash),
      credit: Boolean(order.paymentEnabled?.credit),
      bank: Boolean(order.paymentEnabled?.bank),
      discount: Boolean(order.paymentEnabled?.discount),
    },
    cash: order.cash || "",
    gcash: order.gcash || "",
    credit: order.credit || "",
    bank: order.bank || "",
    discount: order.discount || "",
    gcashRef: order.gcashRef || order.referenceNo || "",
    creditRef: order.creditRef || "",
    bankRef: order.bankRef || "",
    paymentNotes: order.paymentNotes || "",
  });

  const discount = paymentForm.paymentEnabled.discount
    ? Number(paymentForm.discount) || 0
    : 0;

  const updatedTotal = Math.max(
    Number(order.serviceTotal || 0) + Number(order.addOnTotal || 0) - discount,
    0
  );

  const updatedPaid =
    (paymentForm.paymentEnabled.cash ? Number(paymentForm.cash) || 0 : 0) +
    (paymentForm.paymentEnabled.gcash ? Number(paymentForm.gcash) || 0 : 0) +
    (paymentForm.paymentEnabled.credit ? Number(paymentForm.credit) || 0 : 0) +
    (paymentForm.paymentEnabled.bank ? Number(paymentForm.bank) || 0 : 0) +
    // Payments made after the sale count too (supabase/23).
    laterPaid(order);

  const updatedBalance = updatedTotal - updatedPaid;

  function updateField(field, value) {
    setPaymentForm((prev) => ({
      ...prev,
      [field]: value,
    }));
  }

  function togglePayment(method) {
    setPaymentForm((prev) => {
      const turningOff = prev.paymentEnabled[method];

      const next = {
        ...prev,
        paymentEnabled: {
          ...prev.paymentEnabled,
          [method]: !prev.paymentEnabled[method],
        },
        [method]: turningOff ? "" : prev[method],
      };

      if (turningOff && method === "gcash") next.gcashRef = "";
      if (turningOff && method === "credit") next.creditRef = "";
      if (turningOff && method === "bank") next.bankRef = "";

      return next;
    });
  }

  function handleSubmit(e) {
    e.preventDefault();

    onSave(order.id, paymentForm);
    onClose();
  }

  return (
    <div className="modal-backdrop">
      <form className="payment-modal" onSubmit={handleSubmit}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">Edit Sales Record</span>
            <h2>{order.id}</h2>
            <p>
              Plate: <strong>{order.plateNumber}</strong>
            </p>
          </div>

          <button type="button" className="ghost-btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="payment-summary-grid">
          <div>
            <span>Service/Add-on Total</span>
            <strong>
              {peso.format(
                Number(order.serviceTotal || 0) + Number(order.addOnTotal || 0)
              )}
            </strong>
          </div>

          <div>
            <span>Updated Total</span>
            <strong>{peso.format(updatedTotal)}</strong>
          </div>

          <div>
            <span>Updated Paid</span>
            <strong>{peso.format(updatedPaid)}</strong>
          </div>

          <div>
            <span>Updated Balance</span>
            <strong
              className={updatedBalance > 0 ? "danger-text" : "success-text"}
            >
              {peso.format(updatedBalance)}
            </strong>
          </div>
        </div>

        <AddToSale
          order={order}
          workers={workers}
          helpers={helpers}
          pricingData={pricingData}
          addOns={addOns}
          commissionSettings={commissionSettings}
          onAdd={onAddToSale}
        />

        <LaterPayments
          order={order}
          onAdd={onAddPayment}
          onRemove={onRemovePayment}
        />

        <h3 className="payment-modal-subhead">Payment taken at the sale</h3>

        <div className="payment-grid modal-payment-grid">
          <label className="check-label">
            <input
              type="checkbox"
              checked={paymentForm.paymentEnabled.cash}
              onChange={() => togglePayment("cash")}
            />
            Cash
          </label>

          <label className="check-label">
            <input
              type="checkbox"
              checked={paymentForm.paymentEnabled.gcash}
              onChange={() => togglePayment("gcash")}
            />
            GCash
          </label>

          <label className="check-label">
            <input
              type="checkbox"
              checked={paymentForm.paymentEnabled.credit}
              onChange={() => togglePayment("credit")}
            />
            Credit
          </label>

          <label className="check-label">
            <input
              type="checkbox"
              checked={paymentForm.paymentEnabled.bank}
              onChange={() => togglePayment("bank")}
            />
            Bank
          </label>

          <label className="check-label">
            <input
              type="checkbox"
              checked={paymentForm.paymentEnabled.discount}
              onChange={() => togglePayment("discount")}
            />
            Discount
          </label>
        </div>

        <div className="form-grid">
          <label>
            Cash Amount
            <input
              type="number"
              disabled={!paymentForm.paymentEnabled.cash}
              value={paymentForm.cash}
              onChange={(e) => updateField("cash", e.target.value)}
            />
          </label>

          <label>
            GCash Amount
            <input
              type="number"
              disabled={!paymentForm.paymentEnabled.gcash}
              value={paymentForm.gcash}
              onChange={(e) => updateField("gcash", e.target.value)}
            />
          </label>

          <label>
            Credit Amount
            <input
              type="number"
              disabled={!paymentForm.paymentEnabled.credit}
              value={paymentForm.credit}
              onChange={(e) => updateField("credit", e.target.value)}
            />
          </label>

          <label>
            Bank Amount
            <input
              type="number"
              disabled={!paymentForm.paymentEnabled.bank}
              value={paymentForm.bank}
              onChange={(e) => updateField("bank", e.target.value)}
            />
          </label>

          <label>
            Discount Amount
            <input
              type="number"
              disabled={!paymentForm.paymentEnabled.discount}
              value={paymentForm.discount}
              onChange={(e) => updateField("discount", e.target.value)}
            />
          </label>

          {paymentForm.paymentEnabled.gcash && (
            <label>
              GCash Reference Number
              <input
                type="text"
                value={paymentForm.gcashRef}
                onChange={(e) => updateField("gcashRef", e.target.value)}
                placeholder="GCash reference"
              />
            </label>
          )}

          {paymentForm.paymentEnabled.credit && (
            <label>
              Credit Reference Number
              <input
                type="text"
                value={paymentForm.creditRef}
                onChange={(e) => updateField("creditRef", e.target.value)}
                placeholder="Credit reference"
              />
            </label>
          )}

          {paymentForm.paymentEnabled.bank && (
            <label>
              Bank Reference Number
              <input
                type="text"
                value={paymentForm.bankRef}
                onChange={(e) => updateField("bankRef", e.target.value)}
                placeholder="Bank transfer reference"
              />
            </label>
          )}

          <label className="wide-field">
            Payment Notes
            <input
              type="text"
              value={paymentForm.paymentNotes}
              onChange={(e) => updateField("paymentNotes", e.target.value)}
              placeholder="Example: Customer paid remaining balance today"
            />
          </label>
        </div>

        <button className="submit-btn" type="submit">
          Save Payment Update
        </button>
      </form>
    </div>
  );
}

export default function SalesRecords({
  orders,
  archivedOrders = [],
  workers,
  onUpdateOrderPayment,
  onAddPayment,
  onRemovePayment,
  onAddToSale,
  helpers = [],
  pricingData = [],
  addOns = [],
  commissionSettings,
  onArchiveOrder,
  onRestoreOrder,
  // Admins get All / Per Day / Per Week / Per Month. Secretaries see one day
  // at a time: no tabs, only the day with Previous / Next.
  allPeriods = true,
}) {
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState("newest");
  const [editingPaymentOrder, setEditingPaymentOrder] = useState(null);
  const [showArchived, setShowArchived] = useState(false);

  const sourceOrders = showArchived ? archivedOrders : orders;

  // The sale in the Update Payment window, as it is now: adding or removing a
  // later payment replaces it in the list, and the window follows.
  const editingOrder = editingPaymentOrder
    ? [...orders, ...archivedOrders].find(
        (order) => order.dbId === editingPaymentOrder.dbId
      ) || editingPaymentOrder
    : null;
  const [expandedOrder, setExpandedOrder] = useState(null);

  const [filters, setFilters] = useState({
    dateFrom: "",
    dateTo: "",
    workerIds: [],
    paymentMethods: [],
    balanceStatus: "all",
  });

  // The Day / Week / Month tabs: a kind and any day inside the period. While
  // one is chosen it takes the place of Date From / Date To.
  const today = localDateString();
  const firstPeriod = allPeriods ? "all" : "day";
  const [period, setPeriod] = useState({ kind: firstPeriod, day: today });
  // The list of sales, or the Summary (the shop's daily sheet).
  const [view, setView] = useState("list");
  const range =
    period.kind === "all"
      ? { from: filters.dateFrom, to: filters.dateTo }
      : periodRange(period.kind, period.day);

  // The Summary has no Date From / Date To: All there is all time.
  const summaryFrom = period.kind === "all" ? "" : range.from;
  const summaryTo = period.kind === "all" ? "" : range.to;
  const summaryRange = useMemo(
    () => ({ from: summaryFrom, to: summaryTo }),
    [summaryFrom, summaryTo]
  );

  function toggleWorker(workerId) {
    setFilters((prev) => {
      const exists = prev.workerIds.includes(workerId);

      return {
        ...prev,
        workerIds: exists
          ? prev.workerIds.filter((id) => id !== workerId)
          : [...prev.workerIds, workerId],
      };
    });
  }

  function togglePaymentMethod(method) {
    setFilters((prev) => {
      const exists = prev.paymentMethods.includes(method);

      return {
        ...prev,
        paymentMethods: exists
          ? prev.paymentMethods.filter((item) => item !== method)
          : [...prev.paymentMethods, method],
      };
    });
  }

  function updateFilter(field, value) {
    setFilters((prev) => ({
      ...prev,
      [field]: value,
    }));
  }

  function clearFilters() {
    setSearch("");
    setPeriod({ kind: firstPeriod, day: today });
    setSortBy("newest");
    setFilters({
      dateFrom: "",
      dateTo: "",
      workerIds: [],
      paymentMethods: [],
      balanceStatus: "all",
    });
  }

  // The box updates as each letter is typed; the list follows a moment
  // later, so typing never waits on filtering a year of sales.
  const deferredSearch = useDeferredValue(search);

  // What search looks through, lowercased once per load of the sales rather
  // than for every sale on every keystroke.
  const searchFields = useMemo(() => {
    return new Map(
      sourceOrders.map((order) => [
        order,
        [
          order.id?.toLowerCase(),
          order.plateNumber?.toLowerCase(),
          workerNames(order).toLowerCase(),
          order.date?.toLowerCase(),
          order.referenceNo?.toLowerCase(),
          order.gcashRef?.toLowerCase(),
          order.creditRef?.toLowerCase(),
          order.bankRef?.toLowerCase(),
          // Every later payment's reference, removed ones too, so a sale can
          // be found by any reference it was ever given.
          (order.payments || [])
            .map((payment) => payment.reference)
            .join(" ")
            .toLowerCase(),
          order.services
            ?.map((service) => `${service.category} ${service.size}`)
            .join(" ")
            .toLowerCase() || "",
        ],
      ])
    );
  }, [sourceOrders]);

  const filteredAndSortedOrders = useMemo(() => {
    const query = deferredSearch.toLowerCase();

    const filtered = sourceOrders.filter((order) => {
      const matchesSearch = searchFields
        .get(order)
        .some((field) => field !== undefined && field.includes(query));

      const matchesDateFrom = !range.from || order.date >= range.from;

      const matchesDateTo = !range.to || order.date <= range.to;

      // Every sale the worker did anything on, not only the ones recorded
      // under them.
      const matchesWorker =
        filters.workerIds.length === 0 ||
        filters.workerIds.some((workerId) => workedOn(order, workerId));

      const orderPaymentMethods = getPaymentMethods(order);

      const matchesPayment =
        filters.paymentMethods.length === 0 ||
        filters.paymentMethods.some((method) =>
          orderPaymentMethods.includes(method)
        );

      const matchesBalance =
        filters.balanceStatus === "all" ||
        (filters.balanceStatus === "paid" && Number(order.balance || 0) <= 0) ||
        (filters.balanceStatus === "unpaid" && Number(order.balance || 0) > 0);

      return (
        matchesSearch &&
        matchesDateFrom &&
        matchesDateTo &&
        matchesWorker &&
        matchesPayment &&
        matchesBalance
      );
    });

    return sortOrders(filtered, sortBy);
  }, [
    sourceOrders,
    searchFields,
    deferredSearch,
    filters,
    range.from,
    range.to,
    sortBy,
  ]);

  // Totals for the rows the filters are showing, not just the ones drawn:
  // the list renders a page at a time, so visibleOrders would undercount.
  const summary = useMemo(
    () => summarise(filteredAndSortedOrders),
    [filteredAndSortedOrders]
  );

  const isFiltered = filteredAndSortedOrders.length !== sourceOrders.length;

  // Whether anything but the period tab narrows the list.
  const otherFilters =
    deferredSearch !== "" ||
    filters.workerIds.length > 0 ||
    filters.paymentMethods.length > 0 ||
    filters.balanceStatus !== "all";

  let summaryNote = " all time";
  if (showArchived) summaryNote = " archived";
  else if (period.kind !== "all" && !otherFilters)
    summaryNote = period.kind === "day" ? " on this day" : ` this ${period.kind}`;
  else if (isFiltered) summaryNote = " in this view";

  // How many rows are drawn, for this search, sort and filter. A new one
  // starts again from the top.
  const listKey = `${showArchived ? "archived" : "active"}|${deferredSearch}|${sortBy}|${JSON.stringify(filters)}|${range.from}|${range.to}`;
  const [shown, setShown] = useState({ key: listKey, count: ROWS_STEP });
  const shownCount = shown.key === listKey ? shown.count : ROWS_STEP;
  const visibleOrders = useMemo(
    () => filteredAndSortedOrders.slice(0, shownCount),
    [filteredAndSortedOrders, shownCount]
  );
  const hasMore = filteredAndSortedOrders.length > shownCount;
  const moreRef = useRef(null);

  const showMore = useCallback(() => {
    setShown((prev) => ({
      key: listKey,
      count: (prev.key === listKey ? prev.count : ROWS_STEP) + ROWS_STEP,
    }));
  }, [listKey]);

  // Draw the next rows a little before the end of the table is reached.
  // Re-armed after each batch, so a tall screen keeps filling.
  useEffect(() => {
    const target = moreRef.current;
    if (!hasMore || !target || typeof IntersectionObserver === "undefined") {
      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) showMore();
      },
      { rootMargin: "800px 0px" }
    );

    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, showMore, shownCount]);

  // The drawn rows, rebuilt only when they change. Typing in the search box
  // used to redraw every row on every letter; now only the list that
  // results is drawn.
  const tableRows = useMemo(
    () =>
      visibleOrders.length === 0 ? (
        <tr>
          <td colSpan="11" className="empty">
            No records found.
          </td>
        </tr>
      ) : (
        visibleOrders.map((order) => {
          const isOpen = expandedOrder === order.id;

          return (
          <Fragment key={order.id}>
          <tr
            className={`record-row${isOpen ? " is-open" : ""}`}
            onClick={() =>
              setExpandedOrder((prev) =>
                prev === order.id ? null : order.id
              )
            }
            aria-expanded={isOpen}
          >
            <td>
              <span className="record-caret">{isOpen ? "▾" : "▸"}</span>
              <strong>{order.id}</strong>
            </td>

            <td>{order.date}</td>

            <td>
              <strong>{order.plateNumber}</strong>
            </td>

            <td>{workerNames(order)}</td>

            <td>
              {order.services?.map((service) => (
                <div key={service.id} className="mini-service">
                  {service.category} - {service.size}
                  <br />
                  <strong>{peso.format(service.price)}</strong>
                </div>
              ))}
            </td>

            <td>
              {order.paymentEnabled?.cash && (
                <>
                  Cash: {peso.format(Number(order.cash) || 0)}
                  <br />
                </>
              )}
              {order.paymentEnabled?.gcash && (
                <>
                  GCash: {peso.format(Number(order.gcash) || 0)}
                  <br />
                </>
              )}
              {order.paymentEnabled?.credit && (
                <>
                  Credit: {peso.format(Number(order.credit) || 0)}
                  <br />
                </>
              )}
              {order.paymentEnabled?.bank && (
                <>
                  Bank: {peso.format(Number(order.bank) || 0)}
                  <br />
                </>
              )}
              {order.paymentEnabled?.discount && (
                <>
                  Discount: {peso.format(Number(order.discount) || 0)}
                  <br />
                </>
              )}
              {laterPayments(order).map((payment) => (
                <Fragment key={payment.id}>
                  <span className="later-payment-line">
                    + {laterPaymentLabel(payment)}
                  </span>
                  <br />
                </Fragment>
              ))}
              {order.paymentUpdatedAt && (
                <small>
                  Updated: {new Date(order.paymentUpdatedAt).toLocaleString()}
                  {order.paymentUpdatedBy ? ` by ${order.paymentUpdatedBy}` : ""}
                </small>
              )}
            </td>

            <td>{refSummary(order)}</td>

            <td>{peso.format(order.total)}</td>

            <td>{peso.format(order.totalPaid)}</td>

            <td
              className={
                Number(order.balance || 0) > 0
                  ? "danger-text"
                  : "success-text"
              }
            >
              {peso.format(order.balance)}
            </td>

            <td>
              <button
                className="table-action-btn"
                title="Edit this sale: services, add-ons and payment"
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingPaymentOrder(order);
                }}
              >
                🖍
              </button>

              {showArchived ? (
                <button
                  className="table-action-btn"
                  title="Put this sale back into the records"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRestoreOrder(order.id);
                  }}
                >
                  ↩
                </button>
              ) : (
                <button
                  className="table-action-btn danger"
                  title="Archive this sale"
                  onClick={(e) => {
                    e.stopPropagation();
                    onArchiveOrder(order.id);
                  }}
                >
                  🗄
                </button>
              )}
            </td>
          </tr>

          {isOpen && (
            <tr className="record-detail-row">
              <td colSpan="11">
                <div className="record-detail">
                  <div className="record-detail-grid">
                    <div>
                      <h4>Car and Customer</h4>
                      <dl>
                        <dt>Plate</dt>
                        <dd>{order.plateNumber || "—"}</dd>
                        <dt>Car Type</dt>
                        <dd>{order.carType || "—"}</dd>
                        <dt>Customer</dt>
                        <dd>{order.customerName || "—"}</dd>
                        <dt>Contact</dt>
                        <dd>{order.contactNumber || "—"}</dd>
                        <dt>Staff on Duty</dt>
                        <dd>{order.manager || "—"}</dd>
                      </dl>
                    </div>

                    <div>
                      <h4>Services and Add-ons</h4>
                      <dl>
                        {order.services?.map((service) => (
                          <Fragment key={service.id}>
                            <dt>
                              {service.category} - {service.size}
                            </dt>
                            <dd>{peso.format(service.price)}</dd>
                          </Fragment>
                        ))}
                        {addOnLinesOf(order).map((line, index) => (
                          <Fragment key={line.id || `${line.name}-${index}`}>
                            <dt>{addOnLabel(line)}</dt>
                            <dd>
                              {line.price === null || line.price === undefined
                                ? "add-on"
                                : peso.format(line.price)}
                            </dd>
                          </Fragment>
                        ))}
                        <dt>Service Total</dt>
                        <dd>{peso.format(order.serviceTotal || 0)}</dd>
                        <dt>Add-on Total</dt>
                        <dd>{peso.format(order.addOnTotal || 0)}</dd>
                      </dl>
                    </div>

                    <div>
                      <h4>Payment</h4>
                      <dl>
                        <dt>Total</dt>
                        <dd>{peso.format(order.total || 0)}</dd>
                        <dt>Paid</dt>
                        <dd>{peso.format(order.totalPaid || 0)}</dd>
                        <dt>Balance</dt>
                        <dd>{peso.format(order.balance || 0)}</dd>
                        <dt>References</dt>
                        <dd>{refSummary(order)}</dd>
                        <dt>Commission</dt>
                        <dd>
                          {peso.format(order.commission || 0)}
                          {order.commissionLabel
                            ? ` (${order.commissionLabel})`
                            : ""}
                        </dd>
                        {commissionBreakdown(order).map((line) => (
                          <Fragment key={line.key}>
                            <dt className="commission-line">
                              {line.label}
                            </dt>
                            <dd className="commission-line">
                              {peso.format(line.amount)}
                            </dd>
                          </Fragment>
                        ))}
                        {commissionByWorker(order).length > 0 && (
                          <>
                            <dt>By worker</dt>
                            <dd />
                            {commissionByWorker(order).map((line) => (
                              <Fragment key={line.key}>
                                <dt className="commission-line">{line.label}</dt>
                                <dd className="commission-line">
                                  {peso.format(line.amount)}
                                </dd>
                              </Fragment>
                            ))}
                          </>
                        )}
                      </dl>
                    </div>

                    <div>
                      <h4>History</h4>
                      <dl>
                        <dt>Recorded</dt>
                        <dd>
                          {order.createdAt
                            ? new Date(order.createdAt).toLocaleString()
                            : "—"}
                        </dd>

                        {order.archivedAt && (
                          <>
                            <dt>Archived</dt>
                            <dd>
                              {new Date(order.archivedAt).toLocaleString()}
                              {order.archivedBy ? ` by ${order.archivedBy}` : ""}
                            </dd>
                          </>
                        )}

                        {order.restoredAt && (
                          <>
                            <dt>Put back</dt>
                            <dd>
                              {new Date(order.restoredAt).toLocaleString()}
                              {order.restoredBy ? ` by ${order.restoredBy}` : ""}
                            </dd>
                          </>
                        )}

                        {order.paymentUpdatedAt && (
                          <>
                            <dt>Payment edited</dt>
                            <dd>
                              {new Date(order.paymentUpdatedAt).toLocaleString()}
                              {order.paymentUpdatedBy
                                ? ` by ${order.paymentUpdatedBy}`
                                : ""}
                            </dd>
                          </>
                        )}

                        {linesAddedLater(order).map((line) => (
                          <Fragment key={line.key}>
                            <dt>Added later</dt>
                            <dd>
                              {line.label} ({peso.format(line.price)}),{" "}
                              {new Date(line.addedAt).toLocaleString()} by{" "}
                              {line.addedBy}
                            </dd>
                          </Fragment>
                        ))}

                        {(order.payments || []).map((payment) => (
                          <Fragment key={payment.id}>
                            <dt>Paid later</dt>
                            <dd>
                              {laterPaymentShort(payment)},{" "}
                              {new Date(payment.paidAt).toLocaleString()}
                              {payment.recordedBy ? ` by ${payment.recordedBy}` : ""}
                            </dd>
                            {payment.removedAt && (
                              <>
                                <dt>Removed</dt>
                                <dd>
                                  {new Date(payment.removedAt).toLocaleString()}
                                  {payment.removedBy
                                    ? ` by ${payment.removedBy}`
                                    : ""}
                                </dd>
                              </>
                            )}
                          </Fragment>
                        ))}
                      </dl>

                      <h4>Proof and Notes</h4>
                      <dl>
                        <dt>Photo Proof</dt>
                        <dd>
                          {order.photoPath ? (
                            <button
                              type="button"
                              className="link-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                openProof(order);
                              }}
                            >
                              View {order.photoName || "image"}
                            </button>
                          ) : order.photoName ? (
                            `${order.photoName} (image was not stored)`
                          ) : (
                            "—"
                          )}
                        </dd>
                        <dt>Notes</dt>
                        <dd>{order.notes || "—"}</dd>
                        <dt>Payment Notes</dt>
                        <dd>{order.paymentNotes || "—"}</dd>
                      </dl>
                    </div>
                  </div>
                </div>
              </td>
            </tr>
          )}
          </Fragment>
          );
        })
      ),
    [visibleOrders, expandedOrder, showArchived, onArchiveOrder, onRestoreOrder]
  );

  function exportCSV() {
    if (filteredAndSortedOrders.length === 0) {
      alert("No filtered data to export.");
      return;
    }

    const headers = [
      "Sales Order ID",
      "Date",
      "Plate Number",
      "Customer Name",
      "Contact Number",
      "Car Type",
      "Workers",
      "Staff on Duty",
      "Services",
      "Add-ons",
      "Service Total",
      "Add-on Total",
      "Cash",
      "GCash",
      "Credit",
      "Bank",
      "Discount",
      "Total",
      "Paid",
      "Balance",
      "Commission",
      "Commission Rule",
      "Commission by Worker",
      "GCash Reference",
      "Credit Reference",
      "Bank Reference",
      "Paid Later",
      "Later Payments",
      "Payment Notes",
      "Payment Updated At",
      "Photo Proof",
      "Notes",
      "Created At",
    ];

    const rows = filteredAndSortedOrders.map((order) => {
      // Package and size only, as the add-ons are named without a price
      // (client request, 2026-11-02). The amount is in Service Total.
      const services = order.services
        ?.map((service) => `${service.category} - ${service.size}`)
        .join(" | ");

      return [
        order.id,
        order.date,
        order.plateNumber,
        order.customerName,
        order.contactNumber,
        order.carType,
        workerNames(order),
        order.manager,
        services,
        addOnLinesOf(order).map(addOnLabel).join(" | "),
        order.serviceTotal,
        order.addOnTotal,
        order.paymentEnabled?.cash ? order.cash : "",
        order.paymentEnabled?.gcash ? order.gcash : "",
        order.paymentEnabled?.credit ? order.credit : "",
        order.paymentEnabled?.bank ? order.bank : "",
        order.paymentEnabled?.discount ? order.discount : "",
        order.total,
        order.totalPaid,
        order.balance,
        order.commission,
        order.commissionLabel,
        workerParts(order)
          .map((part) => `${part.name} ${part.commission.toFixed(2)}`)
          .join(" | "),
        order.gcashRef || order.referenceNo,
        order.creditRef,
        order.bankRef,
        laterPaid(order),
        laterPayments(order).map(laterPaymentLabel).join(" | "),
        order.paymentNotes,
        order.paymentUpdatedAt,
        order.photoName,
        order.notes,
        order.createdAt,
      ];
    });

    const csvContent = [
      headers.map(csvSafe).join(","),
      ...rows.map((row) => row.map(csvSafe).join(",")),
    ].join("\n");

    const blob = new Blob([csvContent], {
      type: "text/csv;charset=utf-8;",
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const date = new Date().toISOString().split("T")[0];

    link.href = url;
    link.download = `mk4-auto-care-filtered-sales-${date}.csv`;
    link.click();

    URL.revokeObjectURL(url);
  }

  return (
    <section className="records-page">
      <div className="dashboard-header">
        <div>
          <span className="eyebrow">Sales Records</span>
          <h2>{view === "summary" ? "Sales Summary" : "Searchable Order History"}</h2>
        </div>

        {view === "list" && (
          <div className="action-row">
            <button className="secondary-btn no-margin" onClick={exportCSV}>
              Export Filtered CSV
            </button>
          </div>
        )}
      </div>

      <div className="records-views no-print">
        <div className="toggle-group" role="tablist" aria-label="Sales Records view">
          <button
            type="button"
            role="tab"
            aria-selected={view === "list"}
            className={view === "list" ? "active" : ""}
            onClick={() => setView("list")}
          >
            Sales List
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "summary"}
            className={view === "summary" ? "active" : ""}
            onClick={() => setView("summary")}
          >
            Summary
          </button>
        </div>

        {view === "list" && (
          <div className="toggle-group">
            <button
              type="button"
              className={showArchived ? "" : "active"}
              onClick={() => setShowArchived(false)}
            >
              Active
            </button>
            <button
              type="button"
              className={showArchived ? "active" : ""}
              onClick={() => setShowArchived(true)}
            >
              Archived{archivedOrders.length ? ` (${archivedOrders.length})` : ""}
            </button>
          </div>
        )}

        {view === "list" && showArchived && (
          <p className="records-views-note">
            Archived sales are out of every report and total. Putting one back
            returns it to the records exactly as it was.
          </p>
        )}
      </div>

      {view === "list" && (
        <div className="filter-card">
          <div className="filter-top">
            <label>
              Search
              <input
                type="search"
                placeholder="Search order ID, plate, worker, service, ref no..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>

            <label>
              Sort By
              <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="highest_total">Highest total</option>
                <option value="lowest_total">Lowest total</option>
                <option value="plate_az">Plate A-Z</option>
                <option value="worker_az">Worker A-Z</option>
              </select>
            </label>

            {period.kind === "all" && (
              <>
                <label>
                  Date From
                  <input
                    type="date"
                    value={filters.dateFrom}
                    onChange={(e) => updateFilter("dateFrom", e.target.value)}
                  />
                </label>

                <label>
                  Date To
                  <input
                    type="date"
                    value={filters.dateTo}
                    onChange={(e) => updateFilter("dateTo", e.target.value)}
                  />
                </label>
              </>
            )}

            <label>
              Balance
              <select
                value={filters.balanceStatus}
                onChange={(e) => updateFilter("balanceStatus", e.target.value)}
              >
                <option value="all">All</option>
                <option value="paid">Paid / No Balance</option>
                <option value="unpaid">With Balance</option>
              </select>
            </label>
          </div>

          <div className="filter-groups">
            <div>
              <strong>Worker Filter</strong>
              <div className="filter-checks">
                {workers.filter(isSalesWorker).map((worker) => (
                  <label className="check-label compact-check" key={worker.id}>
                    <input
                      type="checkbox"
                      checked={filters.workerIds.includes(worker.id)}
                      onChange={() => toggleWorker(worker.id)}
                    />
                    {worker.name}
                  </label>
                ))}
              </div>
            </div>

            <div>
              <strong>Payment Filter</strong>
              <div className="filter-checks">
                {["cash", "gcash", "credit", "bank", "discount"].map((method) => (
                  <label className="check-label compact-check" key={method}>
                    <input
                      type="checkbox"
                      checked={filters.paymentMethods.includes(method)}
                      onChange={() => togglePaymentMethod(method)}
                    />
                    {method.toUpperCase()}
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="filter-footer">
            <span>
              Showing <strong>{filteredAndSortedOrders.length}</strong> of{" "}
              <strong>{sourceOrders.length}</strong> records
            </span>

            <button className="ghost-btn" onClick={clearFilters}>
              Clear Filters
            </button>
          </div>
        </div>

      )}

      <div className="records-period">
        {allPeriods && (
          <div className="toggle-group no-print" role="tablist" aria-label="Sales period">
            {PERIODS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={period.kind === option.value}
                className={period.kind === option.value ? "active" : ""}
                onClick={() => setPeriod({ kind: option.value, day: today })}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}

        {period.kind !== "all" && (
          <div className="records-period-step">
            <button
              type="button"
              className="ghost-btn no-print"
              onClick={() =>
                setPeriod((prev) => ({
                  ...prev,
                  day: stepPeriod(prev.kind, prev.day, -1),
                }))
              }
            >
              ← Previous
            </button>
            <input
              className="no-print"
              type="date"
              aria-label={period.kind === "day" ? "Day" : `Any day in the ${period.kind}`}
              value={period.day}
              max={today}
              onChange={(e) => {
                // A day typed past today (max only limits the calendar)
                // would leave Next off and many Previous clicks to get back.
                const day = e.target.value;
                if (day) {
                  setPeriod((prev) => ({ ...prev, day: day > today ? today : day }));
                }
              }}
            />
            <button
              type="button"
              className="ghost-btn no-print"
              disabled={isCurrentOrLater(period.kind, period.day, today)}
              onClick={() =>
                setPeriod((prev) => ({
                  ...prev,
                  day: stepPeriod(prev.kind, prev.day, 1),
                }))
              }
            >
              Next →
            </button>
            <strong className="records-period-label">
              {periodLabel(period.kind, period.day)}
            </strong>
          </div>
        )}
      </div>

      {view === "summary" && (
        <SalesSummary
          orders={orders}
          range={summaryRange}
          label={periodLabel(period.kind, period.day)}
          pricingData={pricingData}
          addOns={addOns}
        />
      )}

      {view === "list" && (
        <>
        <div className="records-summary">
          <div className="records-summary-main">
            <span>Total Sales</span>
            <strong>{peso.format(summary.sales)}</strong>
            <small>
              {summary.cars} {summary.cars === 1 ? "car" : "cars"}
              {summaryNote}
            </small>
          </div>

          <div className="records-summary-grid">
            <div>
              <span>Cash</span>
              <strong>{peso.format(summary.cash)}</strong>
            </div>
            <div>
              <span>GCash</span>
              <strong>{peso.format(summary.gcash)}</strong>
            </div>
            <div>
              <span>Credit</span>
              <strong>{peso.format(summary.credit)}</strong>
            </div>
            <div>
              <span>Bank</span>
              <strong>{peso.format(summary.bank)}</strong>
            </div>
            <div>
              <span>Discounts</span>
              <strong>{peso.format(summary.discount)}</strong>
            </div>
            <div>
              <span>Commission</span>
              <strong>{peso.format(summary.commission)}</strong>
            </div>
            <div className={summary.balance > 0 ? "is-owed" : ""}>
              <span>Unpaid</span>
              <strong>{peso.format(summary.balance)}</strong>
            </div>
          </div>
        </div>

        <div className="table-wrap records-table">
          <table>
            <thead>
              <tr>
                <th>Order ID</th>
                <th>Date</th>
                <th>Plate</th>
                <th>Worker</th>
                <th>Services</th>
                <th>Payment</th>
                <th>Ref No.</th>
                <th>Total</th>
                <th>Paid</th>
                <th>Balance</th>
                <th>Actions</th>
              </tr>
            </thead>

            <tbody>
              {tableRows}
            </tbody>
          </table>
        </div>

        {hasMore && (
          <div className="records-more" ref={moreRef}>
            <button type="button" className="ghost-btn" onClick={showMore}>
              Show more records
            </button>
          </div>
        )}
        </>
      )}

      {editingOrder && (
        <PaymentEditModal
          order={editingOrder}
          onClose={() => setEditingPaymentOrder(null)}
          onSave={onUpdateOrderPayment}
          onAddPayment={onAddPayment}
          onRemovePayment={onRemovePayment}
          onAddToSale={onAddToSale}
          workers={workers}
          helpers={helpers}
          pricingData={pricingData}
          addOns={addOns}
          commissionSettings={commissionSettings}
        />
      )}
    </section>
  );
}