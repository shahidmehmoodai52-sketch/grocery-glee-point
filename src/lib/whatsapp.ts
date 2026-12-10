// WhatsApp click-to-send for customer ledger entries. Nothing is sent
// automatically: we open WhatsApp (app or WhatsApp Web) with the message
// already typed, and staff press Send. No API account or per-message cost.

/** Local Pakistani formats (03xx…, 3xx…, +92…) → 923xx… as wa.me expects.
 *  Null when the number is too short to be real. */
export function waPhone(phone: string | null | undefined): string | null {
  let d = String(phone ?? "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0")) d = `92${d.slice(1)}`;
  else if (d.length === 10 && d.startsWith("3")) d = `92${d}`;
  return d.length >= 11 && d.length <= 15 ? d : null;
}

/** Must be called straight from a click handler, or the browser blocks the
 *  new tab as a popup. */
export function openWhatsApp(phone: string, text: string) {
  const n = waPhone(phone);
  if (!n) return false;
  window.open(`https://wa.me/${n}?text=${encodeURIComponent(text)}`, "_blank", "noopener");
  return true;
}

export type LedgerMessageKind = "sale" | "payment" | "return" | "cash_out" | "discount" | "balance";

const amt = (sym: string, n: number) =>
  `${sym} ${Math.abs(Number(n) || 0).toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;

export function balanceLine(sym: string, balance: number) {
  if (Math.abs(balance) < 0.005) return "Aap ka hisab barabar hai.";
  return balance > 0
    ? `Kul baqi (aap ke zimme): ${amt(sym, balance)}`
    : `Aap ka advance: ${amt(sym, balance)}`;
}

/** The message for one ledger entry, in Roman Urdu like the shops' own
 *  WhatsApp messages. `balance` is the customer's balance AFTER this entry
 *  (+ they owe, − advance). */
export function ledgerMessage(o: {
  kind: LedgerMessageKind;
  shopName: string;
  customerName: string;
  sym: string;
  amount?: number;
  paid?: number;
  ref?: string;
  date?: string | Date;
  balance: number;
}) {
  const day = o.date
    ? new Date(o.date).toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      })
    : "";
  const on = day ? `${day} ko ` : "";
  const a = amt(o.sym, o.amount ?? 0);
  const ref = o.ref ? ` (${o.ref})` : "";
  let body: string;
  switch (o.kind) {
    case "sale": {
      body = `${on}aap ke khaate me bill${ref} ${a} ka darj hua.`;
      if (o.paid && o.paid > 0) body += `\nWusool: ${amt(o.sym, o.paid)}`;
      break;
    }
    case "payment":
      body = `${on}aap ki payment ${a} wusool hui${ref}. Shukriya!`;
      break;
    case "return":
      body = `${on}wapas kiye gaye saman ke ${a} aap ke khaate me jama kiye gaye${ref}.`;
      break;
    case "cash_out":
      body = `${on}aap ko ${a} naqad diye gaye${ref}.`;
      break;
    case "discount":
      body = `${on}aap ke khaate me ${a} ki riayat (discount) di gayi.`;
      break;
    default:
      body = `Aap ke khaate ka taaza hisab:`;
  }
  return `Assalam o Alaikum ${o.customerName.trim()},\n${o.shopName}: ${body}\n${balanceLine(o.sym, o.balance)}`;
}
