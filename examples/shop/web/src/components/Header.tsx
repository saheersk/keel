import { useAuth } from "../hooks/useAuth";
import { useCart } from "../hooks/useCart";

export function Header() {
  const auth = useAuth();
  const cart = useCart();
  return <div className="header" />;
}
