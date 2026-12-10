// Sends a prepared WhatsApp message to a customer. When the customer has no
// (valid) phone saved, asks for it once, saves it on the customer, and then
// opens WhatsApp — so the next message goes straight through.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { openWhatsApp, waPhone } from "@/lib/whatsapp";

type Customer = { id: string; name: string; phone?: string | null };

/** `send(customer, text)` must be called from a click. Render `dialog` once. */
export function useCustomerWhatsApp() {
  const qc = useQueryClient();
  const [pending, setPending] = useState<{ customer: Customer; text: string } | null>(null);
  const [phone, setPhone] = useState("");

  const send = (customer: Customer, text: string) => {
    if (customer.phone && openWhatsApp(customer.phone, text)) return;
    setPhone(customer.phone ?? "");
    setPending({ customer, text });
  };

  const saveAndOpen = () => {
    if (!pending) return;
    if (!waPhone(phone)) {
      toast.error("Enter a valid mobile number, e.g. 0300 1234567");
      return;
    }
    // Open first, while we're still inside the click — the save can follow.
    openWhatsApp(phone, pending.text);
    const { customer } = pending;
    setPending(null);
    void supabase
      .from("customers")
      .update({ phone: phone.trim() })
      .eq("id", customer.id)
      .then(({ error }) => {
        if (error) toast.error(`Phone not saved: ${error.message}`);
        else {
          toast.success(`Phone saved for ${customer.name}`);
          void qc.invalidateQueries({ queryKey: ["customers"] });
          void qc.invalidateQueries({ queryKey: ["customer", customer.id] });
        }
      });
  };

  const dialog = (
    <Dialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{pending?.customer.name}: mobile number</DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          <Label>WhatsApp number</Label>
          <Input
            autoFocus
            inputMode="tel"
            placeholder="0300 1234567"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveAndOpen();
            }}
          />
          <p className="text-xs text-muted-foreground">
            Saved on this customer, so next time WhatsApp opens directly.
          </p>
          {pending && (
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">
              {pending.text}
            </pre>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setPending(null)}>
            Cancel
          </Button>
          <Button onClick={saveAndOpen}>
            <MessageCircle className="mr-1 h-4 w-4" /> Save & open WhatsApp
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { send, dialog };
}
