import { Header } from "../components/Header";
import { StockTable } from "../components/StockTable";
import { OrderRow } from "../components/OrderRow";

export default function AdminPage() {
  return <main><Header /><StockTable /><OrderRow /></main>;
}
