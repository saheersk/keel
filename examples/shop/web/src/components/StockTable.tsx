import { useAdmin } from "../hooks/useAdmin";

export function StockTable() {
  const admin = useAdmin();
  return <div className="stocktable" />;
}
