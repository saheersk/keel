import { api } from "./api";

export function useOrders() {
  return api.get("/api/orders");
}

export function placeOrder() {
  return api.post("/api/orders", {});
}

export function archiveOrder(id: number) {
  return api.post(`/api/orders/${id}/archive`, {});
}
