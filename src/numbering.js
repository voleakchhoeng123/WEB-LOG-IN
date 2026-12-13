// How numbers look on screen: order numbers (#00001) and the top-up reference prefix (TOPUP-). The database only ever stores the
// plain id; the look is decided here, and the admin can change it in More -> Settings. One shop per process, so one setting.

const DEFAULTS = { orderPrefix: '#', orderDigits: 5, topupPrefix: 'TOPUP-' };
let current = { ...DEFAULTS };

const orderNo = (id) => `${current.orderPrefix}${String(id).padStart(current.orderDigits, '0')}`;
const topupPrefix = () => current.topupPrefix;
const get = () => ({ ...current });
const apply = (cfg) => { current = { ...DEFAULTS, ...cfg }; };

// Checks the form. Returns { errors: [english message], values } where values is what to save.
function parse(body) {
  const errors = [];
  const orderPrefix = String(body.order_prefix ?? '').trim();
  const digits = String(body.order_digits ?? '').trim();
  const topup = String(body.topup_prefix ?? '').trim().toUpperCase();
  if (!/^[A-Za-z0-9#_-]{0,8}$/.test(orderPrefix)) errors.push('The order number prefix can have up to 8 letters, digits, # - or _.');
  if (!/^[1-8]$/.test(digits)) errors.push('The order number length must be a whole number from 1 to 8.');
  if (!/^[A-Z0-9_-]{2,10}$/.test(topup)) errors.push('The top-up reference prefix needs 2 to 10 letters, digits, - or _.');
  return { errors, values: { orderPrefix, orderDigits: /^[1-8]$/.test(digits) ? Number(digits) : DEFAULTS.orderDigits, topupPrefix: topup }, raw: { orderPrefix, digits, topup } };
}

module.exports = { orderNo, topupPrefix, get, apply, parse, DEFAULTS };
