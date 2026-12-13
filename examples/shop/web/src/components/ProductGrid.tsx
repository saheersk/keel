import { useProducts } from "../hooks/useProducts";

export function ProductGrid() {
  const products = useProducts();
  return <div className="productgrid" />;
}
