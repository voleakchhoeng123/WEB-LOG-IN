// Cambodian numbers: 012 345 678, 096 123 4567, +855 12 345 678 ... -> national form "012345678". Anything else -> null.
function normalizePhone(input) {
  let p = String(input ?? '').trim().replace(/[\s\-().]/g, '');
  if (p.startsWith('+855')) p = `0${p.slice(4)}`;
  else if (p.startsWith('855')) p = `0${p.slice(3)}`;
  return /^0[1-9]\d{7,8}$/.test(p) ? p : null;
}

module.exports = { normalizePhone };
