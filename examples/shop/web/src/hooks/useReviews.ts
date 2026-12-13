import { api } from "../lib/api";

export function useReviews() {
  const productReviews = (id: string) => api(`/api/reviews/${id}`, { method: "GET" });
  const postReview = (body?: unknown) => api(`/api/reviews`, { method: "POST", body: JSON.stringify(body) });
  const wishlist = (body?: unknown) => api(`/api/wishlist`, { method: "GET" });
  return { productReviews, postReview, wishlist };
}
