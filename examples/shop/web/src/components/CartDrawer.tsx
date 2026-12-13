import { useCart } from "../hooks/useCart";

export function CartDrawer() {
  const cart = useCart();
  return <div className="cartdrawer" />;
}
