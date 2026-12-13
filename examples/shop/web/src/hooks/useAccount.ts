import { api } from "../lib/api";

export function useAccount() {
  const addresses = (body?: unknown) => api(`/api/account/addresses`, { method: "GET" });
  const addAddress = (body?: unknown) => api(`/api/account/addresses`, { method: "POST", body: JSON.stringify(body) });
  const deleteAccount = (body?: unknown) => api(`/api/account`, { method: "DELETE" });
  return { addresses, addAddress, deleteAccount };
}
