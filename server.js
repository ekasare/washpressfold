// Wash Press and Fold Laundromat - drop-off orders + Mobile Money payments (Paystack, GHS)
// Zero dependencies. Run: node server.js   (Node 18+)
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";
const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || ""; // sk_test_... or sk_live_...
const ADMIN_PIN = process.env.ADMIN_PIN || (IS_PROD ? "" : "1234");
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const NO_KEY = !PAYSTACK_SECRET_KEY;
const DEMO = NO_KEY && !IS_PROD; // simulated payments only on your own computer, never online

if (IS_PROD && ADMIN_PIN.length < 6) {
  console.error("ADMIN_PIN must be set to at least 6 characters when running online (NODE_ENV=production).");
  process.exit(1);
}

// Lock out an IP for 15 minutes after 8 wrong staff PINs
const pinFails = new Map();
function clientIp(req) {
  return String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "";
}
function pinLocked(ip) {
  const f = pinFails.get(ip);
  if (!f) return false;
  if (Date.now() - f.first > 15 * 60 * 1000) { pinFails.delete(ip); return false; }
  return f.count >= 8;
}
function pinFailed(ip) {
  const f = pinFails.get(ip);
  if (!f || Date.now() - f.first > 15 * 60 * 1000) pinFails.set(ip, { count: 1, first: Date.now() });
  else f.count++;
}

const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "data", "orders.json");

// Price list in GH₵ per item (wash and fold). Staff count items at drop-off.
const SHIRTS = "Shirts & tops", TROUSERS = "Trousers", DRESSES = "Dresses & traditional wear", BEDDING = "Bedding";
const SERVICES = {
  white_dress_shirt: { group: SHIRTS, name: "White Dress Shirt", unit: "piece", price: 13 },
  colour_shirt: { group: SHIRTS, name: "Colour Shirt (Dress)", unit: "piece", price: 12 },
  polo: { group: SHIRTS, name: "Lacoste / Polo Shirt", unit: "piece", price: 11 },
  tshirt: { group: SHIRTS, name: "T-Shirt and Round Neck", unit: "piece", price: 8 },
  wax_shirt: { group: SHIRTS, name: "Wax Print Shirt", unit: "piece", price: 12 },
  white_jumper: { group: SHIRTS, name: "White Jumper", unit: "piece", price: 25 },
  colour_jumper: { group: SHIRTS, name: "Colour Jumper", unit: "piece", price: 22 },
  jeans_khaki_trousers: { group: TROUSERS, name: "Jeans / Khaki Trousers", unit: "piece", price: 18 },
  trousers_jeans: { group: TROUSERS, name: "Trousers and Jeans Pants", unit: "piece", price: 18 },
  jeans_khaki: { group: TROUSERS, name: "Jeans / Khaki", unit: "piece", price: 14 },
  kaba_slit: { group: DRESSES, name: "Black and White Kaba and Slit", unit: "piece", price: 26 },
  kente_bw: { group: DRESSES, name: "Kente Black and White", unit: "piece", price: 50 },
  kente_colour: { group: DRESSES, name: "Kente Colour", unit: "piece", price: 50 },
  wax_dress: { group: DRESSES, name: "Wax Print Dress", unit: "piece", price: 20 },
  kaftan_white: { group: DRESSES, name: "Kaftan White", unit: "piece", price: 15 },
  kaftan_coloured: { group: DRESSES, name: "Kaftan Coloured", unit: "piece", price: 14 },
  dress_short: { group: DRESSES, name: "Ladies Dress (Short)", unit: "piece", price: 22 },
  dress_long: { group: DRESSES, name: "Ladies Dress (Long)", unit: "piece", price: 25 },
  duvet_case: { group: BEDDING, name: "Duvet Big and Case", unit: "piece", price: 90 },
  duvet_case_sheet: { group: BEDDING, name: "Duvet Big, Case + Sheet", unit: "set", price: 90 },
  duvet_white: { group: BEDDING, name: "Duvet Big White Cream", unit: "piece", price: 100 },
  duvet_mix: { group: BEDDING, name: "Duvet Mix-Colour (Big Size)", unit: "piece", price: 90 },
  sheet_king: { group: BEDDING, name: "Bed Sheet King Size", unit: "piece", price: 30 },
  sheet_queen: { group: BEDDING, name: "Bed Sheet Queen Size", unit: "piece", price: 25 },
};
// Optional add-on: ironing/pressing of washed clothes, charged per piece on top of the wash.
const IRONING = { name: "Ironing (optional add-on)", unit: "piece", price: 5 };

function cleanItems(list) {
  return Array.isArray(list)
    ? list.filter(i => SERVICES[i.service] && Math.floor(Number(i.qty)) > 0)
        .map(i => ({ service: i.service, qty: Math.min(1000, Math.floor(Number(i.qty))) }))
    : [];
}
const EXPRESS_MULTIPLIER = 1.5; // same-day, applies to the whole order
const STATUSES = ["booked", "received", "washing", "ready", "collected", "cancelled"];

// ---------- storage ----------
function loadOrders() {
  let orders;
  try { orders = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); } catch { return []; }
  for (const o of orders) { // upgrade older records
    if (o.amountPaid === undefined) o.amountPaid = o.paid && o.payment ? o.payment.amount : 0;
    if (!o.payments) o.payments = o.payment ? [o.payment] : [];
    if (o.ironingPieces === undefined) o.ironingPieces = 0;
    if (!o.history) o.history = [];
  }
  return orders;
}
function saveOrders(orders) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(orders, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}
function newCode(orders) {
  let code;
  do { code = "WPF-" + crypto.randomInt(1000, 99999); } while (orders.some(o => o.code === code));
  return code;
}

// ---------- helpers ----------
function normPhone(p) {
  const d = String(p || "").replace(/\D/g, "");
  if (d.startsWith("233")) return "0" + d.slice(3);
  return d;
}
function validPhone(p) { return /^0[2-5]\d{8}$/.test(p); } // Ghana mobile: 10 digits
function money(n) { return Math.round(Number(n) * 100) / 100; }
function pieces(n) { return Math.max(0, Math.min(1000, Math.floor(Number(n) || 0))); }

function estimate(items, ironingPieces, express) {
  let total = ironingPieces * IRONING.price;
  for (const it of items) {
    const s = SERVICES[it.service];
    if (s) total += s.price * Math.max(0, Number(it.qty) || 0);
  }
  return money(express ? total * EXPRESS_MULTIPLIER : total);
}

function balance(o) { return o.amountDue > 0 ? money(Math.max(0, o.amountDue - (o.amountPaid || 0))) : 0; }
function refreshPaid(o) { o.paid = o.amountDue > 0 && balance(o) === 0; }

function publicOrder(o) {
  const { history, pendingPay, ...rest } = o;
  return { ...rest, balance: balance(o) };
}

function send(res, status, body, headers = {}) {
  const isObj = typeof body === "object" && !Buffer.isBuffer(body);
  res.writeHead(status, { "Content-Type": isObj ? "application/json" : "text/plain", ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", c => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on("end", () => resolve(raw));
    req.on("error", reject);
  });
}
async function readJson(req) {
  const raw = await readBody(req);
  try { return { raw, json: raw ? JSON.parse(raw) : {} }; } catch { return { raw, json: null }; }
}
function isAdmin(req) {
  const pin = String(req.headers["x-admin-pin"] || "");
  return pin.length === ADMIN_PIN.length &&
    crypto.timingSafeEqual(Buffer.from(pin), Buffer.from(ADMIN_PIN));
}

async function paystack(method, p, body) {
  const r = await fetch("https://api.paystack.co" + p, {
    method,
    headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

// Record a payment once (references are unique; duplicates are ignored)
function recordPayment(orders, o, reference, amount, channel) {
  if (o.payments.some(p => p.reference === reference)) return;
  const at = new Date().toISOString();
  o.payments.push({ reference, amount: money(amount), channel, at });
  o.amountPaid = money((o.amountPaid || 0) + amount);
  o.payment = o.payments[o.payments.length - 1]; // latest, for display
  o.paidAt = at;
  if (o.pendingPay && o.pendingPay.ref === reference) delete o.pendingPay;
  refreshPaid(o);
  o.history.push({ at, event: `paid GH₵${money(amount)} via ${channel}` });
  saveOrders(orders);
}

async function verifyReference(reference) {
  const orders = loadOrders();
  const o = orders.find(x => (x.pendingPay && x.pendingPay.ref === reference) ||
    x.payments.some(p => p.reference === reference));
  if (!o) return { error: "Unknown payment reference" };
  if (!o.pendingPay || o.pendingPay.ref !== reference || NO_KEY) return { order: o };
  const v = await paystack("GET", "/transaction/verify/" + encodeURIComponent(reference));
  const d = v && v.data;
  if (v.status && d && d.status === "success" && d.currency === "GHS" &&
      d.amount === Math.round(o.pendingPay.amount * 100)) {
    recordPayment(orders, o, reference, d.amount / 100, d.channel || "paystack");
  }
  return { order: o };
}

// ---------- API ----------
async function api(req, res, url) {
  const p = url.pathname;

  if (p === "/api/config" && req.method === "GET") {
    return send(res, 200, { services: SERVICES, ironing: IRONING, expressMultiplier: EXPRESS_MULTIPLIER, demo: DEMO });
  }

  // Customer books a drop-off
  if (p === "/api/orders" && req.method === "POST") {
    const { json: b } = await readJson(req);
    if (!b) return send(res, 400, { error: "Invalid JSON" });
    const name = String(b.name || "").trim().slice(0, 80);
    const phone = normPhone(b.phone);
    const items = cleanItems(b.items);
    const ironingPieces = pieces(b.ironingPieces);
    if (!name) return send(res, 400, { error: "Please enter your name" });
    if (!validPhone(phone)) return send(res, 400, { error: "Enter a valid Ghana phone number, e.g. 024 123 4567" });
    if (!items.length) return send(res, 400, { error: "Add at least one item" });
    const orders = loadOrders();
    const now = new Date().toISOString();
    const o = {
      code: newCode(orders),
      name, phone,
      email: String(b.email || "").trim().slice(0, 120),
      items,
      ironingPieces,
      express: !!b.express,
      dropOffDate: String(b.dropOffDate || "").slice(0, 10),
      notes: String(b.notes || "").slice(0, 500),
      estimate: estimate(items, ironingPieces, !!b.express),
      amountDue: null, // confirmed by staff after counting items at drop-off
      amountPaid: 0,
      payments: [],
      status: "booked",
      paid: false,
      createdAt: now,
      history: [{ at: now, event: "booked online" + (ironingPieces ? `, ironing ${ironingPieces} pcs` : "") }],
    };
    orders.push(o);
    saveOrders(orders);
    return send(res, 201, publicOrder(o));
  }

  // Customer tracks an order (code + phone)
  if (p === "/api/track" && req.method === "GET") {
    const code = String(url.searchParams.get("code") || "").trim().toUpperCase();
    const phone = normPhone(url.searchParams.get("phone"));
    const o = loadOrders().find(x => x.code === code && x.phone === phone);
    if (!o) return send(res, 404, { error: "No order found for that code and phone number" });
    return send(res, 200, publicOrder(o));
  }

  // Customer pays the balance (first payment or extra, e.g. ironing added later)
  if (p === "/api/pay" && req.method === "POST") {
    const { json: b } = await readJson(req);
    if (!b) return send(res, 400, { error: "Invalid JSON" });
    const orders = loadOrders();
    const o = orders.find(x => x.code === String(b.code || "").toUpperCase() && x.phone === normPhone(b.phone));
    if (!o) return send(res, 404, { error: "Order not found" });
    if (!(o.amountDue > 0)) return send(res, 400, { error: "We confirm your final price after counting your items at drop-off" });
    const amount = balance(o);
    if (!(amount > 0)) return send(res, 400, { error: "Nothing to pay. This order is fully paid" });
    if (NO_KEY && !DEMO) return send(res, 503, { error: "Online payment isn't available yet. Please pay with MoMo or cash at the counter." });
    const reference = `${o.code}-${Date.now()}`;
    o.pendingPay = { ref: reference, amount };
    saveOrders(orders);
    if (DEMO) {
      return send(res, 200, { url: `${PUBLIC_URL}/order.html?ref=${encodeURIComponent(reference)}&demo=1`, demo: true });
    }
    const email = o.email || `${o.phone}@customers.washpressfold.com`; // Paystack requires an email
    const r = await paystack("POST", "/transaction/initialize", {
      email,
      amount: Math.round(amount * 100), // pesewas
      currency: "GHS",
      reference,
      callback_url: `${PUBLIC_URL}/order.html?ref=${encodeURIComponent(reference)}`,
      channels: ["mobile_money", "card"],
      metadata: { order_code: o.code, phone: o.phone, name: o.name },
    });
    if (!r.status) return send(res, 502, { error: r.message || "Payment provider error" });
    return send(res, 200, { url: r.data.authorization_url });
  }

  // Return from Paystack: verify
  if (p === "/api/verify" && req.method === "GET") {
    const ref = String(url.searchParams.get("ref") || "");
    if (DEMO && url.searchParams.get("demo") === "1") {
      const orders = loadOrders();
      const o = orders.find(x => x.pendingPay && x.pendingPay.ref === ref);
      if (o) recordPayment(orders, o, ref, o.pendingPay.amount, "demo");
    }
    const r = await verifyReference(ref);
    if (r.error) return send(res, 404, r);
    return send(res, 200, publicOrder(r.order));
  }

  // Paystack webhook (set in Paystack dashboard -> Settings -> API Keys & Webhooks)
  if (p === "/api/paystack/webhook" && req.method === "POST") {
    const raw = await readBody(req);
    if (NO_KEY) return send(res, 200, "ok");
    const sig = crypto.createHmac("sha512", PAYSTACK_SECRET_KEY).update(raw).digest("hex");
    if (sig !== req.headers["x-paystack-signature"]) return send(res, 401, "bad signature");
    try {
      const ev = JSON.parse(raw);
      if (ev.event === "charge.success") await verifyReference(ev.data.reference);
    } catch {}
    return send(res, 200, "ok");
  }

  // ----- staff -----
  if (p.startsWith("/api/admin/")) {
    const ip = clientIp(req);
    if (pinLocked(ip)) return send(res, 429, { error: "Too many wrong PINs. Try again in 15 minutes." });
    if (!isAdmin(req)) { pinFailed(ip); return send(res, 401, { error: "Wrong PIN" }); }

    if (p === "/api/admin/orders" && req.method === "GET") {
      return send(res, 200, loadOrders().slice().reverse().map(o => ({ ...o, balance: balance(o) })));
    }
    if (p === "/api/admin/orders" && req.method === "POST") {
      // Walk-in customer created at the counter
      const { json: b } = await readJson(req);
      if (!b) return send(res, 400, { error: "Invalid JSON" });
      const phone = normPhone(b.phone);
      if (!b.name || !validPhone(phone)) return send(res, 400, { error: "Name and a valid phone are required" });
      const orders = loadOrders();
      const now = new Date().toISOString();
      const o = {
        code: newCode(orders), name: String(b.name).slice(0, 80), phone, email: "",
        items: cleanItems(b.items), ironingPieces: pieces(b.ironingPieces), express: !!b.express,
        dropOffDate: now.slice(0, 10), notes: String(b.notes || "").slice(0, 500),
        estimate: null, amountDue: b.amountDue ? money(b.amountDue) : null, amountPaid: 0, payments: [],
        status: "received", paid: false, createdAt: now,
        history: [{ at: now, event: "walk-in drop-off at counter" }],
      };
      orders.push(o);
      saveOrders(orders);
      return send(res, 201, o);
    }
    const m = p.match(/^\/api\/admin\/orders\/([A-Z0-9-]+)$/);
    if (m && req.method === "PATCH") {
      const { json: b } = await readJson(req);
      if (!b) return send(res, 400, { error: "Invalid JSON" });
      const orders = loadOrders();
      const o = orders.find(x => x.code === m[1]);
      if (!o) return send(res, 404, { error: "Order not found" });
      const now = new Date().toISOString();
      if (Array.isArray(b.items)) {
        const items = cleanItems(b.items);
        if (JSON.stringify(items) !== JSON.stringify(o.items || [])) {
          o.items = items;
          o.history.push({ at: now, event: "items counted: " + items.map(i => `${SERVICES[i.service].name} × ${i.qty}`).join(", ") });
        }
      }
      if (b.ironingPieces !== undefined && pieces(b.ironingPieces) !== o.ironingPieces) {
        o.ironingPieces = pieces(b.ironingPieces);
        o.history.push({ at: now, event: `ironing: ${o.ironingPieces} pcs` });
      }
      if (b.amountDue !== undefined) {
        const a = money(b.amountDue);
        if (!(a > 0)) return send(res, 400, { error: "Amount must be more than 0" });
        if (a < (o.amountPaid || 0)) return send(res, 400, { error: `Customer already paid GH₵${o.amountPaid}. Price can't be lower than that` });
        if (a !== o.amountDue) {
          const extra = o.amountDue > 0 && o.amountPaid > 0 && a > o.amountDue;
          o.amountDue = a;
          delete o.pendingPay; // amount changed: old payment link is no longer valid
          o.history.push({ at: now, event: extra ? `extra charge, new total GH₵${a}` : `final price set: GH₵${a}` });
          refreshPaid(o);
        }
      }
      if (b.cashPaid) {
        const due = balance(o);
        if (!(due > 0)) return send(res, 400, { error: "Nothing left to pay" });
        recordPayment(orders, o, "cash-" + Date.now(), due, "cash / counter");
      }
      if (b.status && STATUSES.includes(b.status) && b.status !== o.status) {
        if (b.status === "collected" && !(o.paid && balance(o) === 0)) return send(res, 400, { error: "Take full payment before marking collected" });
        o.status = b.status;
        o.history.push({ at: now, event: `status: ${b.status}` });
      }
      saveOrders(orders);
      return send(res, 200, { ...o, balance: balance(o) });
    }
  }

  return send(res, 404, { error: "Not found" });
}

// ---------- static ----------
const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".json": "application/json",
  ".webmanifest": "application/manifest+json", ".ico": "image/x-icon",
};
function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname).replace(/\/+$/, "") || "/";
  const SHORT = { "/": "/index.html", "/admin": "/admin.html", "/staff": "/admin.html",
    "/order": "/order.html", "/book": "/order.html", "/track": "/order.html", "/pay": "/order.html" };
  if (SHORT[rel.toLowerCase()]) {
    const target = SHORT[rel.toLowerCase()];
    if (rel !== "/") { // redirect so relative links and the #track tab work
      const hash = ["/track", "/pay"].includes(rel.toLowerCase()) ? "#track" : "";
      res.writeHead(302, { Location: target + url.search + hash });
      return res.end();
    }
    rel = target;
  }
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, "Forbidden");
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, "Not found");
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(data);
  });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: "Server error" });
  }
}).on("error", e => {
  if (e.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Wash Press and Fold may already be running: open ${PUBLIC_URL}`);
  } else console.error(e);
  process.exit(1);
}).listen(PORT, () => {
  console.log(`Wash Press and Fold running at ${PUBLIC_URL}`);
  if (DEMO) console.log("DEMO MODE: no PAYSTACK_SECRET_KEY set, payments are simulated.");
  if (NO_KEY && IS_PROD) console.log("No PAYSTACK_SECRET_KEY: online payment is off. Customers pay at the counter.");
  if (ADMIN_PIN === "1234") console.log("Staff PIN is the default 1234. Set ADMIN_PIN before going live.");
});
