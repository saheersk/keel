export async function handleOrders(consumer, channel) {
  await consumer.subscribe({topic: "shop.public.orders"});
  channel.sendToQueue("invoices", Buffer.from("ready"));
}
export function issueInvoice(channel) {
  channel.consume("invoices", processInvoice);
}
export function loadOrders() {
  return trpc.orders.listOrders.query();
}
