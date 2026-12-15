// The activity log: a record of important changes admins make (who, what, when). Read-only for everyone.
// Each entry stores a fixed action code and the values to show; the sentence is built when the page is drawn,
// so it can appear in English or Khmer.

const ACTION_LABEL = {
  'admin.login': 'Signed in',
  'product.created': 'Added the product {name}',
  'product.edited': 'Edited the product {name}',
  'review.hidden': 'Hid a review of {name} by {email}',
  'review.shown': 'Showed again a review of {name} by {email}',
  'product.price': 'Changed the price of {name} from {old} to {new}',
  'stock.added': 'Added stock to {name}: {old} → {new}',
  'stock.set': 'Corrected the stock of {name}: {old} → {new}',
  'items.added': 'Added {n} items to {name}',
  'items.removed': 'Removed an item from {name}',
  'items.expired': 'Marked an item of {name} as expired',
  'items.restored': 'Made an expired item of {name} available again',
  'order.status': 'Changed order {no} from {old} to {new}',
  'order.refund': 'Gave {amount} back to the balance for cancelled order {no}',
  'order.delivery': 'Saved the delivery details of order {no}',
  'order.khqr_paid': 'Order {no} was paid by KHQR (confirmed by Bakong)',
  'khqr.settings': 'Changed the KHQR settings: {state}',
  'khqr.test_paid': 'Bakong confirmed a test KHQR payment ({amount})',
  'topup.khqr_paid': 'A top-up of {amount} for {email} was paid by KHQR (confirmed by Bakong)',
  'khqr.problem': 'A KHQR payment for {what} needs checking: {why}',
  'order.expired': 'Order {no} was cancelled automatically (not paid in time)',
  'orders.expiry': 'Changed the time limit for unpaid orders: {state}',
  'payment.settings': 'Changed the payment settings: {methods}',
  'staff.created': 'Added the staff account {email} ({role})',
  'staff.updated': 'Changed the access of {email} ({role})',
  'staff.suspended': 'Suspended the staff account {email}',
  'staff.reactivated': 'Reactivated the staff account {email}',
  'staff.password': 'Changed the password of {email}',
  'staff.2fa_on': 'Turned on two-step login for {email}',
  'staff.2fa_off': 'Turned off two-step login for {email}',
  'staff.2fa_codes': 'Made new recovery codes for {email}',
  'admin.recovery_used': 'Signed in with a recovery code',
  'backup.run': 'Made a backup by hand',
  'notify.settings': 'Changed the Telegram alerts: {state}',
  'promo.topup_bonus': 'Changed the top-up bonus: {state}',
  'coupon.created': 'Created the coupon {code}',
  'coupon.on': 'Turned on the coupon {code}',
  'coupon.off': 'Turned off the coupon {code}',
  'coupon.deleted': 'Deleted the coupon {code}',
  'promo.sale_started': 'Started a flash sale: {name} for {price}',
  'promo.sale_ended': 'Ended the flash sale on {name}',
  'promo.bundle_created': 'Created the bundle {name} for {price}',
  'promo.bundle_on': 'Turned on the bundle {name}',
  'promo.bundle_off': 'Turned off the bundle {name}',
  'promo.bundle_delete': 'Deleted the bundle {name}',
  'promo.members': 'Changed the member levels: {state}',
  'promo.invite': 'Changed the invite reward: {state}',
  'orders.export': 'Downloaded {n} orders as a spreadsheet (CSV)',
  'reports.export': 'Downloaded the 12-month report (CSV)',
  'support.chat': 'Changed the customer chat button: {state}',
  'settings.numbering': 'Changed the sequence: orders like {example}, top-up references like {topup}',
  'customer.suspended': 'Suspended the customer {email}',
  'customer.reactivated': 'Reactivated the customer {email}',
  'category.added': 'Added the category {name}',
  'category.edited': 'Renamed the category to {name}',
  'category.deleted': 'Deleted the category {name}',
  'topup.approved': 'Approved a top-up of {amount} for {email}',
  'topup.rejected': 'Rejected a top-up of {amount} for {email}',
  'topup.approved_tg': 'Approved a top-up of {amount} for {email} from Telegram ({who})',
  'topup.rejected_tg': 'Rejected a top-up of {amount} for {email} from Telegram ({who})',
  'wallet.adjusted': 'Changed the balance of {email} by {amount}: {note}',
};

// The filter on the Activity page: key -> label and the actions it covers.
const GROUPS = {
  products: { label: 'Products', actions: ['product.created', 'product.edited', 'product.price', 'category.added', 'category.edited', 'category.deleted', 'review.hidden', 'review.shown'] },
  stock: { label: 'Stock', actions: ['stock.added', 'stock.set', 'items.added', 'items.removed', 'items.expired', 'items.restored'] },
  orders: { label: 'Orders', actions: ['order.status', 'order.refund', 'order.delivery', 'order.expired', 'order.khqr_paid', 'orders.export', 'reports.export'] },
  payments: { label: 'Payments', actions: ['payment.settings', 'settings.numbering', 'backup.run', 'promo.topup_bonus', 'coupon.created', 'coupon.on', 'coupon.off', 'coupon.deleted', 'promo.sale_started', 'promo.sale_ended', 'promo.bundle_created', 'promo.bundle_on', 'promo.bundle_off', 'promo.bundle_delete', 'promo.members', 'promo.invite', 'notify.settings', 'support.chat', 'orders.expiry', 'khqr.settings', 'khqr.test_paid'] },
  customers: { label: 'Customers', actions: ['customer.suspended', 'customer.reactivated', 'topup.approved', 'topup.rejected', 'topup.approved_tg', 'topup.rejected_tg', 'topup.khqr_paid', 'khqr.problem', 'wallet.adjusted'] },
  staff: { label: 'Staff', actions: ['staff.created', 'staff.updated', 'staff.suspended', 'staff.reactivated', 'staff.password', 'staff.2fa_on', 'staff.2fa_off', 'staff.2fa_codes'] },
  signins: { label: 'Sign-ins', actions: ['admin.login', 'admin.recovery_used'] },
};

function createActivity(db) {
  const insert = db.prepare('INSERT INTO activity_log (admin_id, action, detail, created_at) VALUES (?, ?, ?, ?)');
  return {
    // Never throws: a problem writing the log must not stop the admin's real change from going through.
    log(adminId, action, detail = {}) {
      if (!Object.hasOwn(ACTION_LABEL, action)) return;
      try { insert.run(adminId ?? null, action, JSON.stringify(detail), Date.now()); } catch (err) { console.error('Activity log failed:', err.message); }
    },
    // Newest first. `group` must be a key of GROUPS (anything else means "everything").
    list({ group = '', limit = 200 } = {}) {
      const g = Object.hasOwn(GROUPS, group) ? GROUPS[group] : null;
      const marks = g ? g.actions.map(() => '?').join(',') : '';
      const rows = db.prepare(`SELECT l.*, u.email FROM activity_log l LEFT JOIN users u ON u.id = l.admin_id
        ${g ? `WHERE l.action IN (${marks})` : ''} ORDER BY l.id DESC LIMIT ?`).all(...(g ? g.actions : []), limit);
      return rows.map((r) => { let detail = {}; try { detail = JSON.parse(r.detail); } catch { /* keep empty */ } return { ...r, detail }; });
    },
  };
}

module.exports = { createActivity, ACTION_LABEL, GROUPS };
