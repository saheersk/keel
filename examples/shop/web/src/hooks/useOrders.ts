import { api } from "../lib/api";

export function useOrders() {
  const listOrders = (body?: unknown) => api(`/api/orders`, { method: "GET" });
  const checkout = (body?: unknown) => api(`/api/orders/checkout`, { method: "POST", body: JSON.stringify(body) });
  const getOrder = (id: string) => api(`/api/orders/${id}`, { method: "GET" });
  const cancelOrder = (id: string) => api(`/api/orders/${id}/cancel`, { method: "POST" });
  const trackOrder = (id: string) => api(`/api/shipping/${id}`, { method: "GET" });
  return { listOrders, checkout, getOrder, cancelOrder, trackOrder };
}
