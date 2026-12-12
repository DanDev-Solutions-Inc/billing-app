import "server-only";
import { SupabaseClient } from "@typings/SupabaseClient";
import { CurrencyCode } from "@typings/CurrencyCode";
import { EstimateStatus } from "@typings/estimate/EstimateStatus";
import { InvoiceStatus } from "@typings/invoice/InvoiceStatus";
import { TxnDirection } from "@typings/transaction/TxnDirection";
import { TxnStatus } from "@typings/transaction/TxnStatus";
import { fetchAllRows } from "@services/supabase/fetch-all";
import { BUSINESS } from "@utils/constants";
import { toCad } from "@utils/fx";
import { balanceOf } from "@utils/invoice";
import { round2 } from "@utils/money";

/*
 * Read-only queries behind the Claude connector.
 *
 * Separate from services/supabase/* for two reasons. Those return [] when a
 * query fails, which a page shows as an empty state but Claude would repeat as
 * fact ("you have no unpaid invoices"), so everything here throws. And these
 * name their columns, so ids and storage URLs Claude has no use for never leave.
 */

interface Page {
  page: number;
  limit: number;
}
interface DateRange {
  from?: string;
  to?: string;
}
export interface InvoiceFilters extends DateRange {
  search?: string;
  customer_id?: string;
  status?: InvoiceStatus | "overdue";
}
export interface TransactionQuery extends DateRange {
  search?: string;
  category?: string;
  direction?: TxnDirection;
  status?: TxnStatus;
}

const unwrap = <T extends { error: { message: string } | null }>(result: T): T => {
  if (result.error) throw new Error(result.error.message);
  return result;
};

/** fetchAllRows reads a failed page as the end of the data; this throws first. */
const fetchAll = <T>(
  build: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> =>
  fetchAllRows<T>(async (from, to) => unwrap(await build(from, to)));

/** Today where the business is. The server runs in UTC, hours ahead. */
export const businessToday = (): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS.timeZone }).format();

/**
 * Free text as an ilike pattern. or()'s own syntax and the wildcards become "_",
 * which matches any one character: "Acme, Inc" still finds "Acme, Inc".
 */
const pattern = (search: string | undefined): string | null => {
  const q = search?.trim().replace(/[,()"\\%*]/g, "_");
  return q ? `%${q}%` : null;
};

const range = ({ page, limit }: Page): [number, number] => [
  (page - 1) * limit,
  page * limit - 1,
];

const paged = <T>(rows: T[], count: number | null, { page, limit }: Page) => {
  const total = count ?? rows.length;
  return { total_matches: total, page, has_more: page * limit < total, rows };
};

/** or() clause matching a document by number, notes, or customer name. */
const documentSearch = async (
  sb: SupabaseClient,
  search: string | undefined,
  numberColumn: "invoice_number" | "estimate_number",
): Promise<string | null> => {
  const like = pattern(search);
  if (!like) return null;
  const { data } = unwrap(
    await sb.from("customers").select("id").ilike("name", like),
  );
  const clauses = [`${numberColumn}.ilike.${like}`, `notes.ilike.${like}`];
  if (data?.length)
    clauses.push(`customer_id.in.(${data.map((c) => c.id).join(",")})`);
  return clauses.join(",");
};

// --- Invoices ---------------------------------------------------------------

const INVOICE_COLUMNS =
  "id, invoice_number, status, issue_date, due_date, currency, exchange_rate, subtotal, tax, total, amount_paid, customer_id, customers(name)";

interface InvoiceRow {
  id: string;
  invoice_number: string | null;
  status: InvoiceStatus;
  issue_date: string;
  due_date: string | null;
  currency: CurrencyCode;
  exchange_rate: number;
  subtotal: number;
  tax: number;
  total: number;
  amount_paid: number;
  customer_id: string | null;
  customers: { name: string } | null;
}

const isOverdue = (inv: { status: string; due_date: string | null }) =>
  inv.status === "sent" && !!inv.due_date && inv.due_date < businessToday();

const toInvoice = ({ customers, ...inv }: InvoiceRow) => ({
  ...inv,
  customer: customers?.name ?? null,
  balance_due: balanceOf(inv),
  overdue: isOverdue(inv),
});

const invoiceQuery = (
  sb: SupabaseClient,
  filters: InvoiceFilters,
  search: string | null,
) => {
  let q = sb
    .from("invoices")
    .select(INVOICE_COLUMNS, { count: "exact" })
    .order("issue_date", { ascending: false })
    .order("id");
  if (filters.status === "overdue")
    q = q.eq("status", "sent").lt("due_date", businessToday());
  else if (filters.status) q = q.eq("status", filters.status);
  if (filters.customer_id) q = q.eq("customer_id", filters.customer_id);
  if (filters.from) q = q.gte("issue_date", filters.from);
  if (filters.to) q = q.lte("issue_date", filters.to);
  if (search) q = q.or(search);
  return q;
};

export const searchInvoices = async (
  sb: SupabaseClient,
  filters: InvoiceFilters & Page,
) => {
  const search = await documentSearch(sb, filters.search, "invoice_number");
  const { data, count } = unwrap(
    await invoiceQuery(sb, filters, search).range(...range(filters)),
  );
  return paged((data ?? []).map(toInvoice), count, filters);
};

export const summarizeInvoices = async (
  sb: SupabaseClient,
  {
    group_by,
    ...filters
  }: InvoiceFilters & { group_by: "none" | "month" | "customer" | "status" },
) => {
  const search = await documentSearch(sb, filters.search, "invoice_number");
  const rows = await fetchAll<InvoiceRow>((from, to) =>
    invoiceQuery(sb, filters, search).range(from, to),
  );

  const groups = new Map<
    string,
    { invoices: number; billed: number; received: number; outstanding: number }
  >();
  for (const inv of rows) {
    const key = {
      none: "all",
      month: inv.issue_date.slice(0, 7),
      customer: inv.customers?.name ?? "(no customer)",
      status: inv.status,
    }[group_by];
    const g = groups.get(key) ?? {
      invoices: 0,
      billed: 0,
      received: 0,
      outstanding: 0,
    };
    g.invoices += 1;
    // A draft hasn't been billed to anyone yet, so it's counted but not summed.
    if (inv.status !== "draft")
      g.billed += toCad(inv.total, inv.exchange_rate);
    g.received += toCad(inv.amount_paid, inv.exchange_rate);
    if (inv.status === "sent")
      g.outstanding += toCad(balanceOf(inv), inv.exchange_rate);
    groups.set(key, g);
  }

  return {
    currency: "CAD",
    groups: [...groups].map(([group, g]) => ({
      group,
      invoices: g.invoices,
      billed: round2(g.billed),
      received: round2(g.received),
      outstanding: round2(g.outstanding),
    })),
  };
};

const lineItems = async (
  sb: SupabaseClient,
  parentType: "invoice" | "estimate",
  id: string,
) =>
  unwrap(
    await sb
      .from("line_items")
      .select("description, quantity, unit_price, amount")
      .eq("parent_type", parentType)
      .eq("parent_id", id)
      .order("position"),
  ).data;

const emailHistory = async (
  sb: SupabaseClient,
  parentType: "invoice" | "estimate",
  id: string,
) =>
  unwrap(
    await sb
      .from("document_emails")
      .select(
        "recipient, sent_at, delivered_at, opened_at, bounced_at, bounce_reason",
      )
      .eq("parent_type", parentType)
      .eq("parent_id", id)
      .order("sent_at"),
  ).data;

export const invoiceDetail = async (
  sb: SupabaseClient,
  invoiceNumber: string,
) => {
  // Numbers aren't unique in the schema, so return every match.
  const { data } = unwrap(
    await sb
      .from("invoices")
      .select(`${INVOICE_COLUMNS}, notes`)
      .eq("invoice_number", invoiceNumber)
      .limit(5),
  );
  return Promise.all(
    (data ?? []).map(async (row) => {
      const [items, payments, emails] = await Promise.all([
        lineItems(sb, "invoice", row.id),
        sb
          .from("invoice_payments")
          .select("amount, paid_at, method, note")
          .eq("invoice_id", row.id)
          .order("paid_at")
          .then((r) => unwrap(r).data),
        emailHistory(sb, "invoice", row.id),
      ]);
      return { ...toInvoice(row), notes: row.notes, items, payments, emails };
    }),
  );
};

// --- Estimates --------------------------------------------------------------

const ESTIMATE_COLUMNS =
  "id, estimate_number, status, issue_date, expiry_date, currency, exchange_rate, subtotal, tax, total, customer_id, converted_invoice_id, customers(name)";

export const searchEstimates = async (
  sb: SupabaseClient,
  filters: DateRange & Page & { search?: string; status?: EstimateStatus },
) => {
  const search = await documentSearch(sb, filters.search, "estimate_number");
  let q = sb
    .from("estimates")
    .select(ESTIMATE_COLUMNS, { count: "exact" })
    .order("issue_date", { ascending: false })
    .order("id")
    .range(...range(filters));
  if (filters.status) q = q.eq("status", filters.status);
  if (filters.from) q = q.gte("issue_date", filters.from);
  if (filters.to) q = q.lte("issue_date", filters.to);
  if (search) q = q.or(search);
  const { data, count } = unwrap(await q);
  return paged(
    (data ?? []).map(({ customers, ...e }) => ({
      ...e,
      customer: customers?.name ?? null,
    })),
    count,
    filters,
  );
};

export const estimateDetail = async (
  sb: SupabaseClient,
  estimateNumber: string,
) => {
  const { data } = unwrap(
    await sb
      .from("estimates")
      .select(`${ESTIMATE_COLUMNS}, notes`)
      .eq("estimate_number", estimateNumber)
      .limit(5),
  );
  return Promise.all(
    (data ?? []).map(async ({ customers, ...e }) => {
      const [items, emails] = await Promise.all([
        lineItems(sb, "estimate", e.id),
        emailHistory(sb, "estimate", e.id),
      ]);
      return { ...e, customer: customers?.name ?? null, items, emails };
    }),
  );
};

// --- Customers --------------------------------------------------------------

export const searchCustomers = async (
  sb: SupabaseClient,
  filters: Page & { search?: string },
) => {
  let q = sb
    .from("customers")
    .select(
      "id, name, email, secondary_emails, phone, city, province, country, currency",
      { count: "exact" },
    )
    .order("name")
    .order("id")
    .range(...range(filters));
  const like = pattern(filters.search);
  if (like)
    q = q.or(
      `name.ilike.${like},email.ilike.${like},phone.ilike.${like},city.ilike.${like}`,
    );
  const { data, count } = unwrap(await q);
  const customers = data ?? [];

  const { data: summaries } = unwrap(
    await sb
      .from("customer_billing_summary")
      .select("customer_id, invoice_count, total_billed, total_paid, last_invoiced")
      .in(
        "customer_id",
        customers.map((c) => c.id),
      ),
  );
  const byId = new Map((summaries ?? []).map((s) => [s.customer_id, s]));
  return paged(
    customers.map((c) => {
      const s = byId.get(c.id);
      return {
        ...c,
        invoice_count: s?.invoice_count ?? 0,
        total_invoiced_cad: s?.total_billed ?? 0,
        total_paid_cad: s?.total_paid ?? 0,
        last_invoiced: s?.last_invoiced ?? null,
      };
    }),
    count,
    filters,
  );
};

// --- Transactions -----------------------------------------------------------

const TRANSACTION_COLUMNS =
  "id, txn_date, description, amount, direction, category, status, tax_included, receipt_id, invoices(invoice_number)";

interface TransactionRow {
  id: string;
  txn_date: string;
  description: string | null;
  amount: number;
  direction: TxnDirection;
  category: string | null;
  status: TxnStatus;
  tax_included: boolean;
  receipt_id: string | null;
  invoices: { invoice_number: string | null } | null;
}

const transactionQuery = (sb: SupabaseClient, filters: TransactionQuery) => {
  let q = sb
    .from("transactions")
    .select(TRANSACTION_COLUMNS, { count: "exact" })
    .order("txn_date", { ascending: false })
    .order("id");
  if (filters.direction) q = q.eq("direction", filters.direction);
  if (filters.status) q = q.eq("status", filters.status);
  if (filters.category) q = q.eq("category", filters.category);
  if (filters.from) q = q.gte("txn_date", filters.from);
  if (filters.to) q = q.lte("txn_date", filters.to);
  const like = pattern(filters.search);
  if (like) q = q.or(`description.ilike.${like},category.ilike.${like}`);
  return q;
};

export const searchTransactions = async (
  sb: SupabaseClient,
  filters: TransactionQuery & Page,
) => {
  const { data, count } = unwrap(
    await transactionQuery(sb, filters).range(...range(filters)),
  );
  return paged(
    (data ?? []).map(({ invoices, ...t }) => ({
      ...t,
      invoice_number: invoices?.invoice_number ?? null,
    })),
    count,
    filters,
  );
};

const MAX_GROUPS = 100;

export const summarizeTransactions = async (
  sb: SupabaseClient,
  {
    group_by,
    ...filters
  }: TransactionQuery & {
    group_by: "none" | "month" | "category" | "description";
  },
) => {
  const rows = await fetchAll<TransactionRow>((from, to) =>
    transactionQuery(sb, filters).range(from, to),
  );

  const totals = { transactions: rows.length, income: 0, expense: 0 };
  const groups = new Map<
    string,
    { transactions: number; income: number; expense: number }
  >();
  for (const t of rows) {
    const key = {
      none: "all",
      month: t.txn_date.slice(0, 7),
      category: t.category ?? "(uncategorised)",
      description: t.description ?? "(no description)",
    }[group_by];
    const g = groups.get(key) ?? { transactions: 0, income: 0, expense: 0 };
    g.transactions += 1;
    g[t.direction] += Number(t.amount);
    totals[t.direction] += Number(t.amount);
    groups.set(key, g);
  }

  const sorted = [...groups].sort(([a, x], [b, y]) =>
    group_by === "month"
      ? a.localeCompare(b)
      : y.income + y.expense - (x.income + x.expense),
  );
  return {
    currency: "CAD",
    amounts: "gross, tax included",
    totals: {
      ...totals,
      income: round2(totals.income),
      expense: round2(totals.expense),
    },
    // Totals above always cover everything; only the breakdown is capped.
    groups_omitted: Math.max(0, sorted.length - MAX_GROUPS),
    groups: sorted.slice(0, MAX_GROUPS).map(([group, g]) => ({
      group,
      transactions: g.transactions,
      income: round2(g.income),
      expense: round2(g.expense),
    })),
  };
};

// --- Receipts, schedules, reports -------------------------------------------

export const searchReceipts = async (
  sb: SupabaseClient,
  filters: DateRange & Page & { search?: string; category?: string },
) => {
  let q = sb
    .from("receipts")
    .select(
      "id, vendor, amount, receipt_date, category, notes, source, tax_included",
      { count: "exact" },
    )
    .order("receipt_date", { ascending: false })
    .order("id")
    .range(...range(filters));
  if (filters.category) q = q.eq("category", filters.category);
  if (filters.from) q = q.gte("receipt_date", filters.from);
  if (filters.to) q = q.lte("receipt_date", filters.to);
  const like = pattern(filters.search);
  if (like)
    q = q.or(`vendor.ilike.${like},category.ilike.${like},notes.ilike.${like}`);
  const { data, count } = unwrap(await q);
  return paged(data ?? [], count, filters);
};

export const recurringSchedules = async (sb: SupabaseClient) => {
  const { data } = unwrap(
    await sb
      .from("recurring_invoices")
      .select(
        "id, title, frequency, interval, next_run, last_run, end_date, net_days, auto_send, active, currency, tax_rate, line_items, customers(name)",
      )
      .order("active", { ascending: false })
      .order("next_run"),
  );
  return (data ?? []).map(({ customers, ...r }) => ({
    ...r,
    customer: customers?.name ?? null,
  }));
};

export const cashFlow = async (sb: SupabaseClient, months: number) =>
  unwrap(await sb.rpc("monthly_cash_flow", { months })).data;

export const fiscalYears = async (sb: SupabaseClient) =>
  unwrap(
    await sb.rpc("fiscal_year_summary", {
      year_end_month: BUSINESS.fiscalYearEndMonth,
      tax_rate: BUSINESS.taxRate,
      corp_tax_rate: BUSINESS.corpTaxRate,
    }),
  ).data;
