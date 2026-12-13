import { useOrders } from "../lib/useOrders";

export function OrderList() {
  const orders = useOrders();
  return <ul>{orders.map((o: { id: number }) => <li key={o.id}>{o.id}</li>)}</ul>;
}
