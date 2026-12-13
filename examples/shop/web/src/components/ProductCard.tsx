import { useCart } from "../hooks/useCart";

export function ProductCard() {
  const cart = useCart();
  return <div className="productcard" />;
}
