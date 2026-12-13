import { OrderList } from "../components/OrderList";
import { archiveOrder, placeOrder } from "../lib/useOrders";

export default function Orders() {
  return (
    <main>
      <OrderList />
      <button onClick={() => placeOrder()}>Order again</button>
      <button onClick={() => archiveOrder(1)}>Archive</button>
    </main>
  );
}
