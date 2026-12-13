import { api } from "../lib/api";

export function useProducts() {
  const listProducts = (body?: unknown) => api(`/api/products`, { method: "GET" });
  const searchProducts = (q: string) => api(`/api/products/search?q=${q}`, { method: "GET" });
  const getProduct = (id: string) => api(`/api/products/${id}`, { method: "GET" });
  const categories = (body?: unknown) => api(`/api/products/categories`, { method: "GET" });
  return { listProducts, searchProducts, getProduct, categories };
}
