import React from "react";
import { sum } from "lodash";
import { total } from "@shop/core";
import { Button } from "@/components/Button";

export function Cart({ items }: { items: number[] }) {
  return <Button>{total(items) + sum(items)}</Button>;
}
