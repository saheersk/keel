import { useOrders } from "../hooks/useOrders";

export function OrderRow() {
  const orders = useOrders();
  return <div className="orderrow" />;
}
