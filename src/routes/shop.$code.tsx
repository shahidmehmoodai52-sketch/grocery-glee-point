// Customer-facing online store: tillix.co/shop/<shop_code>.
// No login — the customer browses what's in stock, fills a cart, gives
// name + phone + address and places a cash-on-delivery order. The shop sees
// it pop up in Tillix and moves it along the delivery chain; this page then
// doubles as the order-tracking screen (?order=<token>).
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  Minus,
  Plus,
  Search,
  ShoppingCart,
  Phone,
  ArrowLeft,
  Loader2,
  CheckCircle2,
  Circle,
  XCircle,
  Store,
  PackageSearch,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  fetchOnlineStore,
  money,
  ORDER_CHAIN,
  STATUS_CUSTOMER_TEXT,
  STATUS_LABEL,
  type OnlineOrderStatus,
  type StoreProduct,
} from "@/lib/online-store";

export const Route = createFileRoute("/shop/$code")({
  validateSearch: (s: Record<string, unknown>): { order?: string } =>
    typeof s.order === "string" && /^[0-9a-f-]{36}$/i.test(s.order) ? { order: s.order } : {},
  head: ({ params }) => ({
    meta: [
      { title: "Order online | Tillix" },
      { name: "robots", content: "noindex" },
      { name: "theme-color", content: "#059669" },
    ],
    links: [{ rel: "manifest", href: `/api/shop-manifest/${encodeURIComponent(params.code)}` }],
  }),
  component: ShopPage,
});

// ---- local persistence (per shop) -----------------------------------------
type Cart = Record<string, number>;
type Customer = { name: string; phone: string; address: string };
const safeGet = <T,>(k: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const safeSet = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* private mode */
  }
};

function ShopPage() {
  const { code } = Route.useParams();
  const { order } = Route.useSearch();
  if (order) return <OrderTracking code={code} token={order} />;
  return <Storefront code={code} />;
}

function Storefront({ code }: { code: string }) {
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["online-store", code],
    queryFn: () => fetchOnlineStore(code),
    staleTime: 60_000,
  });
  const cartKey = `tillix.shop.${code}.cart`;
  const [cart, setCart] = useState<Cart>({});
  const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState("");
  const [cat, setCat] = useState<string | null>(null);
  const [limit, setLimit] = useState(60);
  const [view, setView] = useState<"browse" | "checkout">("browse");
  const [cust, setCust] = useState<Customer>({ name: "", phone: "", address: "" });
  const [note, setNote] = useState("");
  const [placing, setPlacing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const myOrders = useMemo(
    () =>
      loaded
        ? safeGet<{ token: string; order_no: string; at: string }[]>(
            `tillix.shop.${code}.orders`,
            [],
          )
        : [],
    [loaded, code],
  );

  useEffect(() => {
    setCart(safeGet<Cart>(cartKey, {}));
    setCust(safeGet<Customer>("tillix.shop.customer", { name: "", phone: "", address: "" }));
    setLoaded(true);
  }, [cartKey]);
  useEffect(() => {
    if (loaded) safeSet(cartKey, cart);
  }, [cart, cartKey, loaded]);

  const shop = q.data?.shop;
  const products = useMemo(() => q.data?.products ?? [], [q.data]);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const categories = useMemo(
    () =>
      Array.from(
        new Set(products.map((p) => p.category?.trim()).filter(Boolean) as string[]),
      ).sort(),
    [products],
  );
  const filtered = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return products.filter((p) => {
      if (cat && (p.category?.trim() ?? "") !== cat) return false;
      const n = p.name.toLowerCase();
      return words.every((w) => n.includes(w));
    });
  }, [products, search, cat]);
  useEffect(() => setLimit(60), [search, cat]);

  // Drop cart lines for products that are no longer on sale.
  const lines = useMemo(
    () =>
      Object.entries(cart)
        .map(([id, qty]) => ({ p: byId.get(id), qty }))
        .filter((l): l is { p: StoreProduct; qty: number } => !!l.p && l.qty > 0),
    [cart, byId],
  );
  const itemCount = lines.reduce((s, l) => s + l.qty, 0);
  const subtotal = lines.reduce((s, l) => s + Math.round(l.qty * l.p.price * 100) / 100, 0);
  const sym = shop?.currency_symbol ?? "Rs";
  const belowMin = !!shop && subtotal < shop.min_order;

  const setQty = (id: string, qty: number) =>
    setCart((c) => {
      const next = { ...c };
      if (qty <= 0) delete next[id];
      else next[id] = Math.min(qty, 1000);
      return next;
    });

  const place = async () => {
    setErr(null);
    if (cust.name.trim().length < 2) return setErr("Please enter your name");
    if (cust.phone.replace(/\D/g, "").length < 10)
      return setErr("Please enter a valid mobile number");
    if (cust.address.trim().length < 5) return setErr("Please enter your full delivery address");
    setPlacing(true);
    const { data, error } = await supabase.rpc(
      "place_online_order" as any,
      {
        p_code: code,
        p_name: cust.name,
        p_phone: cust.phone,
        p_address: cust.address,
        p_note: note,
        p_items: lines.map((l) => ({ product_id: l.p.id, qty: l.qty })),
      } as any,
    );
    setPlacing(false);
    if (error) {
      setErr(error.message || "Could not place the order. Please try again.");
      if (/no longer available/i.test(error.message)) void q.refetch();
      return;
    }
    const r = data as any;
    safeSet("tillix.shop.customer", cust);
    safeSet(
      `tillix.shop.${code}.orders`,
      [{ token: r.token, order_no: r.order_no, at: new Date().toISOString() }, ...myOrders].slice(
        0,
        10,
      ),
    );
    setCart({});
    setNote("");
    void navigate({ to: "/shop/$code", params: { code }, search: { order: r.token } });
  };

  if (q.isLoading)
    return (
      <CenterMsg>
        <Loader2 className="h-6 w-6 animate-spin text-emerald-600" />
      </CenterMsg>
    );
  if (q.isError) {
    return (
      <CenterMsg>
        <p className="text-sm text-slate-600">
          Could not load the store. Check your internet and try again.
        </p>
        <Button className="mt-3" onClick={() => q.refetch()}>
          Retry
        </Button>
      </CenterMsg>
    );
  }
  if (!shop) {
    return (
      <CenterMsg>
        <Store className="h-10 w-10 text-slate-400" />
        <p className="mt-3 font-semibold text-slate-800">This store is not taking online orders</p>
        <p className="mt-1 text-sm text-slate-500">Please check the link or contact the shop.</p>
      </CenterMsg>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-28 text-slate-900">
      <header className="sticky top-0 z-20 bg-emerald-600 text-white shadow">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          {view === "checkout" ? (
            <button
              aria-label="Back"
              onClick={() => setView("browse")}
              className="-ml-1 rounded p-1 hover:bg-white/10"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          ) : shop.logo_url ? (
            <img src={shop.logo_url} alt="" className="h-9 w-9 rounded bg-white object-contain" />
          ) : (
            <Store className="h-7 w-7" />
          )}
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-bold leading-tight">{shop.name}</h1>
            <p className="truncate text-xs text-emerald-50">
              {view === "checkout" ? "Checkout" : shop.delivery_note || "Cash on delivery"}
            </p>
          </div>
          {shop.phone && (
            <a
              href={`tel:${shop.phone}`}
              aria-label="Call shop"
              className="rounded-full bg-white/15 p-2 hover:bg-white/25"
            >
              <Phone className="h-4 w-4" />
            </a>
          )}
        </div>
        {view === "browse" && (
          <div className="mx-auto max-w-3xl px-4 pb-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Search ${products.length} items…`}
                className="h-10 border-0 bg-white pl-9 text-slate-900"
                inputMode="search"
              />
            </div>
            {categories.length > 1 && (
              <div className="-mx-4 mt-2 flex gap-2 overflow-x-auto px-4 pb-1">
                {[null, ...categories].map((c) => (
                  <button
                    key={c ?? "_all"}
                    onClick={() => setCat(c)}
                    className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${cat === c ? "bg-white text-emerald-700" : "bg-white/15 text-white"}`}
                  >
                    {c ?? "All"}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </header>

      <main className="mx-auto max-w-3xl px-4 pt-3">
        {view === "browse" ? (
          <>
            {myOrders.length > 0 && !search && (
              <button
                onClick={() =>
                  navigate({
                    to: "/shop/$code",
                    params: { code },
                    search: { order: myOrders[0].token },
                  })
                }
                className="mb-3 w-full rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-left text-sm text-emerald-800"
              >
                Track your last order <b>{myOrders[0].order_no}</b> →
              </button>
            )}
            {filtered.length === 0 ? (
              <div className="py-16 text-center text-sm text-slate-500">
                <PackageSearch className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                {products.length === 0
                  ? "No items available right now."
                  : "No items match your search."}
              </div>
            ) : (
              <ul className="divide-y rounded-lg border bg-white">
                {filtered.slice(0, limit).map((p) => (
                  <ProductRow key={p.id} p={p} sym={sym} qty={cart[p.id] ?? 0} setQty={setQty} />
                ))}
              </ul>
            )}
            {filtered.length > limit && (
              <Button
                variant="outline"
                className="mt-3 w-full"
                onClick={() => setLimit((l) => l + 60)}
              >
                Show more ({filtered.length - limit} more)
              </Button>
            )}
          </>
        ) : (
          <div className="space-y-4">
            <section className="rounded-lg border bg-white">
              <h2 className="border-b px-3 py-2 text-sm font-semibold">Your items</h2>
              {lines.length === 0 ? (
                <p className="px-3 py-6 text-center text-sm text-slate-500">Your cart is empty.</p>
              ) : (
                <ul className="divide-y">
                  {lines.map(({ p }) => (
                    <ProductRow
                      key={p.id}
                      p={p}
                      sym={sym}
                      qty={cart[p.id] ?? 0}
                      setQty={setQty}
                      showLineTotal
                    />
                  ))}
                </ul>
              )}
              <dl className="space-y-1 border-t px-3 py-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-slate-500">Items</dt>
                  <dd>{money(sym, subtotal)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Delivery</dt>
                  <dd>{shop.delivery_charge ? money(sym, shop.delivery_charge) : "Free"}</dd>
                </div>
                <div className="flex justify-between text-base font-bold">
                  <dt>Total (cash on delivery)</dt>
                  <dd>{money(sym, subtotal + shop.delivery_charge)}</dd>
                </div>
              </dl>
            </section>

            <section className="space-y-3 rounded-lg border bg-white p-3">
              <h2 className="text-sm font-semibold">Delivery details</h2>
              <Input
                placeholder="Your name"
                value={cust.name}
                onChange={(e) => setCust({ ...cust, name: e.target.value })}
                autoComplete="name"
                maxLength={80}
              />
              <Input
                placeholder="Mobile number (03xx xxxxxxx)"
                value={cust.phone}
                onChange={(e) => setCust({ ...cust, phone: e.target.value })}
                inputMode="tel"
                autoComplete="tel"
                maxLength={20}
              />
              <Textarea
                placeholder="Full address (house, street, area)"
                value={cust.address}
                onChange={(e) => setCust({ ...cust, address: e.target.value })}
                rows={2}
                autoComplete="street-address"
                maxLength={300}
              />
              <Textarea
                placeholder="Note for the shop (optional)"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                maxLength={500}
              />
            </section>
            {err && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
          </div>
        )}
      </main>

      {/* Bottom bar: cart summary / place order */}
      {(lines.length > 0 || view === "checkout") && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-white p-3 shadow-[0_-4px_12px_rgba(0,0,0,0.06)]">
          <div className="mx-auto max-w-3xl">
            {belowMin && lines.length > 0 && (
              <p className="mb-2 text-center text-xs text-amber-700">
                Minimum order is {money(sym, shop.min_order)} — add{" "}
                {money(sym, shop.min_order - subtotal)} more
              </p>
            )}
            {view === "browse" ? (
              <Button
                className="h-12 w-full bg-emerald-600 text-base hover:bg-emerald-700"
                onClick={() => {
                  setErr(null);
                  setView("checkout");
                  window.scrollTo(0, 0);
                }}
              >
                <ShoppingCart className="mr-2 h-5 w-5" />
                {itemCount} item{itemCount === 1 ? "" : "s"} · {money(sym, subtotal)} — Checkout
              </Button>
            ) : (
              <Button
                className="h-12 w-full bg-emerald-600 text-base hover:bg-emerald-700"
                disabled={placing || lines.length === 0 || belowMin}
                onClick={place}
              >
                {placing ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : null}
                Place order · {money(sym, subtotal + shop.delivery_charge)}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ProductRow({
  p,
  sym,
  qty,
  setQty,
  showLineTotal,
}: {
  p: StoreProduct;
  sym: string;
  qty: number;
  setQty: (id: string, q: number) => void;
  showLineTotal?: boolean;
}) {
  return (
    <li className="flex items-center gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium leading-snug">{p.name}</p>
        <p className="text-xs text-slate-500">
          {money(sym, p.price)}
          {p.unit ? ` / ${p.unit}` : ""}
          {showLineTotal && qty > 0 ? (
            <span className="ml-2 font-semibold text-slate-800">
              = {money(sym, Math.round(qty * p.price * 100) / 100)}
            </span>
          ) : null}
        </p>
      </div>
      {qty > 0 ? (
        <div className="flex items-center rounded-full border border-emerald-600">
          <button
            aria-label={`Less ${p.name}`}
            className="p-2 text-emerald-700"
            onClick={() => setQty(p.id, qty - 1)}
          >
            <Minus className="h-4 w-4" />
          </button>
          <span className="min-w-[1.75rem] text-center text-sm font-semibold">{qty}</span>
          <button
            aria-label={`More ${p.name}`}
            className="p-2 text-emerald-700"
            onClick={() => setQty(p.id, qty + 1)}
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="rounded-full border-emerald-600 text-emerald-700"
          onClick={() => setQty(p.id, 1)}
        >
          <Plus className="mr-1 h-4 w-4" /> Add
        </Button>
      )}
    </li>
  );
}

function OrderTracking({ code, token }: { code: string; token: string }) {
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["online-order", token],
    queryFn: async () => {
      const { data, error } = await supabase.rpc(
        "get_online_order" as any,
        { p_token: token } as any,
      );
      if (error) throw error;
      return data as any;
    },
    // The shop moves the order along; keep the customer's screen current
    // without making them refresh. Stops once the order is finished.
    refetchInterval: (query) => {
      const s = (query.state.data as any)?.status;
      return s === "delivered" || s === "cancelled" ? false : 15_000;
    },
  });
  const o = q.data;
  const back = () => navigate({ to: "/shop/$code", params: { code }, search: {} });

  if (q.isLoading)
    return (
      <CenterMsg>
        <Loader2 className="h-6 w-6 animate-spin text-emerald-600" />
      </CenterMsg>
    );
  if (!o) {
    return (
      <CenterMsg>
        <p className="font-semibold">Order not found</p>
        <Button className="mt-3" onClick={back}>
          Go to store
        </Button>
      </CenterMsg>
    );
  }
  const status = o.status as OnlineOrderStatus;
  const sym = o.shop?.currency_symbol ?? "Rs";
  const reached = ORDER_CHAIN.indexOf(status);

  return (
    <div className="min-h-screen bg-slate-50 pb-10 text-slate-900">
      <header className="bg-emerald-600 text-white">
        <div className="mx-auto flex max-w-xl items-center gap-3 px-4 py-3">
          <button
            aria-label="Back to store"
            onClick={back}
            className="-ml-1 rounded p-1 hover:bg-white/10"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-bold">{o.shop?.name}</h1>
            <p className="text-xs text-emerald-50">Order {o.order_no}</p>
          </div>
          {o.shop?.phone && (
            <a
              href={`tel:${o.shop.phone}`}
              aria-label="Call shop"
              className="rounded-full bg-white/15 p-2"
            >
              <Phone className="h-4 w-4" />
            </a>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-xl space-y-4 px-4 pt-4">
        <section
          className={`rounded-lg border p-4 ${status === "cancelled" ? "border-red-200 bg-red-50" : "bg-white"}`}
        >
          <p className="text-base font-semibold">{STATUS_CUSTOMER_TEXT[status]}</p>
          {status !== "cancelled" && (
            <ol className="mt-4 space-y-3">
              {ORDER_CHAIN.map((s, i) => (
                <li key={s} className="flex items-center gap-3 text-sm">
                  {i <= reached ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                  ) : (
                    <Circle className="h-5 w-5 text-slate-300" />
                  )}
                  <span className={i <= reached ? "font-medium" : "text-slate-400"}>
                    {s === "new" ? "Order placed" : STATUS_LABEL[s]}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {status === "cancelled" && <XCircle className="mt-2 h-6 w-6 text-red-500" />}
          <p className="mt-3 text-xs text-slate-500">This page updates on its own.</p>
        </section>
        <section className="rounded-lg border bg-white">
          <h2 className="border-b px-3 py-2 text-sm font-semibold">Items</h2>
          <ul className="divide-y text-sm">
            {(o.items as any[]).map((it, i) => (
              <li key={i} className="flex justify-between gap-3 px-3 py-2">
                <span>
                  {it.name} <span className="text-slate-500">× {Number(it.qty)}</span>
                </span>
                <span className="shrink-0">{money(sym, Number(it.line_total))}</span>
              </li>
            ))}
          </ul>
          <dl className="space-y-1 border-t px-3 py-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-slate-500">Delivery</dt>
              <dd>{Number(o.delivery_charge) ? money(sym, Number(o.delivery_charge)) : "Free"}</dd>
            </div>
            <div className="flex justify-between font-bold">
              <dt>Total (cash on delivery)</dt>
              <dd>{money(sym, Number(o.total))}</dd>
            </div>
          </dl>
        </section>
        <section className="rounded-lg border bg-white p-3 text-sm">
          <p className="font-medium">{o.customer_name}</p>
          <p className="text-slate-600">{o.address}</p>
        </section>
        <Button variant="outline" className="w-full" onClick={back}>
          Back to store
        </Button>
      </main>
    </div>
  );
}

function CenterMsg({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-6 text-center">
      {children}
    </div>
  );
}
