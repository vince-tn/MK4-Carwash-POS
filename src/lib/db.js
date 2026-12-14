import { supabase } from "./supabaseClient";
import { fetchAllPages } from "./paging";

/*
 * Data access for the POS.
 *
 * The database is normalised (orders with order_services / order_addons child
 * rows, snake_case columns) while the components work in camelCase with the
 * services and add-ons nested inside each order. Everything in this file
 * exists to keep that translation in one place, so the components did not have
 * to change when the app moved off localStorage.
 */

const ORDER_SELECT = `
  id, sales_order_id, order_date, plate_number, customer_name, contact_number,
  car_type, car_brand, worker_id, worker_name, manager,
  service_total, addon_total, cash, gcash, credit, bank, discount, payment_enabled,
  total, total_paid, balance, commission, commission_label,
  gcash_ref, credit_ref, bank_ref, reference_no, payment_notes, payment_updated_at,
  photo_name, photo_path, notes, created_at, archived_at, archived_by,
  restored_at, restored_by, payment_updated_by,
  order_services (
    id, category, size, price, commission_type, commission_rate, commission,
    created_at, added_by
  ),
  order_addons (
    id, name, qty, unit_price, price, commission_rate, commission, details,
    created_at, added_by
  ),
  order_credits (
    id, kind, order_service_id, order_addon_id, worker_id, worker_name,
    process, share, sales_amount, commission, rule_label, added_by
  ),
  order_payments (
    id, method, amount, reference, proof_path, proof_name, note, paid_at,
    recorded_by, removed_at, removed_by
  )
`;

const EMPTY_PAYMENT_ENABLED = {
  cash: false,
  gcash: false,
  credit: false,
  bank: false,
  discount: false,
};

function num(value) {
  return Number(value) || 0;
}

// Per-line commission is null on sales recorded before it was stored (13),
// and that null is how Sales Records knows to show only the total.
function numOrNull(value) {
  return value === null || value === undefined || value === ""
    ? null
    : Number(value) || 0;
}

/* ------------------------------------------------------------------ orders */

function toAppOrder(row) {
  return {
    id: row.sales_order_id,
    dbId: row.id,
    date: row.order_date,
    plateNumber: row.plate_number || "",
    customerName: row.customer_name || "",
    contactNumber: row.contact_number || "",
    carType: row.car_type || "",
    carBrand: row.car_brand || "",
    workerId: row.worker_id || "",
    washerName: row.worker_name || "",
    manager: row.manager || "",
    services: (row.order_services || []).map((service) => ({
      id: service.id,
      category: service.category,
      size: service.size,
      price: num(service.price),
      commissionType: service.commission_type || "",
      commissionRate: num(service.commission_rate),
      commission: numOrNull(service.commission),
      ...addedLater(service),
    })),
    selectedAddOns: (row.order_addons || []).map((addOn) => addOn.name),
    addOnLines: (row.order_addons || []).map((addOn) => ({
      id: addOn.id,
      name: addOn.name,
      qty: Number(addOn.qty) || 1,
      unitPrice: num(addOn.unit_price ?? addOn.price),
      price: num(addOn.price),
      commissionRate: numOrNull(addOn.commission_rate),
      commission: numOrNull(addOn.commission),
      details: addOn.details || "",
      ...addedLater(addOn),
    })),
    // Who earned what (supabase/25). lib/credits reads these.
    credits: (row.order_credits || []).map(toAppCredit),
    paymentEnabled: row.payment_enabled || { ...EMPTY_PAYMENT_ENABLED },
    cash: row.cash ?? "",
    gcash: row.gcash ?? "",
    credit: row.credit ?? "",
    bank: row.bank ?? "",
    discount: row.discount ?? "",
    gcashRef: row.gcash_ref || "",
    creditRef: row.credit_ref || "",
    bankRef: row.bank_ref || "",
    referenceNo: row.reference_no || "",
    paymentNotes: row.payment_notes || "",
    paymentUpdatedAt: row.payment_updated_at || "",
    serviceTotal: num(row.service_total),
    addOnTotal: num(row.addon_total),
    total: num(row.total),
    totalPaid: num(row.total_paid),
    balance: num(row.balance),
    commission: num(row.commission),
    commissionLabel: row.commission_label || "",
    photoName: row.photo_name || "",
    photoPath: row.photo_path || "",
    notes: row.notes || "",
    createdAt: row.created_at,
    archivedAt: row.archived_at || null,
    archivedBy: row.archived_by || "",
    restoredAt: row.restored_at || null,
    restoredBy: row.restored_by || "",
    paymentUpdatedBy: row.payment_updated_by || "",
    // Payments made after the sale (supabase/23), oldest first. Removed ones
    // are kept for the history and left out of every total (lib/totals).
    payments: (row.order_payments || []).map(toAppPayment).sort((a, b) =>
      String(a.paidAt).localeCompare(String(b.paidAt))
    ),
  };
}

// A service or add-on added to the sale after it was recorded (supabase/24)
// carries who added it and when. Lines recorded with the sale have no
// added_by, and get neither.
function addedLater(line) {
  return line.added_by
    ? { addedBy: line.added_by, addedAt: line.created_at }
    : { addedBy: "", addedAt: null };
}

function toAppCredit(row) {
  return {
    id: row.id,
    kind: row.kind,
    serviceId: row.order_service_id || "",
    addOnId: row.order_addon_id || "",
    workerId: row.worker_id || "",
    workerName: row.worker_name || "Unknown",
    process: row.process || "",
    share: num(row.share),
    salesAmount: num(row.sales_amount),
    commission: num(row.commission),
    ruleLabel: row.rule_label || "",
    addedBy: row.added_by || "",
  };
}

// A line's credits as create_order and add_to_sale take them (supabase/25).
function toCreditRows(credits) {
  return (credits || []).map((credit) => ({
    worker_id: credit.workerId,
    process: credit.process || null,
    share: Number(credit.share) || 0,
    sales_amount: num(credit.salesAmount),
    commission: num(credit.commission),
    rule_label: credit.ruleLabel || null,
  }));
}

function toSaleCreditRows(saleCredits) {
  return (saleCredits || []).map((credit) => ({
    worker_id: credit.workerId,
    commission: num(credit.commission),
    rule_label: credit.ruleLabel || null,
  }));
}

function toAppPayment(row) {
  return {
    id: row.id,
    method: row.method,
    amount: Number(row.amount) || 0,
    reference: row.reference || "",
    proofPath: row.proof_path || "",
    proofName: row.proof_name || "",
    note: row.note || "",
    paidAt: row.paid_at,
    recordedBy: row.recorded_by || "",
    removedAt: row.removed_at || null,
    removedBy: row.removed_by || "",
  };
}

// One sale as stored, for showing a sale just recorded exactly as the
// database filed it (its worker, its credits).
export async function fetchOrder(dbId) {
  return fetchOrderById(dbId);
}

async function fetchOrderById(dbId) {
  const { data, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT)
    .eq("id", dbId)
    .single();

  if (error) throw error;
  return toAppOrder(data);
}

/*
 * A payment made after the sale (supabase/23). The database checks it is not
 * more than what is still owed, stamps the time and who recorded it, and
 * brings the sale's Paid and Balance up to date; the sale is read back so
 * the screen shows exactly what was stored.
 */
export async function addOrderPayment(orderDbId, payment) {
  const { error } = await supabase.from("order_payments").insert({
    order_id: orderDbId,
    method: payment.method,
    amount: num(payment.amount),
    reference: payment.reference?.trim() || null,
    proof_path: payment.proofPath || null,
    proof_name: payment.proofName || null,
    note: payment.note?.trim() || null,
  });

  if (error) throw error;
  return fetchOrderById(orderDbId);
}

/*
 * Services and add-ons added to a sale after it was recorded (supabase/24).
 * One call: the database adds the lines and raises the sale's totals and
 * commission by exactly what was added, or does nothing at all. Each line
 * carries the commission the app worked out (lib/commission
 * creditSale), with who earns it (supabase/25). The sale is read back so the
 * screen shows what was stored.
 */
export async function addToSale(orderDbId, { services = [], addOnLines = [], saleCredits = [] }) {
  const { error } = await supabase.rpc("add_to_sale", {
    p_order_id: orderDbId,
    p_services: services.map((service) => ({
      category: service.category,
      size: service.size || "",
      price: num(service.price),
      commission_type: service.commissionType || null,
      commission_rate: num(service.commissionRate),
      commission: num(service.commission),
      credits: toCreditRows(service.credits),
    })),
    p_addons: addOnLines.map((line) => ({
      name: line.name,
      qty: Number(line.qty) || 1,
      unit_price: num(line.unitPrice ?? line.price),
      price: num(line.price),
      commission_rate: num(line.commissionRate),
      commission: num(line.commission),
      details: line.details?.trim() || null,
      credits: toCreditRows(line.credits),
    })),
    p_sale_credits: toSaleCreditRows(saleCredits),
  });

  if (error) throw error;
  return fetchOrderById(orderDbId);
}

// Marks a later payment removed. It stays in the history; it stops counting.
export async function removeOrderPayment(orderDbId, paymentId) {
  const { data, error } = await supabase
    .from("order_payments")
    .update({ removed_at: new Date().toISOString() })
    .eq("id", paymentId)
    .is("removed_at", null)
    .select("id");

  if (error) throw error;

  if (!data || !data.length) {
    throw new Error("That payment was already removed, or could not be changed.");
  }

  return fetchOrderById(orderDbId);
}

export async function fetchArchivedOrders() {
  return fetchOrderList({ archived: true });
}

export async function fetchOrders() {
  return fetchOrderList({ archived: false });
}

async function fetchOrderList({ archived }) {
  // PostgREST caps a response at 1000 rows and does so silently, so a single
  // select would quietly start dropping orders about three weeks into
  // trading and every report would be wrong without saying so. Every page is
  // read, several at a time (lib/paging).
  const rows = await fetchAllPages(async (from, to, withCount) => {
    // id breaks ties, so the order of rows across pages is fixed.
    let query = supabase
      .from("orders")
      .select(ORDER_SELECT, withCount ? { count: "exact" } : undefined);

    // Archived sales are kept out of every list, total and report. They are
    // only ever read on purpose, by the Archived view.
    query = archived
      ? query.not("archived_at", "is", null)
      : query.is("archived_at", null);

    const { data, error, count } = await query
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);

    if (error) throw error;
    return { rows: data || [], count };
  });

  // A sale recorded while the pages are being read pushes every later row
  // down one place, so the last order of one page comes back again at the top
  // of the next. Keep one copy of each, or it is counted twice in every total.
  const unique = new Map(rows.map((row) => [row.id, row]));

  return [...unique.values()].map(toAppOrder);
}

function toOrderRow(order) {
  // A worker_id only exists once workers live in the database; guard against
  // the id being a leftover local string rather than a uuid.
  const workerId =
    typeof order.workerId === "string" && order.workerId.includes("-") &&
    order.workerId.length === 36
      ? order.workerId
      : null;

  return {
    order_date: order.date,
    plate_number: order.plateNumber,
    customer_name: order.customerName || null,
    contact_number: order.contactNumber || null,
    car_type: order.carType || null,
    car_brand: order.carBrand || null,
    worker_id: workerId,
    worker_name: order.washerName || null,
    manager: order.manager || null,
    service_total: num(order.serviceTotal),
    addon_total: num(order.addOnTotal),
    cash: num(order.cash),
    gcash: num(order.gcash),
    credit: num(order.credit),
    bank: num(order.bank),
    discount: num(order.discount),
    payment_enabled: order.paymentEnabled || EMPTY_PAYMENT_ENABLED,
    total: num(order.total),
    total_paid: num(order.totalPaid),
    balance: num(order.balance),
    commission: num(order.commission),
    commission_label: order.commissionLabel || null,
    gcash_ref: order.gcashRef || null,
    credit_ref: order.creditRef || null,
    bank_ref: order.bankRef || null,
    photo_name: order.photoName || null,
    photo_path: order.photoPath || null,
    notes: order.notes || null,
  };
}

function toServiceRows(order) {
  return (order.services || [])
    .filter((service) => service.category)
    .map((service) => ({
      category: service.category,
      size: service.size || "",
      price: num(service.price),
      commission_type: service.commissionType || null,
      commission_rate: num(service.commissionRate),
      commission: numOrNull(service.commission),
      ...(service.credits ? { credits: toCreditRows(service.credits) } : {}),
    }));
}

/*
 * The Worker Form hands over addOnLines: each add-on with the price charged
 * (the worker's own amount for Labor), its commission and any labor
 * description. Orders from the localStorage import have only names, so their
 * prices come from the caller's price list as before.
 */
function toAddOnRows(order) {
  if (order.addOnLines) {
    return order.addOnLines.map((line) => ({
      name: line.name,
      ...(line.qty ? { qty: Number(line.qty) || 1, unit_price: num(line.unitPrice) } : {}),
      price: num(line.price),
      commission_rate: numOrNull(line.commissionRate),
      commission: numOrNull(line.commission),
      details: line.details || null,
      ...(line.credits ? { credits: toCreditRows(line.credits) } : {}),
    }));
  }

  return (order.selectedAddOns || []).map((name) => ({
    name,
    price: num(order.addOnPrices?.[name]),
  }));
}

/*
 * The database numbers the sale and writes it together with its services and
 * add-ons in one transaction (supabase/10_create_order.sql). Numbering it
 * here could not work: a signed-out worker cannot read the day's orders, so
 * every device started at 001 and collided on the unique sales_order_id.
 */
export async function createOrder(order) {
  const { data, error } = await supabase.rpc("create_order", {
    p_order: {
      ...toOrderRow(order),
      services: toServiceRows(order),
      addons: toAddOnRows(order),
      // Always sent by this version, even empty: it tells create_order the
      // credits are complete (supabase/25).
      sale_credits: toSaleCreditRows(order.saleCredits),
    },
  });

  if (error) throw error;

  // Built from what was sent rather than re-read, because a signed-out
  // worker may not select from orders. addOnPrices is a lookup the caller
  // passed in, not a field.
  const saved = {
    ...order,
    id: data.sales_order_id,
    dbId: data.id,
    createdAt: data.created_at,
  };
  delete saved.addOnPrices;

  return saved;
}

/*
 * Imported orders keep the sales order number and date the device gave them,
 * so they bypass create_order and its numbering. Signed-in staff only.
 */
async function importOrder(order) {
  const id = crypto.randomUUID();

  const { error } = await supabase
    .from("orders")
    .insert({ id, sales_order_id: order.id, ...toOrderRow(order) });

  if (error) throw error;

  const services = toServiceRows(order).map((row) => ({ ...row, order_id: id }));

  if (services.length) {
    const { error: serviceError } = await supabase
      .from("order_services")
      .insert(services);
    if (serviceError) throw serviceError;
  }

  const addOns = toAddOnRows(order).map((row) => ({ ...row, order_id: id }));

  if (addOns.length) {
    const { error: addOnError } = await supabase
      .from("order_addons")
      .insert(addOns);
    if (addOnError) throw addOnError;
  }
}

export async function updateOrderPayment(dbId, patch) {
  const { data, error } = await supabase
    .from("orders")
    .update({
      payment_enabled: patch.paymentEnabled,
      cash: num(patch.cash),
      gcash: num(patch.gcash),
      credit: num(patch.credit),
      bank: num(patch.bank),
      discount: num(patch.discount),
      gcash_ref: patch.gcashRef || null,
      credit_ref: patch.creditRef || null,
      bank_ref: patch.bankRef || null,
      payment_notes: patch.paymentNotes || null,
      payment_updated_at: new Date().toISOString(),
      payment_updated_by: patch.paymentUpdatedBy || null,
      total: num(patch.total),
      total_paid: num(patch.totalPaid),
      balance: num(patch.balance),
    })
    .eq("id", dbId)
    .select(ORDER_SELECT)
    .single();

  if (error) throw error;
  return toAppOrder(data);
}

/*
 * Takes a sale out of the records without losing it.
 *
 * The row, its services, its add-ons and its payment proof all stay. Only
 * archived_at is set, which every list and total filters on. restoreOrder
 * clears it again. There is deliberately no delete: 20 removed the policy
 * that allowed one.
 */
export async function archiveOrder(dbId, archivedBy) {
  // Clears any earlier restore, so a sale shows its current state rather than
  // both at once.
  return setArchived(dbId, {
    archived_at: new Date().toISOString(),
    archived_by: archivedBy || null,
    restored_at: null,
    restored_by: null,
  });
}

export async function restoreOrder(dbId, restoredBy) {
  return setArchived(dbId, {
    archived_at: null,
    archived_by: null,
    restored_at: new Date().toISOString(),
    restored_by: restoredBy || null,
  });
}

async function setArchived(dbId, changes) {
  // Checked the same way as deleteWorker: an update no policy allows is
  // reported as success affecting nothing, which would drop the row from the
  // screen and bring it back on the next load.
  const { data, error } = await supabase
    .from("orders")
    .update(changes)
    .eq("id", dbId)
    .select(ORDER_SELECT)
    .single();

  if (error) throw error;

  if (!data) {
    throw new Error(
      "The database refused that change. Check that supabase/20_archive_sales.sql has been run."
    );
  }

  return toAppOrder(data);
}

/*
 * Deletes payment proof images, a thousand per request (the storage API's
 * limit). Called after the sales they belong to are deleted: until now a
 * deleted sale left its image behind, quietly using up the 1 GB quota.
 */
export async function removeProofs(paths) {
  const unique = [...new Set(paths.filter(Boolean))];

  for (let start = 0; start < unique.length; start += 1000) {
    const { error } = await supabase.storage
      .from("payment-proofs")
      .remove(unique.slice(start, start + 1000));

    if (error) throw error;
  }
}

/* ------------------------------------------------------------------ access */

/*
 * Who the signed-in user is, from my_access() (supabase/14_roles.sql).
 *
 * installed: false means that migration has not run, and the app keeps its
 * old behavior. Any other failure is a real error and is thrown.
 */
export async function fetchAccess() {
  const { data, error } = await supabase.rpc("my_access");

  if (error) {
    // PostgREST's code for "no such function".
    if (error.code === "PGRST202") return { installed: false, role: null };

    // Refused: from 16 only signed-in users may ask, so roles are on and
    // nobody is signed in.
    if (error.code === "42501") return { installed: true, role: null };

    throw error;
  }

  return {
    installed: true,
    role: data?.role || null,
    // A login several employees share, such as worker@mk4.pos (15).
    shared: Boolean(data?.shared),
    employeeId: data?.employee_id || null,
    name: data?.name || "",
  };
}

/*
 * The active employees on the signed-in login, for the Worker Form: just the
 * worker on a personal login, every worker on the shared one. my_employees()
 * (15) returns only names and commission rules. Before 15 it does not exist,
 * and the login's own record comes from the employees table as in 14.
 */
export async function fetchMyEmployees() {
  const { data, error } = await supabase.rpc("my_employees");

  if (error) {
    if (error.code === "PGRST202") return fetchWorkers();
    throw error;
  }

  return (data || []).map(toAppWorker);
}

/*
 * Every active worker, for choosing who helped on a car (supabase/25). A
 * personal worker login sees only itself through my_employees().
 */
export async function fetchActiveWorkers() {
  const { data, error } = await supabase.rpc("active_workers");

  if (error) throw error;
  return (data || []).map((row) => toAppWorker({ ...row, role: "Worker", status: "Active" }));
}

/* ------------------------------------------------------------------ logins */

/*
 * The admin Logins page: list, create, change password, log out everywhere,
 * delete. Creating logins and setting passwords needs Supabase's secret key,
 * so this goes through the admin-logins Edge Function
 * (supabase/functions/admin-logins), which refuses anyone but an admin.
 *
 * Before that function is deployed the call gets a 404 or no answer at all,
 * and the error carries notSetUp so the page can say what to do.
 */
export async function manageLogins(action, args = {}) {
  const { data, error } = await supabase.functions.invoke("admin-logins", {
    body: { action, ...args },
  });

  if (!error) return data;

  if (error.name === "FunctionsHttpError") {
    const response = error.context;
    const body = await response.json().catch(() => null);

    // The function's own errors have "error"; Supabase's gateway, which
    // answers when the function is missing, uses "message".
    if (!body?.error && response.status === 404) throw notSetUp();
    throw new Error(
      body?.error || body?.message || `Login management failed (${response.status}).`
    );
  }

  throw notSetUp();
}

function notSetUp() {
  const error = new Error(
    "Could not reach login management. Check the connection; if it has never worked, it has not been set up yet."
  );
  error.notSetUp = true;
  return error;
}

/* ----------------------------------------------------------------- workers */

function toAppWorker(row) {
  return {
    id: row.id,
    name: row.name,
    role: row.role || "Worker",
    // undefined when the database predates login emails (before 14), so
    // saves leave the column out rather than fail on it.
    loginEmail:
      row.login_email === undefined ? undefined : row.login_email || "",
    phone: row.phone || "",
    address: row.address || "",
    status: row.status || "Active",
    dateJoined: row.date_joined || "",
    notes: row.notes || "",
    commissionMode: row.commission_mode || "inherit",
    commissionValue: row.commission_value ?? "",
  };
}

function toWorkerRow(worker) {
  return {
    name: worker.name,
    role: worker.role || "Worker",
    ...(worker.loginEmail === undefined
      ? {}
      : { login_email: worker.loginEmail.trim().toLowerCase() || null }),
    phone: worker.phone || null,
    address: worker.address || null,
    status: worker.status || "Active",
    date_joined: worker.dateJoined || null,
    notes: worker.notes || null,
    commission_mode: worker.commissionMode || "inherit",
    commission_value: num(worker.commissionValue),
  };
}

// All a signed-out visitor needs for the worker dropdown and the commission
// rule. supabase/11_limit_public_access.sql limits anon to these columns,
// so asking anon for "*" would be refused.
const PUBLIC_WORKER_COLUMNS =
  "id, name, role, status, commission_mode, commission_value";

export async function fetchWorkers({ publicOnly = false } = {}) {
  const { data, error } = await supabase
    .from("workers")
    .select(publicOnly ? PUBLIC_WORKER_COLUMNS : "*")
    .order("name");

  if (error) throw error;
  return (data || []).map(toAppWorker);
}

export async function createWorker(worker) {
  const { data, error } = await supabase
    .from("workers")
    .insert(toWorkerRow(worker))
    .select("*")
    .single();

  if (error) throw error;
  return toAppWorker(data);
}

export async function updateWorker(workerId, worker) {
  const { data, error } = await supabase
    .from("workers")
    .update(toWorkerRow(worker))
    .eq("id", workerId)
    .select("*")
    .single();

  if (error) throw error;
  return toAppWorker(data);
}

// Moves one employee onto a login (the Logins page). The database still checks
// the rules: one role per login, and the last admin keeps a login.
export async function setLoginEmail(workerId, email) {
  const { data, error } = await supabase
    .from("workers")
    .update({ login_email: email.trim().toLowerCase() })
    .eq("id", workerId)
    .select("id");

  if (error) throw error;
  if (!data?.length) throw new Error("That employee no longer exists.");
}

export async function deleteWorker(workerId) {
  // orders.worker_id is ON DELETE CASCADE (09), so the worker's sales go too.
  //
  // RLS reports success with zero rows affected when no policy grants the
  // delete, so the result has to be inspected. Otherwise the worker vanishes
  // from the screen and is back on the next reload.
  const { data, error } = await supabase
    .from("workers")
    .delete()
    .eq("id", workerId)
    .select("id");

  if (error) throw error;

  if (!data || !data.length) {
    throw new Error(
      "The database refused that delete. A delete policy on the workers table is missing."
    );
  }
}

/* ----------------------------------------------------- commission settings */

export async function fetchCommissionSettings() {
  const { data, error } = await supabase
    .from("commission_settings")
    .select("*")
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  if (!data) return { id: null, globalMode: "service_percent", globalValue: "100" };

  return {
    id: data.id,
    globalMode: data.global_mode || "service_percent",
    globalValue: data.global_value ?? "100",
  };
}

export async function saveCommissionSettings(settings) {
  if (settings.id) {
    const { error } = await supabase
      .from("commission_settings")
      .update({
        global_mode: settings.globalMode,
        global_value: num(settings.globalValue),
        updated_at: new Date().toISOString(),
      })
      .eq("id", settings.id);

    if (error) throw error;
    return settings;
  }

  const { data, error } = await supabase
    .from("commission_settings")
    .insert({
      global_mode: settings.globalMode,
      global_value: num(settings.globalValue),
    })
    .select("id")
    .single();

  if (error) throw error;
  return { ...settings, id: data.id };
}

/* ----------------------------------------------------------------- pricing */

export async function fetchPricing() {
  const [categoriesResult, itemsResult, addOnsResult, processesResult] = await Promise.all([
    supabase.from("service_categories").select("*").order("sort_order"),
    supabase.from("service_items").select("*").order("sort_order"),
    supabase.from("add_ons").select("*").order("sort_order"),
    supabase.from("service_processes").select("*").order("sort_order"),
  ]);

  if (categoriesResult.error) throw categoriesResult.error;
  if (itemsResult.error) throw itemsResult.error;
  if (addOnsResult.error) throw addOnsResult.error;
  if (processesResult.error) throw processesResult.error;

  const items = itemsResult.data || [];
  const processes = processesResult.data || [];

  return {
    categories: (categoriesResult.data || []).map((category) => ({
      id: category.id,
      category: category.category,
      commissionType: category.commission_type || "",
      commissionRate: num(category.commission_rate),
      items: items
        .filter((item) => item.category_id === category.id)
        .map((item) => ({
          id: item.id,
          size: item.size,
          price: num(item.price),
        })),
      // Steps inside the service, each with its share of the commission
      // (supabase/25). None: whoever does it splits it equally.
      processes: processes
        .filter((process) => process.category_id === category.id)
        .map((process) => ({
          id: process.id,
          name: process.name,
          sharePercent: num(process.share_percent),
        })),
    })),
    addOns: (addOnsResult.data || []).map((addOn) => ({
      id: addOn.id,
      name: addOn.name,
      price: num(addOn.price),
      commissionRate: num(addOn.commission_rate),
      workerSetsPrice: Boolean(addOn.worker_sets_price),
    })),
  };
}

/*
 * Collects every row id in a price list, so a later save can tell what the
 * user actually removed.
 */
export function collectPricingIds(pricing) {
  const categories = (pricing?.categories || []).map((category) => category.id);

  const items = (pricing?.categories || []).flatMap((category) =>
    (category.items || []).map((item) => item.id)
  );

  const addOns = (pricing?.addOns || []).map((addOn) => addOn.id);

  const processes = (pricing?.categories || []).flatMap((category) =>
    (category.processes || []).map((process) => process.id)
  );

  return { categories, items, addOns, processes };
}

/*
 * The Services page hands back the whole price list on every edit, so this
 * upserts everything in it, then removes the rows the user deleted.
 *
 * `previous` is the id set from the last known-good save or load. Deletions
 * are worked out against it rather than against "anything not in this list",
 * because the latter means a stale or half-built price list silently wipes
 * the real one. Callers debounce this.
 */
export async function savePricing(pricing, previous) {
  const categories = pricing.categories || [];
  const addOns = pricing.addOns || [];

  const categoryRows = categories.map((category, index) => ({
    id: category.id,
    category: category.category || "Untitled",
    commission_type: category.commissionType || null,
    commission_rate: num(category.commissionRate),
    sort_order: index,
  }));

  if (categoryRows.length) {
    const { error } = await supabase
      .from("service_categories")
      .upsert(categoryRows);
    if (error) throw error;
  }

  const itemRows = categories.flatMap((category) =>
    (category.items || []).map((item, index) => ({
      id: item.id,
      category_id: category.id,
      size: item.size || "",
      price: num(item.price),
      sort_order: index,
    }))
  );

  if (itemRows.length) {
    const { error } = await supabase.from("service_items").upsert(itemRows);
    if (error) throw error;
  }

  const addOnRows = addOns.map((addOn, index) => ({
    id: addOn.id,
    name: addOn.name || "Untitled",
    price: num(addOn.price),
    commission_rate: num(addOn.commissionRate),
    worker_sets_price: Boolean(addOn.workerSetsPrice),
    sort_order: index,
  }));

  if (addOnRows.length) {
    const { error } = await supabase.from("add_ons").upsert(addOnRows);
    if (error) throw error;
  }

  const processRows = categories.flatMap((category) =>
    (category.processes || []).map((process, index) => ({
      id: process.id,
      category_id: category.id,
      name: process.name?.trim() || "Step",
      share_percent: Math.max(num(process.sharePercent), 0),
      sort_order: index,
    }))
  );

  if (processRows.length) {
    const { error } = await supabase.from("service_processes").upsert(processRows);
    if (error) throw error;
  }

  // Nothing to reconcile on a first write: there is no previous list, so
  // there is nothing the user can have removed.
  if (!previous) return;

  await Promise.all([
    deleteRemoved("service_categories", previous.categories, categoryRows),
    deleteRemoved("service_items", previous.items, itemRows),
    deleteRemoved("add_ons", previous.addOns, addOnRows),
    deleteRemoved("service_processes", previous.processes, processRows),
  ]);
}

async function deleteRemoved(table, previousIds, currentRows) {
  const current = new Set(currentRows.map((row) => row.id));
  const removed = (previousIds || []).filter((id) => !current.has(id));

  if (!removed.length) return;

  const { error } = await supabase.from(table).delete().in("id", removed);
  if (error) throw error;
}

/* ------------------------------------------------------------- first run */

export async function isPricingEmpty() {
  const { count, error } = await supabase
    .from("service_categories")
    .select("id", { count: "exact", head: true });

  if (error) throw error;
  return (count || 0) === 0;
}

/*
 * Seeds only what is genuinely missing, matched on name.
 *
 * This has to be safe to run twice: a reload while the first seed was still
 * in flight used to leave two full copies of the price list, because every
 * call to buildDefaultPricing() mints new ids and nothing matched them up.
 * Matching on name instead makes a repeat seed a no-op.
 */
/*
 * Puts a couple of starter profiles in place so a brand new shop is not
 * staring at an empty worker dropdown on its first sale.
 *
 * Only ever runs on an untouched project. Once a single order exists, an
 * empty worker list is a deliberate choice -- the shop deleting the starters
 * after entering its own staff -- and must be left alone.
 */
export async function seedWorkers(initialWorkers) {
  const [workerCount, orderCount] = await Promise.all([
    supabase.from("workers").select("id", { count: "exact", head: true }),
    supabase.from("orders").select("id", { count: "exact", head: true }),
  ]);

  if (workerCount.error) throw workerCount.error;
  if (orderCount.error) throw orderCount.error;

  if ((workerCount.count || 0) > 0 || (orderCount.count || 0) > 0) return;

  const { error } = await supabase
    .from("workers")
    .insert(initialWorkers.map(toWorkerRow));

  if (error) throw error;
}

export async function seedPricing(defaultPricing) {
  const [existingCategories, existingAddOns] = await Promise.all([
    supabase.from("service_categories").select("id, category"),
    supabase.from("add_ons").select("id, name"),
  ]);

  if (existingCategories.error) throw existingCategories.error;
  if (existingAddOns.error) throw existingAddOns.error;

  const haveCategory = new Set(
    (existingCategories.data || []).map((row) => row.category)
  );
  const haveAddOn = new Set((existingAddOns.data || []).map((row) => row.name));

  const newCategories = (defaultPricing.categories || []).filter(
    (category) => !haveCategory.has(category.category)
  );

  const newAddOns = (defaultPricing.addOns || []).filter(
    (addOn) => !haveAddOn.has(addOn.name)
  );

  if (newCategories.length) {
    const { error } = await supabase.from("service_categories").insert(
      newCategories.map((category, index) => ({
        id: category.id,
        category: category.category,
        commission_type: category.commissionType || null,
        commission_rate: num(category.commissionRate),
        sort_order: index,
      }))
    );
    if (error) throw error;

    const itemRows = newCategories.flatMap((category) =>
      (category.items || []).map((item, index) => ({
        id: item.id,
        category_id: category.id,
        size: item.size || "",
        price: num(item.price),
        sort_order: index,
      }))
    );

    if (itemRows.length) {
      const { error: itemError } = await supabase
        .from("service_items")
        .insert(itemRows);
      if (itemError) throw itemError;
    }
  }

  if (newAddOns.length) {
    const { error } = await supabase.from("add_ons").insert(
      newAddOns.map((addOn, index) => ({
        id: addOn.id,
        name: addOn.name,
        price: num(addOn.price),
        commission_rate: num(addOn.commissionRate),
        worker_sets_price: Boolean(addOn.workerSetsPrice),
        sort_order: index,
      }))
    );
    if (error) throw error;
  }
}

const IMPORT_DONE_KEY = "mk4-auto-care-imported-at";

/*
 * Copies whatever a device still holds in localStorage into the database.
 *
 * The local copy is deliberately left in place: for records created before
 * the database existed it is the only backup there is, and a partly-finished
 * import must not be able to destroy it. A marker suppresses the banner
 * instead, so the import cannot be run twice by accident.
 */
export async function importLocalStorage(keys) {
  const summary = { workers: 0, orders: 0 };

  const localWorkers = readJson(keys.workers);
  const workerIdMap = {};

  for (const worker of localWorkers) {
    const created = await createWorker(worker);
    workerIdMap[worker.id] = created.id;
    summary.workers += 1;
  }

  const localOrders = readJson(keys.orders);

  for (const order of localOrders) {
    await importOrder({
      ...order,
      workerId: workerIdMap[order.workerId] || null,
    });
    summary.orders += 1;
  }

  localStorage.setItem(IMPORT_DONE_KEY, new Date().toISOString());

  return summary;
}

function readJson(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function hasLocalData(keys) {
  if (localStorage.getItem(IMPORT_DONE_KEY)) return false;

  return readJson(keys.workers).length > 0 || readJson(keys.orders).length > 0;
}

/* ------------------------------------------------------------ quota bonus */

/*
 * The daily car quota and bonus, weekday and weekend, each from an effective
 * date (supabase/26). Admins add rules from today on; one already in force
 * for past days cannot change, so past payslips never move.
 */
function toAppQuota(row) {
  return {
    id: row.id,
    effectiveFrom: row.effective_from,
    weekdayQuota: Number(row.weekday_quota) || 0,
    weekendQuota: Number(row.weekend_quota) || 0,
    weekdayBonus: num(row.weekday_bonus),
    weekendBonus: num(row.weekend_bonus),
    createdBy: row.created_by || "",
    createdAt: row.created_at || null,
  };
}

export async function fetchQuotaSettings() {
  const { data, error } = await supabase
    .from("quota_settings")
    .select("*")
    .order("effective_from", { ascending: false });

  if (error) throw error;
  return (data || []).map(toAppQuota);
}

// A rule for a date that already has one replaces it.
export async function saveQuotaSetting(rule) {
  const { error } = await supabase.from("quota_settings").upsert(
    {
      effective_from: rule.effectiveFrom,
      weekday_quota: Math.round(Number(rule.weekdayQuota) || 0),
      weekend_quota: Math.round(Number(rule.weekendQuota) || 0),
      weekday_bonus: num(rule.weekdayBonus),
      weekend_bonus: num(rule.weekendBonus),
    },
    { onConflict: "effective_from" }
  );

  if (error) throw error;
  return fetchQuotaSettings();
}

export async function removeQuotaSetting(id) {
  const { data, error } = await supabase.from("quota_settings").delete().eq("id", id).select("id");

  if (error) throw error;
  if (!data?.length) {
    throw new Error("A rule already in force cannot be removed. Add a new one from today instead.");
  }
  return fetchQuotaSettings();
}

/* --------------------------------------------------- Vale and Cash Advance */

/*
 * Vale and Cash Advance forms (supabase/27, 29, 32): filed with a signature
 * and the number of paydays to pay it back over, then approved or rejected
 * by an admin or secretary. Approved ones come off the payslips from the
 * week they are dated (lib/terms).
 */
function toAppRequest(row) {
  return {
    id: row.id,
    kind: row.kind,
    workerId: row.worker_id || "",
    workerName: row.worker_name || "",
    requestDate: row.request_date,
    amount: num(row.amount),
    paydays: Math.max(1, Number(row.paydays) || 1),
    // The Mondays of the pay weeks the office skipped.
    skips: (row.skips || (row.request_skips || []).map((skip) => skip.week_start) || []).slice().sort(),
    reason: row.reason || "",
    signaturePath: row.signature_path || "",
    status: row.status,
    filedBy: row.filed_by || "",
    filedAt: row.filed_at || null,
    reviewedBy: row.reviewed_by || "",
    reviewedAt: row.reviewed_at || null,
    reviewNote: row.review_note || "",
  };
}

// Every form, newest first: admins and secretaries.
export async function fetchRequests() {
  const rows = await fetchAllPages(async (from, to, withCount) => {
    const { data, error, count } = await supabase
      .from("worker_requests")
      .select("*, request_skips(week_start)", withCount ? { count: "exact" } : undefined)
      .order("request_date", { ascending: false })
      .order("filed_at", { ascending: false })
      .order("id")
      .range(from, to);

    if (error) throw error;
    return { rows: data || [], count };
  });

  return [...new Map(rows.map((row) => [row.id, row])).values()].map(toAppRequest);
}

// A worker's own forms, on a login of their own; none on the shared one.
export async function fetchMyRequests() {
  const { data, error } = await supabase.rpc("my_requests");

  if (error) throw error;
  return (data || []).map(toAppRequest);
}

// onDutyId: the secretary filing it from the shared secretary login
// (supabase/33). Left out, "Filed by" is the login's name, as before.
export async function fileRequest({ kind, workerId, requestDate, amount, paydays, reason, signaturePath, onDutyId }) {
  const { data, error } = await supabase.rpc("file_request", {
    p_kind: kind,
    p_worker_id: workerId || null,
    p_request_date: requestDate,
    p_amount: num(amount),
    p_reason: reason?.trim() || null,
    p_signature_path: signaturePath,
    p_paydays: Math.max(1, Math.round(Number(paydays) || 1)),
    ...(onDutyId ? { p_on_duty: onDutyId } : {}),
  });

  if (error) throw error;
  return data;
}

// paydays left out keeps the form's own.
export async function reviewRequest(id, status, note, paydays) {
  const { error } = await supabase.rpc("review_request", {
    p_id: id,
    p_status: status,
    p_note: note?.trim() || null,
    p_paydays: paydays ? Math.round(Number(paydays)) : null,
  });

  if (error) throw error;
}

// Skips (or brings back) one form's payday for the pay week holding day.
export async function skipPayday(requestId, day, skip = true) {
  const { error } = await supabase.rpc("skip_payday", {
    p_request_id: requestId,
    p_day: day,
    p_skip: skip,
  });

  if (error) throw error;
}

// The shop's terms for paying back over several paydays (supabase/32).
function toAppTerms(row) {
  return {
    fullPayMax: num(row?.full_pay_max ?? 500),
    minPercent: num(row?.min_percent ?? 10) || 10,
    updatedBy: row?.updated_by || "",
    updatedAt: row?.updated_at || null,
  };
}

export async function fetchPayTerms() {
  const { data, error } = await supabase.from("pay_terms").select("*").eq("id", true).maybeSingle();

  if (error) throw error;
  return toAppTerms(data);
}

export async function savePayTerms({ fullPayMax, minPercent }) {
  const { data, error } = await supabase
    .from("pay_terms")
    .update({ full_pay_max: num(fullPayMax), min_percent: num(minPercent) })
    .eq("id", true)
    .select("*");

  if (error) throw error;
  if (!data?.length) throw new Error("Only an admin can change the terms.");
  return toAppTerms(data[0]);
}

/* --------------------------------------------------------------- payslips */

// The signed-in worker's own pay week (supabase/28), for lib/payroll.
export async function fetchMyPayWeek(day) {
  const { data, error } = await supabase.rpc("my_pay_week", { p_day: day });

  if (error) throw error;

  return {
    worker: data.worker,
    start: String(data.start).slice(0, 10),
    end: String(data.end).slice(0, 10),
    days: (data.days || []).map((d) => ({
      // A plain day: before supabase/35 it came with a time attached.
      date: String(d.date).slice(0, 10),
      shopCars: Number(d.shop_cars) || 0,
      cars: Number(d.cars) || 0,
      commission: num(d.commission),
    })),
    quotaSettings: (data.quota_settings || []).map(toAppQuota),
    requests: (data.requests || []).map(toAppRequest),
    // What they did, service by service (supabase/31).
    lines: (data.lines || []).map((line) => ({
      kind: line.kind,
      label: line.label || "",
      process: line.process || "",
      count: Number(line.count) || 0,
      commission: num(line.commission),
    })),
  };
}
