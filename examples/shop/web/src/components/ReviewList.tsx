import { useReviews } from "../hooks/useReviews";

export function ReviewList() {
  const reviews = useReviews();
  return <div className="reviewlist" />;
}
