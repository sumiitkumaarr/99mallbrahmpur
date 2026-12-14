import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  addDoc,
  collection,
  doc,
  getDocs,
  getFirestore,
  serverTimestamp,
  setDoc,
  deleteDoc,
  getDoc,
  runTransaction,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

const PRICE_PER_ITEM = 99;
const DELETE_PASSWORD = "12345";
const SHARED_STORE_ID = "99mallbrahmpur";
const ALLOWED_EMAILS = new Set([
  "sumiitkumar.it@gmail.com",
  "amiitkumar.it@gmail.com",
]);
const PROJECTS = {
  "99mall": {
    label: "99 Mall",
    avatar: "99",
    defaultPage: "billing",
    pages: ["billing", "sales", "expenses", "kambal-shawl"],
    collections: ["sales", "expenses", "bill_counters"],
  },
  "aimur-goldmedal": {
    label: "Goldmedal Electrical",
    avatar: "A",
    defaultPage: "goldmedal",
    pages: ["goldmedal"],
    collections: ["goldmedal_sales", "bill_counters"],
  },
};
const PROJECT_STORAGE_KEY = "99mall-active-project";
const BILL_TYPES = {
  standard: { collection: "sales", prefix: "99BILL", label: "99 Mall" },
  manual: { collection: "sales", prefix: "MANBILL", label: "Manual" },
  expense: { collection: "expenses", prefix: "MISEXPBILL", label: "Misc. expenses" },
  goldmedal: { collection: "goldmedal_sales", prefix: "GOLMEDALBILL", label: "Goldmedal Electrical" },
};
let billNumberMigrationPromise = null;

function getStoredProject() {
  try {
    const storedProject = window.localStorage.getItem(PROJECT_STORAGE_KEY);
    return Object.hasOwn(PROJECTS, storedProject) ? storedProject : "99mall";
  } catch (error) {
    console.error("Could not restore the selected project:", error);
    return "99mall";
  }
}

const firebaseConfig = {
  apiKey: "AIzaSyAuDGd1B30OhurOb45-XyMDN4-M-2847qo",
  authDomain: "mallbrahmpur.firebaseapp.com",
  projectId: "mallbrahmpur",
  storageBucket: "mallbrahmpur.firebasestorage.app",
  messagingSenderId: "575014852170",
  appId: "1:575014852170:web:20d05c30b911bafd08b8b3",
};

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);

const $ = (selector) => document.querySelector(selector);
const authScreen = $("#auth-screen");
const appScreen = $("#app-screen");
const forms = {
  login: $("#login-form"),
  setup: $("#setup-form"),
  reset: $("#reset-form"),
};
let currentPage = "billing";
let pageHistoryIndex = 0;
let activeProject = getStoredProject();
let account = null;
let sales = [];
let expenses = [];
let goldmedalSales = [];
let billPendingSave = true;
let salesTablePage = 1;
let salesSearchTimer = null;
const dataLoadErrors = new Map();
const dataLoadLabels = {
  sales: "sales",
  expenses: "expenses",
  goldmedal_sales: "Goldmedal sales",
  bill_counters: "sequential bill numbering",
};

function updateDataLoadWarning() {
  const warning = $("#data-load-warning");
  const failures = [...dataLoadErrors.entries()].filter(([name]) =>
    PROJECTS[activeProject].collections.includes(name)
  );
  warning.classList.toggle("hidden", failures.length === 0);
  if (!failures.length) {
    warning.textContent = "";
    return;
  }

  const collections = failures.map(([name]) => dataLoadLabels[name] || name).join(", ");
  warning.textContent = failures.some(([, error]) => error.code === "permission-denied")
    ? `Could not load ${collections}: Firestore denied access. Confirm the signed-in email is allowed and the latest firestore.rules are published.`
    : `Could not load ${collections}. Check your internet connection and try again.`;
}

function setDataLoadError(collection, error) {
  dataLoadErrors.set(collection, error);
  updateDataLoadWarning();
}

function clearDataLoadError(collection) {
  dataLoadErrors.delete(collection);
  updateDataLoadWarning();
}

function clearAllDataLoadErrors() {
  dataLoadErrors.clear();
  updateDataLoadWarning();
}

function updateProjectUI() {
  const project = PROJECTS[activeProject];
  appScreen.dataset.project = activeProject;
  document.querySelectorAll("[data-project-switch]").forEach((button) => {
    const selected = button.dataset.projectSwitch === activeProject;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  $("#workspace-link").textContent = project.label;
  $("#store-name").textContent = project.label;
  $("#store-avatar").textContent = project.avatar;
  document.querySelectorAll("[data-project]").forEach((element) => {
    element.classList.toggle("hidden", element.dataset.project !== activeProject);
  });
  updateDataLoadWarning();
}

function persistProject(project) {
  try {
    window.localStorage.setItem(PROJECT_STORAGE_KEY, project);
  } catch (error) {
    console.error("Could not remember the selected project:", error);
  }
}

function firestoreActionError(action, error) {
  return error.code === "permission-denied"
    ? `${action} was denied by Firestore. Confirm the signed-in email is allowed and the latest firestore.rules are published.`
    : `${action} failed: ${error.message}`;
}

function isAllowedEmail(email) {
  return ALLOWED_EMAILS.has(String(email || "").trim().toLowerCase());
}

function authErrorMessage(error) {
  const messages = {
    "auth/email-already-in-use": "This email is already registered.",
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/user-not-found": "Email or password is incorrect.",
    "auth/wrong-password": "Email or password is incorrect.",
    "auth/weak-password": "Password must be at least 6 characters.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/too-many-requests": "Too many attempts. Please try again later.",
    "permission-denied": "Firestore denied access. Confirm the signed-in email is allowed and the latest firestore.rules are published.",
    "unavailable": "Could not reach Firestore. Check your internet connection and try again.",
  };
  return messages[error.code] || "Could not complete the request. Please try again.";
}

function localDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function formatCurrency(amount) {
  return `₹${Number(amount || 0).toLocaleString("en-IN")}`;
}

function formatDate(dateKey) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("en-IN", {
    day: "numeric", month: "short", year: "numeric",
  });
}

function formatTime(time) {
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString("en-IN", {
    hour: "numeric", minute: "2-digit",
  });
}

function createdAtMillis(value) {
  if (typeof value?.toMillis === "function") return value.toMillis();
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function billNumber(type, sequence) {
  const { prefix } = BILL_TYPES[type];
  return `${prefix}-${String(sequence).padStart(4, "0")}`;
}

async function saveNumberedRecord(type, data) {
  await ensureBillNumberMigration();
  const billType = BILL_TYPES[type];
  const counterRef = doc(db, "bill_counters", type);
  const recordRef = doc(collection(db, billType.collection));
  return runTransaction(db, async (transaction) => {
    const counterSnapshot = await transaction.get(counterRef);
    const sequence = (counterSnapshot.data()?.current || 0) + 1;
    const number = billNumber(type, sequence);
    const record = {
      ownerId: SHARED_STORE_ID,
      ...data,
      id: number,
      billNumber: number,
      billType: billType.label,
      billTypeKey: type,
      createdAt: serverTimestamp(),
    };
    transaction.set(counterRef, { current: sequence, updatedAt: serverTimestamp() });
    transaction.set(recordRef, record);
    return { ...record, firestoreId: recordRef.id };
  });
}

function recordOrder(left, right) {
  const leftCreated = createdAtMillis(left.data.createdAt);
  const rightCreated = createdAtMillis(right.data.createdAt);
  if (leftCreated && rightCreated && leftCreated !== rightCreated) {
    return leftCreated - rightCreated;
  }
  const leftDate = `${left.data.date || ""} ${left.data.time || ""}`;
  const rightDate = `${right.data.date || ""} ${right.data.time || ""}`;
  return leftDate.localeCompare(rightDate) || left.id.localeCompare(right.id);
}

async function migrateBillTypeNumbers(type) {
  const billType = BILL_TYPES[type];
  const counterRef = doc(db, "bill_counters", type);
  if ((await getDoc(counterRef)).exists()) return;

  const snapshot = await getDocs(collection(db, billType.collection));
  const records = snapshot.docs
    .map((recordDoc) => ({ id: recordDoc.id, ref: recordDoc.ref, data: recordDoc.data() }))
    .filter(({ data }) => {
      if (type === "manual") return data.manualAmount === true || data.billTypeKey === "manual";
      if (type === "standard") return data.manualAmount !== true && data.billTypeKey !== "manual";
      return true;
    })
    .sort(recordOrder);

  for (let start = 0; start < records.length; start += 400) {
    const batch = writeBatch(db);
    const chunk = records.slice(start, start + 400);
    chunk.forEach((record, index) => {
      const number = billNumber(type, start + index + 1);
      batch.set(record.ref, {
        id: number,
        billNumber: number,
        billType: billType.label,
        billTypeKey: type,
      }, { merge: true });
    });
    await batch.commit();
  }
  await setDoc(counterRef, { current: records.length, updatedAt: serverTimestamp() });
}

function ensureBillNumberMigration() {
  if (!billNumberMigrationPromise) {
    billNumberMigrationPromise = (async () => {
      for (const type of Object.keys(BILL_TYPES)) {
        await migrateBillTypeNumbers(type);
      }
    })().catch((error) => {
      billNumberMigrationPromise = null;
      throw error;
    });
  }
  return billNumberMigrationPromise;
}

function showAuth(view) {
  Object.entries(forms).forEach(([name, form]) => {
    form.classList.toggle("hidden", name !== view);
    form.reset();
    form.querySelector(".form-error").textContent = "";
  });
  $("#login-password").type = "password";
  $("#toggle-login-password").textContent = "Show";
  $("#toggle-login-password").setAttribute("aria-label", "Show password");
  $("#toggle-login-password").setAttribute("aria-pressed", "false");
  const setup = view === "setup";
  const reset = view === "reset";
  $("#auth-kicker").textContent = setup ? "LET'S GET YOU SET UP" : reset ? "ACCOUNT RECOVERY" : "WELCOME BACK";
  $("#auth-title").textContent = setup ? "Create your store account" : reset ? "Reset your password" : "Welcome to 99mallbrahmpur";
  $("#auth-description").textContent = setup
    ? "Set up your owner account to start billing."
    : reset ? "Enter your email to receive a secure password reset link." : "Sign in to continue.";
  $("#auth-switch").innerHTML = setup
    ? 'Already set up? <button class="text-button" type="button" data-auth-view="login">Sign in</button>'
    : reset
      ? 'Remember your password? <button class="text-button" type="button" data-auth-view="login">Back to sign in</button>'
      : account
        ? ""
        : 'First time here? <button class="text-button" type="button" data-auth-view="setup">Create your store account</button>';
}

function renderSalesList(container, sales) {
  if (!sales.length) {
    container.innerHTML = $("#sales-category-filter")?.value === "all"
      ? '<div class="empty-state">No bills yet. Create your first bill to see it here.</div>'
      : '<div class="empty-state">No records found for this report type.</div>';
    return;
  }
  container.innerHTML = sales.map((sale) => `
    <article class="sale-row">
      <div><div class="sale-id">${escapeHTML(sale.id)}</div><div class="sale-meta">${escapeHTML(sale.isExpense
        ? `${sale.billType}${sale.categoryName ? ` · ${sale.categoryName}` : ""}`
        : sale.billType || (sale.manualAmount || sale.billTypeKey === "manual" ? "Manual" : "99 Mall"))} · ${formatDate(sale.date)}${sale.time && !sale.isExpense ? ` · ${formatTime(sale.time)}` : ""}</div></div>
      <span class="sale-quantity">${sale.isExpense ? "Expense" : `${sale.quantity} ${sale.quantity === 1 ? "item" : "items"}`}</span>
      <strong class="sale-amount">${formatCurrency(sale.total)}</strong>
      ${sale.isExpense
        ? `<button class="button button-danger delete-expense-button" type="button" data-delete-expense="${escapeHTML(sale.firestoreId)}" aria-label="Delete ${escapeHTML(sale.categoryName || "miscellaneous")} expense">Delete</button>`
        : sale.category === "goldmedal"
          ? `<button class="button button-danger delete-goldmedal-button" type="button" data-delete-goldmedal="${escapeHTML(sale.firestoreId)}" aria-label="Delete Goldmedal bill ${escapeHTML(sale.id)}">Delete</button>`
          : `<button class="button button-danger delete-sale-button" type="button" data-delete-sale="${escapeHTML(sale.firestoreId)}" aria-label="Delete bill ${escapeHTML(sale.id)}">Delete</button>`}
    </article>
  `).join("");
}

function recentBillOrder(left, right) {
  const leftCreated = createdAtMillis(left.createdAt);
  const rightCreated = createdAtMillis(right.createdAt);
  if (leftCreated && rightCreated && leftCreated !== rightCreated) {
    return rightCreated - leftCreated;
  }
  const leftDate = `${left.date || ""} ${left.time || ""}`;
  const rightDate = `${right.date || ""} ${right.time || ""}`;
  return rightDate.localeCompare(leftDate);
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function salesSummary(sales) {
  const today = localDateKey();
  const now = new Date();
  const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = localDateKey(yesterdayDate);
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysSinceMonday = (weekStart.getDay() + 6) % 7;
  weekStart.setDate(weekStart.getDate() - daysSinceMonday);
  const weekStartKey = localDateKey(weekStart);
  const monthPrefix = today.slice(0, 7);
  const todaySales = sales.filter((sale) => sale.date === today);
  const yesterdaySales = sales.filter((sale) => sale.date === yesterday);
  const weekSales = sales.filter((sale) => sale.date >= weekStartKey && sale.date <= today);
  const monthSales = sales.filter((sale) => sale.date.startsWith(monthPrefix));
  const totals = (items) => items.reduce((sum, sale) => sum + sale.total, 0);
  const items = (list) => list.reduce((sum, sale) => sum + sale.quantity, 0);
  return {
    todaySales, yesterdaySales, weekSales, monthSales,
    todayTotal: totals(todaySales), yesterdayTotal: totals(yesterdaySales),
    weekTotal: totals(weekSales), monthTotal: totals(monthSales),
    weekItems: items(weekSales),
  };
}

function dateRangeIsValid(from, to) {
  return !from || !to || from <= to;
}

function filterByDateRange(records, from, to) {
  return records.filter((record) =>
    (!from || record.date >= from) && (!to || record.date <= to),
  );
}

function dateRangeDescription(from, to) {
  if (from && to) return `from ${formatDate(from)} to ${formatDate(to)}`;
  if (from) return `from ${formatDate(from)} onward`;
  if (to) return `through ${formatDate(to)}`;
  return "";
}

function salesByCategory(sales) {
  const category = $("#sales-category-filter")?.value || "all";
  const reportExpenses = expenses.map((expense) => ({
    id: expense.billNumber || `MISEXPBILL-${expense.firestoreId?.slice(-8).toUpperCase() || ""}`,
    billNumber: expense.billNumber,
    firestoreId: expense.firestoreId,
    createdAt: expense.createdAt,
    date: expense.date,
    time: "",
    quantity: 0,
    total: expense.amount,
    remarks: expense.description || "",
    manualAmount: false,
    category: "expense",
    categoryName: expense.category,
    billType: "Miscellaneous expense",
    isExpense: true,
  }));
  if (category === "expense") {
    return reportExpenses.sort(recentBillOrder);
  }
  if (category === "goldmedal") {
    return goldmedalSales.map((sale) => ({
      ...sale,
      quantity: sale.quantity || 1,
      manualAmount: false,
      category: "goldmedal",
    })).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }
  const isManualSale = (sale) => sale.manualAmount === true || sale.billTypeKey === "manual";
  if (category === "standard") return sales.filter((sale) => !isManualSale(sale));
  if (category === "manual") return sales.filter(isManualSale);
  return [...sales, ...reportExpenses].sort(recentBillOrder);
}

function updateDashboard() {
  if (dataLoadErrors.has("sales")) {
    [
      "#report-today", "#report-yesterday", "#report-week", "#report-month",
      "#billing-report-today", "#billing-report-yesterday", "#billing-report-week", "#billing-report-month",
    ].forEach((selector) => { $(selector).textContent = "—"; });
    [
      "#report-today-count", "#report-yesterday-count", "#report-week-items", "#report-month-count",
      "#billing-report-today-count", "#billing-report-yesterday-count", "#billing-report-week-items", "#billing-report-month-count",
    ].forEach((selector) => { $(selector).textContent = "Unavailable"; });
    $("#billing-recent-sales").innerHTML = '<div class="empty-state">Sales data could not be loaded.</div>';
    renderSalesTable([]);
    renderSalesTrendSummary([]);
    renderSalesDailyChart([]);
    return;
  }

  const sortedSales = [...sales].sort((a, b) => createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt));
  const reportSales = salesByCategory(sortedSales);
  const rangeFrom = $("#sales-date-from")?.value || "";
  const rangeTo = $("#sales-date-to")?.value || "";
  const rangeRecords = dateRangeIsValid(rangeFrom, rangeTo)
    ? filterByDateRange(reportSales, rangeFrom, rangeTo)
    : [];
  const summary = salesSummary(rangeRecords);
  const isAllReports = $("#sales-category-filter").value === "all";
  const reportCountLabel = (count) => `${count} ${isAllReports ? "records" : count === 1 ? "bill" : "bills"}`;
  $("#report-today").textContent = formatCurrency(summary.todayTotal);
  $("#report-today-count").textContent = reportCountLabel(summary.todaySales.length);
  $("#report-yesterday").textContent = formatCurrency(summary.yesterdayTotal);
  $("#report-yesterday-count").textContent = `${reportCountLabel(summary.yesterdaySales.length)} yesterday`;
  $("#report-week").textContent = formatCurrency(summary.weekTotal);
  $("#report-week-items").textContent = `${summary.weekItems} items sold`;
  $("#report-month").textContent = formatCurrency(summary.monthTotal);
  $("#report-month-count").textContent = reportCountLabel(summary.monthSales.length);
  $("#billing-report-today").textContent = formatCurrency(summary.todayTotal);
  $("#billing-report-today-count").textContent = `${reportCountLabel(summary.todaySales.length)} today`;
  $("#billing-report-yesterday").textContent = formatCurrency(summary.yesterdayTotal);
  $("#billing-report-yesterday-count").textContent = `${reportCountLabel(summary.yesterdaySales.length)} yesterday`;
  $("#billing-report-week").textContent = formatCurrency(summary.weekTotal);
  $("#billing-report-week-items").textContent = `${summary.weekItems} items sold`;
  $("#billing-report-month").textContent = formatCurrency(summary.monthTotal);
  $("#billing-report-month-count").textContent = `${reportCountLabel(summary.monthSales.length)} this month`;
  const recentBills = rangeRecords.length ? rangeRecords : reportSales;
  $("#billing-recent-filter-label").textContent = $("#sales-category-filter").selectedOptions[0].textContent;
  renderSalesList($("#billing-recent-sales"), recentBills.slice(0, 8));
  renderSalesTable(sortedSales);
  renderSalesTrendSummary(sortedSales);
  renderSalesDailyChart(sortedSales);
}

function renderSalesTable(sales) {
  if (dataLoadErrors.has("sales")) {
    $("#sales-subtitle").textContent = "Sales data is unavailable.";
    $("#sales-table-wrap").innerHTML = '<div class="sales-empty">Sales data could not be loaded.</div>';
    return;
  }

  const dateFrom = $("#sales-date-from").value;
  const dateTo = $("#sales-date-to").value;
  const rawSearch = $("#bill-search-input").value.trim();
  const search = rawSearch.toLowerCase().replace(/[₹,\s]/g, "");
  let filtered = dateRangeIsValid(dateFrom, dateTo)
    ? filterByDateRange(salesByCategory(sales), dateFrom, dateTo)
    : [];
  if (search) {
    filtered = filtered.filter((sale) => {
      const searchableValues = [
        sale.id,
        sale.billNumber,
        sale.billType,
        sale.categoryName,
        sale.quantity,
        sale.total,
        sale.remarks,
        sale.isExpense ? "miscellaneous expense" : sale.manualAmount || sale.billTypeKey === "manual" ? "manual" : "99 mall",
      ];
      return searchableValues.some((value) =>
        String(value || "").toLowerCase().replace(/[₹,\s]/g, "").includes(search),
      );
    });
  }
  const filteredTotal = filtered.reduce((sum, record) => sum + record.total, 0);
  const filterParts = [];
  const category = $("#sales-category-filter").value;
  if (category === "standard") filterParts.push("for 99 Mall bills");
  if (category === "manual") filterParts.push("for manual bills");
  if (category === "expense") filterParts.push("for Misc. expenses");
  if (category === "goldmedal") filterParts.push("for Goldmedal Electrical bills");
  const dateRange = dateRangeDescription(dateFrom, dateTo);
  if (dateRange) filterParts.push(dateRange);
  if (rawSearch) filterParts.push(`matching "${rawSearch}"`);
  if (!dateRangeIsValid(dateFrom, dateTo)) {
    $("#sales-subtitle").textContent = "Start date must be on or before end date.";
  } else {
    $("#sales-subtitle").textContent = filterParts.length
      ? `Showing ${filtered.length} ${category === "all" ? "records" : filtered.length === 1 ? "bill" : "bills"} ${filterParts.join(" ")} · Total ${formatCurrency(filteredTotal)}`
      : category === "all"
        ? `${filtered.length} records across all reports · Total ${formatCurrency(filteredTotal)}`
        : `${filtered.length} ${filtered.length === 1 ? "bill" : "bills"} recorded · Total ${formatCurrency(filteredTotal)}`;
  }
  const container = $("#sales-table-wrap");
  if (!filtered.length) {
    container.innerHTML = !dateRangeIsValid(dateFrom, dateTo)
      ? '<div class="sales-empty">Choose an end date on or after the start date.</div>'
      : search || dateFrom || dateTo
        ? `<div class="sales-empty">No ${category === "all" ? "report records" : "bills"} found for this search or date range.</div>`
      : `<div class="sales-empty">No ${category === "all" ? "report records" : "bills"} found.</div>`;
    return;
  }
  const pageSize = 20;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  salesTablePage = Math.min(Math.max(1, salesTablePage), totalPages);
  const pageStart = (salesTablePage - 1) * pageSize;
  const pageRecords = filtered.slice(pageStart, pageStart + pageSize);
  const pagination = (() => {
    const pageButton = (page, label = String(page), extraClass = "") =>
      `<button type="button" class="table-page-button ${extraClass}${page === salesTablePage ? " active" : ""}" data-sales-page="${page}" aria-label="Go to page ${page}" ${page === salesTablePage ? 'aria-current="page"' : ""}>${label}</button>`;
    const pages = [];
    const first = 1;
    const last = totalPages;
    if (last <= 7) {
      for (let page = first; page <= last; page += 1) pages.push(pageButton(page));
    } else {
      pages.push(pageButton(first));
      if (salesTablePage > 4) pages.push('<span class="table-page-ellipsis">...</span>');
      const start = Math.max(2, salesTablePage - 1);
      const end = Math.min(last - 1, salesTablePage + 1);
      for (let page = start; page <= end; page += 1) pages.push(pageButton(page));
      if (salesTablePage < last - 3) pages.push('<span class="table-page-ellipsis">...</span>');
      pages.push(pageButton(last));
    }
    const startRecord = pageStart + 1;
    const endRecord = Math.min(pageStart + pageSize, filtered.length);
    return `
      <div class="table-pagination">
        <span class="table-pagination-info">${startRecord}-${endRecord} of ${filtered.length}</span>
        <div class="table-pagination-pages">
          <button type="button" class="table-page-button table-page-arrow" data-sales-page="${salesTablePage - 1}" ${salesTablePage === 1 ? "disabled" : ""} aria-label="Previous page">‹</button>
          ${pages.join("")}
          <button type="button" class="table-page-button table-page-arrow" data-sales-page="${salesTablePage + 1}" ${salesTablePage === totalPages ? "disabled" : ""} aria-label="Next page">›</button>
        </div>
      </div>`;
  })();
  const selectedCategory = $("#sales-category-filter").value;
  if (selectedCategory === "expense") {
    container.innerHTML = `
      <table class="sales-table expense-table">
        <thead><tr><th>Bill number</th><th>Date</th><th>Category</th><th>Remarks</th><th>Amount</th></tr></thead>
        <tbody>${pageRecords.map((expense) => `
          <tr>
            <td>${escapeHTML(expense.billNumber || expense.id)}</td>
            <td>${formatDate(expense.date)}</td>
            <td>${escapeHTML(expense.categoryName || expense.remarks || "Expense")}</td>
            <td>${escapeHTML(expense.remarks || "—")}</td>
            <td class="table-amount">${formatCurrency(expense.total)}</td>
          </tr>
        `).join("")}</tbody>
      </table>${pagination}`;
    return;
  }
  if (selectedCategory === "kambal-shawl") {
    container.innerHTML = `
      <table class="sales-table expense-table">
        <thead><tr><th>Bill number</th><th>Date</th><th>Type</th><th>Remarks</th><th>Amount</th></tr></thead>
        <tbody>${pageRecords.map((expense) => `
          <tr>
            <td>${escapeHTML(expense.billNumber || expense.id)}</td>
            <td>${formatDate(expense.date)}</td>
            <td>${escapeHTML(expense.categoryName || "Kambal/Shawl")}</td>
            <td>${escapeHTML(expense.remarks || "—")}</td>
            <td class="table-amount">${formatCurrency(expense.total)}</td>
          </tr>
        `).join("")}</tbody>
      </table>${pagination}`;
    return;
  }
  if (selectedCategory === "goldmedal") {
    container.innerHTML = `
      <table class="sales-table expense-table goldmedal-table">
        <thead><tr><th>Bill</th><th>Date</th><th>Time</th><th>Remarks</th><th>Amount</th><th>Action</th></tr></thead>
        <tbody>${pageRecords.map((sale) => `
          <tr>
            <td>${escapeHTML(sale.id)}</td>
            <td>${formatDate(sale.date)}</td>
            <td>${formatTime(sale.time)}</td>
            <td>${escapeHTML(sale.remarks || "—")}</td>
            <td class="table-amount">${formatCurrency(sale.total)}</td>
            <td><button class="button button-danger delete-goldmedal-button" type="button" data-delete-goldmedal="${escapeHTML(sale.firestoreId)}" aria-label="Delete Goldmedal bill ${escapeHTML(sale.id)}">Delete</button></td>
          </tr>
        `).join("")}</tbody>
      </table>${pagination}`;
    return;
  }
  container.innerHTML = `
    <table class="sales-table">
      <thead><tr><th>Bill</th><th>Type</th><th>Date</th><th>Time</th><th>Items</th><th>Remarks</th><th>Amount</th><th>Action</th></tr></thead>
      <tbody>${pageRecords.map((sale) => `
        <tr><td>${escapeHTML(sale.id)}</td><td>${escapeHTML(sale.isExpense
          ? `${sale.billType}${sale.categoryName ? ` · ${sale.categoryName}` : ""}`
          : sale.billType || (sale.manualAmount || sale.billTypeKey === "manual" ? "Manual" : "99 Mall"))}</td><td>${formatDate(sale.date)}</td><td>${sale.isExpense ? "—" : formatTime(sale.time)}</td>
        <td>${sale.isExpense ? "—" : sale.quantity}</td><td>${sale.isExpense || sale.manualAmount || sale.billTypeKey === "manual" ? escapeHTML(sale.remarks || "—") : "—"}</td>
        <td class="table-amount">${formatCurrency(sale.total)}</td>
        <td>${sale.isExpense
          ? `<button class="button button-danger delete-expense-button" type="button" data-delete-expense="${escapeHTML(sale.firestoreId)}" aria-label="Delete ${escapeHTML(sale.categoryName || "miscellaneous")} expense">Delete</button>`
          : `<button class="button button-danger delete-sale-button" type="button" data-delete-sale="${escapeHTML(sale.firestoreId)}" aria-label="Delete bill ${escapeHTML(sale.id)}">Delete</button>`}</td></tr>
      `).join("")}</tbody>
    </table>${pagination}`;
}

function renderSalesTrendSummary(sales) {
    const rangeFrom = $("#sales-date-from")?.value || "";
    const rangeTo = $("#sales-date-to")?.value || "";
    const reportSales = salesByCategory(sales);
    const total = $("#sales-trend-total");
    const count = $("#sales-trend-count");

    if (dataLoadErrors.has("sales")) {
      $("#sales-chart-period").textContent = "Sales data is unavailable.";
      total.textContent = "—";
      count.textContent = "—";
      return;
    }

    if (!dateRangeIsValid(rangeFrom, rangeTo)) {
      $("#sales-chart-period").textContent = "Choose an end date on or after the start date.";
      total.textContent = "—";
      count.textContent = "—";
      return;
    }

    const filteredRecords = filterByDateRange(reportSales, rangeFrom, rangeTo);
    const rangeDescription = dateRangeDescription(rangeFrom, rangeTo);
    $("#sales-chart-period").textContent = rangeDescription
      ? `Total for ${rangeDescription}`
      : "Total for all available records";
    total.textContent = formatCurrency(
      filteredRecords.reduce((sum, record) => sum + record.total, 0),
    );
    count.textContent = String(filteredRecords.length);
    $("#sales-trend-count-label").textContent = $("#sales-category-filter").value === "all"
      ? "Records included"
      : "Bills included";
}

function renderSalesDailyChart(sales) {
  const chart = $("#sales-daily-sales-chart");
  const rangeFrom = $("#sales-date-from")?.value || "";
  const rangeTo = $("#sales-date-to")?.value || "";
  const reportSales = salesByCategory(sales);
  const showEmpty = (message) => {
    window.echarts?.getInstanceByDom(chart)?.dispose();
    chart.innerHTML = `<div class="sales-empty">${message}</div>`;
  };

  if (dataLoadErrors.has("sales")) {
    $("#sales-daily-chart-period").textContent = "Sales data is unavailable.";
    showEmpty("Sales chart is unavailable until the data can be loaded.");
    return;
  }
  if (!dateRangeIsValid(rangeFrom, rangeTo)) {
    $("#sales-daily-chart-period").textContent = "Choose an end date on or after the start date.";
    showEmpty("Invalid date range.");
    return;
  }

  const filteredRecords = filterByDateRange(reportSales, rangeFrom, rangeTo);
  const availableDates = reportSales
    .map((record) => record.date)
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date || ""))
    .sort();
  const firstDate = rangeFrom || availableDates[0];
  const lastDate = rangeTo || availableDates[availableDates.length - 1];
  if (!firstDate || !lastDate || firstDate > lastDate) {
    $("#sales-daily-chart-period").textContent = "No daily sales for the selected period.";
    showEmpty("No sales records are available for this period.");
    return;
  }

  const totalsByDate = new Map();
  const countsByDate = new Map();
  filteredRecords.forEach((record) => {
    totalsByDate.set(record.date, (totalsByDate.get(record.date) || 0) + record.total);
    countsByDate.set(record.date, (countsByDate.get(record.date) || 0) + 1);
  });

  const days = [];
  const start = new Date(`${firstDate}T00:00:00Z`);
  const end = new Date(`${lastDate}T00:00:00Z`);
  for (const date = new Date(start); date <= end; date.setUTCDate(date.getUTCDate() + 1)) {
    const key = date.toISOString().slice(0, 10);
    days.push({
      key,
      total: totalsByDate.get(key) || 0,
      records: countsByDate.get(key) || 0,
    });
  }

  $("#sales-daily-chart-period").textContent =
    `Daily totals from ${formatDate(firstDate)} to ${formatDate(lastDate)} · Drag the slider to browse`;
  chart.setAttribute("aria-label",
    `Daily sales totals from ${formatDate(firstDate)} to ${formatDate(lastDate)}. Drag the slider to browse dates.`,
  );
  if (!window.echarts) {
    showEmpty("Sales chart could not be loaded. Please refresh the page.");
    return;
  }

  const shortCurrency = new Intl.NumberFormat("en-IN", {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const instance = echarts.getInstanceByDom(chart) || echarts.init(chart, null, { renderer: "canvas" });
  instance.setOption({
    animationDuration: 450,
    textStyle: { fontFamily: "DM Sans, sans-serif", color: "#798392" },
    grid: { top: 24, right: 16, bottom: 68, left: 52 },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter(params) {
        const day = days[params[0].dataIndex];
        return `<b>${formatDate(day.key)}</b><br/>Sales: ${formatCurrency(day.total)}<br/>${day.records} ${day.records === 1 ? "record" : "records"}`;
      },
    },
    dataZoom: [
      {
        type: "inside",
        xAxisIndex: 0,
        filterMode: "none",
        zoomOnMouseWheel: false,
        moveOnMouseMove: true,
        moveOnMouseWheel: true,
      },
      {
        type: "slider",
        xAxisIndex: 0,
        height: 26,
        bottom: 6,
        showDataShadow: false,
        startValue: Math.max(0, days.length - 14),
        endValue: days.length - 1,
        showDetail: false,
        brushSelect: false,
        borderColor: "#dce5ef",
        backgroundColor: "#f2f5f9",
        fillerColor: "rgba(91, 112, 145, 0.18)",
        handleStyle: { color: "#637b9b", borderColor: "#fff" },
      },
    ],
    xAxis: {
      type: "category",
      data: days.map((day) => day.key),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: "#e7ebf2" } },
      axisLabel: {
        interval: "auto",
        color: "#687080",
        fontSize: 10,
        formatter(value) {
          const [, month, date] = value.split("-");
          return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" })
            .format(new Date(2000, Number(month) - 1, Number(date)));
        },
      },
    },
    yAxis: {
      type: "value",
      min: 0,
      minInterval: 1,
      axisLabel: {
        color: "#8a94a2",
        formatter(value) {
          return value === 0 ? "₹0" : `₹${shortCurrency.format(value)}`;
        },
      },
      splitLine: { lineStyle: { color: "#edf0f4", type: "dashed" } },
    },
    series: [{
      name: "Daily total",
      type: "bar",
      barMaxWidth: 32,
      data: days.map((day, index) => ({
        value: day.total,
        itemStyle: {
          borderRadius: [6, 6, 0, 0],
          color: index === days.length - 1 ? "#5d789d" : "#a8bad0",
        },
      })),
    }],
  }, true);
}

function setGoldmedalReportDate(date) {
  $("#goldmedal-daily-date").value = date;
  $("#goldmedal-date-from").value = date;
  $("#goldmedal-date-to").value = date;
  renderGoldmedalReports();
  renderGoldmedalSales();
}

function renderExpenses() {
  if (dataLoadErrors.has("expenses")) {
    ["#expense-today", "#expense-month", "#expense-total"].forEach((selector) => {
      $(selector).textContent = "—";
    });
    ["#expense-today-count", "#expense-month-count", "#expense-total-count"].forEach((selector) => {
      $(selector).textContent = "Unavailable";
    });
    $("#expense-list-subtitle").textContent = "Expense data is unavailable.";
    $("#expenses-table-wrap").innerHTML = '<div class="sales-empty">Expense data could not be loaded.</div>';
    return;
  }

  const today = localDateKey();
  const monthPrefix = today.slice(0, 7);
  const todayExpenses = expenses.filter((expense) => expense.date === today);
  const monthExpenses = expenses.filter((expense) => expense.date?.startsWith(monthPrefix));
  const total = expenses.reduce((sum, expense) => sum + expense.amount, 0);
  const todayTotal = todayExpenses.reduce((sum, expense) => sum + expense.amount, 0);
  const monthTotal = monthExpenses.reduce((sum, expense) => sum + expense.amount, 0);

  $("#expense-today").textContent = formatCurrency(todayTotal);
  $("#expense-today-count").textContent = `${todayExpenses.length} ${todayExpenses.length === 1 ? "expense" : "expenses"}`;
  $("#expense-month").textContent = formatCurrency(monthTotal);
  $("#expense-month-count").textContent = `${monthExpenses.length} ${monthExpenses.length === 1 ? "expense" : "expenses"}`;
  $("#expense-total").textContent = formatCurrency(total);
  $("#expense-total-count").textContent = `${expenses.length} ${expenses.length === 1 ? "expense" : "expenses"}`;

  const dateFrom = $("#expense-date-from").value;
  const dateTo = $("#expense-date-to").value;
  const search = $("#expense-search-input").value.trim().toLowerCase();
  let filtered = dateRangeIsValid(dateFrom, dateTo)
    ? filterByDateRange(expenses, dateFrom, dateTo)
    : [];
  if (search) {
    filtered = filtered.filter((expense) =>
      `${expense.category} ${expense.description} ${expense.amount}`
        .toLowerCase()
        .includes(search),
    );
  }

  const filterParts = [];
  const dateRange = dateRangeDescription(dateFrom, dateTo);
  if (dateRange) filterParts.push(dateRange);
  if (search) filterParts.push(`matching "${$("#expense-search-input").value.trim()}"`);
  $("#expense-list-subtitle").textContent = !dateRangeIsValid(dateFrom, dateTo)
    ? "Start date must be on or before end date."
    : filterParts.length
      ? `Showing ${filtered.length} ${filtered.length === 1 ? "expense" : "expenses"} ${filterParts.join(" ")} · Total ${formatCurrency(filtered.reduce((sum, expense) => sum + expense.amount, 0))}`
      : `${expenses.length} ${expenses.length === 1 ? "expense" : "expenses"} recorded · Total ${formatCurrency(total)}`;

  const container = $("#expenses-table-wrap");
  if (!filtered.length) {
    container.innerHTML = !dateRangeIsValid(dateFrom, dateTo)
      ? '<div class="sales-empty">Choose an end date on or after the start date.</div>'
      : '<div class="sales-empty">No miscellaneous expenses found.</div>';
    return;
  }
  container.innerHTML = `
    <table class="sales-table expense-table">
      <thead><tr><th>Bill number</th><th>Date</th><th>Category</th><th>Remarks</th><th>Amount</th><th>Action</th></tr></thead>
      <tbody>${filtered.map((expense) => `
        <tr>
          <td>${escapeHTML(expense.billNumber || expense.id)}</td>
          <td>${formatDate(expense.date)}</td>
          <td>${escapeHTML(expense.category)}</td>
          <td>${expense.description ? escapeHTML(expense.description) : "—"}</td>
          <td class="table-amount">${formatCurrency(expense.amount)}</td>
          <td><button class="button button-danger delete-expense-button" type="button" data-delete-expense="${escapeHTML(expense.firestoreId)}" aria-label="Delete ${escapeHTML(expense.category)} expense">Delete</button></td>
        </tr>
      `).join("")}</tbody>
    </table>`;
}

function renderKambalShawl() {
  if (dataLoadErrors.has("expenses")) {
    ["#kambal-shawl-today", "#kambal-shawl-month", "#kambal-shawl-total"].forEach((selector) => {
      $(selector).textContent = "—";
    });
    ["#kambal-shawl-today-count", "#kambal-shawl-month-count", "#kambal-shawl-total-count"].forEach((selector) => {
      $(selector).textContent = "Unavailable";
    });
    $("#kambal-shawl-list-subtitle").textContent = "Kambal/Shawl data is unavailable.";
    $("#kambal-shawl-table-wrap").innerHTML = '<div class="sales-empty">Expense data could not be loaded.</div>';
    return;
  }

  const records = expenses.filter((expense) =>
    String(expense.category || "").startsWith("Kambal/Shawl")
  );
  const today = localDateKey();
  const monthPrefix = today.slice(0, 7);
  const todayRecords = records.filter((record) => record.date === today);
  const monthRecords = records.filter((record) => record.date?.startsWith(monthPrefix));
  const todayTotal = todayRecords.reduce((sum, record) => sum + record.amount, 0);
  const monthTotal = monthRecords.reduce((sum, record) => sum + record.amount, 0);
  const total = records.reduce((sum, record) => sum + record.amount, 0);

  $("#kambal-shawl-today").textContent = formatCurrency(todayTotal);
  $("#kambal-shawl-today-count").textContent = `${todayRecords.length} ${todayRecords.length === 1 ? "expense" : "expenses"}`;
  $("#kambal-shawl-month").textContent = formatCurrency(monthTotal);
  $("#kambal-shawl-month-count").textContent = `${monthRecords.length} ${monthRecords.length === 1 ? "expense" : "expenses"}`;
  $("#kambal-shawl-total").textContent = formatCurrency(total);
  $("#kambal-shawl-total-count").textContent = `${records.length} ${records.length === 1 ? "expense" : "expenses"}`;
  const dateFrom = $("#kambal-shawl-date-from").value;
  const dateTo = $("#kambal-shawl-date-to").value;
  const search = $("#kambal-shawl-search-input").value.trim().toLowerCase();
  let filtered = dateRangeIsValid(dateFrom, dateTo)
    ? filterByDateRange(records, dateFrom, dateTo)
    : [];
  if (search) {
    filtered = filtered.filter((record) =>
      `${record.category} ${record.description} ${record.amount}`
        .toLowerCase()
        .includes(search)
    );
  }

  const filterParts = [];
  const dateRange = dateRangeDescription(dateFrom, dateTo);
  if (dateRange) filterParts.push(dateRange);
  if (search) filterParts.push(`matching "${$("#kambal-shawl-search-input").value.trim()}"`);
  $("#kambal-shawl-list-subtitle").textContent = !dateRangeIsValid(dateFrom, dateTo)
    ? "Start date must be on or before end date."
    : filterParts.length
      ? `Showing ${filtered.length} ${filtered.length === 1 ? "expense" : "expenses"} ${filterParts.join(" ")} · Total ${formatCurrency(filtered.reduce((sum, record) => sum + record.amount, 0))}`
      : `${records.length} ${records.length === 1 ? "expense" : "expenses"} recorded · Total ${formatCurrency(total)}`;

  const container = $("#kambal-shawl-table-wrap");
  if (!filtered.length) {
    container.innerHTML = !dateRangeIsValid(dateFrom, dateTo)
      ? '<div class="sales-empty">Choose an end date on or after the start date.</div>'
      : '<div class="sales-empty">No Kambal/Shawl expenses found.</div>';
    return;
  }
  container.innerHTML = `
    <table class="sales-table expense-table">
      <thead><tr><th>Bill number</th><th>Date</th><th>Type</th><th>Remarks</th><th>Amount</th><th>Action</th></tr></thead>
      <tbody>${filtered.map((record) => `
        <tr>
          <td>${escapeHTML(record.billNumber || record.id)}</td>
          <td>${formatDate(record.date)}</td>
          <td>${escapeHTML(record.category)}</td>
          <td>${record.description ? escapeHTML(record.description) : "—"}</td>
          <td class="table-amount">${formatCurrency(record.amount)}</td>
          <td><button class="button button-danger delete-expense-button" type="button" data-delete-expense="${escapeHTML(record.firestoreId)}" aria-label="Delete Kambal/Shawl expense">Delete</button></td>
        </tr>
      `).join("")}</tbody>
    </table>`;
}

function renderGoldmedalSales() {
  if (dataLoadErrors.has("goldmedal_sales")) {
    ["#goldmedal-today", "#goldmedal-month", "#goldmedal-total"].forEach((selector) => {
      $(selector).textContent = "—";
    });
    ["#goldmedal-today-count", "#goldmedal-month-count", "#goldmedal-total-count"].forEach((selector) => {
      $(selector).textContent = "Unavailable";
    });
    $("#goldmedal-list-subtitle").textContent = "Goldmedal data is unavailable.";
    $("#goldmedal-table-wrap").innerHTML = '<div class="sales-empty">Goldmedal data could not be loaded.</div>';
    return;
  }

  const today = localDateKey();
  const monthPrefix = today.slice(0, 7);
  const todaySales = goldmedalSales.filter((sale) => sale.date === today);
  const monthSales = goldmedalSales.filter((sale) => sale.date?.startsWith(monthPrefix));
  const todayTotal = todaySales.reduce((sum, sale) => sum + sale.total, 0);
  const monthTotal = monthSales.reduce((sum, sale) => sum + sale.total, 0);
  const total = goldmedalSales.reduce((sum, sale) => sum + sale.total, 0);

  $("#goldmedal-today").textContent = formatCurrency(todayTotal);
  $("#goldmedal-today-count").textContent = `${todaySales.length} ${todaySales.length === 1 ? "bill" : "bills"}`;
  $("#goldmedal-month").textContent = formatCurrency(monthTotal);
  $("#goldmedal-month-count").textContent = `${monthSales.length} ${monthSales.length === 1 ? "bill" : "bills"}`;
  $("#goldmedal-total").textContent = formatCurrency(total);
  $("#goldmedal-total-count").textContent = `${goldmedalSales.length} ${goldmedalSales.length === 1 ? "bill" : "bills"}`;

  const dateFrom = $("#goldmedal-date-from").value;
  const dateTo = $("#goldmedal-date-to").value;
  const search = $("#goldmedal-search-input").value.trim().toLowerCase();
  let filtered = dateRangeIsValid(dateFrom, dateTo)
    ? filterByDateRange(goldmedalSales, dateFrom, dateTo)
    : [];
  if (search) {
    filtered = filtered.filter((sale) =>
      `${sale.id} ${sale.remarks} ${sale.total}`.toLowerCase().includes(search),
    );
  }

  const filterParts = [];
  const dateRange = dateRangeDescription(dateFrom, dateTo);
  if (dateRange) filterParts.push(dateRange);
  if (search) filterParts.push(`matching "${$("#goldmedal-search-input").value.trim()}"`);
  $("#goldmedal-list-subtitle").textContent = !dateRangeIsValid(dateFrom, dateTo)
    ? "Start date must be on or before end date."
    : filterParts.length
      ? `Showing ${filtered.length} ${filtered.length === 1 ? "bill" : "bills"} ${filterParts.join(" ")} · Total ${formatCurrency(filtered.reduce((sum, sale) => sum + sale.total, 0))}`
      : `${goldmedalSales.length} ${goldmedalSales.length === 1 ? "bill" : "bills"} recorded · Total ${formatCurrency(total)}`;

  const container = $("#goldmedal-table-wrap");
  if (!filtered.length) {
    container.innerHTML = !dateRangeIsValid(dateFrom, dateTo)
      ? '<div class="sales-empty">Choose an end date on or after the start date.</div>'
      : '<div class="sales-empty">No Goldmedal bills found.</div>';
    return;
  }
  container.innerHTML = `
    <table class="sales-table expense-table">
      <thead><tr><th>Bill</th><th>Date</th><th>Time</th><th>Remarks</th><th>Amount</th><th>Action</th></tr></thead>
      <tbody>${filtered.map((sale) => `
        <tr>
          <td>${escapeHTML(sale.id)}</td>
          <td>${formatDate(sale.date)}</td>
          <td>${formatTime(sale.time)}</td>
          <td>${escapeHTML(sale.remarks || "—")}</td>
          <td class="table-amount">${formatCurrency(sale.total)}</td>
          <td><button class="button button-danger delete-goldmedal-button" type="button" data-delete-goldmedal="${escapeHTML(sale.firestoreId)}" aria-label="Delete Goldmedal bill ${escapeHTML(sale.id)}">Delete</button></td>
        </tr>
      `).join("")}</tbody>
    </table>`;
}

function renderGoldmedalReports() {
  if (dataLoadErrors.has("goldmedal_sales")) {
    $("#goldmedal-daily-report-date").textContent = "Goldmedal data is unavailable.";
    $("#goldmedal-daily-total").textContent = "—";
    $("#goldmedal-daily-bills").textContent = "—";
    const chart = $("#goldmedal-sales-chart");
    window.echarts?.getInstanceByDom(chart)?.dispose();
    chart.innerHTML = '<div class="sales-empty">Goldmedal chart is unavailable until the data can be loaded.</div>';
    return;
  }

  const selectedDate = $("#goldmedal-daily-date").value;
  const endDate = selectedDate ? new Date(`${selectedDate}T00:00:00`) : new Date();
  const daySales = goldmedalSales.filter((sale) => sale.date === selectedDate);
  const dailyTotal = daySales.reduce((sum, sale) => sum + sale.total, 0);

  if (!selectedDate) {
    $("#goldmedal-daily-report-date").textContent = "Choose a date to view its report.";
    $("#goldmedal-daily-total").textContent = "—";
    $("#goldmedal-daily-bills").textContent = "—";
  } else {
    $("#goldmedal-daily-report-date").textContent = `Daily report for ${formatDate(selectedDate)}`;
    $("#goldmedal-daily-total").textContent = formatCurrency(dailyTotal);
    $("#goldmedal-daily-bills").textContent = String(daySales.length);
  }

  const days = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = new Date(endDate);
    date.setDate(date.getDate() - offset);
    const key = localDateKey(date);
    const records = goldmedalSales.filter((sale) => sale.date === key);
    days.push({
      key,
      date,
      total: records.reduce((sum, sale) => sum + sale.total, 0),
      bills: records.length,
    });
  }

  $("#goldmedal-chart-period").textContent =
    `Daily totals from ${formatDate(days[0].key)} to ${formatDate(days[days.length - 1].key)}`;
  const chart = $("#goldmedal-sales-chart");
  chart.setAttribute("aria-label", days.map((day) =>
    `${formatDate(day.key)}: ${formatCurrency(day.total)}, ${day.bills} bills`,
  ).join(". "));

  if (!window.echarts) {
    chart.innerHTML = '<div class="sales-empty">Sales chart could not be loaded. Please refresh the page.</div>';
    return;
  }

  chart.querySelector(".sales-empty")?.remove();
  const shortCurrency = new Intl.NumberFormat("en-IN", {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const instance = echarts.getInstanceByDom(chart) || echarts.init(chart, null, { renderer: "canvas" });
  instance.setOption({
    animationDuration: 650,
    animationEasing: "cubicOut",
    textStyle: { fontFamily: "DM Sans, sans-serif", color: "#798392" },
    grid: { top: 46, right: 12, bottom: 48, left: 48 },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter(params) {
        const day = days[params[0].dataIndex];
        return `<b>${formatDate(day.key)}</b><br/>Goldmedal sales: ${formatCurrency(day.total)}<br/>${day.bills} ${day.bills === 1 ? "bill" : "bills"}`;
      },
    },
    xAxis: {
      type: "category",
      data: days.map((day) => new Intl.DateTimeFormat("en-IN", { weekday: "short" }).format(day.date)),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: "#e7ebf2" } },
      axisLabel: {
        margin: 12,
        color: "#687080",
        fontSize: 11,
        formatter(value, index) {
          const dateLabel = new Intl.DateTimeFormat("en-IN", {
            day: "numeric",
            month: "short",
          }).format(days[index].date);
          return `${value}\n${dateLabel}`;
        },
      },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: Math.max(1, ...days.map((day) => day.total)),
      splitNumber: 4,
      axisLabel: {
        formatter(value) {
          return value === 0 ? "₹0" : `₹${shortCurrency.format(value)}`;
        },
      },
      splitLine: { lineStyle: { color: "#edf0f4", type: "dashed" } },
    },
    series: [{
      name: "Goldmedal sales",
      type: "bar",
      barMaxWidth: 42,
      data: days.map((day, index) => ({
        value: day.total,
        itemStyle: {
          borderRadius: [8, 8, 3, 3],
          color: index === days.length - 1 ? "#686b65" : "#a5a59d",
        },
      })),
    }],
  }, true);
}

function confirmExpenseDeletion(expense) {
  const dialog = $("#delete-expense-dialog");
  $("#delete-expense-dialog-message").textContent =
    `Permanently delete the ${escapeHTML(expense.category)} expense for ${formatCurrency(expense.amount)}?`;
  dialog.returnValue = "";

  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "confirm");
    }, { once: true });
    dialog.showModal();
  });
}

function confirmBillDeletion(sale, projectLabel) {
  const dialog = $("#delete-bill-dialog");
  $("#delete-bill-dialog-message").textContent =
    `Do you want to delete ${sale.id} for ${formatCurrency(sale.total)} from ${projectLabel}?`;
  dialog.returnValue = "";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "confirm");
    }, { once: true });
    dialog.showModal();
  });
}

function confirmGoldmedalDeletion(sale) {
  const dialog = $("#delete-goldmedal-dialog");
  $("#delete-goldmedal-dialog-message").textContent =
    `Do you want to delete ${sale.id} for ${formatCurrency(sale.total)}?`;
  dialog.returnValue = "";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "confirm");
    }, { once: true });
    dialog.showModal();
  });
}

function confirmDeletePassword() {
  const dialog = $("#delete-password-dialog");
  const form = $("#delete-password-form");
  const input = $("#delete-password-input");
  const error = $("#delete-password-error");
  form.reset();
  error.textContent = "";
  dialog.returnValue = "";
  return new Promise((resolve) => {
    const handleSubmit = (event) => {
      event.preventDefault();
      if (input.value !== DELETE_PASSWORD) {
        error.textContent = "Incorrect password. Please try again.";
        input.focus();
        return;
      }
      dialog.close("verified");
    };
    form.addEventListener("submit", handleSubmit);
    dialog.addEventListener("close", () => {
      form.removeEventListener("submit", handleSubmit);
      resolve(dialog.returnValue === "verified");
    }, { once: true });
    dialog.showModal();
  });
}

async function deleteSale(sale, button) {
  if (!await confirmBillDeletion(sale, "99 Mall")) return;
  if (!await confirmDeletePassword()) return;
  const status = button.closest("#billing-recent-sales")
    ? $("#billing-recent-delete-message")
    : $("#delete-bill-message");
  button.disabled = true;
  status.textContent = "";
  status.classList.remove("success");
  try {
    await deleteDoc(doc(db, "sales", sale.firestoreId));
    sales = sales.filter((item) => item.firestoreId !== sale.firestoreId);
    updateDashboard();
    status.textContent = `${sale.id} deleted.`;
    status.classList.add("success");
  } catch (error) {
    console.error("Could not delete bill:", error);
    status.textContent = firestoreActionError(`Could not delete ${sale.id}`, error);
  } finally {
    button.disabled = false;
  }
}

async function deleteGoldmedalSale(sale, button) {
  if (!await confirmGoldmedalDeletion(sale)) return;
  if (!await confirmDeletePassword()) return;
  const reportList = button.closest("#billing-recent-sales, #sales-table-wrap");
  const status = reportList
    ? button.closest("#billing-recent-sales")
      ? $("#billing-recent-delete-message")
      : $("#delete-bill-message")
    : $("#goldmedal-message");
  button.disabled = true;
  status.textContent = "";
  status.classList.remove("success", "error");
  try {
    await deleteDoc(doc(db, "goldmedal_sales", sale.firestoreId));
    goldmedalSales = goldmedalSales.filter((item) => item.firestoreId !== sale.firestoreId);
    updateDashboard();
    renderGoldmedalSales();
    renderGoldmedalReports();
    status.textContent = `${sale.id} deleted.`;
    status.classList.add("success");
  } catch (error) {
    console.error("Could not delete Goldmedal bill:", error);
    status.textContent = firestoreActionError("Could not delete bill", error);
    status.classList.add("error");
  } finally {
    button.disabled = false;
  }
}

async function deleteExpense(expense, button) {
  const confirmed = await confirmExpenseDeletion(expense);
  if (!confirmed) return;
  if (!await confirmDeletePassword()) return;
  const reportList = button.closest("#billing-recent-sales, #sales-table-wrap");
  const status = reportList
    ? button.closest("#billing-recent-sales")
      ? $("#billing-recent-delete-message")
      : $("#delete-bill-message")
    : $("#expense-message");
  button.disabled = true;
  status.textContent = "";
  status.classList.remove("success", "error");
  try {
    await deleteDoc(doc(db, "expenses", expense.firestoreId));
    expenses = expenses.filter((item) => item.firestoreId !== expense.firestoreId);
    updateDashboard();
    renderExpenses();
    status.textContent = `${expense.billNumber || expense.id} deleted.`;
    status.classList.add("success");
  } catch (error) {
    console.error("Could not delete expense:", error);
    status.textContent = firestoreActionError("Could not delete expense", error);
    status.classList.add("error");
  } finally {
    button.disabled = false;
  }
}

function showPrintReceipt(sale) {
    $("#receipt-bill-number").textContent = sale.id;
    $("#receipt-date-time").textContent = `${formatDate(sale.date)} · ${formatTime(sale.time)}`;
    $("#receipt-description").textContent = sale.manualAmount
      ? "Manual amount"
      : `99 Mall item × ${sale.quantity}`;
    $("#receipt-remarks").textContent = sale.remarks || "";
    $("#receipt-remarks-row").classList.toggle("hidden", !sale.remarks);
    $("#receipt-total").textContent = formatCurrency(sale.total);
    $("#receipt-grand-total").textContent = formatCurrency(sale.total);
    $("#print-receipt").classList.remove("hidden");
    $("#print-bill-button").classList.remove("hidden");
}

function showProfileDialog() {
  $("#profile-name").textContent = account?.name || "My store";
  $("#profile-email").textContent = account?.email || "No email address";
  $("#store-name-input").value = account?.name || "My store";
  $("#store-name-form").classList.add("hidden");
  $("#profile-edit-name-button").classList.remove("hidden");
  const message = $("#profile-message");
  message.textContent = "";
  message.classList.remove("error", "success");
  $("#profile-reset-button").disabled = !account?.email;
  $("#profile-dialog").showModal();
}

async function saveStoreName(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const name = $("#store-name-input").value.trim();
  const button = $("#save-store-name-button");
  const message = $("#profile-message");
  message.textContent = "";
  message.classList.remove("error", "success");

  if (!name || name.length > 60) {
    message.textContent = "Enter a store name between 1 and 60 characters.";
    message.classList.add("error");
    return;
  }
  if (!auth.currentUser) {
    message.textContent = "Sign in again before changing your store name.";
    message.classList.add("error");
    return;
  }

  button.disabled = true;
  try {
    await updateProfile(auth.currentUser, { displayName: name });
    account.name = name;
    $("#store-name").textContent = name;
    $("#profile-name").textContent = name;
    $("#profile-avatar").textContent = name.slice(0, 1).toUpperCase();
    $("#dashboard-greeting").textContent = `Welcome back, ${name}.`;
    form.classList.add("hidden");
    $("#profile-edit-name-button").classList.remove("hidden");
    message.textContent = "Store name updated.";
    message.classList.add("success");
  } catch (error) {
    console.error("Could not update store name:", error);
    message.textContent = "Could not update the store name. Please try again.";
    message.classList.add("error");
  } finally {
    button.disabled = false;
  }
}

async function sendAccountPasswordReset() {
  const button = $("#profile-reset-button");
  const message = $("#profile-message");
  const email = account?.email;
  message.textContent = "";
  message.classList.remove("error", "success");
  if (!email) {
    message.textContent = "No email address is associated with this account.";
    message.classList.add("error");
    return;
  }

  button.disabled = true;
  try {
    await sendPasswordResetEmail(auth, email);
    message.textContent = `Password reset email sent to ${email}.`;
    message.classList.add("success");
  } catch (error) {
    console.error("Could not send account password reset email:", error);
    message.textContent = authErrorMessage(error);
    message.classList.add("error");
  } finally {
    button.disabled = false;
  }
}

function showBillSavedDialog(quantity, total) {
    const dialog = $("#bill-saved-dialog");
    $("#bill-saved-dialog-message").textContent =
      `${quantity} ${quantity === 1 ? "item" : "items"} saved for ${formatCurrency(total)}.`;
    dialog.showModal();
    window.setTimeout(() => {
      if (dialog.open) dialog.close();
    }, 2200);
}

function refreshDateReport() {
    const sortedSales = [...sales].sort((a, b) => createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt));
    const dateFrom = $("#sales-date-from").value;
    const dateTo = $("#sales-date-to").value;
    const rangeLabel = $("#report-range-label");
    if (rangeLabel) {
      rangeLabel.textContent = dateFrom && dateTo
        ? `${formatDate(dateFrom)} – ${formatDate(dateTo)}`
        : dateFrom
          ? `From ${formatDate(dateFrom)} onward`
          : dateTo
            ? `Through ${formatDate(dateTo)}`
            : "All available records";
    }
    document.querySelectorAll("[data-sales-range]").forEach((button) => {
      const preset = button.dataset.salesRange;
      const today = new Date();
      const sevenDaysAgo = new Date(today);
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
      const thirtyDaysAgo = new Date(today);
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 29);
      const active = preset === "all"
        ? !dateFrom && !dateTo
        : preset === "today"
          ? dateFrom === localDateKey(today) && dateTo === localDateKey(today)
          : preset === "7-days"
            ? dateFrom === localDateKey(sevenDaysAgo) && dateTo === localDateKey(today)
            : preset === "30-days"
              ? dateFrom === localDateKey(thirtyDaysAgo) && dateTo === localDateKey(today)
              : false;
      button.classList.toggle("active", active);
    });
    renderSalesTable(sortedSales);
    renderSalesTrendSummary(sortedSales);
    renderSalesDailyChart(sortedSales);
}

function setPage(page, { updateHistory = true } = {}) {
  if (!PROJECTS[activeProject].pages.includes(page)) {
    page = PROJECTS[activeProject].defaultPage;
  }
  if (updateHistory && page !== currentPage) {
    pageHistoryIndex += 1;
    window.history.pushState(
      {
        ...(window.history.state || {}),
        appPage: page,
        appProject: activeProject,
        appHistoryIndex: pageHistoryIndex,
      },
      "",
      window.location.href,
    );
  }
  currentPage = page;
  if (page === "billing") {
    $("#item-quantity").value = "1";
    document.querySelector('input[name="billing-mode"][value="standard"]').checked = true;
    $("#manual-amount").value = "";
    $("#manual-remarks").value = "";
    $("#billing-expense-amount").value = "";
    $("#billing-expense-category").value = "";
    $("#billing-expense-description").value = "";
    $("#billing-kambal-shawl-amount").value = "";
    $("#billing-kambal-shawl-type").value = "";
    $("#billing-kambal-shawl-description").value = "";
    updateBillingModeUI();
    $("#bill-message").textContent = "";
    $("#bill-message").classList.remove("error");
    $("#print-receipt").classList.add("hidden");
    billPendingSave = true;
    $("#print-bill-button").textContent = "Save & Print";
    const bill = updateBillTotal();
    $("#print-bill-button").disabled = bill === null;
  }
  if (page === "goldmedal") {
    const selectedDate = $("#goldmedal-daily-date").value || localDateKey();
    $("#goldmedal-daily-date").value = selectedDate;
    $("#goldmedal-date-from").value = selectedDate;
    $("#goldmedal-date-to").value = selectedDate;
  }
  document.querySelectorAll(".page-section").forEach((section) => section.classList.add("hidden"));
  $(`#${page}-page`).classList.remove("hidden");
  if (page === "goldmedal") renderGoldmedalReports();
  if (page === "kambal-shawl") renderKambalShawl();
  document.querySelectorAll(".nav-item").forEach((button) => {
    button.classList.toggle("active", button.dataset.page === page);
  });
  $("#page-breadcrumb").textContent =
    page === "sales" ? "Sales & reports"
      : page === "expenses" ? "Misc. expenses"
        : page === "kambal-shawl" ? "Kambal/Shawl"
        : page === "goldmedal" ? "Goldmedal"
          : page === "billing" ? "New bill" : "Overview";
  $("#back-button").disabled = false;
  updateDashboard();
  renderExpenses();
  renderKambalShawl();
  renderGoldmedalSales();
  queueChartResize();
  if (page === "billing" && window.matchMedia("(max-width: 680px)").matches) {
    $("#bill-builder").scrollIntoView({
      block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
    return;
  }
  window.scrollTo({
    top: 0,
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
}

function setProject(project, page) {
  if (!Object.hasOwn(PROJECTS, project)) return;
  if (project === activeProject) {
    if (page && page !== currentPage) setPage(page);
    return;
  }
  if (
    activeProject === "99mall"
    && currentPage === "billing"
    && billPendingSave
    && (
      Number($("#item-quantity").value) !== 1
      || $("#manual-amount").value.trim()
      || $("#manual-remarks").value.trim()
    )
    && !window.confirm("Switch projects and discard the unsaved 99 Mall bill?")
  ) {
    updateProjectUI();
    return;
  }

  activeProject = project;
  persistProject(project);
  updateProjectUI();
  pageHistoryIndex += 1;
  window.history.pushState(
    {
      ...(window.history.state || {}),
      appPage: page || PROJECTS[project].defaultPage,
      appProject: project,
      appHistoryIndex: pageHistoryIndex,
    },
    "",
    window.location.href,
  );
  setPage(page || PROJECTS[project].defaultPage, { updateHistory: false });
  refreshLiveSalesReport();
}

function restoreCachedReportData() {
  try {
    if (activeProject === "aimur-goldmedal") {
      const cachedGoldmedal = JSON.parse(window.sessionStorage.getItem("99mall:goldmedal-sales-cache") || "[]");
      if (Array.isArray(cachedGoldmedal)) goldmedalSales = cachedGoldmedal;
    } else {
      const cachedSales = JSON.parse(window.sessionStorage.getItem("99mall:sales-cache") || "[]");
      const cachedExpenses = JSON.parse(window.sessionStorage.getItem("99mall:expenses-cache") || "[]");
      if (Array.isArray(cachedSales)) sales = cachedSales;
      if (Array.isArray(cachedExpenses)) expenses = cachedExpenses;
    }
  } catch (error) {
    console.warn("Could not restore cached report data:", error);
  }
}

async function enterApp() {
  if (!auth.currentUser) {
    authScreen.classList.remove("hidden");
    appScreen.classList.add("hidden");
    showAuth("login");
    return;
  }
  account = {
    id: auth.currentUser.uid,
    name: auth.currentUser.displayName || "My store",
    email: auth.currentUser.email || "",
  };
  authScreen.classList.add("hidden");
  appScreen.classList.remove("hidden");
  updateProjectUI();
  $("#profile-avatar").textContent = (account.name || "S").slice(0, 1).toUpperCase();
  $("#dashboard-greeting").textContent = `Welcome back, ${account.name}.`;
  $("#header-date").textContent = new Date().toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "short", day: "numeric", month: "short",
  });
  currentPage = PROJECTS[activeProject].defaultPage;
  pageHistoryIndex = 0;
  window.history.replaceState(
    {
      ...(window.history.state || {}),
      appPage: currentPage,
      appProject: activeProject,
      appHistoryIndex: pageHistoryIndex,
    },
    "",
    window.location.href,
  );

  // Render the checkout immediately; Firestore requests must not block login.
  setPage(currentPage, { updateHistory: false });
  restoreCachedReportData();
  updateDashboard();
  renderExpenses();
  renderGoldmedalSales();

  const loadData = activeProject === "aimur-goldmedal"
    ? [loadGoldmedalSales()]
    : [loadSales(), loadExpenses()];

  ensureBillNumberMigration()
    .then(() => clearDataLoadError("bill_counters"))
    .catch((error) => {
      console.error("Could not migrate bills to sequential numbering:", error);
      setDataLoadError("bill_counters", error);
    });

  await Promise.allSettled(loadData);
  updateDashboard();
  renderExpenses();
  renderGoldmedalSales();
  queueChartResize();
}

window.addEventListener("popstate", (event) => {
  const { appPage, appHistoryIndex } = event.state || {};
  if (!["billing", "sales", "expenses", "goldmedal"].includes(appPage)) return;
  let projectChanged = false;
  if (Object.hasOwn(PROJECTS, event.state?.appProject)) {
    projectChanged = activeProject !== event.state.appProject;
    activeProject = event.state.appProject;
    persistProject(activeProject);
    updateProjectUI();
  }
  pageHistoryIndex = Number.isInteger(appHistoryIndex) ? appHistoryIndex : 0;
  if (!appScreen.classList.contains("hidden")) {
    setPage(appPage, { updateHistory: false });
    if (projectChanged) refreshLiveSalesReport();
  }
});

function showFormError(form, message) {
  form.querySelector(".form-error").classList.remove("success");
  form.querySelector(".form-error").textContent = message;
}

function showFormSuccess(form, message) {
  const feedback = form.querySelector(".form-error");
  feedback.classList.add("success");
  feedback.textContent = message;
}

async function handleSetup(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const password = String(data.get("password"));
  const name = String(data.get("name")).trim();
  const email = String(data.get("email")).trim();
  if (!name || name.length > 60) {
    showFormError(form, "Enter a store name between 1 and 60 characters.");
    return;
  }
  if (!isAllowedEmail(email)) {
    showFormError(form, "This email address is not allowed to create an account.");
    return;
  }
  if (password.length < 8) {
    showFormError(form, "Password must be at least 8 characters.");
    return;
  }
  try {
    const credential = await createUserWithEmailAndPassword(
      auth,
      email,
      password,
    );
    await updateProfile(credential.user, { displayName: name });
    await setDoc(doc(db, "accounts", credential.user.uid), {
      name,
      email: credential.user.email,
      ownerId: credential.user.uid,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    showFormError(form, authErrorMessage(error));
  }
}

async function handleLogin(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const email = String(data.get("email")).trim();
  if (!isAllowedEmail(email)) {
    showFormError(form, "This email address is not allowed to sign in.");
    return;
  }
  try {
    await signInWithEmailAndPassword(
      auth,
      email,
      String(data.get("password")),
    );
  } catch (error) {
    showFormError(form, authErrorMessage(error));
  }
}

async function handlePasswordReset(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const email = String(data.get("email")).trim();
  if (!isAllowedEmail(email)) {
    showFormError(form, "Password reset is available only for the two allowed email addresses.");
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
    showAuth("login");
    showFormSuccess(forms.login, "Password reset email sent. Check your inbox.");
  } catch (error) {
    showFormError(form, authErrorMessage(error));
  }
}

function updateBillTotal() {
  const mode = $('input[name="billing-mode"]:checked').value;
  const manualMode = mode === "manual";
  const expenseMode = mode === "expense";
  const kambalShawlMode = mode === "kambal-shawl";
  if (expenseMode || kambalShawlMode) {
    const amountId = kambalShawlMode ? "#billing-kambal-shawl-amount" : "#billing-expense-amount";
    const categoryId = kambalShawlMode ? "#billing-kambal-shawl-type" : "#billing-expense-category";
    const parsedAmount = Number($(amountId).value);
    const validAmount = $(amountId).value.trim() !== ""
      && Number.isSafeInteger(parsedAmount)
      && parsedAmount > 0;
    const validCategory = Boolean($(categoryId).value);
    $("#save-bill").disabled = !(validAmount && validCategory);
    $("#print-bill-button").disabled = true;
    $("#bill-total").textContent = validAmount ? formatCurrency(parsedAmount) : "—";
    return null;
  }
  const field = manualMode ? $("#manual-amount") : $("#item-quantity");
  const parsed = Number(field.value);
  const quantity = manualMode ? 1 : parsed;
  const total = manualMode ? parsed : parsed * PRICE_PER_ITEM;
  const remarks = manualMode ? $("#manual-remarks").value.trim() : "";
  const isValid = field.value.trim() !== ""
    && Number.isSafeInteger(parsed)
    && parsed > 0
    && Number.isSafeInteger(total)
    && (!manualMode || (remarks.length > 0 && remarks.length <= 300));
  $("#save-bill").disabled = !isValid;
  $("#print-bill-button").disabled = !isValid;
  $("#bill-total").textContent = isValid ? formatCurrency(total) : "—";
  return isValid ? { quantity, total, manualAmount: manualMode, remarks } : null;
}

function getManualBillingMode() {
  return $('input[name="billing-mode"]:checked').value === "manual";
}

function updateBillingModeUI() {
  const mode = $('input[name="billing-mode"]:checked').value;
  const manualMode = mode === "manual";
  const expenseMode = mode === "expense";
  const kambalShawlMode = mode === "kambal-shawl";
  $("#quantity-entry").classList.toggle("hidden", manualMode);
  $("#manual-amount-entry").classList.toggle("hidden", !manualMode);
  $("#quantity-entry").classList.toggle("hidden", manualMode || expenseMode || kambalShawlMode);
  $("#billing-expense-entry").classList.toggle("hidden", !expenseMode);
  $("#billing-kambal-shawl-entry").classList.toggle("hidden", !kambalShawlMode);
  $("#fixed-price").innerHTML = expenseMode || kambalShawlMode
    ? "Outgoing"
    : manualMode ? "Custom <small>amount</small>" : "₹99 <small>/ item</small>";
  $("#product-thumbnail").textContent = expenseMode || kambalShawlMode || manualMode ? "₹" : "99";
  $("#product-name").textContent = kambalShawlMode
    ? "Kambal/Shawl expense" : expenseMode ? "Miscellaneous expense" : manualMode ? "Manual bill" : "99 Mall item";
  $("#product-description").textContent = kambalShawlMode
    ? "Kambal/Shawl total · type required"
    : expenseMode ? "Expense total · category required"
    : manualMode ? "Custom total · remarks required" : "Standard price · ₹99 each";
  $("#product-price").textContent = expenseMode || kambalShawlMode ? "Expense" : manualMode ? "Custom" : "₹99";
  $("#save-bill").innerHTML = expenseMode || kambalShawlMode ? 'Save expense <span>→</span>' : 'Save bill <span>→</span>';
  $("#print-bill-button").classList.toggle("hidden", expenseMode || kambalShawlMode);
}

async function loadSales() {
  try {
    const snapshot = await getDocs(collection(db, "sales"));
    sales = snapshot.docs.map((saleDoc) => {
      const data = saleDoc.data();
      const millis = createdAtMillis(data.createdAt);
      const createdDate = millis ? new Date(millis) : null;
      const timeParts = createdDate
        ? Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Kolkata",
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
          }).formatToParts(createdDate).map((part) => [part.type, part.value]))
        : null;
      return {
        ...data,
        firestoreId: saleDoc.id,
        id: data.id || saleDoc.id,
        date: createdDate ? localDateKey(createdDate) : data.date,
        time: timeParts ? `${timeParts.hour}:${timeParts.minute}` : data.time,
      };
    }).sort((a, b) => createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt));
    try {
      window.sessionStorage.setItem("99mall:sales-cache", JSON.stringify(sales));
    } catch (error) {
      console.warn("Could not cache sales data:", error);
    }
    clearDataLoadError("sales");
  } catch (error) {
    console.error("Could not load sales:", error);
    sales = [];
    setDataLoadError("sales", error);
  }
}

async function loadExpenses() {
  try {
    const snapshot = await getDocs(collection(db, "expenses"));
    expenses = snapshot.docs.map((expenseDoc) => {
      const data = expenseDoc.data();
      const millis = createdAtMillis(data.createdAt);
      const createdDate = millis ? new Date(millis) : null;
      return {
        ...data,
        firestoreId: expenseDoc.id,
        date: createdDate ? localDateKey(createdDate) : data.date,
      };
    }).sort((a, b) => {
      if (a.date !== b.date) return String(b.date).localeCompare(String(a.date));
      return createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt);
    });
    try {
      window.sessionStorage.setItem("99mall:expenses-cache", JSON.stringify(expenses));
    } catch (error) {
      console.warn("Could not cache expense data:", error);
    }
    clearDataLoadError("expenses");
  } catch (error) {
    console.error("Could not load expenses:", error);
    expenses = [];
    setDataLoadError("expenses", error);
  }
}

async function loadGoldmedalSales() {
  try {
    const snapshot = await getDocs(collection(db, "goldmedal_sales"));
    goldmedalSales = snapshot.docs.map((saleDoc) => {
      const data = saleDoc.data();
      const millis = createdAtMillis(data.createdAt);
      const createdDate = millis ? new Date(millis) : null;
      return {
        ...data,
        firestoreId: saleDoc.id,
        id: data.id || saleDoc.id,
        date: createdDate ? localDateKey(createdDate) : data.date,
      };
    }).sort((a, b) => {
      if (a.date !== b.date) return String(b.date).localeCompare(String(a.date));
      return createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt);
    });
    try {
      window.sessionStorage.setItem("99mall:goldmedal-sales-cache", JSON.stringify(goldmedalSales));
    } catch (error) {
      console.warn("Could not cache Goldmedal data:", error);
    }
    clearDataLoadError("goldmedal_sales");
  } catch (error) {
    console.error("Could not load Goldmedal sales:", error);
    goldmedalSales = [];
    setDataLoadError("goldmedal_sales", error);
  }
}

async function saveGoldmedalBill(event) {
  event.preventDefault();
  const amount = Number($("#goldmedal-amount").value);
  const remarks = $("#goldmedal-remarks").value.trim();
  const button = $("#save-goldmedal-button");
  const message = $("#goldmedal-message");
  message.textContent = "";
  message.classList.remove("error");

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    message.textContent = "Enter a whole bill amount greater than zero.";
    message.classList.add("error");
    return;
  }
  if (!remarks) {
    message.textContent = "Enter remarks for this bill.";
    message.classList.add("error");
    return;
  }

  button.disabled = true;
  try {
    const now = new Date();
    const date = localDateKey(now);
    const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    await saveNumberedRecord("goldmedal", {
      total: amount,
      date,
      time,
      remarks,
    });
    $("#goldmedal-form").reset();
    await loadGoldmedalSales();
    renderGoldmedalSales();
    renderGoldmedalReports();
    message.textContent = `Goldmedal bill saved for ${formatCurrency(amount)}.`;
  } catch (error) {
    console.error("Could not save Goldmedal bill:", error);
    message.textContent = firestoreActionError("Could not save Goldmedal bill", error);
    message.classList.add("error");
  } finally {
    button.disabled = false;
  }
}

async function saveBillingExpense() {
  const amount = Number($("#billing-expense-amount").value);
  const category = $("#billing-expense-category").value;
  const description = $("#billing-expense-description").value.trim();
  const button = $("#save-bill");
  const message = $("#bill-message");
  message.textContent = "";
  message.classList.remove("error");

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    message.textContent = "Enter a whole expense amount greater than zero.";
    message.classList.add("error");
    return;
  }
  if (!category) {
    message.textContent = "Choose an expense category.";
    message.classList.add("error");
    return;
  }

  button.disabled = true;
  try {
    await saveNumberedRecord("expense", {
      amount,
      category,
      date: localDateKey(),
      description,
    });
    $("#billing-expense-amount").value = "";
    $("#billing-expense-category").value = "";
    $("#billing-expense-description").value = "";
    await loadExpenses();
    updateDashboard();
    renderExpenses();
    updateBillTotal();
    message.textContent = `Expense saved for ${formatCurrency(amount)}.`;
  } catch (error) {
    console.error("Could not save inline expense:", error);
    message.textContent = firestoreActionError("Could not save expense", error);
    message.classList.add("error");
  } finally {
    updateBillTotal();
  }
}

async function saveExpense(event) {
  event.preventDefault();
  const amount = Number($("#expense-amount").value);
  const category = $("#expense-category").value;
  const date = localDateKey();
  const description = $("#expense-description").value.trim();
  const button = $("#save-expense-button");
  const message = $("#expense-message");
  message.textContent = "";
  message.classList.remove("error");

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    message.textContent = "Enter a whole expense amount greater than zero.";
    message.classList.add("error");
    return;
  }
  if (!category) {
    message.textContent = "Choose a category.";
    message.classList.add("error");
    return;
  }

  button.disabled = true;
  try {
    await saveNumberedRecord("expense", {
      amount,
      category,
      date,
      description,
    });
    $("#expense-form").reset();
    await loadExpenses();
    updateDashboard();
    renderExpenses();
    message.textContent = `Expense saved for ${formatCurrency(amount)}.`;
  } catch (error) {
    console.error("Could not save expense:", error);
    message.textContent = firestoreActionError("Could not save expense", error);
    message.classList.add("error");
  } finally {
    button.disabled = false;
  }
}

async function saveKambalShawlExpense(event) {
  event.preventDefault();
  const amount = Number($("#kambal-shawl-amount").value);
  const type = $("#kambal-shawl-type").value;
  const date = localDateKey();
  const description = $("#kambal-shawl-description").value.trim();
  const button = $("#save-kambal-shawl-button");
  const message = $("#kambal-shawl-message");
  message.textContent = "";
  message.classList.remove("error");

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    message.textContent = "Enter a whole expense amount greater than zero.";
    message.classList.add("error");
    return;
  }
  if (!type) {
    message.textContent = "Choose Kambal, Shawl, or both.";
    message.classList.add("error");
    return;
  }

  button.disabled = true;
  try {
    await saveNumberedRecord("expense", {
      amount,
      category: `Kambal/Shawl - ${type}`,
      date,
      description,
    });
    $("#kambal-shawl-form").reset();
    await loadExpenses();
    updateDashboard();
    renderExpenses();
    renderKambalShawl();
    message.textContent = `Kambal/Shawl expense saved for ${formatCurrency(amount)}.`;
  } catch (error) {
    console.error("Could not save Kambal/Shawl expense:", error);
    message.textContent = firestoreActionError("Could not save expense", error);
    message.classList.add("error");
  } finally {
    button.disabled = false;
  }
}

async function saveBillingKambalShawlExpense() {
  const amount = Number($("#billing-kambal-shawl-amount").value);
  const type = $("#billing-kambal-shawl-type").value;
  const description = $("#billing-kambal-shawl-description").value.trim();
  const message = $("#bill-message");
  message.textContent = "";
  message.classList.remove("error");

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    message.textContent = "Enter a whole expense amount greater than zero.";
    message.classList.add("error");
    return;
  }
  if (!type) {
    message.textContent = "Choose Kambal, Shawl, or both.";
    message.classList.add("error");
    return;
  }

  $("#save-bill").disabled = true;
  try {
    await saveNumberedRecord("expense", {
      amount,
      category: `Kambal/Shawl - ${type}`,
      date: localDateKey(),
      description,
    });
    $("#billing-kambal-shawl-amount").value = "";
    $("#billing-kambal-shawl-type").value = "";
    $("#billing-kambal-shawl-description").value = "";
    await loadExpenses();
    updateDashboard();
    renderExpenses();
    renderKambalShawl();
    updateBillTotal();
    message.textContent = `Kambal/Shawl expense saved for ${formatCurrency(amount)}.`;
  } catch (error) {
    console.error("Could not save Kambal/Shawl expense:", error);
    message.textContent = firestoreActionError("Could not save expense", error);
    message.classList.add("error");
  } finally {
    updateBillTotal();
  }
}

async function createBill({
  inputId,
  totalId,
  buttonId,
  messageId,
  printAfterSave = false,
  showSavedDialog = false,
}) {
  const button = $(`#${buttonId}`);
  const printButton = $("#print-bill-button");
  const message = $(`#${messageId}`);
  message.textContent = "";
  message.classList.remove("error");
  const bill = updateBillTotal();
  if (bill === null) {
    const manualMode = document.querySelector('input[name="billing-mode"]:checked').value === "manual";
    const parsedAmount = Number($("#manual-amount").value);
    const validAmount = $("#manual-amount").value.trim() !== ""
      && Number.isSafeInteger(parsedAmount)
      && parsedAmount > 0;
    message.textContent = manualMode
      ? validAmount ? "Add a reason in Remarks for this manual bill." : "Enter a whole amount greater than zero."
      : "Enter a whole number of items greater than zero.";
    message.classList.add("error");
    return;
  }
  const { quantity, total, manualAmount, remarks } = bill;
  button.disabled = true;
  printButton.disabled = true;
  try {
    const now = new Date();
    const date = localDateKey(now);
    const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const type = manualAmount ? "manual" : "standard";
    const sale = await saveNumberedRecord(type, {
      quantity,
      unitPrice: manualAmount ? total : PRICE_PER_ITEM,
      manualAmount,
      ...(manualAmount ? { remarks } : {}),
      total,
      date,
      time,
    });
    showPrintReceipt(sale);
    await loadSales();
    const quantityField = $(`#${inputId}`);
    if (!manualAmount) quantityField.value = "1";
    billPendingSave = false;
    printButton.textContent = "Print bill";
    updateBillTotal();
    message.textContent = manualAmount
      ? `Your bill is saved for ${formatCurrency(total)}.`
      : `Your bill is saved — ${quantity} ${quantity === 1 ? "item" : "items"}, ${formatCurrency(total)}.`;
    button.blur();
    (manualAmount ? $("#manual-amount") : quantityField).focus();
    updateDashboard();
    if (showSavedDialog) showBillSavedDialog(quantity, total);
    if (printAfterSave) window.print();
  } catch (error) {
    message.textContent = firestoreActionError("Could not save bill", error);
    message.classList.add("error");
  } finally {
    if (billPendingSave) updateBillTotal();
  }
}

document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-project-switch], [data-auth-view], [data-go], [data-page], [data-sales-date], [data-sales-range], [data-sales-reset], [data-sales-page], [data-expense-date], [data-delete-sale], [data-delete-expense], [data-delete-goldmedal]");
  if (!target) return;
  if (target.dataset.projectSwitch) {
    setProject(target.dataset.projectSwitch, target.dataset.projectPage);
  } else if (target.dataset.deleteGoldmedal) {
    const sale = goldmedalSales.find((item) => item.firestoreId === target.dataset.deleteGoldmedal);
    if (sale) deleteGoldmedalSale(sale, target);
  } else if (target.dataset.deleteExpense) {
    const expense = expenses.find((item) => item.firestoreId === target.dataset.deleteExpense);
    if (expense) deleteExpense(expense, target);
  } else if (target.dataset.deleteSale) {
    const sale = sales.find((item) => item.firestoreId === target.dataset.deleteSale);
    if (sale) deleteSale(sale, target);
  } else if (target.dataset.authView) {
    showAuth(target.dataset.authView);
  } else if (target.dataset.salesDate) {
    salesTablePage = 1;
    let selectedDate = "";
    if (target.dataset.salesDate === "today") {
      selectedDate = localDateKey();
    } else if (target.dataset.salesDate === "yesterday") {
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      selectedDate = localDateKey(yesterday);
    } else if (target.dataset.salesDate === "two-days-ago") {
      const twoDaysAgo = new Date();
      twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);
      selectedDate = localDateKey(twoDaysAgo);
    }
    $("#sales-date-from").value = selectedDate;
    $("#sales-date-to").value = selectedDate;
    refreshDateReport();
  } else if (target.dataset.salesReset) {
    salesTablePage = 1;
    $("#sales-date-from").value = "";
    $("#sales-date-to").value = "";
    $("#bill-search-input").value = "";
    refreshDateReport();
  } else if (target.dataset.salesRange) {
    salesTablePage = 1;
    const range = target.dataset.salesRange;
    const today = new Date();
    let from = "";
    let to = "";
    if (range === "today") {
      from = localDateKey(today);
      to = from;
    } else if (range === "7-days") {
      const sevenDaysAgo = new Date(today);
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
      from = localDateKey(sevenDaysAgo);
      to = localDateKey(today);
    } else if (range === "30-days") {
      const thirtyDaysAgo = new Date(today);
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 29);
      from = localDateKey(thirtyDaysAgo);
      to = localDateKey(today);
    }
    $("#sales-date-from").value = from;
    $("#sales-date-to").value = to;
    refreshDateReport();
  } else if (target.dataset.salesPage) {
    const nextPage = Number(target.dataset.salesPage);
    if (Number.isInteger(nextPage) && nextPage > 0) {
      salesTablePage = nextPage;
      refreshDateReport();
      $("#sales-table-wrap")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } else if (target.dataset.expenseDate) {
    const date = new Date();
    const daysAgo = target.dataset.expenseDate === "today" ? 0
      : target.dataset.expenseDate === "yesterday" ? 1 : 2;
    date.setDate(date.getDate() - daysAgo);
    $("#expense-date-from").value = localDateKey(date);
    $("#expense-date-to").value = localDateKey(date);
    renderExpenses();
  } else if (target.dataset.go) {
    setPage(target.dataset.go);
  } else if (target.dataset.page) {
    event.preventDefault();
    if (target.dataset.project) {
      setProject(target.dataset.project, target.dataset.page);
    } else {
      setPage(target.dataset.page);
    }
  }
});

$("#back-button").addEventListener("click", () => {
  if (pageHistoryIndex > 0) {
    window.history.back();
    return;
  }
  if (currentPage === "billing") {
    setPage("sales");
  } else if (currentPage === "sales") {
    setPage("billing");
  } else if (activeProject === "aimur-goldmedal" || currentPage === "goldmedal") {
    setProject("99mall", "billing");
  } else {
    setPage("billing");
  }
});

forms.setup.addEventListener("submit", handleSetup);
forms.login.addEventListener("submit", handleLogin);
forms.reset.addEventListener("submit", handlePasswordReset);
$("#profile-avatar").addEventListener("click", showProfileDialog);
$("#profile-reset-button").addEventListener("click", sendAccountPasswordReset);
$("#profile-edit-name-button").addEventListener("click", () => {
  $("#profile-message").textContent = "";
  $("#profile-message").classList.remove("error", "success");
  $("#profile-edit-name-button").classList.add("hidden");
  $("#store-name-form").classList.remove("hidden");
  $("#store-name-input").focus();
});
$("#cancel-store-name-button").addEventListener("click", () => {
  $("#store-name-input").value = account?.name || "My store";
  $("#store-name-form").classList.add("hidden");
  $("#profile-edit-name-button").classList.remove("hidden");
});
$("#store-name-form").addEventListener("submit", saveStoreName);
$("#toggle-login-password").addEventListener("click", (event) => {
  const password = $("#login-password");
  const showPassword = password.type === "password";
  password.type = showPassword ? "text" : "password";
  event.currentTarget.textContent = showPassword ? "Hide" : "Show";
  event.currentTarget.setAttribute("aria-label", `${showPassword ? "Hide" : "Show"} password`);
  event.currentTarget.setAttribute("aria-pressed", String(showPassword));
});
$("#logout-button").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const message = $("#logout-message");
  button.disabled = true;
  message.textContent = "";
  try {
    await signOut(auth);
    currentPage = "billing";
    sales = [];
    expenses = [];
    goldmedalSales = [];
    clearAllDataLoadErrors();
    account = null;
  } catch (error) {
    console.error("Could not sign out:", error);
    message.textContent = authErrorMessage(error);
  } finally {
    button.disabled = false;
  }
});
function adjustQuantity(inputId, increment) {
  const field = $(`#${inputId}`);
  const parsed = Number(field.value);
  const maxQuantity = Math.floor(Number.MAX_SAFE_INTEGER / PRICE_PER_ITEM);
  const current = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : (increment ? 0 : 1);
  field.value = String(Math.min(maxQuantity, Math.max(1, current + increment)));
  billPendingSave = true;
  $("#print-bill-button").textContent = "Save & Print";
  updateBillTotal();
}

$("#item-quantity").addEventListener("input", () => {
  billPendingSave = true;
  $("#print-bill-button").textContent = "Save & Print";
  updateBillTotal();
});
$("#item-quantity").addEventListener("blur", (event) => {
  if (event.currentTarget.value.trim() === "") {
    event.currentTarget.value = "1";
    billPendingSave = true;
    $("#print-bill-button").textContent = "Save & Print";
    updateBillTotal();
  }
});
$("#manual-amount").addEventListener("input", () => {
  billPendingSave = true;
  $("#print-bill-button").textContent = "Save & Print";
  updateBillTotal();
});
$("#manual-remarks").addEventListener("input", () => {
  billPendingSave = true;
  $("#print-bill-button").textContent = "Save & Print";
  updateBillTotal();
});
["#billing-kambal-shawl-amount", "#billing-kambal-shawl-type", "#billing-kambal-shawl-description"].forEach((selector) => {
  $(selector).addEventListener("input", updateBillTotal);
  $(selector).addEventListener("change", updateBillTotal);
});
["#billing-expense-amount", "#billing-expense-category", "#billing-expense-description"].forEach((selector) => {
  $(selector).addEventListener("input", updateBillTotal);
  $(selector).addEventListener("change", updateBillTotal);
});
document.querySelectorAll('input[name="billing-mode"]').forEach((input) => {
  input.addEventListener("change", () => {
    updateBillingModeUI();
    billPendingSave = true;
    $("#print-bill-button").textContent = "Save & Print";
    updateBillTotal();
  });
});
$("#quantity-minus").addEventListener("click", () => adjustQuantity("item-quantity", -1));
$("#quantity-plus").addEventListener("click", () => adjustQuantity("item-quantity", 1));

$("#save-bill").addEventListener("click", () => {
  const mode = $('input[name="billing-mode"]:checked').value;
  if (mode === "expense") {
    saveBillingExpense();
    return;
  }
  if (mode === "kambal-shawl") {
    saveBillingKambalShawlExpense();
    return;
  }
  createBill({
    inputId: "item-quantity",
    totalId: "bill-total",
    buttonId: "save-bill",
    messageId: "bill-message",
    showSavedDialog: true,
  });
});
$("#print-bill-button").addEventListener("click", () => {
  if (!billPendingSave) {
    window.print();
    return;
  }
  createBill({
    inputId: "item-quantity",
    totalId: "bill-total",
    buttonId: "save-bill",
    messageId: "bill-message",
    printAfterSave: true,
    showSavedDialog: true,
  });
});
["#sales-date-from", "#sales-date-to"].forEach((selector, index) => {
  const dateInput = $(selector);
  dateInput.addEventListener("change", (event) => {
    salesTablePage = 1;
    const otherDateInput = $(index === 0 ? "#sales-date-to" : "#sales-date-from");
    if (event.currentTarget.value && !otherDateInput.value) {
      otherDateInput.value = event.currentTarget.value;
    }
    refreshDateReport();
  });
});
$("#bill-search-input").addEventListener("input", () => {
  salesTablePage = 1;
  window.clearTimeout(salesSearchTimer);
  salesSearchTimer = window.setTimeout(refreshDateReport, 120);
});
$("#sales-category-filter").addEventListener("change", () => {
  salesTablePage = 1;
  updateDashboard();
});
async function refreshLiveSalesReport() {
  if (appScreen.classList.contains("hidden")) return;
  const loadData = activeProject === "aimur-goldmedal"
    ? [loadGoldmedalSales()]
    : [loadSales(), loadExpenses()];
  await Promise.allSettled(loadData);
  updateDashboard();
  renderExpenses();
  renderGoldmedalSales();
}
window.addEventListener("focus", refreshLiveSalesReport);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshLiveSalesReport();
});
window.setInterval(refreshLiveSalesReport, 60000);
$("#delete-password-cancel").addEventListener("click", () => {
  $("#delete-password-dialog").close("cancel");
});
$("#expense-form").addEventListener("submit", saveExpense);
$("#kambal-shawl-form").addEventListener("submit", saveKambalShawlExpense);
$("#kambal-shawl-search-input").addEventListener("input", renderKambalShawl);
["#kambal-shawl-date-from", "#kambal-shawl-date-to"].forEach((selector) => {
  $(selector).addEventListener("input", renderKambalShawl);
});
document.querySelectorAll("[data-kambal-shawl-date]").forEach((button) => {
  button.addEventListener("click", () => {
    const date = new Date();
    const daysAgo = button.dataset.kambalShawlDate === "today" ? 0
      : button.dataset.kambalShawlDate === "yesterday" ? 1 : 2;
    date.setDate(date.getDate() - daysAgo);
    $("#kambal-shawl-date-from").value = localDateKey(date);
    $("#kambal-shawl-date-to").value = localDateKey(date);
    renderKambalShawl();
  });
});
$("#clear-kambal-shawl-filter").addEventListener("click", () => {
  $("#kambal-shawl-search-input").value = "";
  $("#kambal-shawl-date-from").value = "";
  $("#kambal-shawl-date-to").value = "";
  renderKambalShawl();
});
$("#expense-search-input").addEventListener("input", renderExpenses);
["#expense-date-from", "#expense-date-to"].forEach((selector) => {
  $(selector).addEventListener("input", renderExpenses);
});
$("#goldmedal-form").addEventListener("submit", saveGoldmedalBill);
$("#goldmedal-search-input").addEventListener("input", renderGoldmedalSales);
["#goldmedal-date-from", "#goldmedal-date-to"].forEach((selector) => {
  $(selector).addEventListener("input", renderGoldmedalSales);
});
$("#goldmedal-daily-date").addEventListener("input", (event) => {
  setGoldmedalReportDate(event.currentTarget.value);
});
$("#clear-goldmedal-filter").addEventListener("click", () => {
  $("#goldmedal-search-input").value = "";
  setGoldmedalReportDate("");
});
document.querySelectorAll("[data-goldmedal-date]").forEach((button) => {
  button.addEventListener("click", () => {
    const date = new Date();
    const daysAgo = button.dataset.goldmedalDate === "today" ? 0
      : button.dataset.goldmedalDate === "yesterday" ? 1 : 2;
    date.setDate(date.getDate() - daysAgo);
    setGoldmedalReportDate(localDateKey(date));
  });
});
$("#clear-expense-filter").addEventListener("click", () => {
  $("#expense-date-from").value = "";
  $("#expense-date-to").value = "";
  $("#expense-search-input").value = "";
  renderExpenses();
});
let chartResizeFrame = 0;
function resizeCharts() {
  const charts = [$("#goldmedal-sales-chart"), $("#sales-daily-sales-chart")];
  charts.forEach((chart) => {
    window.echarts?.getInstanceByDom(chart)?.resize();
  });
}

function queueChartResize() {
  window.cancelAnimationFrame(chartResizeFrame);
  chartResizeFrame = window.requestAnimationFrame(resizeCharts);
}

window.addEventListener("resize", queueChartResize, { passive: true });
document.addEventListener("keydown", (event) => {
  if ((event.key === "b" || event.key === "B") && !event.target.matches("input,textarea")) {
    if (!appScreen.classList.contains("hidden")) setPage("billing");
  }
});

onAuthStateChanged(auth, async (user) => {
  if (user) {
    if (!isAllowedEmail(user.email)) {
      try {
        await signOut(auth);
      } catch (error) {
        console.error("Could not sign out an unauthorized account:", error);
      }
      account = null;
      sales = [];
      expenses = [];
      goldmedalSales = [];
      clearAllDataLoadErrors();
      authScreen.classList.remove("hidden");
      appScreen.classList.add("hidden");
      showAuth("login");
      showFormError(forms.login, "This email address is not allowed to sign in.");
      return;
    }
    await enterApp();
  } else {
    account = null;
    sales = [];
    expenses = [];
    authScreen.classList.remove("hidden");
    appScreen.classList.add("hidden");
    clearAllDataLoadErrors();
    showAuth("login");
  }
});
