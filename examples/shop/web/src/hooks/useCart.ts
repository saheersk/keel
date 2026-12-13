import { api } from "../lib/api";

export function useCart() {
  const getCart = (body?: unknown) => api(`/api/cart`, { method: "GET" });
  const addItem = (body?: unknown) => api(`/api/cart/items`, { method: "POST", body: JSON.stringify(body) });
  const removeItem = (id: string) => api(`/api/cart/items/${id}`, { method: "DELETE" });
  const applyCoupon = (body?: unknown) => api(`/api/cart/coupon`, { method: "POST", body: JSON.stringify(body) });
  return { getCart, addItem, removeItem, applyCoupon };
}
