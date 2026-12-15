import { useState } from "react";
import { total } from "@shop/core/math";

export function Checkout() {
  const [items] = useState<number[]>([]);
  return <p>{total(items)}</p>;
}
