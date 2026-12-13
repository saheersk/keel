import { useOrders } from "../hooks/useOrders";
import { useCart } from "../hooks/useCart";

export function CheckoutForm() {
  const orders = useOrders();
  const cart = useCart();
  return <div className="checkoutform" />;
}
