import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Printer, TrendingUp, TrendingDown, Wallet, Receipt as ReceiptIcon, FileDown, Eye, Pencil, DollarSign, Plus, Save, Ban, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useSettings } from "@/hooks/use-settings";
import { fmtMoney, fmtQty } from "@/lib/format";
import { fetchAll } from "@/lib/supabase-page";
import { offlineFirst } from "@/lib/offline/pos";
import { db as offlineDb } from "@/lib/offline/db";

import { buildLedgerPdf, type LedgerItem } from "@/lib/pdf-ledger";
import { PRESETS, rangeFor, type DatePreset } from "@/lib/date-presets";
import { beforeLocalDay, inLocalRange, previousMonthSummary } from "@/lib/ledger-period";
import { Receipt, printReceipt, printDocument } from "@/components/receipt";
import { AddPaymentDialog, AddDiscountDialog, EditEntryDialog, type LedgerEntity, type EditingPayment, type LedgerSaved } from "@/components/ledger-dialogs";
import { useCustomerWhatsApp } from "@/components/customer-whatsapp";
import { ledgerMessage, type LedgerMessageKind } from "@/lib/whatsapp";
import { summarizeCustomerLedger, buildLedgerEntries } from "@/lib/customer-ledger";

export const Route = createFileRoute("/_authenticated/customers/$id")({ component: Page });

type Entry = {
  id?: string;
  entity?: LedgerEntity;
  date: string;
  type: "sale" | "payment" | "return" | "cash_out" | "discount";
  ref: string;
  note: string;
  debit: number;
  credit: number;
  data?: any;
  balance?: number;
};


function Page() {
  const { t } = useTranslation();
  const { id } = Route.useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  // A sale is edited in full (items, rates, discount, payment) in the POS
  // edit tab — the same flow as POS → Reprint → Edit, which runs edit_sale
  // and fixes stock and this customer's balance. Voided sales can't be edited.
  const editSaleInPos = (sale: any) => {
    if (!sale?.id) return;
    if (sale.status === "voided") return toast.error(t('customers.voided_cannot_edit', 'This invoice is voided and can no longer be edited.'));
    void navigate({ to: "/pos", search: { edit: sale.id } });
  };
  const { data: settings } = useSettings();
  const sym = settings?.currency_symbol ?? "Rs";
  // Ledgers open on This month; everything before it is shown as the
  // opening balance. Pick another preset or dates to widen the range.
  const [from, setFrom] = useState(() => rangeFor("this_month").from);
  const [to, setTo] = useState(() => rangeFor("this_month").to);
  const [openInvoice, setOpenInvoice] = useState<any>(null);
  const [pdfPrompt, setPdfPrompt] = useState(false);
  const [addPayOpen, setAddPayOpen] = useState(false);
  const [addDiscountOpen, setAddDiscountOpen] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [payDefault, setPayDefault] = useState(0);
  // Editing a payment/discount/cash-out reuses the exact same dialog it was
  // created in (AddPaymentDialog / AddDiscountDialog) pre-filled from this,
  // rather than a separate "edit" dialog that could drift out of sync with it.
  const [editingPayment, setEditingPayment] = useState<EditingPayment | null>(null);
  const [editEntry, setEditEntry] = useState<{ entity: Exclude<LedgerEntity, "payment">; entry: any } | null>(null);
  const [obValue, setObValue] = useState<string>("");
  const [obSaving, setObSaving] = useState(false);
  const invoicePrintAreaRef = useRef<HTMLDivElement>(null);

  const { data: customer } = useQuery({
    queryKey: ["customer", id],
    // Cloud-first when online: this row pre-fills the "Opening balance"
    // input, and a stale/partial local copy (see mergeIntoMirror) showed 0
    // there — saving in that state wrote 0 back to the server. The mirror
    // is still used offline / on a network error.
    queryFn: () =>
      offlineFirst<any>(
        async () => (await supabase.from("customers").select("*").eq("id", id).maybeSingle()).data,
        async () => (await offlineDb().customers.get(id)) ?? null,
      ),
  });
  // Sales, payments and returns are read cloud-first whenever online, NOT
  // via readLocalFirst: the local mirror only ever learns about rows through
  // sync.ts's created_at-watermark pull (none of these three tables has an
  // updated_at), and realtime never writes them into Dexie either. So any
  // sale later reassigned to this customer, any edited/deleted payment, any
  // edited or deleted sale, stayed wrong in the mirror forever — and a
  // non-empty-but-stale local snapshot was served as the whole ledger.
  // Seen live at Hafiz Mart: 97 sales had their customer_id changed after
  // creation, plus 100+ payment edits/deletes, none of which ever reached any
  // device's mirror, so those customers' older entries went missing from
  // their ledger. The mirror is still used offline / on a network error.
  const { data: sales = [] } = useQuery({
    queryKey: ["customer-sales", id],
    queryFn: () =>
      offlineFirst<any[]>(
        () =>
          fetchAll<any>((f, t) =>
            supabase.from("sales")
              .select("id,invoice_no,subtotal,tax,discount,total,paid,change_due,payment_method,status,created_at,note,sale_items(id,name,qty,price,line_total)")
              .eq("customer_id", id).order("created_at", { ascending: true }).range(f, t)
          ),
        async () => {
          const rows = await offlineDb().sales.where("customer_id").equals(id).sortBy("created_at");
          return Promise.all(
            rows.map(async (row: any) => ({
              ...row,
              sale_items: await offlineDb().sale_items.where("sale_id").equals(row.id).toArray(),
            })),
          );
        },
      ),
  });
  const { data: payments = [] } = useQuery({
    queryKey: ["customer-payments", id],
    queryFn: () =>
      offlineFirst<any[]>(
        () =>
          fetchAll<any>((f, t) =>
            supabase.from("party_payments").select("id,amount,method,note,created_at,cash_transaction_id,cash_transactions(direction)")
              .eq("party_type", "customer").eq("party_id", id).order("created_at", { ascending: true }).range(f, t)
          ),
        async () => {
          const rows = await offlineDb()
            .party_payments.where("[party_type+party_id]")
            .equals(["customer", id])
            .sortBy("created_at");
          return Promise.all(
            rows.map(async (row: any) => {
              if (!row.cash_transaction_id) return row;
              const tx = await offlineDb().cash_transactions.get(row.cash_transaction_id);
              return tx ? { ...row, cash_transactions: { direction: tx.direction } } : row;
            }),
          );
        },
      ),
  });
  const { data: returns = [] } = useQuery({
    queryKey: ["customer-returns", id],
    queryFn: () =>
      offlineFirst<any[]>(
        () =>
          fetchAll<any>((f, t) =>
            supabase.from("sale_returns").select("id,return_no,total,refund_amount,created_at,note")
              .eq("customer_id", id).order("created_at", { ascending: true }).range(f, t)
          ),
        () => offlineDb().sale_returns.where("customer_id").equals(id).sortBy("created_at"),
      ),
  });

  const entries: Entry[] = useMemo(() => {
    return buildLedgerEntries({
      sales: sales as any[],
      payments: payments as any[],
      returns: returns as any[],
    }) as any[];
  }, [sales, payments, returns]);

  const initialOB = Number(customer?.opening_balance ?? 0);
  useEffect(() => { if (customer) setObValue(String(Number(customer.opening_balance ?? 0))); }, [customer?.id, customer?.opening_balance]);

  // Range bounds are shop-local days; entry dates are UTC timestamps, so a
  // sale at 12:30 am on the 1st belongs to the 1st, not the previous month.
  const filteredEntries = entries.filter((x) => inLocalRange(x.date, from, to));

  const opening = initialOB + entries
    .filter((x) => beforeLocalDay(x.date, from))
    .reduce((s, x) => s + x.debit - x.credit, 0);
  // When the range starts on the 1st: last month's opening, in/out and
  // closing (its closing is this range's opening).
  const prevMonth = useMemo(() => previousMonthSummary(entries, initialOB, from), [entries, initialOB, from]);

  const saveOpeningBalance = async () => {
    const v = Number(obValue);
    if (!Number.isFinite(v)) return toast.error(t('customers.enter_valid_number', 'Enter a valid number'));
    setObSaving(true);
    const { error } = await supabase.from("customers").update({ opening_balance: v }).eq("id", id);
    setObSaving(false);
    if (error) return toast.error(error.message);
    toast.success(t('customers.opening_balance_saved', 'Opening balance saved'));
    qc.invalidateQueries({ queryKey: ["customer", id] });
  };

  let running = opening;
  const rows = filteredEntries.map((x) => { running += x.debit - x.credit; return { ...x, balance: running }; });

  // WhatsApp: every ledger entry can be sent to the customer as a ready
  // message (entry + their balance right after it); staff just press Send.
  const wa = useCustomerWhatsApp();
  // Balance over the whole ledger (not just the selected dates) — what the
  // customer owes right now.
  const currentBalance = initialOB + entries.reduce((s, x) => s + x.debit - x.credit, 0);
  const waCustomer = customer ? { id, name: customer.name, phone: customer.phone } : null;
  const shopName = settings?.store_name || "Our shop";
  const sendRow = (x: Entry & { balance: number }) => {
    if (!waCustomer) return;
    const kind: LedgerMessageKind = x.type;
    wa.send(waCustomer, ledgerMessage({
      kind, shopName, customerName: waCustomer.name, sym,
      amount: x.type === "sale" ? Number(x.data?.total ?? x.debit) : x.debit || x.credit,
      paid: x.type === "sale" ? Number(x.data?.paid ?? 0) : undefined,
      ref: x.type === "sale" || x.type === "return" ? x.ref : undefined,
      date: x.date, balance: x.balance,
    }));
  };
  const sendBalance = () => {
    if (!waCustomer) return;
    wa.send(waCustomer, ledgerMessage({ kind: "balance", shopName, customerName: waCustomer.name, sym, balance: currentBalance }));
  };
  // Right after a new payment/discount: offer to send it.
  const offerWhatsApp = (saved?: LedgerSaved) => {
    if (!saved || saved.editing || !waCustomer) return;
    const kind: LedgerMessageKind = saved.kind === "discount" ? "discount" : saved.direction === "out" ? "cash_out" : "payment";
    const delta = kind === "cash_out" ? saved.amount : -saved.amount;
    const text = ledgerMessage({ kind, shopName, customerName: waCustomer.name, sym, amount: saved.amount, date: new Date(), balance: currentBalance + delta });
    toast(`Send this to ${waCustomer.name} on WhatsApp?`, {
      duration: 15000,
      action: { label: "WhatsApp", onClick: () => wa.send(waCustomer, text) },
    });
  };
  const summary = useMemo(() => summarizeCustomerLedger({ openingBalance: opening, entries: filteredEntries }), [opening, filteredEntries]);
  const totalIn = summary.totalIn;
  const totalOut = summary.totalOut;
  const closing = summary.closing;
  const closingLabel = summary.closingLabel;
  const closingTone = summary.closingTone;

  const items: LedgerItem[] = useMemo(() => {
    const out: LedgerItem[] = [];
    for (const s of sales as any[]) {
      if (!inLocalRange(s.created_at, from, to)) continue;
      for (const it of s.sale_items ?? []) {
        out.push({
          date: s.created_at, invoice: s.invoice_no, name: it.name,
          qty: Number(it.qty), price: Number(it.price), total: Number(it.line_total),
        });
      }
    }
    return out;
  }, [sales, from, to]);

  const buildPdf = (includeItems: boolean) => buildLedgerPdf({
    storeName: settings?.store_name ?? "Store",
    storeAddress: settings?.address ?? "",
    storePhone: settings?.phone ?? "",
    partyName: customer?.name ?? "Customer",
    partyPhone: customer?.phone ?? "",
    heading: "Customer Ledger",
    from, to, currency: sym,
    rows, items: includeItems ? items : undefined,
    opening, totalDebit: totalIn, totalCredit: totalOut,
    owedLabel: "Outstanding (they owe)", advanceLabel: "Advance (credit)",
  });

  const openEditPayment = (x: Entry) => {
    if (!x.id) return;
    // The ledger row's derived fields (`ref`, debit/credit) are display
    // shorthand — pull the real account name and direction from the raw
    // party_payments row (already loaded, with cash_transactions embedded)
    // so the edit dialog pre-fills with the actual stored values.
    const raw = (payments as any[]).find((p) => p.id === x.id);
    const direction: "in" | "out" = raw?.cash_transactions?.direction === "out" ? "out" : "in";
    setEditingPayment({
      id: x.id,
      amount: x.type === "cash_out" ? x.debit : x.credit,
      method: raw?.method ?? x.ref,
      note: x.note,
      created_at: x.date,
      direction,
    });
    if (x.type === "discount") setAddDiscountOpen(true);
    else setAddPayOpen(true);
  };

  const voidSale = async (sale: any) => {
    if (!sale) return;
    if (!confirm(t('customers.void_invoice_confirm', 'Void invoice {{no}}?', { no: sale.invoice_no ?? sale.id }))) return;
    setVoiding(true);
    const { error } = await supabase.rpc("void_sale", { _sale_id: sale.id, _reason: "Voided from customer page" });
    setVoiding(false);
    if (error) return toast.error(error.message);
    toast.success(t('customers.invoice_voided', 'Invoice voided'));
    qc.invalidateQueries();
  };

  const downloadPdf = async (includeItems: boolean) => {
    const blob = await buildPdf(includeItems);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Ledger-${customer?.name?.replace(/\s+/g, "_")}${includeItems ? "-detailed" : "-summary"}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    setPdfPrompt(false);
  };


  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <Button asChild variant="ghost" size="sm" className="no-print">
            <Link to="/customers"><ArrowLeft className="h-4 w-4 mr-1" />{t('common.customers', 'Customers')}</Link>
          </Button>
          <div>
            <h1 className="text-2xl font-semibold">{customer?.name ?? t('customers.customer_fallback', 'Customer')}</h1>
            <p className="text-sm text-muted-foreground">
              {customer?.phone ?? "—"} · {customer?.email ?? "—"}
            </p>
          </div>
        </div>
        <div className="flex items-end gap-2 no-print flex-wrap">
          <div><Label className="text-xs">{t('customers.from_label', 'From')}</Label><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9" /></div>
          <div><Label className="text-xs">{t('customers.to_label', 'To')}</Label><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9" /></div>
          <Button variant="outline" onClick={() => printDocument()}><Printer className="h-4 w-4 mr-2" />{t('common.print', 'Print')}</Button>
          <Button variant="outline" onClick={() => setPdfPrompt(true)}><FileDown className="h-4 w-4 mr-2" />{t('customers.pdf', 'PDF')}</Button>
          <Button variant="outline" onClick={sendBalance} title={t('customers.whatsapp_balance', 'Send current balance on WhatsApp')}>
            <MessageCircle className="h-4 w-4 mr-2 text-success" />{t('customers.whatsapp', 'WhatsApp')}
          </Button>
          <Button variant="outline" onClick={() => { setEditingPayment(null); setPayDefault(Math.max(closing, 0)); setAddDiscountOpen(true); }}>
            <Plus className="h-4 w-4 mr-1" />{t('ledger.add_discount', 'Add discount')}
          </Button>
          <Button onClick={() => { setEditingPayment(null); setPayDefault(Math.max(closing, 0)); setAddPayOpen(true); }}>
            <Plus className="h-4 w-4 mr-1" />{t('ledger.add_payment', 'Add payment')}
          </Button>
        </div>
      </div>

      <div className="no-print">
        <select
          className="h-9 rounded-md border bg-background px-3 text-sm"
          value={(() => {
            for (const p of PRESETS) { const r = rangeFor(p.key); if (r.from === from && r.to === to) return p.key; }
            return "";
          })()}
          onChange={(e) => {
            if (!e.target.value) return;
            const r = rangeFor(e.target.value as DatePreset);
            setFrom(r.from); setTo(r.to);
          }}
        >
          <option value="">{t('customers.quick_range_placeholder', 'Quick range…')}</option>
          {PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        </select>
      </div>


      <Card className="p-3 no-print">
        <div className="flex items-end gap-2 flex-wrap">
          <div className="flex-1 min-w-[200px]">
            <Label className="text-xs">{t('customers.stat_opening_balance', 'Opening balance')} <span className="text-muted-foreground">{t('customers.opening_balance_hint', '(+ they owe / − advance)')}</span></Label>
            <Input
              type="number"
              step="0.01"
              value={obValue}
              onChange={(e) => setObValue(e.target.value)}
              placeholder="0.00"
            />
          </div>
          <Button onClick={saveOpeningBalance} disabled={obSaving}>
            <Save className="h-4 w-4 mr-1" />{obSaving ? t('common.saving', 'Saving…') : t('customers.save_opening', 'Save opening')}
          </Button>
          <div className="text-xs text-muted-foreground">
            {t('customers.current_label', 'Current:')} <span className="font-medium text-foreground">{fmtMoney(initialOB, sym)}</span>
          </div>
        </div>
      </Card>

      {prevMonth && (
        <Card className="p-3 text-sm flex flex-wrap items-center gap-x-6 gap-y-1">
          <span className="font-medium">{t('ledger.last_month', 'Last month')}: {prevMonth.label}</span>
          <span className="text-muted-foreground">{t('ledger.opening', 'Opening')}: <span className={`font-semibold ${prevMonth.opening > 0 ? "text-destructive" : prevMonth.opening < 0 ? "text-success" : "text-foreground"}`}>{fmtMoney(prevMonth.opening, sym)}</span></span>
          <span className="text-muted-foreground">{t('customers.stat_total_in', 'Total In (+)')}: <span className="font-semibold text-primary">{fmtMoney(prevMonth.totalIn, sym)}</span></span>
          <span className="text-muted-foreground">{t('customers.stat_total_out', 'Total Out (−)')}: <span className="font-semibold text-success">{fmtMoney(prevMonth.totalOut, sym)}</span></span>
          <span className="text-muted-foreground">{t('ledger.closing', 'Closing')}: <span className={`font-semibold ${prevMonth.closing > 0 ? "text-destructive" : prevMonth.closing < 0 ? "text-success" : "text-foreground"}`}>{fmtMoney(prevMonth.closing, sym)}</span></span>
        </Card>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat icon={TrendingUp} label={prevMonth ? t('ledger.last_month_closing', 'Last month closing ({{date}})', { date: prevMonth.closingDay }) : from ? t('customers.stat_opening_before', 'Opening (before {{date}})', { date: from }) : t('customers.stat_opening_balance', 'Opening balance')} value={fmtMoney(opening, sym)} tone={opening > 0 ? "destructive" : opening < 0 ? "success" : "primary"} />
        <Stat icon={ReceiptIcon} label={t('customers.stat_total_in', 'Total In (+)')} value={fmtMoney(totalIn, sym)} tone="primary" />
        <Stat icon={TrendingDown} label={t('customers.stat_total_out', 'Total Out (−)')} value={fmtMoney(totalOut, sym)} tone="success" />
        <Stat icon={Wallet} label={closingLabel === "Settled" ? t('customers.closing_settled', 'Settled') : closingLabel === "Outstanding (they owe)" ? t('customers.closing_outstanding', 'Outstanding (they owe)') : closingLabel === "Advance (credit)" ? t('customers.closing_advance', 'Advance (credit)') : closingLabel} value={fmtMoney(Math.abs(closing), sym)} tone={closingTone} />
      </div>

      <Card className="p-3 doc-print-area">
        <div className="hidden print:block text-center mb-3">
          <div className="text-lg font-semibold">{settings?.store_name ?? "Store"} — Customer Ledger</div>
          <div className="text-xs">{customer?.name} · {new Date().toLocaleString()}</div>
        </div>
        <Table>
          <TableHeader><TableRow>
            <TableHead>{t('sales.th_date', 'Date')}</TableHead><TableHead>{t('customers.th_type', 'Type')}</TableHead><TableHead>{t('customers.th_ref', 'Ref')}</TableHead>
            <TableHead>{t('common.note', 'Note')}</TableHead>
            <TableHead className="text-right">{t('customers.th_in', 'In (+)')}</TableHead>
            <TableHead className="text-right">{t('customers.th_out', 'Out (−)')}</TableHead>
            <TableHead className="text-right">{t('customers.th_balance', 'Balance')}</TableHead>
            <TableHead className="text-right no-print w-52">{t('customers.th_actions', 'Actions')}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            <TableRow className="bg-muted/40 font-medium">
              <TableCell colSpan={4} className="text-muted-foreground">{t('customers.opening_balance_row', 'Opening balance')} {from ? t('customers.before_date', '(before {{date}})', { date: from }) : ""}</TableCell>
              <TableCell className="text-right">{opening > 0 ? fmtMoney(opening, sym) : "—"}</TableCell>
              <TableCell className="text-right text-success">{opening < 0 ? fmtMoney(-opening, sym) : "—"}</TableCell>
              <TableCell className={`text-right ${opening > 0 ? "text-destructive" : opening < 0 ? "text-success" : ""}`}>{fmtMoney(opening, sym)}</TableCell>
              <TableCell className="no-print"></TableCell>
            </TableRow>
            {rows.length === 0 && <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-6">{t('customers.no_transactions_yet', 'No transactions yet')}</TableCell></TableRow>}
            {rows.map((x, i) => {
              const due = x.type === "sale" ? Math.max(Number((x.data as any)?.total || 0) - Number((x.data as any)?.paid || 0), 0) : 0;
              return (
              <TableRow
                key={i}
                className={`cursor-pointer ${x.debit > 0 ? "bg-destructive/10 hover:bg-destructive/15" : x.credit > 0 ? "bg-success/10 hover:bg-success/15" : "hover:bg-muted/50"}`}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest("button")) return;
                  if (["payment", "discount", "cash_out"].includes(x.type) && x.id) return openEditPayment(x);
                  if (x.type === "sale" && x.data) return editSaleInPos(x.data);
                  if (x.type && !["payment", "discount", "cash_out"].includes(x.type) && x.id) return setEditEntry({ entity: "sale_return", entry: { id: x.id!, ref: x.ref, note: x.note, created_at: x.date } });
                }}
              >

                <TableCell className="whitespace-nowrap">{new Date(x.date).toLocaleString()}</TableCell>
                <TableCell>
                  <Badge variant={x.type === "sale" ? "default" : x.type === "return" ? "secondary" : x.type === "cash_out" ? "destructive" : "outline"} className={`capitalize ${x.type === "discount" ? "border-warning/50 text-warning" : ""}`}>
                    {x.type === "sale" ? t('customers.entry_type_sale', 'sale')
                      : x.type === "payment" ? t('customers.entry_type_payment', 'payment')
                      : x.type === "return" ? t('customers.entry_type_return', 'return')
                      : x.type === "cash_out" ? t('customers.entry_type_cash_out', 'cash out')
                      : x.type === "discount" ? t('customers.entry_type_discount', 'discount')
                      : (x.type as string | undefined)?.replace("_", " ")}
                  </Badge>

                </TableCell>
                <TableCell className="font-mono text-xs">{x.ref}</TableCell>
                <TableCell className="text-muted-foreground text-sm">
                  {x.note || "—"}
                  {/* unpaid badge removed */}
                </TableCell>
                <TableCell className="text-right">{x.debit > 0 ? fmtMoney(x.debit, sym) : "—"}</TableCell>
                <TableCell className="text-right text-success">{x.credit > 0 ? fmtMoney(x.credit, sym) : "—"}</TableCell>
                <TableCell className={`text-right font-medium ${x.balance > 0 ? "text-destructive" : x.balance < 0 ? "text-success" : ""}`}>
                  {fmtMoney(x.balance, sym)}
                </TableCell>
                <TableCell className="text-right no-print">
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" className="h-7 px-2" title={t('customers.whatsapp_entry', 'Send this entry on WhatsApp')} onClick={() => sendRow(x)}>
                      <MessageCircle className="h-3.5 w-3.5 text-success" />
                    </Button>
                    {x.type === "sale" && x.data && (
                      <>
                        <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setOpenInvoice({ ...x.data, customers: { name: customer?.name, phone: customer?.phone } })}>
                          <Eye className="h-3.5 w-3.5" />
                        </Button>
                        {x.data.status !== "voided" && (
                          <Button size="sm" variant="destructive" className="h-7 px-2" onClick={() => voidSale(x.data)} disabled={voiding}>
                            <Ban className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </>
                    )}
                    {x.type === "sale" && due > 0 && (
                      <Button size="sm" variant="outline" className="h-7 px-2" onClick={() => { setEditingPayment(null); setPayDefault(due); setAddPayOpen(true); }}>
                        <DollarSign className="h-3.5 w-3.5 mr-1" />{t('customers.pay', 'Pay')}
                      </Button>
                    )}
                    {(x.type === "payment" || x.type === "discount" || x.type === "cash_out") && x.id && (
                      <Button size="sm" variant="outline" className="h-7 px-2" onClick={() => openEditPayment(x)}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {x.type === "sale" && x.data && x.data.status !== "voided" && (
                      <Button size="sm" variant="ghost" className="h-7 px-2" title={t('customers.edit_invoice_in_pos', 'Edit invoice (items & rates) in POS')} onClick={() => editSaleInPos(x.data)}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {x.type === "return" && x.id && (
                      <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setEditEntry({ entity: "sale_return", entry: { id: x.id!, ref: x.ref, note: x.note, created_at: x.date } })}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}

                  </div>
                </TableCell>
              </TableRow>
              );
            })}
            {rows.length > 0 && (
              <>
                <TableRow className="bg-muted/40 font-semibold">
                  <TableCell colSpan={4}>{t('customers.grand_totals_row', 'Grand totals (incl. opening)')}</TableCell>
                  <TableCell className="text-right">{fmtMoney(totalIn + Math.max(opening, 0), sym)}</TableCell>
                  <TableCell className="text-right text-success">{fmtMoney(totalOut + Math.max(-opening, 0), sym)}</TableCell>
                  <TableCell className={`text-right ${closing > 0 ? "text-destructive" : closing < 0 ? "text-success" : ""}`}>{fmtMoney(closing, sym)}</TableCell>
                  <TableCell className="no-print"></TableCell>
                </TableRow>
                <TableRow className="bg-primary/5 text-xs">
                  <TableCell colSpan={8} className="text-muted-foreground text-right">
                    {fmtMoney(opening, sym)} ({t('customers.formula_opening', 'Opening')}) + {fmtMoney(totalIn, sym)} ({t('customers.formula_in', 'In')}) − {fmtMoney(totalOut, sym)} ({t('customers.formula_out', 'Out')}) = <span className="font-semibold text-foreground">{fmtMoney(closing, sym)}</span>
                  </TableCell>
                </TableRow>
                <TableRow className="bg-primary/10 font-bold">
                  <TableCell colSpan={6}>{t('customers.closing_balance_row', 'Closing balance · {{label}}', { label: closingLabel === "Settled" ? t('customers.closing_settled', 'Settled') : closingLabel === "Outstanding (they owe)" ? t('customers.closing_outstanding', 'Outstanding (they owe)') : closingLabel === "Advance (credit)" ? t('customers.closing_advance', 'Advance (credit)') : closingLabel })}</TableCell>
                  <TableCell className={`text-right ${closing > 0 ? "text-destructive" : closing < 0 ? "text-success" : ""}`}>{fmtMoney(closing, sym)}</TableCell>
                  <TableCell className="no-print"></TableCell>
                </TableRow>
              </>
            )}
          </TableBody>
        </Table>
      </Card>

      {/* Invoice viewer — open from any sale row */}
      <Dialog open={!!openInvoice} onOpenChange={(o) => !o && setOpenInvoice(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('sales.invoice_title', 'Invoice {{no}}', { no: openInvoice?.invoice_no })}</DialogTitle>
          </DialogHeader>
          <div className="bg-muted/30 rounded p-3 max-h-[70vh] overflow-auto">
            <div className="print-area" ref={invoicePrintAreaRef}>
              {openInvoice && <Receipt invoice={openInvoice} settings={settings as any} />}
            </div>
          </div>
          <DialogFooter className="no-print">
            <Button variant="outline" onClick={() => setOpenInvoice(null)}>{t('common.close', 'Close')}</Button>
            {/* Explicit target — without it, printReceipt() falls back to the
                first .print-area in the DOM, which is the ledger table below
                (this dialog's own .print-area sits in a portal appended after
                it), so printing a single invoice printed the whole ledger. */}
            <Button onClick={() => printReceipt(invoicePrintAreaRef.current, settings)}><Printer className="h-4 w-4 mr-2" />{t('common.print', 'Print')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AddPaymentDialog
        open={addPayOpen}
        onOpenChange={(o) => { setAddPayOpen(o); if (!o) setEditingPayment(null); }}
        party="customer" partyId={id} party_name={customer?.name} defaultAmount={payDefault}
        editing={editingPayment}
        onDone={offerWhatsApp}
      />
      <AddDiscountDialog
        open={addDiscountOpen}
        onOpenChange={(o) => { setAddDiscountOpen(o); if (!o) setEditingPayment(null); }}
        party="customer" partyId={id} party_name={customer?.name} defaultAmount={payDefault}
        editing={editingPayment}
        onDone={offerWhatsApp}
      />
      {wa.dialog}
      <EditEntryDialog open={!!editEntry} onOpenChange={(o) => !o && setEditEntry(null)} entity={editEntry?.entity ?? null} entry={editEntry?.entry ?? null} />




      <Dialog open={pdfPrompt} onOpenChange={setPdfPrompt}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('customers.generate_pdf_title', 'Generate PDF')}</DialogTitle>
          </DialogHeader>
          <div className="text-sm text-muted-foreground">
            {t('customers.pdf_choice_desc', 'Choose how you want the ledger PDF: a clean summary with only bills & payments, or a full version that also includes item-wise details for every invoice.')}
          </div>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => setPdfPrompt(false)}>{t('common.cancel', 'Cancel')}</Button>
            <Button variant="secondary" onClick={() => downloadPdf(false)}>
              <FileDown className="h-4 w-4 mr-2" />{t('customers.summary_bills_only', 'Summary (bills only)')}
            </Button>
            <Button onClick={() => downloadPdf(true)}>
              <FileDown className="h-4 w-4 mr-2" />{t('customers.full_item_wise', 'Full + item-wise')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Card className="p-3 doc-print-area">

        <div className="mb-2 font-semibold">{t('customers.item_wise_details', 'Item-wise details')}</div>
        <Table>
          <TableHeader><TableRow>
            <TableHead>{t('sales.th_date', 'Date')}</TableHead><TableHead>{t('sales.th_invoice', 'Invoice')}</TableHead><TableHead>{t('customers.th_item', 'Item')}</TableHead>
            <TableHead className="text-right">{t('customers.th_qty', 'Qty')}</TableHead>
            <TableHead className="text-right">{t('pos.rate', 'Rate')}</TableHead>
            <TableHead className="text-right">{t('customers.th_amount', 'Amount')}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {items.length === 0 && <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-6">{t('customers.no_items_in_period', 'No items in this period')}</TableCell></TableRow>}
            {items.map((it, i) => (
              <TableRow key={i}>
                <TableCell className="whitespace-nowrap">{new Date(it.date).toLocaleDateString()}</TableCell>
                <TableCell className="font-mono text-xs">{it.invoice}</TableCell>
                <TableCell>{it.name}</TableCell>
                <TableCell className="text-right">{fmtQty(it.qty)}</TableCell>
                <TableCell className="text-right">{fmtMoney(it.price, sym)}</TableCell>
                <TableCell className="text-right">{fmtMoney(it.total, sym)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

function Stat({ icon: Icon, label, value, tone }: any) {
  const colors: Record<string, string> = {
    primary: "text-primary", success: "text-success", destructive: "text-destructive", warning: "text-warning",
  };
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><Icon className="h-3.5 w-3.5" />{label}</div>
      <div className={`text-2xl font-semibold mt-1 ${colors[tone]}`}>{value}</div>
    </Card>
  );
}
