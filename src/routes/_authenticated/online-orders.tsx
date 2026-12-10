// Online orders: what customers placed on the shop's web store
// (tillix.co/shop/<code>). Staff move each order along the delivery chain —
// accept → packing → out for delivery → delivered (or cancel) — and bill it
// in POS. The customer's tracking page shows every step. The store's own
// switch, delivery charge and share link live at the top of this page.
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  Bike,
  Copy,
  ExternalLink,
  MapPin,
  MessageCircle,
  Phone,
  Receipt,
  Settings2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { usePermissions } from "@/hooks/use-permissions";
import { useSettings } from "@/hooks/use-settings";
import {
  money,
  nextStatus,
  STATUS_LABEL,
  storeUrl,
  type OnlineOrderStatus,
} from "@/lib/online-store";

export const Route = createFileRoute("/_authenticated/online-orders")({
  component: OnlineOrdersPage,
});

type Order = {
  id: string;
  order_no: string;
  customer_name: string;
  phone: string;
  address: string;
  note: string | null;
  status: OnlineOrderStatus;
  subtotal: number;
  delivery_charge: number;
  total: number;
  sale_id: string | null;
  created_at: string;
  status_changed_at: string;
  online_order_items: {
    name: string;
    qty: number;
    price: number;
    line_total: number;
    unit: string | null;
  }[];
  sales?: { invoice_no: string } | null;
};

const FILTERS = [
  { key: "active", label: "Active", statuses: ["new", "accepted", "packing", "out_for_delivery"] },
  { key: "delivered", label: "Delivered", statuses: ["delivered"] },
  { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
] as const;

const NEXT_LABEL: Partial<Record<OnlineOrderStatus, string>> = {
  new: "Accept order",
  accepted: "Start packing",
  packing: "Out for delivery",
  out_for_delivery: "Mark delivered",
};

const STATUS_TONE: Record<OnlineOrderStatus, string> = {
  new: "bg-red-600 text-white",
  accepted: "bg-blue-600 text-white",
  packing: "bg-amber-500 text-white",
  out_for_delivery: "bg-violet-600 text-white",
  delivered: "bg-emerald-600 text-white",
  cancelled: "bg-slate-400 text-white",
};

/** 03xx… → 923xx… for wa.me links. */
const waNumber = (phone: string) => {
  const d = phone.replace(/\D/g, "");
  return d.startsWith("0") ? `92${d.slice(1)}` : d;
};

function OnlineOrdersPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const { data: settings } = useSettings();
  const sym = settings?.currency_symbol ?? "Rs.";
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("active");
  const [showSetup, setShowSetup] = useState(false);
  const statuses = FILTERS.find((f) => f.key === filter)!.statuses;

  const ordersQ = useQuery({
    queryKey: ["online-orders", "list", filter],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("online_orders")
        .select("*, online_order_items(name, qty, price, line_total, unit), sales(invoice_no)")
        .in("status", statuses as unknown as string[])
        .order("created_at", { ascending: filter !== "active" ? false : true })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as Order[];
    },
    refetchInterval: 60_000,
  });

  const setStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: OnlineOrderStatus }) => {
      const { error } = await (supabase as any)
        .from("online_orders")
        .update({ status })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_d, v) => {
      toast.success(`Order ${STATUS_LABEL[v.status].toLowerCase()}`);
      void qc.invalidateQueries({ queryKey: ["online-orders"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not update the order"),
  });

  const orders = ordersQ.data ?? [];

  return (
    <div className="space-y-4 p-3 sm:p-6">
      <PageHeader
        title="Online orders"
        description="Orders customers placed on your online store. Move each one along until it's delivered."
        icon={<Bike className="h-5 w-5" />}
        actions={
          <Button variant="outline" size="sm" onClick={() => setShowSetup((v) => !v)}>
            <Settings2 className="mr-1 h-4 w-4" /> Store setup
          </Button>
        }
      />

      <StoreSetup forceOpen={showSetup} canEdit={can("settings")} sym={sym} />

      <div className="flex gap-2">
        {FILTERS.map((f) => (
          <Button
            key={f.key}
            size="sm"
            variant={filter === f.key ? "default" : "outline"}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
          </Button>
        ))}
      </div>

      {ordersQ.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : ordersQ.isError ? (
        <p className="text-sm text-destructive">
          Could not load orders: {(ordersQ.error as any)?.message}
        </p>
      ) : orders.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
          {filter === "active"
            ? "No open orders right now. New ones pop up here (and ring) as customers order."
            : "Nothing here yet."}
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {orders.map((o) => {
            const next = nextStatus(o.status);
            const open = o.status !== "delivered" && o.status !== "cancelled";
            return (
              <div
                key={o.id}
                className={`rounded-lg border bg-card p-3 shadow-sm ${o.status === "new" ? "ring-2 ring-red-500" : ""}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">{o.order_no}</p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(o.created_at).toLocaleString()}
                    </p>
                  </div>
                  <Badge className={STATUS_TONE[o.status]}>{STATUS_LABEL[o.status]}</Badge>
                </div>

                <div className="mt-2 space-y-1 text-sm">
                  <p className="font-medium">{o.customer_name}</p>
                  <p className="flex items-start gap-1 text-muted-foreground">
                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {o.address}
                  </p>
                  <div className="flex gap-2 pt-1">
                    <a
                      href={`tel:${o.phone}`}
                      className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs hover:bg-muted"
                    >
                      <Phone className="h-3 w-3" />
                      {o.phone}
                    </a>
                    <a
                      href={`https://wa.me/${waNumber(o.phone)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs hover:bg-muted"
                    >
                      <MessageCircle className="h-3 w-3" />
                      WhatsApp
                    </a>
                  </div>
                  {o.note && (
                    <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100">
                      Note: {o.note}
                    </p>
                  )}
                </div>

                <ul className="mt-2 divide-y rounded border text-sm">
                  {o.online_order_items.map((it, i) => (
                    <li key={i} className="flex justify-between gap-2 px-2 py-1">
                      <span>
                        {it.name} <span className="text-muted-foreground">× {Number(it.qty)}</span>
                      </span>
                      <span className="shrink-0">{money(sym, Number(it.line_total))}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-1 flex justify-between px-2 text-xs text-muted-foreground">
                  <span>Delivery</span>
                  <span>{money(sym, Number(o.delivery_charge))}</span>
                </div>
                <div className="flex justify-between px-2 font-semibold">
                  <span>Total (COD)</span>
                  <span>{money(sym, Number(o.total))}</span>
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  {next && (
                    <Button
                      size="sm"
                      className="flex-1"
                      disabled={setStatus.isPending}
                      onClick={() => setStatus.mutate({ id: o.id, status: next })}
                    >
                      {NEXT_LABEL[o.status]}
                    </Button>
                  )}
                  {o.sale_id ? (
                    <Badge variant="outline" className="gap-1">
                      <Receipt className="h-3 w-3" />
                      {o.sales?.invoice_no ?? "Billed"}
                    </Badge>
                  ) : o.status !== "cancelled" && o.status !== "new" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void navigate({ to: "/pos", search: { online: o.id } })}
                    >
                      <Receipt className="mr-1 h-4 w-4" /> Bill in POS
                    </Button>
                  ) : null}
                  {open && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      disabled={setStatus.isPending}
                      onClick={() => {
                        if (
                          window.confirm(
                            `Cancel ${o.order_no}? The customer will see it as cancelled.`,
                          )
                        )
                          setStatus.mutate({ id: o.id, status: "cancelled" });
                      }}
                    >
                      <XCircle className="mr-1 h-4 w-4" />{" "}
                      {o.status === "new" ? "Reject" : "Cancel"}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function StoreSetup({
  forceOpen,
  canEdit,
  sym,
}: {
  forceOpen: boolean;
  canEdit: boolean;
  sym: string;
}) {
  const qc = useQueryClient();
  const codeQ = useQuery({
    queryKey: ["online-store-code"],
    queryFn: async () => {
      const { data: tenantId } = await supabase.rpc("current_tenant_id");
      if (!tenantId) return null;
      const { data } = await supabase
        .from("tenants")
        .select("id, shop_code")
        .eq("id", tenantId as string)
        .maybeSingle();
      return (data as any) ?? null;
    },
    staleTime: Infinity,
  });
  const cfgQ = useQuery({
    queryKey: ["online-store-settings"],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("online_store_settings")
        .select("*")
        .maybeSingle();
      if (error) throw error;
      return data as {
        enabled: boolean;
        min_order: number;
        delivery_charge: number;
        delivery_note: string | null;
      } | null;
    },
  });
  const [form, setForm] = useState({
    enabled: false,
    min_order: "0",
    delivery_charge: "0",
    delivery_note: "",
  });
  useEffect(() => {
    const c = cfgQ.data;
    if (c)
      setForm({
        enabled: c.enabled,
        min_order: String(c.min_order ?? 0),
        delivery_charge: String(c.delivery_charge ?? 0),
        delivery_note: c.delivery_note ?? "",
      });
  }, [cfgQ.data]);

  const save = useMutation({
    mutationFn: async (patch: typeof form) => {
      const tenantId = codeQ.data?.id;
      if (!tenantId) throw new Error("Shop not found");
      const { error } = await (supabase as any).from("online_store_settings").upsert({
        tenant_id: tenantId,
        enabled: patch.enabled,
        min_order: Math.max(0, Number(patch.min_order) || 0),
        delivery_charge: Math.max(0, Number(patch.delivery_charge) || 0),
        delivery_note: patch.delivery_note.trim() || null,
        updated_at: new Date().toISOString(),
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Online store settings saved");
      void qc.invalidateQueries({ queryKey: ["online-store-settings"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not save"),
  });

  const code = codeQ.data?.shop_code as string | undefined;
  const link = code ? storeUrl(code) : "";
  const enabled = !!cfgQ.data?.enabled;
  // Open by default until the store is switched on, so first-time owners
  // see how to start; afterwards it folds away behind "Store setup".
  if (!forceOpen && enabled) {
    return link ? (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-emerald-50 px-3 py-2 text-sm dark:bg-emerald-950">
        <span className="text-emerald-800 dark:text-emerald-200">Store is live:</span>
        <a
          href={link}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-emerald-700 underline dark:text-emerald-300"
        >
          {link.replace(/^https?:\/\//, "")}
        </a>
        <ShareButtons link={link} />
      </div>
    ) : null;
  }

  return (
    <div className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="font-semibold">Online store</p>
          <p className="text-xs text-muted-foreground">
            Customers see your in-stock items and prices at your store link, order with name, phone
            and address, and pay cash on delivery.
          </p>
        </div>
        <Switch
          checked={form.enabled}
          disabled={!canEdit}
          onCheckedChange={(v) => setForm({ ...form, enabled: v })}
          aria-label="Store on/off"
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label>Delivery charge ({sym})</Label>
          <Input
            type="number"
            min={0}
            value={form.delivery_charge}
            disabled={!canEdit}
            onChange={(e) => setForm({ ...form, delivery_charge: e.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label>Minimum order ({sym})</Label>
          <Input
            type="number"
            min={0}
            value={form.min_order}
            disabled={!canEdit}
            onChange={(e) => setForm({ ...form, min_order: e.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label>Message for customers</Label>
          <Input
            placeholder="e.g. Delivery within 1 hour, 9am–11pm"
            maxLength={120}
            value={form.delivery_note}
            disabled={!canEdit}
            onChange={(e) => setForm({ ...form, delivery_note: e.target.value })}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {canEdit ? (
          <Button
            size="sm"
            disabled={save.isPending || !codeQ.data}
            onClick={() => save.mutate(form)}
          >
            Save
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">
            Only users with Store settings permission can change this.
          </p>
        )}
        {link && (
          <>
            <span className="ml-2 text-sm text-muted-foreground">Store link:</span>
            <a
              href={link}
              target="_blank"
              rel="noreferrer"
              className="text-sm font-medium underline"
            >
              {link.replace(/^https?:\/\//, "")}
            </a>
            <ShareButtons link={link} />
          </>
        )}
      </div>
      {!enabled && (
        <p className="text-xs text-amber-700">
          The store is off — customers opening the link see "not taking online orders".
        </p>
      )}
    </div>
  );
}

function ShareButtons({ link }: { link: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success("Link copied");
    } catch {
      window.prompt("Copy this link", link);
    }
  };
  const wa = `https://wa.me/?text=${encodeURIComponent(`Order from our shop online — see prices and order for home delivery: ${link}`)}`;
  return (
    <span className="inline-flex gap-1">
      <Button size="sm" variant="outline" className="h-7 px-2" onClick={copy}>
        <Copy className="mr-1 h-3 w-3" />
        Copy
      </Button>
      <Button size="sm" variant="outline" className="h-7 px-2" asChild>
        <a href={wa} target="_blank" rel="noreferrer">
          <MessageCircle className="mr-1 h-3 w-3" />
          Share
        </a>
      </Button>
      <Button size="sm" variant="outline" className="h-7 px-2" asChild>
        <a href={link} target="_blank" rel="noreferrer">
          <ExternalLink className="h-3 w-3" />
        </a>
      </Button>
    </span>
  );
}
