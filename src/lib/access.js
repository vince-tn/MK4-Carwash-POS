/*
 * What each login can open and load.
 *
 * access comes from db.fetchAccess(). installed is false until
 * supabase/14_roles.sql has run, and the app then keeps its old behavior: a
 * public Worker Form, and every login sees everything. Once it has run:
 *   Admin      Dashboard, Sales Records, Commission Report, Employees,
 *              Logins, Services, Requests, Payslips, Quota
 *   Secretary  Worker Form, Sales Records, Commission Report, Employees,
 *              Requests, Payslips
 *   Worker     Vale / Cash Advance, and their own Payslip on a login of
 *              their own (not on the shared worker login). No Worker Form
 *              since 2026-12-07: the secretary records every car for them
 *              (supabase/31 refuses a worker login's sale).
 * and a signed-out visitor gets only the login page. The database enforces
 * the same rules; this only decides what is shown.
 */

export const ROLE_LABELS = {
  admin: "Admin",
  secretary: "Secretary",
  worker: "Worker",
};

const NOTHING = {
  pages: [],
  home: null,
  loadPricing: false,
  loadCommission: false,
  loadWorkers: null,
  loadOrders: false,
  seed: false,
  editPricing: false,
  editCommission: false,
  manageAdmins: false,
  // Phase 2 (supabase/26-28): the quota rules, and approving Vale / Cash Advance.
  loadQuota: false,
  reviewRequests: false,
};

export function accessFor(access, isLoggedIn) {
  if (!access) return NOTHING;

  if (!access.installed) {
    return isLoggedIn
      ? {
          pages: ["form", "dashboard", "records", "workers", "services"],
          home: "dashboard",
          loadPricing: true,
          loadCommission: true,
          loadWorkers: "all",
          loadOrders: true,
          seed: true,
          editPricing: true,
          editCommission: true,
          manageAdmins: true,
        }
      : {
          ...NOTHING,
          pages: ["form", "login"],
          home: "form",
          loadPricing: true,
          loadCommission: true,
          loadWorkers: "public",
        };
  }

  if (!isLoggedIn) return { ...NOTHING, pages: ["login"], home: "login" };

  if (access.role === "admin") {
    return {
      pages: [
        "dashboard",
        "records",
        "commissions",
        "workers",
        "logins",
        "services",
        "requests",
        "payslips",
        "quota",
      ],
      home: "dashboard",
      loadPricing: true,
      loadCommission: true,
      loadWorkers: "all",
      loadOrders: true,
      seed: true,
      editPricing: true,
      editCommission: true,
      manageAdmins: true,
      loadQuota: true,
      reviewRequests: true,
    };
  }

  if (access.role === "secretary") {
    // The Worker Form too (client request, 2026-10-07): a secretary records
    // sales for any active worker. Still lands on Sales Records. The
    // Commission Report too (client request, 2026-10-27).
    return {
      ...NOTHING,
      pages: ["form", "records", "commissions", "workers", "requests", "payslips"],
      home: "records",
      loadPricing: true,
      loadCommission: true,
      loadWorkers: "all",
      loadOrders: true,
      editCommission: true,
      loadQuota: true,
      reviewRequests: true,
    };
  }

  if (access.role === "worker") {
    // Only the workers on this login: the worker themselves, or everyone on
    // the shared worker login, for choosing whose Vale / Cash Advance it is.
    // A payslip only on a login of one's own, since everyone uses the shared
    // one. No Worker Form: the secretary records the cars (client,
    // 2026-12-07).
    const own = access.shared === false;
    return {
      ...NOTHING,
      pages: own ? ["payslips", "requests"] : ["requests"],
      home: own ? "payslips" : "requests",
      loadWorkers: "mine",
    };
  }

  // Signed in, but not an active employee: nothing to open.
  return NOTHING;
}

// Workers who record sales. Admins and secretaries are employees too, but do
// not belong in sales filters or worker counts.
export function isSalesWorker(employee) {
  return !["Admin", "Secretary"].includes(employee?.role);
}

// The starter employees migration 14 made for the shared logins ("MK4
// Admin", "MK4 Secretary", "MK4 Worker"), not real people. They stay in the
// database, since a shared login only opens while an active employee is on
// it, but are not offered as whose Vale / Cash Advance it is or as the Staff
// on Duty (client, 2026-12-14).
const STARTER_NAMES = ["mk4 admin", "mk4 secretary", "mk4 worker"];

export function isStarterAccount(employee) {
  return (
    STARTER_NAMES.includes(String(employee?.name || "").trim().toLowerCase()) ||
    String(employee?.notes || "").startsWith("Starter login")
  );
}
