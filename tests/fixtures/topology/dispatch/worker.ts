export async function handleOrders(kafka, channel) {
  const reader = kafka.consumer({ groupId: "dispatch" });
  await reader.subscribe({topic: "shop.public.orders"});
  channel.sendToQueue("invoices", Buffer.from("ready"));
}
export function issueInvoice(channel) {
  channel.consume("invoices", processInvoice);
}
export function loadOrders() {
  return trpc.orders.listOrders.query();
}
