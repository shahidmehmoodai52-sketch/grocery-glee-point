// Header bell for the online store: shows how many orders are waiting, and
// when a customer places a new one it rings and pops a toast on every open
// Tillix screen (POS included) so nobody has to keep the Online orders page
// open. Hidden for shops that never switched their store on.
import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Bike } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";

/** Three short rising beeps — loud enough to hear over a busy counter. */
export function playOrderChime() {
  try {
    const Ctx = (window.AudioContext || (window as any).webkitAudioContext) as
      typeof AudioContext | undefined;
    if (!Ctx) return;
    const ctx = new Ctx();
    [0, 0.22, 0.44].forEach((at, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = 660 + i * 220;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.4, ctx.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.18);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + at);
      o.stop(ctx.currentTime + at + 0.2);
    });
    setTimeout(() => void ctx.close(), 1200);
  } catch {
    /* audio blocked until the user interacts — the toast still shows */
  }
}

export function OnlineOrdersAlert() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const seen = useRef(new Set<string>());

  const enabledQ = useQuery({
    queryKey: ["online-store-settings"],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("online_store_settings")
        .select("*")
        .maybeSingle();
      if (error) return null; // table not there yet / offline — feature stays hidden
      return data as { enabled: boolean } | null;
    },
    // Re-checked every 2 minutes so a till that was already open when the
    // owner switched the store on (from another screen or device) starts
    // ringing for orders without anyone having to refresh it.
    staleTime: 60_000,
    refetchInterval: 2 * 60_000,
    retry: false,
  });
  const storeOn = !!enabledQ.data?.enabled;
  const pendingQ = useQuery({
    queryKey: ["online-orders", "new-count"],
    queryFn: async () => {
      const { count, error } = await (supabase as any)
        .from("online_orders")
        .select("id", { count: "exact", head: true })
        .eq("status", "new");
      if (error) return 0;
      return count ?? 0;
    },
    // Realtime is the main signal; the poll covers a dropped socket. Shops
    // that never switched the store on don't poll at all.
    enabled: storeOn,
    refetchInterval: 60_000,
    retry: false,
  });
  const active = storeOn;

  useEffect(() => {
    if (!active) return;
    let ch: ReturnType<typeof supabase.channel> | null = null;
    let disposed = false;
    void (async () => {
      const { data: tenantId } = await supabase.rpc("current_tenant_id");
      if (disposed || !tenantId) return;
      ch = supabase
        .channel("online-orders-alert")
        .on(
          "postgres_changes" as any,
          {
            event: "*",
            schema: "public",
            table: "online_orders",
            filter: `tenant_id=eq.${tenantId}`,
          },
          (payload: any) => {
            void qc.invalidateQueries({ queryKey: ["online-orders"] });
            const row = payload.new;
            if (payload.eventType !== "INSERT" || !row?.id || seen.current.has(row.id)) return;
            seen.current.add(row.id);
            playOrderChime();
            if ("vibrate" in navigator)
              try {
                navigator.vibrate?.([200, 100, 200]);
              } catch {
                /* ignore */
              }
            toast(`🛵 New online order ${row.order_no}`, {
              description: `${row.customer_name} · Rs ${Number(row.total).toLocaleString()} · ${row.address}`,
              duration: Infinity,
              action: { label: "Open", onClick: () => void navigate({ to: "/online-orders" }) },
            });
          },
        )
        .subscribe();
    })();
    return () => {
      disposed = true;
      if (ch) void supabase.removeChannel(ch);
    };
  }, [active, qc, navigate]);

  if (!active) return null;
  const n = pendingQ.data ?? 0;
  return (
    <Button
      variant={n > 0 ? "default" : "outline"}
      size="sm"
      className={`relative gap-1.5 ${n > 0 ? "bg-emerald-600 hover:bg-emerald-700" : ""}`}
      onClick={() => void navigate({ to: "/online-orders" })}
      title="Online orders"
    >
      <Bike className="h-4 w-4" />
      <span className="hidden sm:inline">Orders</span>
      {n > 0 && (
        <span className="rounded-full bg-white px-1.5 text-xs font-bold text-emerald-700">{n}</span>
      )}
    </Button>
  );
}
