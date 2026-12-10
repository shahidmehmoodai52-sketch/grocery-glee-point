// Shared shapes + helpers for the customer-facing online store
// (/shop/<code>) and the staff "Online orders" page.
import { supabase } from "@/integrations/supabase/client";

export type OnlineOrderStatus =
  "new" | "accepted" | "packing" | "out_for_delivery" | "delivered" | "cancelled";

/** The delivery chain, in order. "cancelled" sits outside it. */
export const ORDER_CHAIN: OnlineOrderStatus[] = [
  "new",
  "accepted",
  "packing",
  "out_for_delivery",
  "delivered",
];

export const STATUS_LABEL: Record<OnlineOrderStatus, string> = {
  new: "New",
  accepted: "Accepted",
  packing: "Packing",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

/** What the customer reads on their tracking page. */
export const STATUS_CUSTOMER_TEXT: Record<OnlineOrderStatus, string> = {
  new: "Order received — waiting for the shop to confirm",
  accepted: "The shop accepted your order",
  packing: "Your order is being packed",
  out_for_delivery: "Your order is on the way",
  delivered: "Delivered — thank you!",
  cancelled: "This order was cancelled by the shop",
};

/** The next step for staff, or null at the end of the chain. */
export function nextStatus(s: OnlineOrderStatus): OnlineOrderStatus | null {
  const i = ORDER_CHAIN.indexOf(s);
  return i >= 0 && i < ORDER_CHAIN.length - 1 ? ORDER_CHAIN[i + 1] : null;
}

export type StoreProduct = {
  id: string;
  name: string;
  category: string | null;
  unit: string | null;
  price: number;
};
export type StoreShop = {
  code: string;
  name: string;
  phone: string | null;
  address: string | null;
  logo_url: string | null;
  currency_symbol: string;
  min_order: number;
  delivery_charge: number;
  delivery_note: string | null;
};

export async function fetchOnlineStore(
  code: string,
): Promise<{ shop: StoreShop; products: StoreProduct[] } | null> {
  const { data, error } = await supabase.rpc("get_online_store" as any, { p_code: code } as any);
  if (error) throw error;
  if (!data) return null;
  const d = data as any;
  return {
    shop: {
      ...d.shop,
      min_order: Number(d.shop.min_order) || 0,
      delivery_charge: Number(d.shop.delivery_charge) || 0,
    },
    products: (d.products as any[]).map((p) => ({ ...p, price: Number(p.price) || 0 })),
  };
}

export function money(sym: string, n: number) {
  return `${sym} ${Number(n || 0).toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;
}

/** Public link customers open; always the live site so a link shared from
 *  the desktop app or a preview still works on a customer's phone. */
export function storeUrl(code: string) {
  const origin =
    typeof window !== "undefined" && /(^|\.)tillix\.co$/.test(window.location.hostname)
      ? window.location.origin
      : "https://tillix.co";
  return `${origin}/shop/${encodeURIComponent(code)}`;
}
