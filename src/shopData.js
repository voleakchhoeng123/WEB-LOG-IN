// Fixed lists used by the shop.
const PROVINCES = [
  'Phnom Penh', 'Banteay Meanchey', 'Battambang', 'Kampong Cham', 'Kampong Chhnang', 'Kampong Speu',
  'Kampong Thom', 'Kampot', 'Kandal', 'Kep', 'Koh Kong', 'Kratie', 'Mondulkiri', 'Oddar Meanchey',
  'Pailin', 'Preah Sihanouk', 'Preah Vihear', 'Prey Veng', 'Pursat', 'Ratanakiri', 'Siem Reap',
  'Stung Treng', 'Svay Rieng', 'Takeo', 'Tboung Khmum',
];

const STATUSES = ['pending', 'paid', 'shipped', 'delivered', 'cancelled'];
const STATUS_LABEL = {
  pending: 'Pending', paid: 'Paid', shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled',
};

// Cash on delivery is always on. The others appear when their account details are set in .env.
const PAYMENT_ORDER = ['cod', 'aba', 'wing', 'acleda'];
const PAYMENT_LABEL = {
  cod: 'Cash on delivery', aba: 'ABA Pay / KHQR', wing: 'Wing', acleda: 'ACLEDA / KHQR',
  // Fallback for digital orders when no online account is set up in .env.
  manual: 'Bank transfer (the shop sends you the details)',
  wallet: 'Account balance',
  khqr: 'Bakong KHQR (scan with any bank app)',
};

// What kind of product it is. "physical" is shipped; the others are digital (nothing to ship).
const DIGITAL_TYPES = ['topup', 'subscription', 'license', 'giftcard', 'link', 'course', 'other'];
const PRODUCT_TYPES = ['physical', ...DIGITAL_TYPES];
const TYPE_LABEL = {
  physical: 'Physical goods', topup: 'Game top-up', subscription: 'Subscription', license: 'Software licence',
  giftcard: 'Gift card', link: 'Access link', course: 'Course / download', other: 'Other digital',
};
// Wording in the admin "Product type" menu.
const TYPE_FORM_LABEL = { ...TYPE_LABEL, physical: 'Physical product (shipped)' };

// How a digital product reaches the customer.
//   manual: you send it yourself after payment (stock is just a number)
//   items:  you keep a list of links / codes / logins; each paid order gets its own (stock = items left)
const DELIVERY_MODES = ['manual', 'items'];

// Filters on the admin Products list: key -> label. The empty key means "no filter".
const STOCK_FILTER_LABEL = {
  out: 'Out of stock', low: 'Low (1 to 5 left)', attention: 'Low or out', ok: 'Well stocked (more than 5)',
};
const STATUS_FILTER_LABEL = { visible: 'Visible', hidden: 'Hidden' };
const DELIVERY_FILTER_LABEL = { items: 'Automatic (list of links or codes)', manual: 'I send it myself' };

// Dashboard period picker: key -> label (the order here is the order shown).
const RANGE_LABEL = { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', month: 'This month' };

// The type of a product row. Digital products saved before types existed count as "other".
const productTypeKey = (p) => (!p.is_digital ? 'physical' : DIGITAL_TYPES.includes(p.product_type) ? p.product_type : 'other');
// The same rule as SQL, for filtering.
const TYPE_SQL = "(CASE WHEN is_digital = 0 THEN 'physical' ELSE COALESCE(product_type, 'other') END)";

module.exports = {
  PROVINCES, STATUSES, STATUS_LABEL, PAYMENT_ORDER, PAYMENT_LABEL,
  DIGITAL_TYPES, PRODUCT_TYPES, TYPE_LABEL, TYPE_FORM_LABEL, productTypeKey, TYPE_SQL, DELIVERY_MODES,
  STOCK_FILTER_LABEL, STATUS_FILTER_LABEL, DELIVERY_FILTER_LABEL, RANGE_LABEL,
};
