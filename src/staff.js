// Staff & Permissions: who may open and change what in the admin area.
// An admin account with no staff_role is an Owner (full access), exactly as before this feature existed.
// Every other staff account has a role and an explicit list of permissions. The server checks them on every request.

const PERMISSIONS = [
  { key: 'dashboard', label: 'Dashboard (sales and profit numbers)' },
  { key: 'orders', label: 'Orders and delivery' },
  { key: 'products', label: 'Products, categories and inventory' },
  { key: 'customers', label: 'Customers (view and suspend)' },
  { key: 'balance', label: "Change a customer's balance" },
  { key: 'payments', label: 'Payments, top-up requests and transactions' },
  { key: 'promotions', label: 'Promotions' },
  { key: 'notifications', label: 'Notifications (Telegram alerts)' },
  { key: 'sequence', label: 'Sequence' },
  { key: 'activity', label: 'Activity Logs' },
];
const ALL = PERMISSIONS.map((p) => p.key);
const OWNER_ONLY = 'staff'; // managing staff is never handed out: only Owners have it

const ROLES = {
  owner: { label: 'Owner', perms: [...ALL, OWNER_ONLY], blurb: 'Everything, including staff.' },
  manager: { label: 'Manager', perms: ['dashboard', 'orders', 'products', 'customers', 'payments', 'promotions', 'notifications', 'activity'], blurb: 'Runs the shop day to day. No staff, no balance changes, no numbering.' },
  support: { label: 'Support', perms: ['orders', 'customers'], blurb: 'Helps customers: orders, delivery and customers.' },
  inventory: { label: 'Inventory', perms: ['dashboard', 'products', 'orders'], blurb: 'Keeps products and stock in order, and sees orders.' },
  finance: { label: 'Finance', perms: ['dashboard', 'payments', 'customers', 'activity'], blurb: 'Checks payments and approves top-ups.' },
};
const ROLE_ORDER = ['owner', 'manager', 'support', 'inventory', 'finance'];

const isOwner = (u) => !!u && !!u.is_admin && (!u.staff_role || u.staff_role === 'owner');

// The permissions a user really has. Non-admins have none.
function permissionsOf(u) {
  if (!u || !u.is_admin) return [];
  if (isOwner(u)) return [...ALL, OWNER_ONLY];
  if (typeof u.permissions === 'string') return u.permissions.split(',').filter((k) => ALL.includes(k));
  return (ROLES[u.staff_role]?.perms || []).filter((k) => ALL.includes(k));
}
const can = (u, perm) => permissionsOf(u).includes(perm);

const roleKey = (u) => (isOwner(u) ? 'owner' : ROLES[u.staff_role] ? u.staff_role : 'custom');
const roleLabel = (u) => (roleKey(u) === 'custom' ? 'Custom' : ROLES[roleKey(u)].label);

// Where a staff member lands: the first page they are allowed to open.
const LANDING = [['dashboard', '/admin'], ['orders', '/admin/orders'], ['products', '/admin/products'], ['customers', '/admin/customers'],
  ['payments', '/admin/payments'], ['promotions', '/admin/promotions'], ['activity', '/admin/activity'], ['sequence', '/admin/sequence']];
const firstAllowedPath = (u) => (LANDING.find(([perm]) => can(u, perm)) || [null, '/admin/more'])[1];

// Which permission a page needs. 'any' = every staff member, null = nobody but Owners (anything not listed here is closed by default).
const RULES = [
  [/^\/admin\/?$/, 'any'], // the Dashboard route sends people without the Dashboard permission to their own first page
  [/^\/admin\/login$/, 'any'], [/^\/admin\/more$/, 'any'], [/^\/admin\/my-account(\/password|\/2fa\/(start|confirm|codes|off))?$/, 'any'],
  [/^\/admin\/staff(\/|$)/, 'staff'],
  [/^\/admin\/customers\/\d+\/balance$/, 'balance'],
  [/^\/admin\/customers(\/|$)/, 'customers'],
  [/^\/admin\/(payments|topups|transactions|refunds)(\/|$)/, 'payments'],
  [/^\/admin\/reports(\.csv)?$/, 'dashboard'],
  [/^\/admin\/support$/, 'notifications'],
  [/^\/admin\/promotions(\/|$)/, 'promotions'],
  [/^\/admin\/notifications(\/|$)/, 'notifications'],
  [/^\/admin\/(sequence|settings)$/, 'sequence'],
  [/^\/admin\/activity$/, 'activity'],
  [/^\/admin\/(orders|delivery)(\/|$)/, 'orders'],
  [/^\/admin\/(products|categories|inventory)(\/|$)/, 'products'],
];
const permissionFor = (path) => { const r = RULES.find(([re]) => re.test(path)); return r ? r[1] : null; };

// Middleware: stops a signed-in staff member from opening a page their role does not include.
// Guests and customers are left to the normal admin checks (log in / not allowed).
function gate(onDenied) {
  return (req, res, next) => {
    if (!req.path.startsWith('/admin') || !req.user?.is_admin) return next();
    const need = permissionFor(req.path);
    if (need === 'any' || (need && can(req.user, need))) return next();
    if (need === null && isOwner(req.user)) return next(); // an Owner is never locked out by a missing rule
    return onDenied(req, res);
  };
}

module.exports = { PERMISSIONS, ALL, ROLES, ROLE_ORDER, OWNER_ONLY, permissionsOf, can, isOwner, roleKey, roleLabel, firstAllowedPath, permissionFor, gate };
