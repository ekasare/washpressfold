# Wash Press and Fold Laundromat: drop-off laundromat, Ghana

## 1. Name

**Wash Press and Fold Laundromat**. Order codes look like `WPF-48213`.

Before you register, check that the name is free at the **Office of the Registrar of Companies (ORC)** and as a `.com.gh` domain, an Instagram handle and a WhatsApp Business name.

## 2. What's included

```
server.js                 Node server (no dependencies): API + static files
public/index.html         Marketing website
public/order.html         Customer app: book drop-off, track order, pay with MoMo
public/admin.html         Staff counter screen (PIN-protected)
public/styles.css, logo.svg, manifest.webmanifest   ("Add to Home screen" app)
data/orders.json          Created automatically (order storage)
```

**Drop-off-only flow**
1. Customer books online (gets a code like `WPF-48213`), or staff create a walk-in order at the counter.
2. Staff count the items (from the price list in `SERVICES` in `server.js`) and any **ironing** pieces, and save the **final price** in `/admin.html` (the price fills in automatically).
   Ironing is an optional add-on charged per piece (`IRONING` in `server.js`). If ironing is added after the customer has paid,
   staff raise the total and the customer pays only the **balance** (online or at the counter).
3. Customer opens **Track & pay** and pays with **MTN MoMo, Telecel Cash, AirtelTigo Money or card** (via Paystack), or pays cash/MoMo at the counter and staff mark it paid.
4. Staff move the order through Washing, then Ready. It can only be marked **Collected** once paid.

## 3. Run it

```bash
node server.js            # http://localhost:3000
```
With no Paystack key, it runs in **demo mode** and payments are simulated. The default staff PIN is `1234`.

## 4. Go live with real Mobile Money payments

1. Sign up at **paystack.com** (Ghana). You need your business registration and a Ghana bank account or MoMo wallet for payouts.
2. Copy your **secret key** (start with `sk_test_...` to test).
3. Set environment variables and start:
   ```bash
   PAYSTACK_SECRET_KEY=sk_live_xxx ADMIN_PIN=your-pin PUBLIC_URL=https://washpressfold.com node server.js
   ```
4. In Paystack Dashboard → Settings → API Keys & Webhooks, set the webhook URL to
   `https://YOUR-DOMAIN/api/paystack/webhook`. This confirms payments even if the customer closes the page.
5. Host it on any Node host (Render, Railway, a VPS, etc.). Use a persistent disk for the `data/` folder.

Payments are verified on the server (amount, currency GHS and status) before an order is marked paid.
(Hubtel is a good local alternative to Paystack if you prefer. Only the `/api/pay` and `/api/verify` parts would change.)

## 5. Before launch, replace these placeholders

- Shop address, digital address (GhanaPost GPS), phone and the WhatsApp number (`wa.me/233000000000`) in `public/index.html`
- Prices in `SERVICES` in `server.js`. These are placeholder estimates, so check local competitors. The website price table updates automatically.
- Google Maps embed in the "Visit us" section
- `ADMIN_PIN`

## Next steps worth adding
- SMS "your clothes are ready" via an SMS provider such as Hubtel or Arkesel
- Move from the JSON file to a database (SQLite/Postgres) once you have many orders a day

## Photo credit
`public/img/washer-folded.jpg`: "White Washing Machine with Beige Towels" by Lisa Anna on Pexels
(https://www.pexels.com/photo/white-washing-machine-with-beige-towels-19846385/), free under the Pexels License.
Replace it with a photo of your own shop's machines when you have one (keep the same file name).
