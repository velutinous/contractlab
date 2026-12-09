#!/usr/bin/env node
// The consumer in the demo: a billing dashboard that renders a revenue table.
// It was written against Orders API 1.4.0 and handles exactly the statuses that
// contract lists. That is reasonable code; it is also why a "small" enum change
// breaks it.
//   node billing-dashboard.mjs http://127.0.0.1:4010

const base = process.argv[2] ?? 'http://127.0.0.1:4010';

function label(status) {
  switch (status) {
    case 'pending': return 'Awaiting payment';
    case 'paid': return 'Paid';
    case 'refunded': return 'Refunded';
    case 'cancelled': return 'Cancelled';
    default: throw new Error(`Unknown order status "${status}"`);
  }
}

const res = await fetch(`${base}/orders?limit=50`);
if (res.status !== 200) throw new Error(`Orders API returned ${res.status}`);
const { items } = await res.json();
let revenue = 0;
for (const o of items) {
  const row = `${o.id}  ${label(o.status).padEnd(17)} ${(o.total.amount / 100).toFixed(2).padStart(8)} ${o.total.currency}`;
  if (o.status === 'paid') revenue += o.total.amount;
  console.log(row);
}
console.log(`Revenue: ${(revenue / 100).toFixed(2)} GBP`);
