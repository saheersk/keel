import sumBy from "lodash/sumBy";

export function total(items: number[]) {
  return sumBy(items, (x) => x);
}
