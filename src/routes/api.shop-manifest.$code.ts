// GET /api/shop-manifest/<code> — web-app manifest for a shop's online
// store, so a customer's "Add to Home screen" installs that shop's store
// (opening /shop/<code>) instead of the Tillix POS.
import { createFileRoute } from "@tanstack/react-router";
import { anonClient } from "@/lib/offline-license.server";

export const Route = createFileRoute("/api/shop-manifest/$code")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const code = String(params.code ?? "").slice(0, 20);
        let name = "Order online";
        try {
          const { data } = await anonClient().rpc(
            "get_online_store" as any,
            { p_code: code } as any,
          );
          const n = (data as any)?.shop?.name;
          if (typeof n === "string" && n.trim()) name = n.trim().slice(0, 60);
        } catch {
          /* fall back to the generic name */
        }
        const start = `/shop/${encodeURIComponent(code)}`;
        const manifest = {
          name,
          short_name: name.length > 12 ? name.slice(0, 12).trim() : name,
          start_url: start,
          scope: start,
          display: "standalone",
          background_color: "#ffffff",
          theme_color: "#059669",
          icons: [
            { src: "/favicon.png", sizes: "512x512", type: "image/png", purpose: "any" },
            { src: "/favicon.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        };
        return new Response(JSON.stringify(manifest), {
          headers: {
            "Content-Type": "application/manifest+json",
            "Cache-Control": "public, max-age=3600",
          },
        });
      },
    },
  },
});
