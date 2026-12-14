CREATE TABLE public.customers (
  id bigint PRIMARY KEY,
  name text NOT NULL
);
CREATE TABLE public.orders (
  id bigint PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES public.customers(id),
  total numeric(12,2),
  status text
);
CREATE TABLE public.items (
  order_id bigint REFERENCES public.orders(id),
  sku text,
  PRIMARY KEY (order_id,sku)
);
SELECT o.id FROM public.orders o JOIN public.customers c ON c.id=o.customer_id FOR UPDATE OF o;
