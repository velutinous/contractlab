#!/usr/bin/env node
// Synthetic Orders service for the ContractLab demo. In-memory, no real data.
//   node server.mjs --flavour v1|v2|v2-fixed --port 4010
// POST /orders needs "Authorization: Bearer $DEMO_TOKEN" (any value you set).

import http from 'node:http';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { flavour: { type: 'string', default: 'v1' }, port: { type: 'string', default: '4010' }, host: { type: 'string', default: '127.0.0.1' } } });
const flavour = values.flavour;
if (!['v1', 'v2', 'v2-fixed'].includes(flavour)) throw new Error(`Unknown flavour ${flavour}`);

const money = (amount) => ({ amount, currency: 'GBP' });
const orders = [
  { id: 'ord_1001', status: 'paid', total: money(4599), customer: { id: 'cus_1', email: 'ada@example.test' }, createdAt: '2026-11-02T09:15:00Z' },
  { id: 'ord_1002', status: 'pending', total: money(1250), customer: { id: 'cus_2', email: 'grace@example.test' }, createdAt: '2026-11-03T10:00:00Z' },
  // The order at the centre of the demo: £30 of £80 was refunded.
  { id: 'ord_1003', status: 'paid', total: money(8000), customer: { id: 'cus_3', email: 'alan@example.test' }, createdAt: '2026-11-04T16:42:00Z', partialRefund: 3000 },
  { id: 'ord_1004', status: 'refunded', total: money(999), customer: { id: 'cus_1', email: 'ada@example.test' }, createdAt: '2026-11-05T08:01:00Z' },
];

function present(o) {
  const { partialRefund, ...rest } = o;
  if (!partialRefund) return rest;
  if (flavour === 'v1') return rest; // v1 has no way to say "partially refunded"
  if (flavour === 'v2') return { ...rest, status: 'partially_refunded', refundedAmount: money(partialRefund) };
  return { ...rest, refund: { state: 'partial', amount: money(partialRefund) } }; // v2-fixed
}

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type });
  res.end(JSON.stringify(body));
}
const problem = (res, status, title) => send(res, status, { title, status }, 'application/problem+json');

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/orders') {
    const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return problem(res, 400, 'limit must be 1-100');
    const status = url.searchParams.get('status');
    let items = orders.map(present);
    if (status) items = items.filter((o) => o.status === status);
    return send(res, 200, { items: items.slice(0, limit), nextCursor: null });
  }
  const m = /^\/orders\/([^/]+)$/.exec(url.pathname);
  if (req.method === 'GET' && m) {
    const o = orders.find((x) => x.id === decodeURIComponent(m[1]));
    return o ? send(res, 200, present(o)) : problem(res, 404, 'Order not found');
  }
  if (req.method === 'POST' && url.pathname === '/orders') {
    const token = process.env.DEMO_TOKEN;
    if (!token || req.headers.authorization !== `Bearer ${token}`) return problem(res, 401, 'Unauthorized');
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 65536) req.destroy(); });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw); } catch { return problem(res, 400, 'Invalid JSON'); }
      if (typeof body.customerId !== 'string' || !Array.isArray(body.lines) || !body.lines.length) return problem(res, 400, 'Invalid order');
      const o = { id: `ord_${1001 + orders.length}`, status: 'pending', total: money(100 * body.lines.length), customer: { id: body.customerId, email: 'new@example.test' }, createdAt: new Date().toISOString() };
      orders.push(o);
      send(res, 201, present(o));
    });
    return;
  }
  problem(res, 404, 'Not found');
});

server.listen(Number(values.port), values.host, () => {
  const { port } = server.address();
  process.stdout.write(`orders-service ${flavour} listening on http://${values.host}:${port}\n`);
});
const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
