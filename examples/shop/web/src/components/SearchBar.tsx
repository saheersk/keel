import { useProducts } from "../hooks/useProducts";

export function SearchBar() {
  const products = useProducts();
  return <div className="searchbar" />;
}
