// Adds sample DIGITAL products (game top-ups, subscriptions, licences, a course) so you can try the shop.
// Safe to run again: it only adds products whose name is not in the shop yet. For samples already there it only
// fills in a missing product type; prices, stock, visibility and types you set yourself are never changed.
// Each sample is also put in a category (Games, Streaming...). The prices are examples. Edit them in Admin > Products, or hide what you do not sell.
require('dotenv').config({ quiet: true });
const path = require('node:path');
const { openDb } = require('../src/db');

const db = openDb(process.env.DB_FILE || path.join(__dirname, '..', 'data', 'app.db'));

// Categories for browsing: [English name, Khmer name]
const CATEGORIES = {
  games: ['Games', 'ហ្គេម'],
  streaming: ['Streaming', 'ភាពយន្ត និងតន្ត្រី'],
  apps: ['Apps & Subscriptions', 'កម្មវិធី និងការជាវ'],
  software: ['Software', 'កម្មវិធីកុំព្យូទ័រ'],
  gift: ['Gift Cards', 'កាតអំណោយ'],
  courses: ['Courses', 'វគ្គសិក្សា'],
};
// Which category each sample belongs to
const CATEGORY_OF = {
  'Mobile Legends 86 Diamonds': 'games', 'Free Fire 100 Diamonds': 'games', 'PUBG Mobile 325 UC': 'games',
  'Netflix Premium (1 month)': 'streaming', 'Spotify Premium (1 month)': 'streaming', 'YouTube Premium (1 month)': 'streaming',
  'Canva Pro (1 year)': 'apps', 'Telegram Premium (3 months)': 'apps',
  'Microsoft 365 Personal (1 year)': 'software', 'Windows 11 Pro Licence Key': 'software',
  'Google Play Gift Card $10': 'gift', 'Steam Wallet Code $10': 'gift',
  'Excel for Beginners: Video Course (Khmer)': 'courses',
};

// [name, Khmer name, type, description, price in USD cents, stock (codes you have)]
const items = [
  ['Mobile Legends 86 Diamonds', 'ពេជ្រ Mobile Legends ៨៦', 'topup',
    'Top-up for Mobile Legends: Bang Bang. Enter your Game ID and Server ID at checkout. Credited within minutes of payment.', 150, 500],
  ['Free Fire 100 Diamonds', 'ពេជ្រ Free Fire ១០០', 'topup',
    'Top-up for Garena Free Fire. Enter your Player ID at checkout. Credited within minutes of payment.', 120, 500],
  ['PUBG Mobile 325 UC', 'PUBG Mobile 325 UC', 'topup',
    'Unknown Cash for PUBG Mobile. Enter your Character ID at checkout.', 500, 200],
  ['Netflix Premium (1 month)', 'Netflix Premium (១ ខែ)', 'subscription',
    'One month of Netflix Premium, 4K on up to 4 screens. Your login details are sent after payment.', 450, 50],
  ['Spotify Premium (1 month)', 'Spotify Premium (១ ខែ)', 'subscription',
    'One month of ad-free music with offline downloads. Activation details are sent after payment.', 250, 80],
  ['YouTube Premium (1 month)', 'YouTube Premium (១ ខែ)', 'subscription',
    'Ad-free YouTube and YouTube Music for one month. Activation details are sent after payment.', 300, 60],
  ['Canva Pro (1 year)', 'Canva Pro (១ ឆ្នាំ)', 'subscription',
    'A full year of Canva Pro: Brand Kit, Magic Resize, millions of premium templates and photos. Invitation sent after payment.', 900, 40],
  ['Microsoft 365 Personal (1 year)', 'Microsoft 365 Personal (១ ឆ្នាំ)', 'license',
    'Word, Excel, PowerPoint and 1 TB OneDrive for a year. Your activation key is sent after payment.', 2000, 25],
  ['Windows 11 Pro Licence Key', 'កូដ Windows 11 Pro', 'license',
    'Genuine activation key for Windows 11 Pro (1 PC). The key and how to use it are sent after payment.', 1200, 30],
  ['Google Play Gift Card $10', 'កាតអំណោយ Google Play $១០', 'giftcard',
    'US Google Play gift card, $10 value. The redeem code is sent after payment.', 1050, 100],
  ['Steam Wallet Code $10', 'កូដ Steam Wallet $១០', 'giftcard',
    'Adds $10 to your Steam wallet. The redeem code is sent after payment.', 1050, 100],
  ['Telegram Premium (3 months)', 'Telegram Premium (៣ ខែ)', 'subscription',
    'Three months of Telegram Premium. Give your @username as your contact at checkout.', 1200, 40],
  ['Excel for Beginners: Video Course (Khmer)', 'វគ្គសិក្សា Excel សម្រាប់អ្នកចាប់ផ្តើម (ភាសាខ្មែរ)', 'course',
    'Self-paced video course in Khmer, 4 hours with practice files. The private watch link is sent after payment.', 1500, 999],
];

// Sample text from the first version of this script, which asked for IDs in the order note.
// A description is only updated if you never edited it.
const OLD_TEXT = {
  'Mobile Legends 86 Diamonds': 'Top-up for Mobile Legends: Bang Bang. Send us your Game ID and Server ID in the order note. Credited within minutes of payment.',
  'Free Fire 100 Diamonds': 'Top-up for Garena Free Fire. Send us your Player ID in the order note. Credited within minutes of payment.',
  'PUBG Mobile 325 UC': 'Unknown Cash for PUBG Mobile. Send us your Character ID in the order note.',
  'Telegram Premium (3 months)': 'Three months of Telegram Premium. Send us your @username in the order note.',
};

const exists = db.prepare('SELECT 1 FROM products WHERE name = ?');
const insert = db.prepare(`INSERT INTO products (name, name_km, product_type, description, price_cents, stock, is_digital, active, category_id, created_at)
  VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`);
const findCategory = db.prepare('SELECT id FROM categories WHERE name = ? COLLATE NOCASE');
const makeCategory = db.prepare('INSERT INTO categories (name, name_km, created_at) VALUES (?, ?, ?)');
let createdCategories = 0;
// A category you already made with the same name is reused, never duplicated.
const categoryId = (key) => {
  const [name, km] = CATEGORIES[key];
  const found = findCategory.get(name);
  if (found) return found.id;
  createdCategories += 1;
  return Number(makeCategory.run(name, km, Date.now()).lastInsertRowid);
};
const setCategory = db.prepare('UPDATE products SET category_id = ? WHERE name = ? AND category_id IS NULL');
// Samples added before product types existed get their type. A type you already chose is never changed.
const setType = db.prepare('UPDATE products SET product_type = ? WHERE name = ? AND is_digital = 1 AND product_type IS NULL');
const setText = db.prepare('UPDATE products SET description = ? WHERE name = ? AND description = ?');
let added = 0; let updated = 0; let categorised = 0;
for (const [name, km, type, description, cents, stock] of items) {
  if (exists.get(name)) {
    updated += setType.run(type, name).changes;
    if (OLD_TEXT[name]) setText.run(description, name, OLD_TEXT[name]);
    categorised += setCategory.run(categoryId(CATEGORY_OF[name]), name).changes; // only if it has no category yet
    continue;
  }
  insert.run(name, km, type, description, cents, stock, categoryId(CATEGORY_OF[name]), Date.now());
  added += 1;
}
const parts = [];
if (added) parts.push(`Added ${added} sample digital product${added === 1 ? '' : 's'}`);
if (updated) parts.push(`set the type on ${updated} existing sample${updated === 1 ? '' : 's'}`);
if (createdCategories) parts.push(`created ${createdCategories} categor${createdCategories === 1 ? 'y' : 'ies'}`);
if (categorised) parts.push(`put ${categorised} existing sample${categorised === 1 ? '' : 's'} in a category`);
console.log(parts.length
  ? `${parts.join('; ')}. Edit or hide them in Admin > Products.`
  : 'All the sample digital products are already in the shop; nothing added.');
