-- Online store: customers browse a shop's available products at
-- tillix.co/shop/<shop_code> and place cash-on-delivery orders. The shop
-- sees each order pop up, moves it through a status chain
-- (new → accepted → packing → out_for_delivery → delivered, or cancelled)
-- and bills it in POS like any other sale.
--
-- Customers never touch these tables directly: anon only gets the three
-- SECURITY DEFINER functions at the bottom, which expose just the shops that
-- switched their store on, price every order from the database (never from
-- the client), and rate-limit order placement.

-- ---------------------------------------------------------------------------
-- Per-shop store settings
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.online_store_settings (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  min_order numeric NOT NULL DEFAULT 0 CHECK (min_order >= 0),
  delivery_charge numeric NOT NULL DEFAULT 0 CHECK (delivery_charge >= 0),
  delivery_note text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.online_store_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS online_store_settings_select ON public.online_store_settings;
CREATE POLICY online_store_settings_select ON public.online_store_settings
  FOR SELECT TO authenticated USING (tenant_id = (SELECT public.current_tenant_id()));
DROP POLICY IF EXISTS online_store_settings_insert ON public.online_store_settings;
CREATE POLICY online_store_settings_insert ON public.online_store_settings
  FOR INSERT TO authenticated WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
DROP POLICY IF EXISTS online_store_settings_update ON public.online_store_settings;
CREATE POLICY online_store_settings_update ON public.online_store_settings
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));

-- ---------------------------------------------------------------------------
-- Orders
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.online_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  order_no text NOT NULL,
  -- Unguessable handle for the customer's "track my order" page.
  token uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  customer_name text NOT NULL,
  phone text NOT NULL,
  address text NOT NULL,
  note text,
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'accepted', 'packing', 'out_for_delivery', 'delivered', 'cancelled')),
  subtotal numeric NOT NULL DEFAULT 0,
  delivery_charge numeric NOT NULL DEFAULT 0,
  total numeric NOT NULL DEFAULT 0,
  sale_id uuid REFERENCES public.sales(id) ON DELETE SET NULL,
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, order_no)
);
CREATE INDEX IF NOT EXISTS online_orders_tenant_created_idx ON public.online_orders (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS online_orders_tenant_status_idx ON public.online_orders (tenant_id, status);
CREATE INDEX IF NOT EXISTS online_orders_phone_idx ON public.online_orders (tenant_id, phone, created_at DESC);

CREATE TABLE IF NOT EXISTS public.online_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.online_orders(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  name text NOT NULL,
  unit text,
  qty numeric NOT NULL CHECK (qty > 0),
  price numeric NOT NULL CHECK (price >= 0),
  line_total numeric NOT NULL
);
CREATE INDEX IF NOT EXISTS online_order_items_order_idx ON public.online_order_items (order_id);

ALTER TABLE public.online_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.online_order_items ENABLE ROW LEVEL SECURITY;

-- Shop staff read their orders and move them along the status chain. No
-- client INSERT/DELETE policies: orders are only created by place_online_order.
DROP POLICY IF EXISTS online_orders_select ON public.online_orders;
CREATE POLICY online_orders_select ON public.online_orders
  FOR SELECT TO authenticated USING (tenant_id = (SELECT public.current_tenant_id()));
DROP POLICY IF EXISTS online_orders_update ON public.online_orders;
CREATE POLICY online_orders_update ON public.online_orders
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
DROP POLICY IF EXISTS online_order_items_select ON public.online_order_items;
CREATE POLICY online_order_items_select ON public.online_order_items
  FOR SELECT TO authenticated USING (tenant_id = (SELECT public.current_tenant_id()));

-- Staff may only change the workflow fields; prices, items and the customer's
-- details stay exactly as the customer placed them.
CREATE OR REPLACE FUNCTION public.online_orders_guard_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.order_no <> OLD.order_no OR NEW.token <> OLD.token
     OR NEW.subtotal <> OLD.subtotal OR NEW.delivery_charge <> OLD.delivery_charge OR NEW.total <> OLD.total
     OR NEW.customer_name <> OLD.customer_name OR NEW.phone <> OLD.phone OR NEW.address <> OLD.address
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Only the status of an online order can be changed';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.status_changed_at := now();
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_online_orders_guard_update ON public.online_orders;
CREATE TRIGGER trg_online_orders_guard_update BEFORE UPDATE ON public.online_orders
  FOR EACH ROW EXECUTE FUNCTION public.online_orders_guard_update();

-- New orders pop up on every open till.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'online_orders') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.online_orders;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Public functions (anon)
-- ---------------------------------------------------------------------------

-- The store front: shop details + products that are active, priced and in
-- stock. NULL when the code is unknown, the shop isn't active, or its store
-- is switched off — the page shows "store not available" for all three.
CREATE OR REPLACE FUNCTION public.get_online_store(p_code text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_tenant public.tenants%ROWTYPE;
  v_cfg public.online_store_settings%ROWTYPE;
  v_shop jsonb;
  v_products jsonb;
BEGIN
  SELECT * INTO v_tenant FROM public.tenants
   WHERE shop_code = btrim(p_code) AND status = 'active' LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v_cfg FROM public.online_store_settings WHERE tenant_id = v_tenant.id;
  IF NOT FOUND OR NOT v_cfg.enabled THEN RETURN NULL; END IF;

  SELECT jsonb_build_object(
           'code', v_tenant.shop_code,
           'name', COALESCE(NULLIF(btrim(s.store_name), ''), v_tenant.name),
           'phone', s.phone,
           'address', s.address,
           'logo_url', s.logo_url,
           'currency_symbol', COALESCE(NULLIF(s.currency_symbol, ''), 'Rs.'),
           'min_order', v_cfg.min_order,
           'delivery_charge', v_cfg.delivery_charge,
           'delivery_note', v_cfg.delivery_note)
    INTO v_shop
    FROM (SELECT 1) one
    LEFT JOIN public.store_settings s ON s.tenant_id = v_tenant.id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', p.id, 'name', p.name, 'category', p.category, 'unit', p.unit, 'price', p.sell_price)
           ORDER BY p.category NULLS LAST, p.name), '[]'::jsonb)
    INTO v_products
    FROM (
      SELECT id, name, category, unit, sell_price FROM public.products
       WHERE tenant_id = v_tenant.id AND is_active IS NOT FALSE
         AND sell_price > 0
         AND (COALESCE(stock, 0) > 0 OR allow_negative_stock IS TRUE)
       ORDER BY category NULLS LAST, name
       LIMIT 5000
    ) p;

  RETURN jsonb_build_object('shop', v_shop, 'products', v_products);
END $$;

-- Place a cash-on-delivery order. p_items: [{"product_id": uuid, "qty": n}].
-- Prices come from the products table at this moment, never from the client.
CREATE OR REPLACE FUNCTION public.place_online_order(
  p_code text, p_name text, p_phone text, p_address text, p_note text, p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_tenant public.tenants%ROWTYPE;
  v_cfg public.online_store_settings%ROWTYPE;
  v_name text := left(btrim(COALESCE(p_name, '')), 80);
  v_phone text := regexp_replace(COALESCE(p_phone, ''), '[^0-9+]', '', 'g');
  v_address text := left(btrim(COALESCE(p_address, '')), 300);
  v_note text := NULLIF(left(btrim(COALESCE(p_note, '')), 500), '');
  v_subtotal numeric := 0;
  v_count int;
  v_seq int;
  v_order_id uuid;
  v_order_no text;
  v_token uuid;
  r record;
BEGIN
  SELECT * INTO v_tenant FROM public.tenants WHERE shop_code = btrim(p_code) AND status = 'active' LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'This store is not available'; END IF;
  SELECT * INTO v_cfg FROM public.online_store_settings WHERE tenant_id = v_tenant.id;
  IF NOT FOUND OR NOT v_cfg.enabled THEN RAISE EXCEPTION 'This store is not taking online orders right now'; END IF;

  IF length(v_name) < 2 THEN RAISE EXCEPTION 'Please enter your name'; END IF;
  IF length(regexp_replace(v_phone, '[^0-9]', '', 'g')) NOT BETWEEN 10 AND 15 THEN RAISE EXCEPTION 'Please enter a valid phone number'; END IF;
  IF length(v_address) < 5 THEN RAISE EXCEPTION 'Please enter your delivery address'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Your cart is empty';
  END IF;
  IF jsonb_array_length(p_items) > 100 THEN RAISE EXCEPTION 'Too many items in one order'; END IF;
  -- Validate every line on its own, before lines for the same product are
  -- summed (otherwise -5 and +6 would add up to a "valid" 1).
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) e
     WHERE jsonb_typeof(e) <> 'object'
        OR COALESCE(e->>'product_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        OR jsonb_typeof(e->'qty') <> 'number'
        OR (e->>'qty')::numeric <= 0 OR (e->>'qty')::numeric > 1000
  ) THEN
    RAISE EXCEPTION 'Invalid item in cart. Please refresh the page.';
  END IF;

  -- One order at a time per shop for numbering; also serialises the limits below.
  PERFORM pg_advisory_xact_lock(hashtext('online_order:' || v_tenant.id::text));

  -- Flood protection: a phone number can place 3 orders per 10 minutes, and
  -- a shop holds at most 200 orders nobody has looked at yet.
  SELECT count(*) INTO v_count FROM public.online_orders
   WHERE tenant_id = v_tenant.id AND phone = v_phone AND created_at > now() - interval '10 minutes';
  IF v_count >= 3 THEN RAISE EXCEPTION 'Too many orders from this number. Please wait a few minutes.'; END IF;
  SELECT count(*) INTO v_count FROM public.online_orders WHERE tenant_id = v_tenant.id AND status = 'new';
  IF v_count >= 200 THEN RAISE EXCEPTION 'The store is busy. Please call the shop.'; END IF;

  CREATE TEMP TABLE IF NOT EXISTS _oo_lines (product_id uuid, name text, unit text, qty numeric, price numeric) ON COMMIT DROP;
  TRUNCATE _oo_lines;
  INSERT INTO _oo_lines (product_id, name, unit, qty, price)
  SELECT p.id, p.name, p.unit, x.qty, p.sell_price
    FROM (
      SELECT (e->>'product_id')::uuid AS product_id, sum((e->>'qty')::numeric) AS qty
        FROM jsonb_array_elements(p_items) e
       GROUP BY 1
    ) x
    JOIN public.products p ON p.id = x.product_id AND p.tenant_id = v_tenant.id
   WHERE p.is_active IS NOT FALSE AND p.sell_price > 0;

  IF (SELECT count(*) FROM _oo_lines) <> (SELECT count(DISTINCT (e->>'product_id')) FROM jsonb_array_elements(p_items) e) THEN
    RAISE EXCEPTION 'Some items are no longer available. Please refresh the page.';
  END IF;
  FOR r IN SELECT * FROM _oo_lines LOOP
    IF r.qty IS NULL OR r.qty <= 0 OR r.qty > 1000 THEN RAISE EXCEPTION 'Invalid quantity for %', r.name; END IF;
    v_subtotal := v_subtotal + round(r.qty * r.price, 2);
  END LOOP;
  IF v_subtotal < v_cfg.min_order THEN
    RAISE EXCEPTION 'Minimum order is %', v_cfg.min_order;
  END IF;

  SELECT COALESCE(max(NULLIF(regexp_replace(order_no, '^.*-', ''), '')::int), 1000) + 1 INTO v_seq
    FROM public.online_orders WHERE tenant_id = v_tenant.id AND order_no ~ '-[0-9]+$';
  v_order_no := 'W-' || COALESCE(v_tenant.shop_code, '0') || '-' || v_seq;

  INSERT INTO public.online_orders (tenant_id, order_no, customer_name, phone, address, note, subtotal, delivery_charge, total)
  VALUES (v_tenant.id, v_order_no, v_name, v_phone, v_address, v_note, v_subtotal, v_cfg.delivery_charge, v_subtotal + v_cfg.delivery_charge)
  RETURNING id, token INTO v_order_id, v_token;

  INSERT INTO public.online_order_items (order_id, tenant_id, product_id, name, unit, qty, price, line_total)
  SELECT v_order_id, v_tenant.id, product_id, name, unit, qty, price, round(qty * price, 2) FROM _oo_lines;

  RETURN jsonb_build_object('order_no', v_order_no, 'token', v_token, 'total', v_subtotal + v_cfg.delivery_charge);
END $$;

-- The customer's order tracking page.
CREATE OR REPLACE FUNCTION public.get_online_order(p_token uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'order_no', o.order_no, 'status', o.status, 'status_changed_at', o.status_changed_at,
    'created_at', o.created_at, 'customer_name', o.customer_name, 'address', o.address,
    'subtotal', o.subtotal, 'delivery_charge', o.delivery_charge, 'total', o.total,
    'shop', jsonb_build_object(
      'code', t.shop_code,
      'name', COALESCE(NULLIF(btrim(s.store_name), ''), t.name),
      'phone', s.phone,
      'currency_symbol', COALESCE(NULLIF(s.currency_symbol, ''), 'Rs.')),
    'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', i.name, 'unit', i.unit, 'qty', i.qty, 'price', i.price, 'line_total', i.line_total) ORDER BY i.name)
                         FROM public.online_order_items i WHERE i.order_id = o.id), '[]'::jsonb))
  FROM public.online_orders o
  JOIN public.tenants t ON t.id = o.tenant_id
  LEFT JOIN public.store_settings s ON s.tenant_id = o.tenant_id
  WHERE o.token = p_token;
$$;

REVOKE ALL ON FUNCTION public.get_online_store(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.place_online_order(text, text, text, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_online_order(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_online_store(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_online_order(text, text, text, text, text, jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_online_order(uuid) TO anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON public.online_store_settings TO authenticated;
GRANT SELECT, UPDATE ON public.online_orders TO authenticated;
GRANT SELECT ON public.online_order_items TO authenticated;
