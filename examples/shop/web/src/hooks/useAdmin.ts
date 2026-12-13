import { api } from "../lib/api";

export function useAdmin() {
  const allOrders = (body?: unknown) => api(`/api/admin/orders`, { method: "GET" });
  const lowStock = (body?: unknown) => api(`/api/admin/low-stock`, { method: "GET" });
  const ship = (id: string) => api(`/api/shipping/${id}/ship`, { method: "POST" });
  const refund = (id: string) => api(`/api/payments/${id}/refund`, { method: "POST" });
  return { allOrders, lowStock, ship, refund };
}
