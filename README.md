# SELLING KH

A small website where people can **create an account, log in, log out and reset a
forgotten password**. Reset links are emailed through **Gmail**. There is also an
optional **"Continue with Google"** button.

Built with Node.js + Express. The database is SQLite, which is built into Node.js,
so there is nothing else to install.

## Run it on your computer

1. Install **Node.js 22.13 or newer** from https://nodejs.org
2. In this folder, run:
   ```bash
   npm install
   cp .env.example .env
   ```
3. Open `.env` and set `SESSION_SECRET` to a long random string. You can make one with:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
4. Start the site:
   ```bash
   npm start
   ```
5. Open http://localhost:3000

Until you add Gmail settings, password-reset emails are **printed in the terminal**
instead of sent, so you can test everything straight away.

## Send real reset emails with Gmail

1. Sign in to the Gmail account the emails should come from.
2. Turn on **2-Step Verification**: https://myaccount.google.com/security
3. Create an **App password**: https://myaccount.google.com/apppasswords
   (name it "SELLING KH"; Google shows a 16-letter password once).
4. In `.env` set:
   ```
   GMAIL_USER=yourname@gmail.com
   GMAIL_APP_PASSWORD=abcd efgh ijkl mnop
   ```
5. Restart with `npm start`. The terminal will say `Emails are sent from yourname@gmail.com`.

Gmail allows about 500 emails a day from a normal account, which is plenty for a small site.

## Optional: "Continue with Google" button

1. Go to https://console.cloud.google.com/apis/credentials and create a project.
2. Set up the **OAuth consent screen** (External, add your app name and email).
3. **Create credentials → OAuth client ID → Web application**.
4. Under *Authorized redirect URIs* add `http://localhost:3000/auth/google/callback`
   (and later `https://your-domain.com/auth/google/callback`).
5. Put the Client ID and Client secret in `.env` as `GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET`, then restart. The button appears on the login and sign-up pages.

If someone signs in with Google using an email that already has an account, the two are linked.

## The shop (selling products in Cambodia)

The site includes a small online shop made for Cambodian sellers:

- **Prices in US dollars** (how most shops price), with the **riel (៛)** amount shown beside them.
  Set today's rate with `KHR_RATE` in `.env`.
- Products can have a **Khmer name** as well as an English one.
- Checkout asks for a **Cambodian phone number** (`012 345 678` or `+855 12 345 678`) and a
  **province** from the full list of 25. Delivery costs one price in Phnom Penh and another
  elsewhere (`DELIVERY_PHNOM_PENH`, `DELIVERY_PROVINCE`).
- **Payment**: cash on delivery is always available. You can also turn on **ABA / KHQR**, **Wing** and
  **ACLEDA / KHQR** by filling in `PAY_ABA`, `PAY_WING`, `PAY_ACLEDA` in `.env` with your account
  details. The customer sends the money and writes their order number as the reference; you then mark
  the order **Paid** yourself. Payments are *not* confirmed automatically (that needs a merchant
  agreement with the bank, which is outside this project).
- Stock goes down when an order is placed and is returned if the order is cancelled, so you can't oversell.
- Customers can see their orders and cancel one that is still *Pending*.

### Admin dashboard and the default login

When you start the site for the first time, an admin account is created for you:

| | |
|---|---|
| Email | `admin@shop.local` |
| Password | `admin12345` |

1. Run `npm start`, open **http://localhost:3000/login** and log in with the details above.
   (Admins and customers use the **same Log in page**. An admin account lands on the Dashboard; the old
   `/admin/login` address just forwards to `/login`.)
2. You land on the **Dashboard**. It is a **summary page only**: you read it, you do not work on it.
   Pick a period at the top (**Today, Last 7 days, Last 30 days, This month**); the numbers and charts follow it.
   From top to bottom:
   - **Four key numbers** for the period: **Sales** (also in riel), **Orders** (and how many were cancelled),
     **Average order**, and **Buyers** (how many are new and how many are returning, plus new sign-ups).
     Each shows a **▲ / ▼ percentage** against the stretch of time just before (this week so far vs the
     same stretch a week ago, today so far vs yesterday by the same hour, and so on). "▲ new" means there
     was nothing to compare with. Sales always means orders that are paid, shipped or delivered.
   - **Needs attention**, three lists with a count on each (the count turns orange when there is something to do):
     - **To send or ship**: orders that are *paid* but still need you: a code or link to send (game top-ups
       show the player's ID) or a parcel to ship. Oldest payment first, with how long they have waited
       (orange after 6 hours, red after a day). Orders filled automatically from a list of links are not
       here, because the customer already has them.
     - **Waiting for payment**: unpaid orders, oldest first, with how long they have waited (orange after a
       day, red after three) and how many links or codes each one is *holding*. Cancel orders nobody will
       pay for so those items go back on sale. **View** opens the full list.
     - **Running low**: products that are out, have 5 or fewer left, **or are selling so fast they will
       be gone within a week**, with "about N days left" worked out from the last two weeks of sales.
   - **Sales over time** (bars by hour for *Today*, by day otherwise) and **Sales by payment method**
     (ABA, Wing, ACLEDA, cash on delivery: amounts and shares, handy for checking your bank apps).
   - **Best sellers** (top 5 by number sold) with **No sales in 30 days** (products on sale for over a month
     that have not sold: maybe lower the price or hide them), and **Sales by category**.
   - **Recent orders** and **Recent stock changes** (who changed what).
   - **Stock overview**: how many products are well stocked, running low or out, and a table by category.

   When an order is first marked **Paid** the shop remembers the time, so "To send or ship" counts from the
   payment, not from when the order was placed. (Orders paid before this was added fall back to the order time.)

   Admins move around with the **menu at the bottom of every page** (Dashboard, Orders, Products, Inventory,
   Customers, More). There is no menu bar across the top, and no Shop entry: the admin area is for running
   the shop, not browsing it. **More** opens every other tool, grouped as in the admin plan (see *The rest of
   the admin menu* below). The first three entries are where you work:
   - **Orders**: move them through *Pending → Paid → Shipped → Delivered*, or *Cancelled*.
   - **Products**: add and edit products, **add stock**, and manage **Categories**.
   To see the store as a customer does, open it in a private window, or use a customer account.

   The Dashboard has no buttons and no forms. Nothing on it adds stock or edits a product; the only links
   lead to Orders.

#### Finding products: the filter bar
At the top of **Products** there is a filter bar for when the list gets long. Choose any combination; a
product must match all of them:

| Filter | Choices |
|---|---|
| **Search** | part of the English or Khmer name (any case; `%` and `_` count as ordinary letters) |
| **Category** | a category, or *No category* |
| **Product type** | Physical goods, Game top-up, Subscription, Software licence, Gift card, Access link, Course, Other |
| **Stock** | Out of stock, Low (1 to 5 left), Low or out, Well stocked (more than 5) |
| **Status** | Visible or Hidden |
| **Delivery** | Automatic (list of links or codes), or "I send it myself" |

The list updates as soon as you change a menu (or press **Filter**, or Enter in the search box). It says
"Showing 3 of 14 products", highlights the menus in use, and **Clear filters** resets everything. A filtered
list has its own short address, for example `/admin/products?stock=attention`, so you can bookmark it:
handy ones are *Low or out* (what to restock) and *Hidden*. Filtering only changes what you see; Edit and
Add stock work the same on a filtered list.

#### Stock is managed in Products
Open **Products**. Every product has an **Add stock** link (see "Adding stock" below).

- The product edit form shows the current stock but cannot change it. (A new product still asks for its
  starting stock once.)
- On a product's stock page you can **add** stock (it is added to what is there now) or, if a count was
  wrong, **set the exact number**.
- Every change is logged (who, which product, old → new) and the latest are shown on the Dashboard under
  *Recent stock changes*.
- If an order comes in while you have the page open, saving an exact number is refused with a message
  instead of overwriting a number you hadn't seen yet.
- Orders and cancellations still adjust stock automatically.

#### Categories
Categories are for **browsing**, for example *Games*, *Streaming*, *Software*, *Gift Cards*, *AI Tools*.
(They are separate from a product's **type**, which decides *how it is sold*: shipped, game top-up, link...)

- **Products → Categories** lists them with how many products each has. Add one with an English name and
  an optional Khmer name; rename or delete from **Edit**. Deleting a category never deletes products: they
  just have no category afterwards. Names are unique, ignoring upper and lower case.
- In **Add / Edit product**, pick the **Category** from a menu (or "No category").
- The **Products** list shows each product's category.
- In the **Shop**, shoppers get a bar of category buttons (*All*, *Games*, *Streaming*, ...) that filters the
  products and works together with search. It only lists categories that have visible products, and it
  is hidden when it would not help (for example, only one category and nothing outside it). Khmer pages
  show the Khmer category name. A product's page links to its category. Until you create categories, the
  shop shows the product-type buttons instead.
- `npm run seed` also creates six sample categories and puts the sample products in them. It never changes
  a category you already chose.

#### Admin and customer access are kept apart
- **One Log in page:** admins and customers both log in at `/login`. An admin account goes to the Dashboard,
  a customer to the home page. "Continue with Google" is for customers only: admin accounts are refused
  there. A wrong password gives the same message for everyone, so nobody can tell who is an admin.
- **Two kinds of session:** logging in as an admin gives an admin-only session; a customer account never
  counts as an admin. If you make someone an admin (or remove their rights) while they are logged in, they
  must log in again.
- **Two menus:** admins see Dashboard, Orders, Products, Inventory, Customers and More only. Customers see Home, Shop, Cart, Orders and
  never see an admin link.
- **Admins manage, customers buy:** admins cannot add to the cart or check out. Use a separate customer
  account to try the shop as a buyer.
- Every admin page and action checks this on the server. Guests are sent to the Log in page and signed-in
  customers get "Not allowed". Nothing changes either way.

**This default is only for trying the site on your own computer.** Anyone can read this README, so a
public shop must not use it:

- Set your own `ADMIN_EMAIL` and `ADMIN_PASSWORD` (8 to 72 characters) in `.env`. They are used the
  first time the site starts. If you change `ADMIN_PASSWORD` later and restart, the admin's password
  is updated and the admin is logged out everywhere.
- If `BASE_URL` starts with `https://` (a real website) and `ADMIN_PASSWORD` is empty, **no default
  admin is created at all**, so a well-known password can never protect a live shop.
- An existing account is never promoted to admin automatically. To make someone else an admin, they
  register normally and you run `npm run make-admin -- their@email.com`. They then log in on the normal Log in page (`/login`).

### Selling digital products

Choose a **Product type** when you add or edit a product. Anything other than *Physical* is digital:

| Type | For example |
|---|---|
| Physical product (shipped) | a mug, a krama scarf |
| Game top-up | Mobile Legends diamonds, Free Fire, PUBG UC |
| Subscription | Netflix, Spotify, YouTube Premium, Canva Pro |
| Software licence | Windows or Microsoft 365 keys |
| Gift card | Google Play, Steam wallet |
| Access link | an invite link, a shared-account link |
| Course / download | video course, e-book |
| Other digital | anything else you deliver online |

Each digital product shows its type as a small label, and shoppers get a **filter bar** (All, Game
top-up, Subscription, ...) that only lists types you actually have in stock and visible. It combines with
search. Older digital products with no type count as *Other digital* until you pick one.

**Game top-ups ask the buyer for their Game / player ID at checkout** (required, 3 to 100 characters).
You see it on the order, next to their contact, so you know where to send the diamonds.

For an order that contains only digital products:

- Checkout does **not** ask for an address or province and charges **no delivery fee**. It asks for
  the customer's **Telegram username or email** instead. The "note" box is for anything extra.
- **Cash on delivery is hidden.** Customers pay with ABA / Wing / ACLEDA if you set them in `.env`,
  otherwise they see "Bank transfer" and you message them the payment details.
- After you receive the money, open the order in **Admin > Orders**, type the **code, link or account
  details** in the *Digital delivery* box, save, and set the status to **Paid**. The customer sees it
  on their order page. It stays hidden until the order is Paid, and is never shown on cancelled orders.
- An order with both digital and physical items is treated as a normal shipped order.

#### Adding stock (where to click)

Go to **Products**. Every product has an **Add stock** link, and it opens the right page for that product:

| The product is kept as... | **Add stock** opens... | You do |
|---|---|---|
| A **number** (mugs, anything you send yourself) | *Stock for ...* with **How many do you want to add?** | Type a quantity and press **Add to stock**. It is added to what is there now, so a sale made a moment ago is never overwritten. |
| A **list** of links / codes (see below) | *Stock for ...* with a big paste box | Paste one item per line and press **Add to stock**. |

- On a number product's stock page, **Correct the stock** lets you set the exact number if a count was wrong.
- **Already have a product kept as a number but each customer needs their own link?** Open its
  **Add stock** page and press **Use a list of links or codes**. Its stock becomes the number of items in
  the list (0 until you paste them).
- **Adding a new product (Products → Add product):** choose the **Category** and the **Product type**. The
  form then shows only what applies. A *physical* product asks for a plain number. *Access link*, *Gift
  card* and *Software licence* start on **automatic delivery**, which shows a box to paste the links or codes
  right there (you can also leave it empty and add them later with **Add stock**). Other digital types start
  on "I send it myself" and ask for a number. Saving always returns you to the Products list.

#### Links, codes and logins as stock (automatic delivery)

When every unit is a *specific* link, code or login (a Gemini invite link, a Netflix login, a licence key,
a gift-card code), keep them as a **list** instead of a number. Each paying customer gets their own item
automatically and you never type it again.

**Set it up (example: product "Gemini", type "Access link")**
1. Admin → Products → **Add product**. Choose the **Product type** (e.g. *Access link*) and set
   **How do you deliver it?** to *Automatically from my list of links or codes*. Save.
2. Either paste your items right there in the form (**one per line**), or save and then go to
   **Products → Add stock** (next to the product), paste them and press **Add to stock**:
   ```
   www.geminilink1.com
   www.geminilink2.com
   ```
   Stock is now **2**. It always equals the number of items not yet sold. You can paste hundreds at once.
   Extra spaces and blank lines are ignored, and an item already in the list is skipped.
3. Add more any time: **Products → Add stock**.

**What happens to an order**
| Moment | What the system does |
|---|---|
| Customer places the order | Sets aside the next unused item(s), oldest first. Stock drops straight away, so nobody else can get the same one, even if two people buy at the same moment. |
| Order is *Pending* | The customer **cannot see** the item yet. You can (on the order page). |
| You mark it **Paid** | The item appears on the customer's order page. Nothing to type or send. |
| Cancelled **before** payment (by the customer or you) | The item goes back on sale, at the front of the line. |
| Cancelled **after** payment (a refund) | The item is **not** put back, because the customer has already seen it and it must never be sold twice. The order page tells you so. |

Good to know:
- Only items that haven't been given to an order can be removed.
- The Products list shows the number of items left for these products, and there is no number box for them
  (the list *is* the stock). Every add or remove is recorded under *Recent stock changes*, like any stock change.
- A link that starts with `http://` or `https://` is clickable for the customer; anything else (a code,
  `www...`, a login) is shown as plain text.
- You can switch a product between the two delivery styles later. Switching to a list makes the stock the
  number of items in it (0 until you add some). Physical products are always a plain number.
- Payment is still confirmed by you (you see the ABA/Wing money, then press **Paid**). Unpaid orders hold
  their items until you cancel them, so cancel orders nobody will pay for to free the items.

`npm run seed` adds 13 sample digital products, each with a type (Mobile Legends and Free Fire top-ups, Netflix, Spotify,
YouTube, Canva, Microsoft 365, Windows key, Google Play, Steam, Telegram Premium, a Khmer Excel course).
**The prices are examples**, so check them in Admin > Products and hide anything you don't sell. It is
safe to run again: it only adds products that are missing and never changes ones you edited.

Product photos are linked by an `https://` address (for example from your Facebook page, a Google Drive
share link that serves the image, or any image host). Photo upload is not built in.

### The rest of the admin menu (Inventory, Customers, Payments, ...)

**More** lists every tool in four groups (Main, Sales & Finance, Operations, System). Everything on it is
built; nothing is "coming soon" any more. Staff only see the tools their role allows.

- **Inventory** (`/admin/inventory`): every digital product with *Total, Available, Reserved, Sold, Expired*
  and a status (In stock / Low / Out of stock). *Reserved* = held by an unpaid order, *Sold* = given to a paying
  customer. Open a product to add items, see each item's state, **Mark expired**, **Remove** or **Make
  available**, and read its delivery history (which customer got which item, and when). Links and codes are
  shown masked; press **Show** to reveal one.
- **Bulk import:** paste lines, or choose a `.csv` / `.txt` file (it is read in your browser into the box so you
  can check it). One item per line; to make it expire add a comma and a date: `code-123, 2026-12-31`
  (sellable until the end of that day, Cambodian time). A first line like `value,expires` is skipped.
  Duplicates are skipped. Items that expire soonest are sold first, and an expired item is never sold.
- **Customers** (`/admin/customers`): search, filter, orders / total spent / last order. Open one for their
  order history. **Suspend** signs them out at once and blocks sign-in (password or Google) until you
  **Reactivate**; their orders are untouched. Admin accounts are not listed.
- **Payments** (`/admin/payments`): turn Cash on delivery, ABA, Wing and ACLEDA on or off, set the account
  text customers see, and a **fee %** per method. What you save here wins over `.env`; methods you never touch
  keep using `.env`. Checkout reads this on every request, so changes apply immediately. The fee is worked
  out when an order is placed and stored with it. Below the form, a 30-day monitor shows paid orders, amount
  received, fees and what is still waiting, per method.
- **Transactions** (`/admin/transactions`): read-only list of every paid order with fee, net amount and which
  admin marked it paid; filter by period and method.
- **Delivery** (`/admin/delivery`): every paid order still waiting for you (a code to send or a parcel to
  ship), oldest first; filter digital / parcels.
- **Net profit** (Dashboard): *sales of products - what they cost you - payment fees*. Enter an optional
  **cost per item** on the product form (only admins see it). The cost is copied into each order when it is
  placed, so changing it later never rewrites past profit. Products with no cost count as costing nothing and
  the card says how many. The Dashboard also shows **Total customers**.
- **Sequence** (`/admin/sequence`, in *More → System*; the old `/admin/settings` address forwards here): choose how order numbers and top-up references look. *Order number starts with* (up to 8 characters, such
  as `SK-`, or nothing), *Order number length* (1 to 8 digits) and *Top-up reference starts with* (such as
  `TOPUP-`). The example under the boxes updates as you type. It applies everywhere at once: customer orders,
  payment notes, the balance history, Transactions and the Activity Logs. The database only ever stores the plain
  number, so changing the look never changes or loses an order, and you can change it back at any time.
- **Staff & Permissions** (`/admin/staff`, Owners only; in *More → System*): decide who can sign in to the admin
  and what each person may open. Every admin account you already have becomes an **Owner** (full access), so
  nothing changes until you add staff. Add a person with *Add staff* (name, email, a first password you tell them
  in person, and a role). Roles: **Owner** (everything, including staff), **Manager** (day to day, but no staff,
  no hand-made balance changes, no Sequence), **Support** (orders, delivery, customers), **Inventory**
  (products, stock, orders, dashboard) and **Finance** (payments, top-up approvals, transactions, customers,
  activity). Choose **Custom** to tick exactly which areas someone gets: Dashboard, Orders and delivery, Products
  and inventory, Customers, Change a customer's balance, Payments and top-ups, Promotions, Sequence, Activity Logs.
  Staff log in on the normal Log in page. They see only the menu entries and More items they are allowed, and the
  server refuses every other address (not just hides it), including actions sent by hand. A role change applies on
  their very next click. You can set a new password for someone (it signs them out), suspend or reactivate them
  (signed out at once), and every change is in the Activity Logs (filter *Staff*). Every staff member has *My account*
  (More → My account) to see their access and change their own password. Safeguards: you cannot change your own role or
  suspend yourself, so you can never lock yourself out, and there is always at least one active Owner.
- **Notifications → Telegram alerts** (`/admin/notifications`, in *More → Operations*): get a message in
  Telegram for each **new order** and **top-up request**, and when a product runs low or runs out. One-time setup (about five minutes): in Telegram open
  **@BotFather**, send `/newbot` and copy the **bot token**; add the bot to your group or channel (or message it);
  find the **chat id** (send a message, then open `https://api.telegram.org/bot<token>/getUpdates` and look for
  `"chat":{"id":...}`; a group id starts with a minus); put both in `.env`:
  `TELEGRAM_BOT_TOKEN=...` and `TELEGRAM_CHAT_ID=...`, then restart. The page then says **Connected** and offers
  **Send a test message** and **Send a low-stock report now**. By default a product counts as low at **5 or fewer**
  (change it, 1 to 100, or switch alerts off on the page). You get **one message when a product becomes low and one more
  when it runs out**, not one per sale; nothing repeats until you restock above the level and it drops again.
  Each product message is sent on its own, in this format: **🚨 LOW STOCK ALERT** (Product, Available),
  **📦 STOCK UPDATED** when stock is added (Product, Added, Previous Stock, New Stock, Available) and **💰 PRICE UPDATED**
  when a price changes (Product, Old Price, New Price, Change or You Save), each ending with ⏰ the Cambodia time. Once the
  shop runs on an https address (BASE_URL), they also get a **🛒 BUY NOW** button that opens the product. Stock added and
  price changes have their own switches on the page.
  Several products that drop together arrive as one message. The shop checks after every sale or stock change and also
  once a minute (so an item that expires by itself is noticed too). If Telegram refuses (wrong token, wrong chat) the alert
  is kept and retried after a few minutes, and the page shows the reason. Order and top-up messages have their own
  switches on the same page; a message that could not be sent waits and is retried, and is dropped after a day. Messages
  contain order numbers, product names, amounts and counts only, never customer details, and the token is never shown on any page or written to a log. Managers have the
  Notifications permission by default; Support does not.
- **Unpaid orders** (`/admin/payments`): an order that is not paid within **24 hours** is cancelled automatically, its
  stock goes back on sale, and you get a Telegram message. Change the time (1 to 168 hours) or switch it off there.
  Cash on delivery and balance payments are never cancelled, nor are orders with delivery details saved, nor orders
  placed before the rule was switched on. Mark received payments as **Paid** in time: a cancelled order cannot be
  reopened.
- **Bakong KHQR** (`/admin/payments`, *Bakong KHQR*): turn it on and enter your Bakong account ID (like
  `yourname@aclb`). At checkout it is offered first; the order page shows one QR code for the exact amount and order
  number, which any Cambodian bank app can scan (ABA, ACLEDA, Wing ...). A code works for 15 minutes; opening the order
  again gives a fresh one. To have payments **confirmed automatically**, get a free token at
  `https://api-bakong.nbc.gov.kh`, put `BAKONG_TOKEN=...` in `.env` and restart: the shop asks Bakong every few
  seconds while the customer is on the page (and every 20 seconds in the background), and marks the order paid only
  when the money went to your account, in the QR's currency, for the full amount. Anything else is left for you to check. The
  customer gets their code at once, and you get a Telegram message. Without a token, check your bank app and mark
  orders paid yourself. The token expires after about 90 days: renew it on the same site.
  **Top-ups by KHQR:** on the balance page the customer picks *Bakong KHQR*, scans the QR and the balance (plus any
  top-up bonus) is credited by itself; you only get a "paid" message, nothing to approve. A QR nobody pays is closed an
  hour after it runs out. **Problems are never accepted silently:** a payment with the wrong amount, currency or
  account is flagged on the order or top-up (⚠️ on the Payments page) and sent to Telegram, for you to check by hand;
  a refused or expired Bakong token shows **Token refused** on the Payments page and sends a Telegram warning (at most
  every 6 hours) until you put a new token in `.env` and restart.
  **Dollars or riel:** *QR asks for* chooses what the QR code asks for. Prices stay in dollars; with **riel** the QR
  asks for the riel amount at the order's rate (`KHR_RATE`), rounded to 100៛, the QR box shows "22,600៛ = $5.50",
  and only a riel payment of exactly that amount is accepted. A waiting order gets a fresh QR when you switch.
  **ACLEDA and other banks with a shared ID:** ACLEDA gives every customer the Bakong ID `khqr@aclb` and tells them
  apart by account number. Fill in *Account number* and *Bank* (`ACLEDA`) too, copied from the QR in your bank app;
  the shop's QR then names your account exactly as the bank's own QR does. Leave both empty for a personal ID.
  **Getting the token working:** run `npm run check-bakong` after putting `BAKONG_TOKEN` in `.env`: it says whether
  Bakong accepts the token and when it stops working (the token is never printed). Then, in *Bakong KHQR → Test
  payment*, make a QR for $0.01 (or 100៛), pay it to yourself and press **Check payment**. The Payments page shows the
  token's end date, and Telegram warns you once a day in its last 7 days.
- **Customer updates:** when you mark an order paid, shipped, delivered or cancelled, save its code or link, or
  approve or reject a top-up, the customer gets an update in their account (a red number on **Account**). If Gmail is set
  up (see above) they also get an email in their language, with a link. Codes and links are never put in the email.
- **Payment screenshots:** customers can attach one (JPG, PNG or WebP, up to 5 MB) to an unpaid order or a top-up
  request. You see it on the order page and on Payments; only that customer and staff with Orders or Payments access can
  open it. An order with a screenshot is not auto-cancelled: check it and mark it paid, or cancel it yourself.
  Screenshots are stored in the database, so your backups include them and grow with them.
- **Product photos:** on the product form choose a picture (JPG, PNG or WebP, up to 5 MB; big phone photos are made
  smaller in the browser first). It is stored in the database (backups include it) and shown in the shop at
  `/photos/<id>`. Tick *Remove this photo* to take it off. An uploaded photo wins over the optional https image link.
- **Coupons** (`/admin/promotions`, *Coupons*): create a code (3–20 letters or numbers) for a **percent off** (1–90%)
  or an **amount off**, with an optional minimum order, total number of uses and last day (Cambodia time). Customers
  type it at checkout and press **Apply** to see the discount; it comes off the products, never delivery, and
  something is always left to pay. Each customer can use a code once; a cancelled order gives the use back. A used
  code can only be turned off (old orders keep showing it); an unused one can be deleted. The order, Orders list and
  CSV show the code and discount. Needs the *Promotions* permission.
- **Order search and CSV** (`/admin/orders`): search by order number (`#00012` or `12`), customer name, phone
  (`012 345 678` or `+855 ...`), email, Telegram contact, player ID or coupon; filter by status and dates; 50 orders a
  page. **Download CSV** gives the same list as a spreadsheet (Excel / Google Sheets; Khmer stays readable, and a cell
  that looks like a formula is made plain text). Each download is in the Activity Logs.
- **Daily summary on Telegram** (`/admin/notifications`, *Daily summary*): every evening (9 PM Cambodia time by
  default; choose the hour) one message with the day's orders placed, paid orders and sales, coupon discounts,
  cancellations, top-ups approved, new customers, what is still waiting and how many products are low. Counts and
  totals only. Sent once a day, even across restarts; **Send today's summary now** sends it on demand.
- **Two-step login** (*More → My account*): any admin or staff member can add a 6-digit code from a phone app (Google
  Authenticator, Microsoft Authenticator) after the password. Setting it up shows a QR code, asks for the first code and
  your password, then shows **8 recovery codes once** (each logs you in once if the phone is lost; only their hashes are
  stored). A code can be used only once, 5 wrong codes send you back to the password, and turning it off or making new
  recovery codes needs your password. An Owner can turn it off for a staff member who lost their phone (Staff page).
  Customers are never asked for a code.
- **Backups** (*More → Backups*, Owners only): the shop copies its database every night at `BACKUP_HOUR` (default 3 AM
  Cambodia time) into `./backups` (newest 14 kept). With `BACKUP_PASSPHRASE` (12+ characters) and Telegram set in `.env`,
  each backup is also **locked** (AES-256, gzip) and sent to the Telegram chat, so a copy survives if the computer is
  lost. **Back up now** on the page, or `npm run backup`. Open a locked file with `npm run restore-backup -- <file>`
  (it writes a new `.db` file and never touches the live one). Without the passphrase a locked backup cannot be opened.
- **Top-up messages on Telegram** show who asked (name, email, phone and contact if given), the reference they typed,
  the method, any bonus, their balance before and after approval, whether it is their first top-up and whether a
  screenshot was uploaded. Keep the Telegram chat private: these are customer details. Every top-up is told straight
  away, Bakong KHQR ones included ("waiting for the customer to scan"); a second message follows when Bakong confirms it.
- **Email confirmation**: a new customer gets a "Confirm your email" link (works 48 hours). They can browse and log in
  straight away; checkout and top-ups wait until the link is opened, so codes and order emails reach a real address.
  Until then a small bar on every page reminds them; the confirm page can send the link again (once a minute) or fix a
  mistyped address. Accounts made before this, admins, Google sign-ins and anyone who used a reset-password link count
  as confirmed. It is on whenever Gmail is set up (GMAIL_USER), since that is what sends the link. Admin → Customers
  marks accounts whose email is not confirmed yet.
- **Shop sorting**: Newest, Most popular (units sold in the last 90 days), Price low → high and high → low, with the
  number of products shown. The choice is kept when switching category.
- **Long lists page by page**: My orders shows 20 at a time; Admin → Customers and Transactions 50 at a time, with
  "← Newer · Page x of y · Older →".
- **Buy now**: the product page has − / + quantity buttons and a **Buy now** button next to **Add to cart**; Buy now puts the
  product in the cart and goes straight to checkout.
- **Waiting KHQR orders** show the payment first: the QR card with three short steps, and no screenshot form when Bakong
  confirms payments by itself.
- **Sale and success messages**: every purchase is told with who bought (name, email, phone/contact), the products and
  prices, any coupon, how it was paid and what is left to do ("codes / links were sent automatically", "you need to send
  …" or "ship it to …"). Paid purchases (from the balance, or KHQR confirmed by Bakong) are headed ✅ SALE, unpaid ones
  🛒 New order. Every finished top-up sends "✅ Top-up #… successful" with the new balance and how it was confirmed
  (Bakong, the website, or Telegram). Codes, links and delivery addresses never go to Telegram.
- **Fully automatic payments** come from Bakong KHQR (it needs the shop's own Bakong account ID and BAKONG_TOKEN).
  At checkout and on the top-up form KHQR is listed first, pre-selected and marked "Instant"; bank transfers are marked
  "the shop confirms it". With KHQR chosen, the top-up form only asks for an amount ("Get my QR code"); the reference and
  screenshot fields appear only for a bank transfer. The whole top-up is one card: the shop's bank account (and its QR)
  shows inside it only when a bank transfer is picked, and with a single method there is no choice to make. Once the 100៛ test passes, turn bank transfers off on the Payments
  page and no payment needs the shop any more.
- **Approve / Reject from Telegram**: top-up messages (and "screenshot uploaded" messages) carry ✅ Approve and ❌ Reject
  buttons. Each tap asks "Yes, add $X to …?" first, then works exactly like the Payments page: the customer is told,
  the bonus is added, and it can never be approved twice. The button then shows who decided. Only taps inside the
  shop's own chat (`TELEGRAM_CHAT_ID`) count, and the Activity log says "from Telegram" with the Telegram name of whoever
  tapped. Anyone in that chat can tap, so keep it to people you trust. Nothing to set up: no webhook or public address
  is needed. Only one copy of the shop should run with the same bot at a time (otherwise the second one waits and says so in its log).
- **Shop health** (*More → Notifications*): a Telegram message when the shop starts again after being down (a crash or
  power cut is told apart from a normal restart, with roughly how long it was down) and when an error happens (at most
  one every 15 minutes, with a count). Only the error text and page address are sent. For a shop that is completely
  off, add a free outside monitor once it is online (DEPLOY.md, step 8).
- **Activity Logs** (`/admin/activity`): read-only record of important admin changes (sign-ins, product and
  price changes, stock and items, order status and delivery, payment settings, customer suspension,
  categories), newest first, filterable.

Not built yet (later phases): support tickets, reports, suppliers, API integrations, a Settings page, and a card / PayWay gateway (needs
merchant credentials).

### Customer account and balance

- **Sign-up** asks for name, email and password, plus an optional **phone number** and **Telegram username**.
- **Account** (`/account`, the last entry in the customer menu): the customer sees their details, balance, number
  of orders and total spent. They can edit their name, phone, Telegram, province and address (these fill in
  checkout automatically) and change their password (this logs out their other devices). The email is the login
  and cannot be changed there.
- **Account balance** (`/wallet`): money the customer has already paid to the shop, spent at checkout with
  **Account balance** (the order is paid straight away, and a code or link is delivered at once).
- **Top-up is a request**, because there is no payment gateway: the customer sends money to one of your accounts
  (ABA, Wing, ACLEDA: whatever you switched on in *More → Payments*), then fills in the amount, the way they sent
  it and a payment reference. The reference fills itself in (like `TOPUP-7K3QX2`) as soon as an amount is
  chosen: the customer writes it in the note of their payment, and you match it in the request list; they can
  type their own transaction ID instead. With no payment account set up yet, the form asks for their Telegram
  or phone instead, and you message them the payment details. The balance does **not** change yet. You check that the money arrived, then press
  **Approve** (or **Reject**, with an optional reason) in *More → Payments → Top-up requests*. Pending requests
  also appear on the Dashboard under *Top-ups to approve*. A request can only be decided once, so pressing
  Approve twice never pays twice. Limits: $1 to $1,000 per request, up to 3 waiting at a time, $10,000 in an account.
- **Lifetime top-up bonus:** every approved top-up gets **5% extra**, with no end date. Example: a $10.00 top-up
  puts $10.50 in the balance. The customer sees the promise on the top-up page ("You pay $10.00 and get $10.50")
  and while the request waits; the balance history shows the amount and the bonus as two lines. The percentage is
  kept with each request when it is made, so a customer always gets what they were shown, and changing it later
  only affects new requests. Bonuses are rounded to the cent (a bonus that rounds to nothing is skipped), count
  toward the $10,000 balance limit, and are paid once even if an approval is pressed twice. Rejected or cancelled
  requests get none. Change the percentage (0.01 to 50) or turn it off in *More → Promotions & Coupons*.
- **Confirm before paying:** choosing *Account balance* and pressing **Place order** does **not** pay. It opens a
  review page (items, delivery details, balance now / will be taken / balance after). Only **Confirm and pay**
  takes the money, and only for the total shown on that page; if the cart changed meanwhile, the page asks again.
  **Edit order** returns to the form with everything still filled in. The Confirm button switches off after one
  press, so a double click cannot pay twice. Other payment methods (ABA, Wing, ACLEDA, cash) still place the order
  in one step, since they take no money from the balance.
- **Refunds:** cancelling an order that was paid from the balance puts the money back automatically (once).
  For an order paid another way (KHQR, bank, cash), choosing **Cancelled** shows a box *give $X back to the customer's
  balance*: tick it to refund to the balance (the customer is told, the order shows "$X was given back to the
  balance", and it is in the Activity Logs); leave it unticked if you returned the money by bank or cash.
- **Admin:** *Customers* shows each customer's balance. Opening one shows everything they gave at sign-up, their
  balance history and orders, and lets you **change the balance** by hand (a refund, a gift, a correction) with a
  required reason the customer can see. Every approval, rejection and change is in the Activity Logs, and every
  movement of money is written to a ledger that cannot be edited. The balance can never go below $0.

### Buy again, saved IDs, reviews, back-in-stock and Telegram updates

- **Buy again:** every past order (on *My orders* and on the order page) has a **↻ Buy again** button. It puts the
  same items back in the cart, up to what is in stock, and says which ones are not available any more.
- **Saved player IDs:** at checkout the game / player ID is filled in with the last one used, and the earlier
  ones (up to 5) are offered as one-tap buttons. They come from the customer's own past orders; nothing new is stored.
- **Reviews:** a customer who has a paid order for a product can give it 1–5 stars and a short comment (500
  characters), and change or remove it later. Stars show on the product cards and the product page. Only the first
  name and an initial are shown ("Sok D."). *More → Reviews* (needs the Products permission) lists every review with
  **Hide / Show**; hiding is written in the Activity Logs.
- **Tell me when it's back:** a sold-out product shows **🔔 Notify me**. When stock comes back (from any stock
  change, checked right after it and once a minute), each waiting customer gets one update in their account, an email
  and, if linked, a Telegram message. Then they are taken off the list.
- **Telegram updates for customers:** when the shop's Telegram bot is set up, the account page has **Link
  Telegram**. It opens the bot with a one-time link (valid 30 minutes); after pressing *Start*, every update the
  customer gets (payment received, code ready, shipped, top-up added, back in stock …) is also sent to their
  Telegram, in their language, with a link. Codes and links themselves are never sent there. **Turn off** on the
  account page or `/stop` in the bot unlinks it; if the customer blocks the bot it unlinks by itself.
  The shop's own alerts still go only to `TELEGRAM_CHAT_ID`.

### Flash sales, bundles, member levels and invite a friend

All four are set up in *More → Promotions & Coupons*.

- **Flash sales:** choose a product, a lower price and when it ends (Cambodia time, at most 31 days). The product
  shows the new price, the old one struck out, "⚡ Flash sale −20%" and a live countdown; the cart and checkout
  charge the sale price, and each order line keeps the price that was paid. When the time is up the normal price
  is back by itself. **End now** stops it early.
- **Bundles:** 2–4 products (each with a quantity) for one lower price. They show as "Buy together and save" on
  each of their products and as "Bundle deals" on the home page, with **Add bundle to cart**. The saving is taken
  off at checkout whenever every product of the bundle is in the cart (complete sets only; each item counts in
  one deal). A bundle with anything out of stock is hidden until it is back.
- **Member levels** (off until you turn them on): three levels, by default Silver from $50 spent (2% off),
  Gold from $150 (4%) and VIP from $300 (6%). Only paid orders count. The discount is taken off the products
  after bundles and before any coupon. The account page shows the level and a bar to the next one; the cart
  shows "Spend $X more to become Gold".
- **Invite a friend** (off until you turn it on): each customer gets an invite link (`/r/CODE`) with a Copy
  button on their account page. When a friend signs up with it and their **first order is paid**, both get the
  reward in their balance (default $0.50 each, once per friend). Nobody can invite themselves.
- Orders keep each saving separately (bundle, member, coupon). They show on the order page, the review step and
  in the Telegram sale alert, and every change on this page is in the Activity Logs.

### Reports and bulk codes

- **Net profit** (Dashboard and the daily report) = what products sold for − what they cost you − payment fees −
  discounts given (coupons, bundle deals, member discounts).
- **Sales / Net profit chart:** above the chart on the Dashboard, *Sales* and *Net profit* switch between the
  two, for whichever period is chosen.
- **Daily Telegram report** (turned on in *Notifications*), in sections: **Sales** (orders, paid orders compared
  with yesterday, net profit, discounts, and the last order's time on a quiet day), **Top sellers**, **Top-ups**
  (and the last one's time), **Customers** (new today and total), **Waiting for you** (unpaid, to send or ship,
  top-ups to check) and **Stock**: every product that is out, and every one running low with how many are left.
- **Bulk upload codes** (*Digital Inventory → ⬆ Bulk upload codes*): add links, codes or logins to many
  products in one go. One line per item: `product, code` or `product, code, 2026-12-31` (expiry). The product is
  its name (any case, English or Khmer) or its number. Columns pasted straight from Excel (tabs) work too, as
  does a CSV file (Excel: *File → Save As → CSV*). A title line is skipped, duplicates are skipped, and if any
  line has a problem nothing is added, so a half upload cannot happen.
- **Quick edit** (*Products → ✎ Quick edit*): every product on one page, with its photo, price, your cost, profit
  and stock. Change as many as you like, then press **Save all** once. At the top, *To do* counts products on
  sale without a photo, without a cost, or out of stock. Profit (price − your cost, before payment fees) updates
  as you type. Up to 20 photos per save. If any row is wrong, nothing is saved and the rows are marked in red.
  Stock is only changed where you changed the number, and if a sale happened since you opened the page you are
  asked to check first, so a sale is never overwritten. Products delivered from a list show their count and an
  *Add codes* link instead (their stock is the list).

### Link previews (Facebook, Messenger, Telegram)

When a shop link is shared, the app shows a preview card instead of a bare link:

- **A product link** shows the product's photo, its name and price (the sale price during a flash sale), and the
  start of its description (or *Out of stock*).
- **Any other shop page** shows the shop picture `public/og.png` (1200 × 630, the SELLING KH logo with
  *Digital products, delivered fast.*) and the shop's tagline. Replace the file to change it.
- The text follows the language the visitor reads (English or Khmer). Admin pages have no preview.
- Previews need the shop online: Facebook and Telegram fetch the picture from `BASE_URL`, so it must be the
  real `https://` address. To refresh a preview Facebook has already saved, paste the link into Facebook's
  *Sharing Debugger* and press *Scrape Again*.

### Refunds, Reports & Analytics, Customer chat and the app

- **Refunds** (*More → Refunds*): every paid order that was cancelled, with what went back to the customer's
  balance (or *not through the balance* when you returned the money another way), totals for this month and
  overall, and the steps to give a refund. Needs the *Payments* permission.
- **Reports & Analytics** (*More → Reports & Analytics*): the last 12 months, month by month (Cambodia time):
  paid orders, sales, discounts, payment fees, net profit, refunds and new customers, with a total row. Below:
  the 10 best products of the year with their profit (*No cost set* until you add the cost in Quick edit), and
  how customers paid. **Download CSV** gives the month table as a spreadsheet. Needs the *Dashboard* permission.
- **Customer chat** (*More → Customer chat*): type your Telegram username (`@name`, or paste your `t.me/` link).
  Every shop page then has a blue **Chat with us** button at the bottom right (a round icon on phones) that
  opens a Telegram chat with you. Leave it empty to hide the button. Staff and admin pages never show it.
  Needs the *Notifications* permission.
- **Install as an app:** the shop has an app manifest and icons (`public/manifest.webmanifest`,
  `public/icon-192.png`, `public/icon-512.png`), so phones can add it to the home screen, where it opens full
  screen like an app. On Android/Chrome the customer's account page shows a **Get the SELLING KH app → Install**
  card when the phone offers it; on iPhone the card explains *Share → Add to Home Screen*. This needs the shop
  online on `https://`.


## Look and feel

- **Logo and colours**: the SELLING KH logo is in `public/logo.png` (large, with its glow) and
  `public/logo-sm.png` (header). The favicon and phone home-screen icon are `public/favicon.png` and
  `public/apple-touch-icon.png`. The logo has white lettering, so the site always shows it on a black
  background, in light and in dark mode. The site's accent colour is the logo's orange. To change it,
  edit `--accent` and the related colours at the top of `public/style.css`.

- **Bottom menu** on every page: Home, Shop, Cart (with an item count), and Orders (or Log in when
  signed out). Admins also get **Admin**. The current page is highlighted. On wide screens it floats
  as a centred bar.
- **Light / dark mode**: the sun/moon button in the top bar switches it. The choice is remembered in
  the browser; until then the site follows the device's setting.
- **Fast on phone data**: the style and script files are sent compressed (the style is about 21 KB
  instead of 85 KB) and linked with a fingerprint (`/style.css?v=…`), so phones keep them for a year and
  still get a changed file at once. Pages themselves are not compressed, because they carry security
  tokens. Restart the shop after changing `public/style.css` or `public/app.js` so the new fingerprint is used.

## English and Khmer (ភាសាខ្មែរ)

Every page has an **EN | KH** switch in the top bar. The choice is remembered in a cookie; the first
time, the site follows the visitor's browser language.

- The whole interface is translated: sign-in, shop, checkout, orders, emails and the admin dashboard,
  including the 25 province names, order statuses and payment methods.
- On Khmer pages the product's **Khmer name** is shown first (and the English name under it), and the
  other way round on English pages. Add the Khmer name when you create a product.
- A product can also have a **Description in Khmer** (in the product form). Khmer pages and Khmer link
  previews show it; left empty, they show the English description.
- Prices stay in US dollars with riel beside them, written with ordinary digits (`$6.50 ≈ 26,700៛`).
- The password-reset email is sent in the language the visitor was using.
- Translations live in `src/km.js`. A test fails if any English text in the code is missing a Khmer
  version, so new features can't ship half-translated.

## Pages

| Page | What it does |
|---|---|
| `/register` | Create an account (name, email, password) |
| `/login` | Customer login (email and password, or Google) |
| `/admin/login` | Admin sign-in (separate from the customer login) |
| `/forgot` | Ask for a password-reset email |
| `/reset/<token>` | Choose a new password from the emailed link |
| `/` | Home page; shows who is logged in |
| `/shop`, `/shop/<id>` | Browse and search products |
| `/cart`, `/checkout` | Cart and checkout (checkout needs an account) |
| `/orders`, `/orders/<id>` | A customer's own orders |
| `/admin`, `/admin/orders`, `/admin/products` | Admin only: dashboard, orders and products |
| `/lang/en`, `/lang/km` | Switch language |

Set `REQUIRE_GMAIL=true` in `.env` to only allow `@gmail.com` addresses when registering.

## Security built in

- Passwords are hashed with bcrypt (never stored as plain text).
- Reset links are random, work once, expire after 1 hour, and only a hash is stored.
  Changing the password logs the account out on every other device.
- "Forgot password" gives the same answer whether or not the email exists.
- Every form has a CSRF token; login, sign-up and reset are rate-limited.
- Session cookies are HttpOnly and SameSite; secure headers via Helmet.
- Google sign-in checks the `state` value and requires a verified Google email.
- Shop prices always come from the database, never from the browser, and stock is checked atomically
  when an order is placed. Admin rights are a flag set from the command line (not claimable by
  registering a certain email), and every admin page re-checks it.

## Put it online

**Going live on a real domain (for example milo-digital.cv)? Follow [DEPLOY.md](DEPLOY.md).** It walks
through renting a small server, pointing the domain at it, turning on https, and keeping the shop
running. Ready-made config files are in the `deploy/` folder.

Two commands matter once you are live:

- `npm run backup` saves a safe copy of the database to `backups/` (works while the site is running).
  Run it every night from cron (DEPLOY.md shows how) and download copies to your own computer.
- `/healthz` answers `ok` when the site and database are working. Use it for uptime monitors.

Any Node.js host works (Render, Railway, Fly.io, a VPS). Whatever you choose: set the same values as in
`.env` (see `deploy/env.production.example`), set `BASE_URL` to the real `https://` address (it is used
in email links and turns on secure cookies), set your own `ADMIN_PASSWORD`, and keep the `data/` folder
on a persistent disk so accounts and orders are not lost when the server restarts.

## Tests

```bash
npm test
```
Runs end-to-end tests covering sign-up, login, logout, password reset, Google sign-in, and the whole shop
(cart, checkout, stock, orders, admin).

## Files

```
server.js            starts the site, reads .env
src/app.js           all routes: register, login, logout, forgot, reset, Google
src/views.js         HTML pages (login, layout)
src/shop.js          shop routes: catalog, cart, checkout, orders, admin
src/shopViews.js     shop HTML pages
src/shopData.js      provinces, order statuses, payment methods
src/i18n.js          English / Khmer switching
src/km.js            all Khmer translations
src/admin.js         creates the starter admin account
src/money.js         dollar and riel formatting
src/dashboard.js     the numbers behind the admin Dashboard (read-only)
src/adminExtra.js    routes: More, Customers, Inventory, Payments, Transactions, Delivery, Activity
src/adminViews.js    HTML for those pages and a product's list of items
src/settings.js      payment settings saved in the database (override .env)
src/telegram.js      Telegram alerts: orders, top-ups, stock (the bot token comes from .env)
src/staff.js         roles and permissions, and the check that guards every admin address
src/staffRoutes.js   the Staff & Permissions pages (staffViews.js draws them)
src/wallet.js        the account balance: top-up requests, ledger, spending (money rules live here)
src/account.js       customer Account and Balance pages (accountViews.js draws them)
src/phone.js         Cambodian phone number clean-up
src/activity.js      the admin activity log
src/backoffice.js    Refunds, Reports & Analytics and Customer chat (backofficeViews.js draws them)
scripts/             make-admin, seed and backup commands
deploy/              server config for going live (Caddy, systemd, .env template)
DEPLOY.md            step-by-step guide to put the site online
src/db.js            database tables
src/sessionStore.js  keeps logins in the database
src/mailer.js        sends email through Gmail
public/style.css     look and feel
public/theme.js      light / dark button (runs before the page paints)
public/manifest.webmanifest, icon-192.png, icon-512.png   the installable app
public/og.png         the picture shown when a shop link is shared
test/                automated tests
```
