import { api } from "../lib/api";

export function useAuth() {
  const login = (body?: unknown) => api(`/api/auth/login`, { method: "POST", body: JSON.stringify(body) });
  const logout = (body?: unknown) => api(`/api/auth/logout`, { method: "POST", body: JSON.stringify(body) });
  const signup = (body?: unknown) => api(`/api/auth/signup`, { method: "POST", body: JSON.stringify(body) });
  const me = (body?: unknown) => api(`/api/account`, { method: "GET" });
  return { login, logout, signup, me };
}
