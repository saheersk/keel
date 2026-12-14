CREATE INDEX orders_customer ON public.orders (customer_id);
ALTER TABLE public.orders ADD COLUMN legacy_code text;
CREATE TABLE public.refunds (
  id bigint PRIMARY KEY,
  order_id bigint UNIQUE REFERENCES public.orders(id)
);
CREATE TABLE public.payments (
  id bigint PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES public.orders(id)
);
CREATE TABLE public.audit_log (id bigint PRIMARY KEY);
