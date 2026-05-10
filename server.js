const express = require('express');
const session = require('express-session');
const Database = require('better-sqlite3');
const multer = require('multer');
const nodemailer = require('nodemailer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = parseInt(process.env.PORT, 10) || 5000;

const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new Database(path.join(__dirname, 'data.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = OFF');

db.exec(`
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  price REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'available',
  description TEXT
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  contact TEXT,
  email TEXT,
  id_proof TEXT,
  document TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  room_id INTEGER NOT NULL DEFAULT 0,
  check_in TEXT NOT NULL,
  check_out TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked',
  total REAL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(customer_id) REFERENCES customers(id)
);
CREATE TABLE IF NOT EXISTS site_content (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS booking_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL,
  customer_id INTEGER,
  doc_type TEXT,
  file_path TEXT NOT NULL,
  original_name TEXT,
  uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(booking_id) REFERENCES bookings(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS booking_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  check_in TEXT NOT NULL,
  check_out TEXT NOT NULL,
  guests INTEGER DEFAULT 1,
  room_type TEXT,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL,
  amount REAL NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash',
  type TEXT NOT NULL DEFAULT 'advance',
  notes TEXT,
  paid_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(booking_id) REFERENCES bookings(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_payments_booking ON payments(booking_id);
CREATE TABLE IF NOT EXISTS visitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor_id TEXT UNIQUE NOT NULL,
  name TEXT,
  email TEXT,
  phone TEXT,
  first_seen TEXT DEFAULT CURRENT_TIMESTAMP,
  last_seen TEXT DEFAULT CURRENT_TIMESTAMP,
  visit_count INTEGER DEFAULT 1,
  ip TEXT,
  user_agent TEXT
);
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor_id TEXT NOT NULL,
  path TEXT,
  ip TEXT,
  user_agent TEXT,
  referrer TEXT,
  visited_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_visits_vid ON visits(visitor_id);
CREATE INDEX IF NOT EXISTS idx_visitors_phone ON visitors(phone);
CREATE INDEX IF NOT EXISTS idx_visitors_email ON visitors(email);
CREATE INDEX IF NOT EXISTS idx_customers_contact ON customers(contact);
CREATE INDEX IF NOT EXISTS idx_customers_email ON customers(email);

CREATE TABLE IF NOT EXISTS room_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  image TEXT,
  short_desc TEXT,
  description TEXT,
  features TEXT,
  display_order INTEGER DEFAULT 0
);
`);

// ---- Lightweight migrations: add columns if missing ----
function addColumnIfMissing(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.find(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}
addColumnIfMissing('rooms', 'image', 'TEXT');
addColumnIfMissing('rooms', 'features', 'TEXT');
addColumnIfMissing('bookings', 'guests', 'INTEGER DEFAULT 1');
addColumnIfMissing('bookings', 'guest_details', 'TEXT');
addColumnIfMissing('bookings', 'rooms_count', 'INTEGER DEFAULT 1');
addColumnIfMissing('bookings', 'room_number', 'TEXT');
addColumnIfMissing('bookings', 'room_type', 'TEXT');
addColumnIfMissing('bookings', 'upload_token', 'TEXT');
addColumnIfMissing('booking_requests', 'guest_details', 'TEXT');
addColumnIfMissing('booking_requests', 'rooms_required', 'INTEGER DEFAULT 1');
addColumnIfMissing('booking_requests', 'country_code', 'TEXT');
addColumnIfMissing('booking_documents', 'guest_index', 'INTEGER DEFAULT 0');
addColumnIfMissing('booking_documents', 'guest_name', 'TEXT');
addColumnIfMissing('room_types', 'price', 'REAL DEFAULT 0');

// Seed room types (only if table is empty)
const rtCount = db.prepare('SELECT COUNT(*) AS c FROM room_types').get().c;
if (rtCount === 0) {
  const seed = db.prepare(`INSERT INTO room_types (slug, name, image, short_desc, description, features, display_order) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  seed.run('suite', 'Suite', 'img/room-suite.jpg', 'Spacious luxury suite with living area', 'Our Suite offers an expansive layout with a separate living area, premium furnishings, and panoramic views. Perfect for extended stays, special celebrations, and discerning guests who appreciate fine detail.', 'King-size Bed, Separate Living Area, Bathtub, Smart TV, Mini Bar, City View, Premium Toiletries, 24x7 Room Service', 1);
  seed.run('deluxe', 'Deluxe', 'img/room-deluxe.jpg', 'Elegant deluxe room with modern comfort', 'The Deluxe room blends modern comfort with timeless elegance. Spacious enough to relax, refined enough to remember — ideal for couples or business travellers.', 'Queen-size Bed, Work Desk, Smart TV, Tea/Coffee Maker, Air Conditioning, Premium Linens, Free Wi-Fi, Daily Housekeeping', 2);
  seed.run('twin', 'Twin Bed', 'img/twin-enhanced.png', 'Twin bed room ideal for friends or family', 'The Twin Bed room features two well-appointed single beds, perfect for friends, colleagues, or families travelling together. Bright, airy, and thoughtfully designed.', 'Two Single Beds, Smart TV, Tea/Coffee Maker, Air Conditioning, Free Wi-Fi, Wardrobe, Daily Housekeeping', 3);
}

const defaults = {
  hotel_name: 'The Dream Residency',
  tagline: 'A Boutique Stay of Elegance & Comfort',
  about: 'Welcome to The Dream Residency — a premium boutique hotel offering modern rooms, fine dining, and personalized hospitality. Whether you are visiting for business, leisure, or a special celebration, our dedicated team ensures every moment of your stay is memorable.',
  hero_image: 'img/lobby.png',
  about_image: 'img/collage.png',
  dining_text: 'Savour authentic flavours at our in-house restaurant. From traditional Indian cuisine to continental favourites, our chefs craft every dish with care, using the freshest seasonal ingredients.',
  dining_image: '',
  amenities: 'Free Wi-Fi, 24x7 Room Service, Restaurant, Power Backup, Parking, Laundry, Travel Desk, Conference Hall',
  phone: '+91 9324796576',
  phone2: '',
  email: 'contact@dreamresidency.com',
  address: 'The Dream Residency, Plot No 13, Opposite Ansa Industrial Estate (G-Wing), Saki Vihar Road, Near Sakinaka Metro Station, On the Powai–Sakinaka, main road route, near L&T Gate, Navajeevan Society, Sakinaka, Mumbai, Maharashtra 400072',
  admin_email: '',
  smtp_host: '',
  smtp_port: '587',
  smtp_user: '',
  smtp_pass: '',
  smtp_from_name: 'The Dream Residency',
  document_storage_path: './uploads/customer_documents',
  default_checkin_time: '11:00'
};
const upsert = db.prepare('INSERT OR IGNORE INTO site_content (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(defaults)) upsert.run(k, v);

// Migration: patch any existing empty image values to bundled img/ paths
db.exec(`
  UPDATE site_content SET value='img/lobby.png'        WHERE key='hero_image'  AND (value='' OR value IS NULL);
  UPDATE site_content SET value='img/corridor.jpg'     WHERE key='about_image' AND (value='' OR value IS NULL);
  UPDATE room_types   SET image='img/room-suite.jpg'   WHERE slug='suite'  AND (image='' OR image IS NULL);
  UPDATE room_types   SET image='img/room-deluxe.jpg'  WHERE slug='deluxe' AND (image='' OR image IS NULL);
  UPDATE room_types   SET image='img/twin-enhanced.png' WHERE slug='twin'  AND (image='' OR image IS NULL);
`);

const ADMIN_USER = 'Harsh@2003';
const ADMIN_PASS = 'Dream@2010';

function getSetting(key, fallback = '') {
  const r = db.prepare('SELECT value FROM site_content WHERE key=?').get(key);
  return (r && r.value) || fallback;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO site_content (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value ?? ''));
}

function resolveDocStorage() {
  let p = getSetting('document_storage_path', './uploads/customer_documents');
  if (!path.isAbsolute(p)) p = path.join(__dirname, p);
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
  return p;
}

// Generate a secure random upload token
function generateUploadToken() {
  return crypto.randomBytes(24).toString('hex');
}

// ---- SMTP: auto-detect provider settings from email domain ----
const SMTP_PROVIDERS = {
  'gmail.com': { host: 'smtp.gmail.com', port: 587 },
  'googlemail.com': { host: 'smtp.gmail.com', port: 587 },
  'outlook.com': { host: 'smtp.office365.com', port: 587 },
  'hotmail.com': { host: 'smtp.office365.com', port: 587 },
  'live.com': { host: 'smtp.office365.com', port: 587 },
  'office365.com': { host: 'smtp.office365.com', port: 587 },
  'yahoo.com': { host: 'smtp.mail.yahoo.com', port: 587 },
  'yahoo.co.in': { host: 'smtp.mail.yahoo.com', port: 587 },
  'yahoo.in': { host: 'smtp.mail.yahoo.com', port: 587 },
  'zoho.com': { host: 'smtp.zoho.com', port: 587 },
  'zoho.in': { host: 'smtp.zoho.in', port: 587 },
  'icloud.com': { host: 'smtp.mail.me.com', port: 587 },
  'me.com': { host: 'smtp.mail.me.com', port: 587 }
};
function detectSmtp(email) {
  if (!email || !email.includes('@')) return null;
  const dom = email.split('@')[1].toLowerCase().trim();
  return SMTP_PROVIDERS[dom] || null;
}

// Convert common cloud-share URLs to direct-access URLs
function normalizeImageUrl(u) {
  if (!u) return u;
  let s = String(u).trim();
  let m = s.match(/drive\.google\.com\/file\/d\/([^/?#]+)/);
  if (m) return `https://drive.google.com/uc?export=view&id=${m[1]}`;
  m = s.match(/drive\.google\.com\/open\?id=([^&]+)/);
  if (m) return `https://drive.google.com/uc?export=view&id=${m[1]}`;
  if (s.includes('dropbox.com') && !/[?&]raw=1/.test(s)) {
    s = s.replace(/[?&]dl=\d/, '');
    s += (s.includes('?') ? '&' : '?') + 'raw=1';
  }
  return s;
}

async function sendMail({ to, subject, html, text }) {
  const host = getSetting('smtp_host');
  const user = getSetting('smtp_user');
  const pass = getSetting('smtp_pass');
  if (!host || !user || !pass) return { sent: false, reason: 'SMTP not configured. Open Site Content → Email Settings.' };
  const port = parseInt(getSetting('smtp_port', '587'));
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
    tls: { rejectUnauthorized: false }
  });
  const fromName = getSetting('smtp_from_name', 'The Dream Residency');
  await transporter.sendMail({
    from: `"${fromName}" <${user}>`,
    to,
    cc: getSetting('admin_email') || undefined,
    subject,
    text,
    html
  });
  return { sent: true };
}

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(require('cookie-parser')());
app.use(session({
  secret: 'dream-residency-secret-2024',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, maxAge: 1000 * 60 * 60 * 8 }
}));

function ensureVisitorCookie(req, res, next) {
  let vid = req.cookies && req.cookies.dr_vid;
  if (!vid) {
    vid = 'v_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    res.cookie('dr_vid', vid, { httpOnly: false, maxAge: 1000 * 60 * 60 * 24 * 365 * 2, sameSite: 'lax' });
  }
  req.visitorId = vid;
  next();
}
app.use(ensureVisitorCookie);

app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(path.join(__dirname, 'public')));

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOAD_DIR),
  filename: (_, file, cb) => {
    const safe = file.originalname.replace(/[^a-z0-9.\-_]/gi, '_');
    cb(null, Date.now() + '_' + safe);
  }
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

const docStorage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, resolveDocStorage()),
  filename: (req, file, cb) => {
    const safe = file.originalname.replace(/[^a-z0-9.\-_]/gi, '_');
    cb(null, `bk${req.params.id || req.params.token || 'pub'}_${Date.now()}_${safe}`);
  }
});
const docUpload = multer({ storage: docStorage, limits: { fileSize: 15 * 1024 * 1024 } });

function requireAdmin(req, res, next) {
  if (req.session && req.session.admin) return next();
  return res.status(401).json({ error: 'Unauthorized' });
}

// Auth
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  if (username === ADMIN_USER && password === ADMIN_PASS) {
    req.session.admin = true;
    return res.json({ ok: true });
  }
  res.status(401).json({ error: 'Invalid credentials' });
});
app.post('/api/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});
app.get('/api/me', (req, res) => res.json({ admin: !!(req.session && req.session.admin) }));

// Site content (public read)
app.get('/api/content', (_, res) => {
  const rows = db.prepare('SELECT key, value FROM site_content').all();
  const out = {};
  rows.forEach(r => out[r.key] = r.value);
  res.json(out);
});
app.put('/api/content', requireAdmin, (req, res) => {
  const body = req.body || {};
  const probeEmail = body.smtp_user || body.admin_email || '';
  const detected = detectSmtp(probeEmail);
  if (detected) {
    const curHost = (body.smtp_host !== undefined ? body.smtp_host : getSetting('smtp_host')) || '';
    const curPort = (body.smtp_port !== undefined ? body.smtp_port : getSetting('smtp_port')) || '';
    if (!curHost) body.smtp_host = detected.host;
    if (!curPort) body.smtp_port = String(detected.port);
  }
  for (const [k, v] of Object.entries(body)) setSetting(k, v);
  res.json({ ok: true, smtp_detected: !!detected });
});
app.post('/api/content/image', requireAdmin, upload.single('image'), (req, res) => {
  const key = req.body.key;
  if (!key) return res.status(400).json({ error: 'Missing key' });
  let url;
  if (req.file) {
    url = '/uploads/' + req.file.filename;
  } else if (req.body.url && String(req.body.url).trim()) {
    url = normalizeImageUrl(String(req.body.url).trim());
  } else {
    return res.status(400).json({ error: 'Provide a file or a URL' });
  }
  setSetting(key, url);
  res.json({ ok: true, url });
});
app.put('/api/content/image-url', requireAdmin, (req, res) => {
  const { key, url } = req.body || {};
  if (!key || !url) return res.status(400).json({ error: 'Missing key or url' });
  const normalized = normalizeImageUrl(url);
  setSetting(key, normalized);
  res.json({ ok: true, url: normalized });
});

// ---------- Room Types ----------
function rtToPublic(rt) {
  if (!rt) return null;
  const featArr = String(rt.features || '').split(/\r?\n|,/).map(s => s.trim()).filter(Boolean);
  return {
    id: rt.id,
    slug: rt.slug,
    category: rt.slug,
    name: rt.name,
    image: rt.image || '',
    short_desc: rt.short_desc || '',
    description: rt.description || '',
    features: featArr,
    price: rt.price || 0,
    display_order: rt.display_order || 0
  };
}
function findRoomType(idOrSlug) {
  const numeric = /^\d+$/.test(String(idOrSlug));
  return numeric
    ? db.prepare('SELECT * FROM room_types WHERE id=?').get(idOrSlug)
    : db.prepare('SELECT * FROM room_types WHERE slug=?').get(String(idOrSlug).toLowerCase());
}
function getRoomTypePrice(room_type) {
  if (!room_type) return 0;
  const rt = db.prepare('SELECT price FROM room_types WHERE slug=? OR name=?').get(
    String(room_type).toLowerCase(), room_type
  );
  return rt ? (parseFloat(rt.price) || 0) : 0;
}
app.get('/api/room-types', (_, res) => {
  const rows = db.prepare('SELECT * FROM room_types ORDER BY display_order, id').all();
  res.json(rows.map(rtToPublic));
});
app.put('/api/room-types/:key', requireAdmin, (req, res) => {
  const rt = findRoomType(req.params.key);
  if (!rt) return res.status(404).json({ error: 'Not found' });
  const { name, image, short_desc, description, features, display_order, price } = req.body || {};
  const featStr = Array.isArray(features) ? features.join('\n') : (features ?? rt.features);
  db.prepare('UPDATE room_types SET name=?, image=?, short_desc=?, description=?, features=?, display_order=?, price=? WHERE id=?')
    .run(
      name ?? rt.name,
      image ?? rt.image,
      short_desc ?? rt.short_desc,
      description ?? rt.description,
      featStr,
      display_order ?? rt.display_order,
      price !== undefined ? Number(price) : (rt.price || 0),
      rt.id
    );
  res.json({ ok: true });
});
app.post('/api/room-types/:key/image', requireAdmin, upload.single('image'), (req, res) => {
  const rt = findRoomType(req.params.key);
  if (!rt) return res.status(404).json({ error: 'Not found' });
  let url;
  if (req.file) url = '/uploads/' + req.file.filename;
  else if (req.body.url && String(req.body.url).trim()) url = normalizeImageUrl(String(req.body.url).trim());
  else return res.status(400).json({ error: 'Provide a file or url' });
  db.prepare('UPDATE room_types SET image=? WHERE id=?').run(url, rt.id);
  res.json({ ok: true, url });
});

// ---------- Rooms (inventory — optional, not required for bookings) ----------
app.get('/api/rooms', (_, res) => res.json(db.prepare('SELECT * FROM rooms ORDER BY number').all()));
app.post('/api/rooms', requireAdmin, (req, res) => {
  const { number, category, price, status, description, image, features } = req.body;
  if (!number || !category || price === undefined) return res.status(400).json({ error: 'Number, category, price are required' });
  try {
    const r = db.prepare('INSERT INTO rooms (number, category, price, status, description, image, features) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(number, category, price, status || 'available', description || '', image || '', features || '');
    res.json({ id: r.lastInsertRowid });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.put('/api/rooms/:id', requireAdmin, (req, res) => {
  const { number, category, price, status, description, image, features } = req.body;
  const cur = db.prepare('SELECT * FROM rooms WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE rooms SET number=?, category=?, price=?, status=?, description=?, image=?, features=? WHERE id=?')
    .run(
      number ?? cur.number,
      category ?? cur.category,
      price ?? cur.price,
      status ?? cur.status,
      description ?? cur.description,
      image ?? cur.image,
      features ?? cur.features,
      req.params.id
    );
  res.json({ ok: true });
});
app.post('/api/rooms/:id/image', requireAdmin, upload.single('image'), (req, res) => {
  const cur = db.prepare('SELECT * FROM rooms WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  let url;
  if (req.file) url = '/uploads/' + req.file.filename;
  else if (req.body.url && String(req.body.url).trim()) url = normalizeImageUrl(String(req.body.url).trim());
  else return res.status(400).json({ error: 'Provide a file or url' });
  db.prepare('UPDATE rooms SET image=? WHERE id=?').run(url, req.params.id);
  res.json({ ok: true, url });
});
app.delete('/api/rooms/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM rooms WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Customers ----------
app.get('/api/customers', requireAdmin, (_, res) => res.json(db.prepare('SELECT * FROM customers ORDER BY id DESC').all()));

app.post('/api/customers', requireAdmin, upload.single('document'), (req, res) => {
  const { name, contact, email, id_proof } = req.body;
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Name is required' });
  if (!id_proof || !String(id_proof).trim()) return res.status(400).json({ error: 'ID proof number is required' });
  const document = req.file ? '/uploads/' + req.file.filename : null;
  const r = db.prepare('INSERT INTO customers (name, contact, email, id_proof, document) VALUES (?, ?, ?, ?, ?)')
    .run(name.trim(), contact || '', email || '', id_proof.trim(), document);
  res.json({ id: r.lastInsertRowid });
});
app.put('/api/customers/:id', requireAdmin, upload.single('document'), (req, res) => {
  const { name, contact, email, id_proof } = req.body;
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Name is required' });
  if (!id_proof || !String(id_proof).trim()) return res.status(400).json({ error: 'ID proof number is required' });
  if (req.file) {
    db.prepare('UPDATE customers SET name=?, contact=?, email=?, id_proof=?, document=? WHERE id=?')
      .run(name.trim(), contact || '', email || '', id_proof.trim(), '/uploads/' + req.file.filename, req.params.id);
  } else {
    db.prepare('UPDATE customers SET name=?, contact=?, email=?, id_proof=? WHERE id=?')
      .run(name.trim(), contact || '', email || '', id_proof.trim(), req.params.id);
  }
  res.json({ ok: true });
});

// ---------- Bookings ----------
app.get('/api/bookings', requireAdmin, (_, res) => {
  const rows = db.prepare(`
    SELECT
      b.id, b.customer_id, b.room_id, b.check_in, b.check_out, b.status, b.total,
      b.guests, b.guest_details, b.rooms_count, b.created_at, b.upload_token,
      c.name AS customer_name, c.contact AS customer_contact, c.email AS customer_email,
      COALESCE(b.room_number, r.number, '') AS room_number,
      COALESCE(b.room_type, r.category, '') AS room_category,
      COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS paid,
      COALESCE(b.total, 0) - COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS pending
    FROM bookings b
    JOIN customers c ON c.id = b.customer_id
    LEFT JOIN rooms r ON r.id = b.room_id AND b.room_id > 0
    ORDER BY b.id DESC
  `).all();
  rows.forEach(r => { try { r.guests_list = r.guest_details ? JSON.parse(r.guest_details) : []; } catch { r.guests_list = []; } });
  res.json(rows);
});

app.get('/api/bookings/:id', requireAdmin, (req, res) => {
  const b = db.prepare(`
    SELECT
      b.id, b.customer_id, b.room_id, b.check_in, b.check_out, b.status, b.total,
      b.guests, b.guest_details, b.rooms_count, b.created_at, b.upload_token,
      c.name AS customer_name, c.contact AS customer_contact, c.email AS customer_email,
      c.id_proof AS customer_id_proof,
      COALESCE(b.room_number, r.number, '') AS room_number,
      COALESCE(b.room_type, r.category, '') AS room_category,
      COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS paid
    FROM bookings b
    JOIN customers c ON c.id = b.customer_id
    LEFT JOIN rooms r ON r.id = b.room_id AND b.room_id > 0
    WHERE b.id = ?
  `).get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  let guests = [];
  if (b.guest_details) { try { guests = JSON.parse(b.guest_details); } catch { } }
  res.json({ ...b, guests });
});

// Helper: compute total = nights × room price × rooms_count
function computeTotal({ check_in, check_out, room_price, rooms_count }) {
  const ci = new Date(check_in), co = new Date(check_out);
  const nights = Math.max(1, Math.round((co - ci) / 86400000));
  return nights * (parseFloat(room_price) || 0) * Math.max(1, parseInt(rooms_count) || 1);
}

// Payments
app.get('/api/bookings/:id/payments', requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT * FROM payments WHERE booking_id=? ORDER BY id DESC').all(req.params.id));
});
app.post('/api/bookings/:id/payments', requireAdmin, (req, res) => {
  const { amount, method, type, notes } = req.body || {};
  const amt = parseFloat(amount);
  if (!amt || amt <= 0) return res.status(400).json({ error: 'Amount must be > 0' });
  const r = db.prepare('INSERT INTO payments (booking_id, amount, method, type, notes) VALUES (?, ?, ?, ?, ?)')
    .run(req.params.id, amt, method || 'cash', type || 'advance', notes || '');
  res.json({ id: r.lastInsertRowid });
});
app.delete('/api/payments/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM payments WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/availability', (req, res) => {
  const { check_in, check_out } = req.query;
  if (!check_in || !check_out) return res.json(db.prepare("SELECT * FROM rooms WHERE status='available'").all());
  const taken = db.prepare(`
    SELECT room_id FROM bookings
    WHERE room_id > 0 AND status IN ('booked','checked_in')
      AND NOT (check_out <= ? OR check_in >= ?)
  `).all(check_in, check_out).map(r => r.room_id);
  const placeholders = taken.length ? taken.map(() => '?').join(',') : null;
  const sql = placeholders
    ? `SELECT * FROM rooms WHERE id NOT IN (${placeholders})`
    : 'SELECT * FROM rooms';
  res.json(db.prepare(sql).all(...taken));
});

// Create booking (admin panel manual creation via rooms dropdown - legacy flow)
app.post('/api/bookings', requireAdmin, (req, res) => {
  let { customer_id, room_id, check_in, check_out, guests, guest_details, rooms_count, customer } = req.body || {};
  if (!check_in || !check_out) return res.status(400).json({ error: 'Dates are required' });

  if (!customer_id) {
    if (!customer || !customer.name) return res.status(400).json({ error: 'Provide customer_id or new customer details' });
    if (!customer.id_proof || !String(customer.id_proof).trim()) return res.status(400).json({ error: 'ID proof number is required for new customer' });
    const r = db.prepare('INSERT INTO customers (name, contact, email, id_proof) VALUES (?, ?, ?, ?)')
      .run(String(customer.name).trim(), customer.contact || '', customer.email || '', String(customer.id_proof).trim());
    customer_id = r.lastInsertRowid;
  }

  const roomIdVal = parseInt(room_id) || 0;
  let room_price = 0;
  if (roomIdVal > 0) {
    const room = db.prepare('SELECT * FROM rooms WHERE id=?').get(roomIdVal);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    room_price = room.price;
  }

  const computedTotal = computeTotal({ check_in, check_out, room_price, rooms_count });
  const gd = guest_details ? (typeof guest_details === 'string' ? guest_details : JSON.stringify(guest_details)) : null;
  const guestCount = parseInt(guests) || (Array.isArray(guest_details) ? guest_details.length : 1);
  const roomsCount = Math.max(1, parseInt(rooms_count) || 1);
  const uploadToken = generateUploadToken();

  const r = db.prepare('INSERT INTO bookings (customer_id, room_id, check_in, check_out, total, guests, guest_details, rooms_count, upload_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(customer_id, roomIdVal, check_in, check_out, computedTotal, guestCount, gd, roomsCount, uploadToken);
  if (roomIdVal > 0) db.prepare("UPDATE rooms SET status='booked' WHERE id=?").run(roomIdVal);
  res.json({ id: r.lastInsertRowid, customer_id, total: computedTotal, nights: Math.max(1, Math.round((new Date(check_out) - new Date(check_in)) / 86400000)) });
});

// Edit booking details
app.put('/api/bookings/:id', requireAdmin, (req, res) => {
  const cur = db.prepare('SELECT * FROM bookings WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const { guests, guest_details, rooms_count, check_in, check_out, room_number, room_type } = req.body || {};
  const gd = guest_details === undefined ? cur.guest_details : (typeof guest_details === 'string' ? guest_details : JSON.stringify(guest_details));
  const gCount = guests === undefined ? cur.guests : parseInt(guests) || 1;
  const rCount = rooms_count === undefined ? cur.rooms_count : Math.max(1, parseInt(rooms_count) || 1);
  const ci = check_in || cur.check_in;
  const co = check_out || cur.check_out;
  const rn = room_number !== undefined ? room_number : cur.room_number;
  const rt = room_type !== undefined ? room_type : cur.room_type;

  let room_price = 0;
  if (cur.room_id > 0) {
    const room = db.prepare('SELECT * FROM rooms WHERE id=?').get(cur.room_id);
    room_price = room ? room.price : 0;
  } else {
    room_price = getRoomTypePrice(rt || cur.room_type);
  }
  const newTotal = computeTotal({ check_in: ci, check_out: co, room_price, rooms_count: rCount });

  db.prepare('UPDATE bookings SET guests=?, guest_details=?, rooms_count=?, check_in=?, check_out=?, total=?, room_number=?, room_type=? WHERE id=?')
    .run(gCount, gd, rCount, ci, co, newTotal, rn, rt, req.params.id);
  res.json({ ok: true, total: newTotal });
});

app.put('/api/bookings/:id/status', requireAdmin, (req, res) => {
  const { status } = req.body;
  const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE bookings SET status=? WHERE id=?').run(status, req.params.id);
  if (b.room_id && b.room_id > 0) {
    let roomStatus = 'available';
    if (status === 'checked_in') roomStatus = 'occupied';
    else if (status === 'booked') roomStatus = 'booked';
    db.prepare('UPDATE rooms SET status=? WHERE id=?').run(roomStatus, b.room_id);
  }
  res.json({ ok: true });
});

app.delete('/api/bookings/:id', requireAdmin, (req, res) => {
  const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(req.params.id);
  if (b) {
    db.prepare('DELETE FROM bookings WHERE id=?').run(req.params.id);
    if (b.room_id && b.room_id > 0) {
      db.prepare("UPDATE rooms SET status='available' WHERE id=?").run(b.room_id);
    }
  }
  res.json({ ok: true });
});

// ---------- Manual Booking (admin creates confirmed booking directly) ----------
app.post('/api/manual-booking', requireAdmin, async (req, res) => {
  let { customer_id, customer, room_type, room_number, check_in, check_out, guests, guest_details, rooms_count, advance_amount, advance_method, advance_notes } = req.body || {};

  if (!room_number || !String(room_number).trim()) return res.status(400).json({ error: 'Room number is required' });
  if (!check_in || !check_out) return res.status(400).json({ error: 'Check-in and check-out dates are required' });
  if (new Date(check_out) <= new Date(check_in)) return res.status(400).json({ error: 'Check-out must be after check-in' });

  if (!customer_id) {
    if (!customer || !customer.name) return res.status(400).json({ error: 'Provide customer_id or customer details' });
    if (!customer.id_proof || !String(customer.id_proof).trim()) return res.status(400).json({ error: 'ID proof number is required' });
    const existing = db.prepare('SELECT * FROM customers WHERE contact=?').get(customer.contact || '');
    if (existing) {
      customer_id = existing.id;
      db.prepare('UPDATE customers SET name=?, email=?, id_proof=? WHERE id=?')
        .run(String(customer.name).trim(), customer.email || '', String(customer.id_proof).trim(), existing.id);
    } else {
      const r = db.prepare('INSERT INTO customers (name, contact, email, id_proof) VALUES (?, ?, ?, ?)')
        .run(String(customer.name).trim(), customer.contact || '', customer.email || '', String(customer.id_proof).trim());
      customer_id = r.lastInsertRowid;
    }
  }

  const cust = db.prepare('SELECT * FROM customers WHERE id=?').get(customer_id);
  if (!cust) return res.status(404).json({ error: 'Customer not found' });

  const roomPrice = getRoomTypePrice(room_type || '');
  const computedTotal = computeTotal({ check_in, check_out, room_price: roomPrice, rooms_count: rooms_count || 1 });
  const gd = guest_details ? (typeof guest_details === 'string' ? guest_details : JSON.stringify(guest_details)) : null;
  const guestCount = parseInt(guests) || 1;
  const roomsCount = Math.max(1, parseInt(rooms_count) || 1);
  const uploadToken = generateUploadToken();

  const bk = db.prepare(`
    INSERT INTO bookings (customer_id, room_id, room_number, room_type, check_in, check_out, total, status, guests, guest_details, rooms_count, upload_token)
    VALUES (?, 0, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?)
  `).run(customer_id, String(room_number).trim(), room_type || '', check_in, check_out, computedTotal, guestCount, gd, roomsCount, uploadToken);

  const bookingId = bk.lastInsertRowid;

  if (advance_amount && parseFloat(advance_amount) > 0) {
    db.prepare('INSERT INTO payments (booking_id, amount, method, type, notes) VALUES (?, ?, ?, ?, ?)')
      .run(bookingId, parseFloat(advance_amount), advance_method || 'cash', 'advance', advance_notes || '');
  }

  res.json({ ok: true, booking_id: bookingId, customer_id, total: computedTotal, upload_token: uploadToken });
});

// ---------- Reports ----------
function reportRange(period, customStart, customEnd) {
  const now = new Date();
  let start, end = now.toISOString().slice(0, 10);
  if (period === 'today') { start = end; }
  else if (period === 'weekly') { const s = new Date(now); s.setDate(now.getDate() - 7); start = s.toISOString().slice(0, 10); }
  else if (period === 'monthly') { const s = new Date(now); s.setMonth(now.getMonth() - 1); start = s.toISOString().slice(0, 10); }
  else if (period === 'yearly') { const s = new Date(now); s.setFullYear(now.getFullYear() - 1); start = s.toISOString().slice(0, 10); }
  else if (period === 'custom' && customStart && customEnd) { start = customStart; end = customEnd; }
  else { const s = new Date(now); s.setFullYear(now.getFullYear() - 1); start = s.toISOString().slice(0, 10); }
  return { start, end };
}

app.get('/api/reports/:period', requireAdmin, (req, res) => {
  const { start, end } = reportRange(req.params.period, req.query.start, req.query.end);
  const bookings = db.prepare(`
    SELECT b.id, b.check_in, b.check_out, b.status, b.total, b.created_at,
           c.name AS customer, c.contact AS contact,
           COALESCE(b.room_number, r.number, '') AS room,
           COALESCE(b.room_type, r.category, '') AS category,
           COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS paid,
           COALESCE(b.total, 0) - COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS pending
    FROM bookings b
    JOIN customers c ON c.id=b.customer_id
    LEFT JOIN rooms r ON r.id=b.room_id AND b.room_id > 0
    WHERE date(b.created_at) BETWEEN ? AND ?
       OR date(b.check_in)  BETWEEN ? AND ?
    ORDER BY b.created_at DESC
  `).all(start, end, start, end);

  const pmtRows = db.prepare(`
    SELECT p.*, b.id AS booking_id, c.name AS customer
    FROM payments p
    JOIN bookings b ON b.id = p.booking_id
    JOIN customers c ON c.id = b.customer_id
    WHERE date(p.paid_at) BETWEEN ? AND ?
    ORDER BY p.paid_at DESC
  `).all(start, end);

  const totalBooked = bookings.reduce((s, r) => s + (r.total || 0), 0);
  const totalCollected = pmtRows.reduce((s, p) => s + (p.amount || 0), 0);
  const totalPending = bookings.filter(b => b.status !== 'cancelled').reduce((s, r) => s + (r.pending > 0 ? r.pending : 0), 0);

  const byMethod = {};
  pmtRows.forEach(p => { byMethod[p.method] = (byMethod[p.method] || 0) + p.amount; });
  const byStatus = {};
  bookings.forEach(b => { byStatus[b.status] = (byStatus[b.status] || 0) + 1; });

  const customerTotals = {};
  bookings.forEach(b => {
    const k = b.customer + '|' + b.contact;
    if (!customerTotals[k]) customerTotals[k] = { customer: b.customer, contact: b.contact, stays: 0, revenue: 0 };
    customerTotals[k].stays += 1;
    customerTotals[k].revenue += (b.total || 0);
  });
  const topCustomers = Object.values(customerTotals).sort((a, b) => b.revenue - a.revenue).slice(0, 10);

  const roomTotals = {};
  bookings.forEach(b => {
    const k = (b.room || 'N/A') + ' (' + (b.category || '-') + ')';
    if (!roomTotals[k]) roomTotals[k] = { room: k, bookings: 0, revenue: 0 };
    roomTotals[k].bookings += 1;
    roomTotals[k].revenue += (b.total || 0);
  });
  const topRooms = Object.values(roomTotals).sort((a, b) => b.revenue - a.revenue);

  const totalRooms = db.prepare("SELECT COUNT(*) AS c FROM rooms").get().c;
  const days = Math.max(1, Math.round((new Date(end) - new Date(start)) / 86400000) + 1);
  const occupiedNights = bookings
    .filter(b => b.status !== 'cancelled')
    .reduce((s, b) => {
      const ci = new Date(Math.max(new Date(b.check_in), new Date(start)));
      const co = new Date(Math.min(new Date(b.check_out), new Date(end)));
      return s + Math.max(0, Math.round((co - ci) / 86400000));
    }, 0);
  const occupancyPct = totalRooms > 0 ? Math.round((occupiedNights / (totalRooms * days)) * 100) : 0;

  res.json({
    start, end, days,
    totals: {
      bookings: bookings.length,
      booked: totalBooked,
      collected: totalCollected,
      pending: totalPending,
      occupancy: occupancyPct,
      occupied_nights: occupiedNights,
      total_room_nights: totalRooms * days
    },
    byMethod, byStatus, topCustomers, topRooms,
    rows: bookings,
    payments: pmtRows
  });
});

app.get('/api/reports/:period/csv', requireAdmin, (req, res) => {
  const { start, end } = reportRange(req.params.period, req.query.start, req.query.end);
  const rows = db.prepare(`
    SELECT b.id,
           c.name AS customer, c.contact, c.email,
           COALESCE(b.room_number, r.number, '') AS room,
           COALESCE(b.room_type, r.category, '') AS category,
           b.check_in, b.check_out, b.guests, b.status, b.total,
           COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS paid,
           COALESCE(b.total, 0) - COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS pending,
           b.created_at
    FROM bookings b
    JOIN customers c ON c.id=b.customer_id
    LEFT JOIN rooms r ON r.id=b.room_id AND b.room_id > 0
    WHERE date(b.created_at) BETWEEN ? AND ? OR date(b.check_in) BETWEEN ? AND ?
    ORDER BY b.created_at DESC
  `).all(start, end, start, end);
  const headers = ['id', 'customer', 'contact', 'email', 'room', 'category', 'check_in', 'check_out', 'guests', 'status', 'total', 'paid', 'pending', 'created_at'];
  const csv = [headers.join(',')]
    .concat(rows.map(r => headers.map(h => `"${String(r[h] ?? '').replace(/"/g, '""')}"`).join(',')))
    .join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="report-${start}-to-${end}.csv"`);
  res.send(csv);
});

// Dashboard summary
app.get('/api/dashboard', requireAdmin, (_, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = today.slice(0, 7) + '-01';
  const weekStartD = new Date(); weekStartD.setDate(weekStartD.getDate() - 7);
  const weekStart = weekStartD.toISOString().slice(0, 10);

  const totalRooms = db.prepare("SELECT COUNT(*) AS c FROM rooms").get().c;
  const occupiedRooms = db.prepare("SELECT COUNT(*) AS c FROM rooms WHERE status='occupied'").get().c;
  const bookedRooms = db.prepare("SELECT COUNT(*) AS c FROM rooms WHERE status='booked'").get().c;
  const availableRooms = db.prepare("SELECT COUNT(*) AS c FROM rooms WHERE status='available'").get().c;

  const todayCheckIns = db.prepare(`
    SELECT b.id, c.name, c.contact,
      COALESCE(b.room_number, r.number, '') AS room,
      COALESCE(b.room_type, r.category, '') AS category,
      b.total,
      COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS paid
    FROM bookings b JOIN customers c ON c.id=b.customer_id
    LEFT JOIN rooms r ON r.id=b.room_id AND b.room_id > 0
    WHERE b.check_in = ? AND b.status IN ('booked','confirmed','checked_in')
  `).all(today);

  const todayCheckOuts = db.prepare(`
    SELECT b.id, c.name, c.contact,
      COALESCE(b.room_number, r.number, '') AS room,
      COALESCE(b.room_type, r.category, '') AS category,
      b.total,
      COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS paid,
      COALESCE(b.total,0) - COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS pending
    FROM bookings b JOIN customers c ON c.id=b.customer_id
    LEFT JOIN rooms r ON r.id=b.room_id AND b.room_id > 0
    WHERE b.check_out = ? AND b.status IN ('booked','confirmed','checked_in')
  `).all(today);

  const inHouse = db.prepare(`
    SELECT b.id, c.name, c.contact,
      COALESCE(b.room_number, r.number, '') AS room,
      COALESCE(b.room_type, r.category, '') AS category,
      b.check_out
    FROM bookings b JOIN customers c ON c.id=b.customer_id
    LEFT JOIN rooms r ON r.id=b.room_id AND b.room_id > 0
    WHERE b.status='checked_in'
  `).all();

  const collectedToday = db.prepare("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE date(paid_at) = ?").get(today).s;
  const collectedWeek = db.prepare("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE date(paid_at) >= ?").get(weekStart).s;
  const collectedMonth = db.prepare("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE date(paid_at) >= ?").get(monthStart).s;

  const pendingDues = db.prepare(`
    SELECT COALESCE(SUM(b.total - COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0)), 0) AS s
    FROM bookings b WHERE b.status IN ('booked','confirmed','checked_in')
  `).get().s;

  const pendingRequests = db.prepare("SELECT COUNT(*) AS c FROM booking_requests WHERE status='pending'").get().c;
  const totalCustomers = db.prepare("SELECT COUNT(*) AS c FROM customers").get().c;
  const totalVisitorsToday = db.prepare("SELECT COUNT(DISTINCT visitor_id) AS c FROM visits WHERE date(visited_at) = ?").get(today).c;
  const totalVisitorsWeek = db.prepare("SELECT COUNT(DISTINCT visitor_id) AS c FROM visits WHERE date(visited_at) >= ?").get(weekStart).c;

  res.json({
    rooms: {
      total: totalRooms, occupied: occupiedRooms, booked: bookedRooms, available: availableRooms,
      occupancy: totalRooms ? Math.round(((occupiedRooms + bookedRooms) / totalRooms) * 100) : 0
    },
    today: { check_ins: todayCheckIns, check_outs: todayCheckOuts, collected: collectedToday },
    in_house: inHouse,
    revenue: { today: collectedToday, week: collectedWeek, month: collectedMonth, pending_dues: pendingDues },
    counts: { pending_requests: pendingRequests, customers: totalCustomers, visitors_today: totalVisitorsToday, visitors_week: totalVisitorsWeek }
  });
});

// Visitor tracking (PUBLIC)
app.post('/api/track', (req, res) => {
  const vid = req.visitorId;
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const ua = req.headers['user-agent'] || '';
  const ref = req.headers.referer || req.body.referrer || '';
  const path = (req.body && req.body.path) || '/';
  const existing = db.prepare('SELECT * FROM visitors WHERE visitor_id=?').get(vid);
  if (existing) {
    db.prepare('UPDATE visitors SET last_seen=CURRENT_TIMESTAMP, visit_count=visit_count+1, ip=?, user_agent=? WHERE visitor_id=?')
      .run(ip, ua, vid);
  } else {
    db.prepare('INSERT INTO visitors (visitor_id, ip, user_agent) VALUES (?, ?, ?)').run(vid, ip, ua);
  }
  db.prepare('INSERT INTO visits (visitor_id, path, ip, user_agent, referrer) VALUES (?, ?, ?, ?, ?)')
    .run(vid, path, ip, ua, ref);
  res.json({ ok: true, visitor_id: vid });
});

app.post('/api/identify', (req, res) => {
  const vid = req.visitorId;
  const { name, email, phone } = req.body || {};
  const existing = db.prepare('SELECT * FROM visitors WHERE visitor_id=?').get(vid);
  if (!existing) {
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const ua = req.headers['user-agent'] || '';
    db.prepare('INSERT INTO visitors (visitor_id, name, email, phone, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
      .run(vid, name || '', email || '', phone || '', ip, ua);
  } else {
    db.prepare('UPDATE visitors SET name=COALESCE(NULLIF(?,""), name), email=COALESCE(NULLIF(?,""), email), phone=COALESCE(NULLIF(?,""), phone), last_seen=CURRENT_TIMESTAMP WHERE visitor_id=?')
      .run(name || '', email || '', phone || '', vid);
  }
  res.json({ ok: true });
});

app.get('/api/visitors', requireAdmin, (_, res) => {
  const rows = db.prepare(`
    SELECT v.*,
      (SELECT COUNT(*) FROM visits WHERE visitor_id = v.visitor_id) AS total_visits,
      (SELECT id FROM customers WHERE (contact = v.phone AND v.phone <> '') OR (email = v.email AND v.email <> '') LIMIT 1) AS customer_id
    FROM visitors v
    ORDER BY datetime(v.last_seen) DESC
  `).all();
  res.json(rows);
});

app.get('/api/visitors/:vid/history', requireAdmin, (req, res) => {
  const visits = db.prepare('SELECT * FROM visits WHERE visitor_id=? ORDER BY id DESC LIMIT 200').all(req.params.vid);
  const v = db.prepare('SELECT * FROM visitors WHERE visitor_id=?').get(req.params.vid);
  res.json({ visitor: v, visits });
});

app.delete('/api/visitors/:vid', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM visits WHERE visitor_id=?').run(req.params.vid);
  db.prepare('DELETE FROM visitors WHERE visitor_id=?').run(req.params.vid);
  res.json({ ok: true });
});

// Customer lookup
app.get('/api/customers/lookup', requireAdmin, (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ matches: [] });
  const rows = db.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM bookings WHERE customer_id = c.id) AS booking_count,
      (SELECT MAX(check_out) FROM bookings WHERE customer_id = c.id) AS last_stay,
      (SELECT COALESCE(SUM(CAST(julianday(check_out) - julianday(check_in) AS INTEGER)), 0) FROM bookings WHERE customer_id = c.id) AS total_nights
    FROM customers c
    WHERE c.contact LIKE ? OR c.email LIKE ? OR c.name LIKE ?
    ORDER BY c.id DESC LIMIT 20
  `).all('%' + q + '%', '%' + q + '%', '%' + q + '%');
  res.json({ matches: rows });
});

// Customer full history
app.get('/api/customers/:id/history', requireAdmin, (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const bookings = db.prepare(`
    SELECT b.*,
           COALESCE(b.room_number, r.number, '') AS room_number,
           COALESCE(b.room_type, r.category, '') AS room_category,
           CAST(julianday(b.check_out) - julianday(b.check_in) AS INTEGER) AS nights,
           COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.id), 0) AS paid
    FROM bookings b
    LEFT JOIN rooms r ON r.id=b.room_id AND b.room_id > 0
    WHERE b.customer_id=? ORDER BY b.id DESC
  `).all(req.params.id);
  bookings.forEach(b => { try { b.guests_list = b.guest_details ? JSON.parse(b.guest_details) : []; } catch { b.guests_list = []; } });
  const docs = db.prepare('SELECT * FROM booking_documents WHERE customer_id=? ORDER BY id DESC').all(req.params.id);
  const totalVisits = bookings.length;
  const totalNights = bookings.reduce((s, b) => s + (b.nights || 0), 0);
  const totalRevenue = bookings.reduce((s, b) => s + (b.total || 0), 0);
  const totalPaid = bookings.reduce((s, b) => s + (b.paid || 0), 0);
  res.json({
    customer: c,
    bookings,
    documents: docs,
    summary: {
      total_visits: totalVisits,
      total_nights: totalNights,
      total_revenue: totalRevenue,
      total_paid: totalPaid,
      first_visit: bookings.length ? bookings[bookings.length - 1].check_in : null,
      last_visit: bookings.length ? bookings[0].check_in : null
    }
  });
});

// ---------- Booking requests (PUBLIC submit) ----------
app.post('/api/request-booking', (req, res) => {
  const { name, phone, country_code, email, check_in, check_out, guests, room_type, message, guest_details, rooms_required } = req.body || {};
  if (!name || !phone || !check_in || !check_out) return res.status(400).json({ error: 'Name, phone, check-in and check-out are required.' });
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (new Date(check_in) < today) return res.status(400).json({ error: 'Check-in must be today or a future date.' });
  if (new Date(check_out) <= new Date(check_in)) return res.status(400).json({ error: 'Check-out must be after check-in.' });
  const fullPhone = country_code ? `${country_code} ${phone}`.trim() : phone;
  const gd = guest_details ? (typeof guest_details === 'string' ? guest_details : JSON.stringify(guest_details)) : null;
  const r = db.prepare(`INSERT INTO booking_requests (name, phone, country_code, email, check_in, check_out, guests, room_type, message, guest_details, rooms_required) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(name, fullPhone, country_code || '', email || '', check_in, check_out, parseInt(guests) || 1, room_type || '', message || '', gd, parseInt(rooms_required) || 1);
  const vid = req.visitorId;
  if (vid) {
    const existing = db.prepare('SELECT * FROM visitors WHERE visitor_id=?').get(vid);
    if (!existing) {
      db.prepare('INSERT INTO visitors (visitor_id, name, email, phone) VALUES (?, ?, ?, ?)')
        .run(vid, name, email || '', fullPhone);
    } else {
      db.prepare('UPDATE visitors SET name=?, email=?, phone=?, last_seen=CURRENT_TIMESTAMP WHERE visitor_id=?')
        .run(name, email || '', fullPhone, vid);
    }
  }
  res.json({ ok: true, id: r.lastInsertRowid });
});

app.get('/api/booking-requests', requireAdmin, (_, res) => {
  const rows = db.prepare('SELECT * FROM booking_requests ORDER BY id DESC').all();
  rows.forEach(r => { try { r.guests_list = r.guest_details ? JSON.parse(r.guest_details) : []; } catch { r.guests_list = []; } });
  res.json(rows);
});

app.put('/api/booking-requests/:id', requireAdmin, (req, res) => {
  const cur = db.prepare('SELECT * FROM booking_requests WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const { status, name, phone, email, check_in, check_out, room_type, guests, rooms_required, message } = req.body;
  db.prepare(`UPDATE booking_requests SET
    status=?, name=?, phone=?, email=?, check_in=?, check_out=?,
    room_type=?, guests=?, rooms_required=?, message=?
    WHERE id=?`).run(
    status ?? cur.status,
    name ?? cur.name,
    phone ?? cur.phone,
    email !== undefined ? email : cur.email,
    check_in ?? cur.check_in,
    check_out ?? cur.check_out,
    room_type !== undefined ? room_type : cur.room_type,
    guests !== undefined ? Number(guests) : cur.guests,
    rooms_required !== undefined ? Number(rooms_required) : cur.rooms_required,
    message !== undefined ? message : cur.message,
    req.params.id
  );
  res.json({ ok: true });
});

// Confirm booking request — admin assigns room number (text), optionally sends email
app.post('/api/booking-requests/:id/confirm', requireAdmin, async (req, res) => {
  const { room_number, send_email } = req.body || {};
  const reqRow = db.prepare('SELECT * FROM booking_requests WHERE id=?').get(req.params.id);
  if (!reqRow) return res.status(404).json({ error: 'Request not found' });
  if (!room_number || !String(room_number).trim()) return res.status(400).json({ error: 'Room number is required' });

  const room_type = reqRow.room_type || 'Suite';

  // Find or create customer
  let cust = db.prepare('SELECT * FROM customers WHERE contact=?').get(reqRow.phone);
  if (!cust) {
    const r = db.prepare('INSERT INTO customers (name, contact, email) VALUES (?, ?, ?)')
      .run(reqRow.name, reqRow.phone, reqRow.email || '');
    cust = { id: r.lastInsertRowid, name: reqRow.name, contact: reqRow.phone, email: reqRow.email };
  }

  const roomPrice = getRoomTypePrice(room_type);
  const computedTotal = computeTotal({
    check_in: reqRow.check_in,
    check_out: reqRow.check_out,
    room_price: roomPrice,
    rooms_count: reqRow.rooms_required || 1
  });

  const uploadToken = generateUploadToken();
  const bk = db.prepare(`
    INSERT INTO bookings (customer_id, room_id, room_number, room_type, check_in, check_out, total, status, guests, guest_details, rooms_count, upload_token)
    VALUES (?, 0, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?)
  `).run(cust.id, String(room_number).trim(), room_type, reqRow.check_in, reqRow.check_out, computedTotal, reqRow.guests || 1, reqRow.guest_details || null, reqRow.rooms_required || 1, uploadToken);

  db.prepare("UPDATE booking_requests SET status='confirmed' WHERE id=?").run(req.params.id);

  // Build public upload URL
  const appHost = process.env.APP_URL || '';
  const uploadUrl = appHost ? `${appHost}/upload-docs/${uploadToken}` : null;

  let emailResult = { sent: false, reason: 'Email not requested' };
  if (send_email && reqRow.email) {
    const hotelName = getSetting('hotel_name', 'The Dream Residency');
    const checkinTime = getSetting('default_checkin_time', '11:00');
    const phone = getSetting('phone', '');
    const address = getSetting('address', '');
    const nights = Math.max(1, Math.round((new Date(reqRow.check_out) - new Date(reqRow.check_in)) / 86400000));

    const uploadSection = uploadUrl ? `
      <div style="margin:22px 0;padding:18px 20px;background:#fffbf0;border:1px solid #e8d08a;border-radius:8px;">
        <p style="margin:0 0 8px;font-size:15px;font-weight:600;color:#7c5e00;">📎 Pre-Upload Your ID Documents (Optional)</p>
        <p style="margin:0 0 12px;font-size:13px;color:#555;">To save time at check-in, you may upload your ID documents in advance. You can also submit them at the hotel reception.</p>
        <a href="${uploadUrl}" style="display:inline-block;background:#c9a96e;color:#fff;padding:11px 22px;border-radius:6px;text-decoration:none;font-weight:700;letter-spacing:0.5px;font-size:13px;">Upload Documents Now →</a>
        <p style="margin:10px 0 0;font-size:11px;color:#999;">This is a secure, one-time link for your booking only.</p>
      </div>` : `
      <p style="color:#555;font-size:13px;">Please carry your original photo ID (Aadhar/Passport) for check-in.</p>`;

    try {
      emailResult = await sendMail({
        to: reqRow.email,
        subject: `Booking Confirmed – ${hotelName} (Booking #${bk.lastInsertRowid})`,
        text: `Dear ${reqRow.name},\n\nYour booking at ${hotelName} is confirmed.\n\nBooking #${bk.lastInsertRowid}\nRoom Type: ${room_type}\nRoom Number: ${String(room_number).trim()}\nCheck-in: ${reqRow.check_in} at ${checkinTime}\nCheck-out: ${reqRow.check_out} (${nights} night${nights > 1 ? 's' : ''})\nGuests: ${reqRow.guests || 1}\nTotal: ₹${computedTotal.toLocaleString('en-IN')}\n\nContact us: ${phone}\n${address}\n\nWe look forward to welcoming you.\n— ${hotelName}`,
        html: `
          <div style="font-family:Georgia,serif;max-width:580px;margin:auto;padding:0;background:#fafaf7;color:#1f2937;">
            <div style="background:#1a3a5c;padding:28px 32px;text-align:center;">
              <h1 style="color:#c9a96e;margin:0;font-size:26px;letter-spacing:2px;">${hotelName}</h1>
              <p style="color:#a0b4c8;margin:6px 0 0;letter-spacing:3px;font-size:11px;text-transform:uppercase;">Booking Confirmed</p>
            </div>
            <div style="padding:28px 32px;">
              <p style="font-size:16px;">Dear <strong>${reqRow.name}</strong>,</p>
              <p>We're delighted to confirm your reservation. We look forward to welcoming you to ${hotelName}.</p>

              <table style="width:100%;border-collapse:collapse;margin:20px 0;background:white;border-radius:8px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,0.08);">
                <tr style="background:#f0f4f8;">
                  <td style="padding:12px 16px;font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#6b7280;font-weight:700;width:140px;">Booking No.</td>
                  <td style="padding:12px 16px;font-weight:700;color:#1a3a5c;">#${bk.lastInsertRowid}</td>
                </tr>
                <tr><td style="padding:12px 16px;font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#6b7280;font-weight:700;border-top:1px solid #f0f0f0;">Room Type</td><td style="padding:12px 16px;border-top:1px solid #f0f0f0;">${room_type}</td></tr>
                <tr style="background:#fafaf7;"><td style="padding:12px 16px;font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#6b7280;font-weight:700;">Room Number</td><td style="padding:12px 16px;">${String(room_number).trim()}</td></tr>
                <tr><td style="padding:12px 16px;font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#6b7280;font-weight:700;border-top:1px solid #f0f0f0;">Check-In</td><td style="padding:12px 16px;border-top:1px solid #f0f0f0;"><strong>${reqRow.check_in}</strong> · ${checkinTime}</td></tr>
                <tr style="background:#fafaf7;"><td style="padding:12px 16px;font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#6b7280;font-weight:700;">Check-Out</td><td style="padding:12px 16px;"><strong>${reqRow.check_out}</strong> (${nights} night${nights > 1 ? 's' : ''})</td></tr>
                <tr><td style="padding:12px 16px;font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#6b7280;font-weight:700;border-top:1px solid #f0f0f0;">Guests</td><td style="padding:12px 16px;border-top:1px solid #f0f0f0;">${reqRow.guests || 1}</td></tr>
                <tr style="background:#fff8e6;"><td style="padding:12px 16px;font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#92650a;font-weight:700;">Total Amount</td><td style="padding:12px 16px;font-size:18px;font-weight:700;color:#c9a96e;">₹${computedTotal.toLocaleString('en-IN')}</td></tr>
              </table>

              ${uploadSection}

              <div style="margin-top:24px;padding:16px;background:#f0f4f8;border-radius:6px;font-size:13px;color:#4b5563;">
                <strong>Contact Us</strong><br>
                📞 ${phone}<br>
                📍 ${address}
              </div>

              <p style="margin-top:24px;font-size:13px;color:#6b7280;">If you have any questions, please don't hesitate to contact us. We're here to make your stay exceptional.</p>
              <p style="color:#1a3a5c;font-style:italic;">Warm regards,<br><strong>${hotelName}</strong></p>
            </div>
            <div style="background:#1a3a5c;padding:14px 32px;text-align:center;">
              <p style="color:#a0b4c8;font-size:11px;margin:0;letter-spacing:1px;">This is an automated confirmation email. Please do not reply.</p>
            </div>
          </div>`
      });
    } catch (e) { emailResult = { sent: false, reason: e.message }; }
  }

  res.json({ ok: true, booking_id: bk.lastInsertRowid, customer_id: cust.id, total: computedTotal, email: emailResult, upload_token: uploadToken });
});

app.delete('/api/booking-requests/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM booking_requests WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Booking documents (per guest) ----------
app.get('/api/bookings/:id/documents', requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT * FROM booking_documents WHERE booking_id=? ORDER BY guest_index, id DESC').all(req.params.id));
});

app.post('/api/bookings/:id/documents', requireAdmin, docUpload.array('documents', 20), (req, res) => {
  const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Booking not found' });
  const docType = req.body.doc_type || 'ID Proof';
  const guestIndex = parseInt(req.body.guest_index) || 0;
  const guestName = req.body.guest_name || '';
  const stmt = db.prepare('INSERT INTO booking_documents (booking_id, customer_id, doc_type, file_path, original_name, guest_index, guest_name) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const saved = [];
  for (const f of (req.files || [])) {
    const r = stmt.run(req.params.id, b.customer_id, docType, f.path, f.originalname, guestIndex, guestName);
    saved.push({ id: r.lastInsertRowid, name: f.originalname, path: f.path, guest_index: guestIndex });
  }
  res.json({ ok: true, files: saved });
});

app.get('/api/documents/:id/download', requireAdmin, (req, res) => {
  const d = db.prepare('SELECT * FROM booking_documents WHERE id=?').get(req.params.id);
  if (!d || !fs.existsSync(d.file_path)) return res.status(404).send('Not found');
  res.download(d.file_path, d.original_name || path.basename(d.file_path));
});

app.delete('/api/documents/:id', requireAdmin, (req, res) => {
  const d = db.prepare('SELECT * FROM booking_documents WHERE id=?').get(req.params.id);
  if (d && fs.existsSync(d.file_path)) { try { fs.unlinkSync(d.file_path); } catch { } }
  db.prepare('DELETE FROM booking_documents WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Public document upload via secure token ----------
app.get('/upload-docs/:token', (req, res) => {
  const bk = db.prepare(`
    SELECT b.id, b.check_in, b.check_out, b.guests, b.room_number, b.room_type, b.upload_token,
           c.name AS customer_name
    FROM bookings b JOIN customers c ON c.id=b.customer_id
    WHERE b.upload_token=?
  `).get(req.params.token);
  if (!bk) return res.status(404).send(`<!doctype html><html><body style="font-family:sans-serif;max-width:480px;margin:80px auto;text-align:center;"><h2>Link Not Found</h2><p>This document upload link is invalid or has expired. Please contact the hotel for assistance.</p></body></html>`);

  const nights = Math.max(1, Math.round((new Date(bk.check_out) - new Date(bk.check_in)) / 86400000));
  const guestCount = bk.guests || 1;
  const guestFields = Array.from({ length: guestCount }, (_, i) => `
    <div style="border:1px solid #e5e7eb;border-radius:8px;padding:18px;margin-bottom:14px;background:#fafaf7;">
      <strong style="font-size:14px;">${i === 0 ? '★ Primary Guest' : 'Guest ' + (i + 1)}</strong>
      <div style="margin-top:10px;">
        <label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;">Document Type</label>
        <select name="doc_type_${i}" style="width:100%;padding:8px;border:1px solid #ddd;border-radius:4px;font-size:14px;">
          <option>Aadhar Card</option><option>PAN Card</option><option>Passport</option>
          <option>Driving License</option><option>Voter ID</option><option>Other</option>
        </select>
      </div>
      <div style="margin-top:10px;">
        <label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;">Upload ID Document (front & back, image or PDF)</label>
        <input type="file" name="documents_${i}" multiple accept="image/*,.pdf" style="width:100%;padding:8px;border:1px solid #ddd;border-radius:4px;font-size:14px;" />
      </div>
      <input type="hidden" name="guest_index_${i}" value="${i}" />
    </div>`).join('');

  res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Upload Documents – Booking #${bk.id}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:#f5f3ee; color:#1f2937; margin:0; padding:20px; }
    .card { background:white; max-width:540px; margin:0 auto; border-radius:12px; box-shadow:0 4px 24px rgba(0,0,0,0.10); overflow:hidden; }
    .header { background:#1a3a5c; padding:24px 28px; text-align:center; }
    .header h1 { color:#c9a96e; margin:0; font-size:22px; }
    .header p { color:#a0b4c8; margin:6px 0 0; font-size:12px; letter-spacing:2px; }
    .body { padding:24px 28px; }
    .info-box { background:#f0f4f8; border-radius:6px; padding:14px 16px; margin-bottom:20px; font-size:13px; }
    .btn { display:block; width:100%; background:#c9a96e; color:white; border:none; padding:14px; border-radius:8px; font-size:16px; font-weight:700; cursor:pointer; letter-spacing:0.5px; margin-top:16px; }
    .btn:hover { background:#b08d4d; }
    .success { background:#dcfce7; border:1px solid #86efac; border-radius:8px; padding:16px; text-align:center; color:#166534; display:none; }
    .err { color:#dc2626; font-size:13px; margin-top:8px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h1>The Dream Residency</h1>
      <p>DOCUMENT UPLOAD</p>
    </div>
    <div class="body">
      <div class="info-box">
        <strong>Booking #${bk.id}</strong> · ${bk.customer_name}<br>
        Room: ${bk.room_type || '-'} · Room No: ${bk.room_number || 'TBD'}<br>
        Check-in: ${bk.check_in} &nbsp;·&nbsp; Check-out: ${bk.check_out} (${nights} night${nights > 1 ? 's' : ''})
      </div>
      <p style="font-size:14px;color:#4b5563;margin:0 0 16px;">Please upload your ID document(s) below. This helps us prepare for a smooth check-in. You may also bring your documents to the hotel.</p>
      <div id="success" class="success">
        <div style="font-size:32px;margin-bottom:8px;">✓</div>
        <strong>Documents uploaded successfully!</strong><br>
        <span style="font-size:13px;color:#166534;">We'll see you at check-in. Thank you!</span>
      </div>
      <div id="form-area">
        ${guestFields}
        <button class="btn" id="uploadBtn" onclick="submitDocs()">Upload Documents</button>
        <div id="errMsg" class="err"></div>
      </div>
    </div>
  </div>
  <script>
  async function submitDocs() {
    const btn = document.getElementById('uploadBtn');
    const err = document.getElementById('errMsg');
    err.textContent = '';
    const guestCount = ${guestCount};
    let anyFile = false;
    for (let i = 0; i < guestCount; i++) {
      if (document.querySelector('input[name="documents_' + i + '"]').files.length > 0) { anyFile = true; break; }
    }
    if (!anyFile) { err.textContent = 'Please select at least one file to upload.'; return; }
    btn.disabled = true; btn.textContent = 'Uploading…';
    for (let i = 0; i < guestCount; i++) {
      const files = document.querySelector('input[name="documents_' + i + '"]').files;
      if (!files.length) continue;
      const docType = document.querySelector('select[name="doc_type_' + i + '"]').value;
      const fd = new FormData();
      fd.append('guest_index', String(i));
      fd.append('doc_type', docType);
      for (const f of files) fd.append('documents', f);
      try {
        const r = await fetch('/api/public-upload/${req.params.token}', { method: 'POST', body: fd });
        if (!r.ok) throw new Error('Upload failed');
      } catch (e) { err.textContent = 'Upload failed. Please try again or bring documents to the hotel.'; btn.disabled = false; btn.textContent = 'Upload Documents'; return; }
    }
    document.getElementById('form-area').style.display = 'none';
    document.getElementById('success').style.display = 'block';
  }
  </script>
</body>
</html>`);
});

// Public doc upload endpoint (via token)
app.post('/api/public-upload/:token', (req, res, next) => {
  const bk = db.prepare('SELECT * FROM bookings WHERE upload_token=?').get(req.params.token);
  if (!bk) return res.status(404).json({ error: 'Invalid or expired upload link' });
  next();
}, docUpload.array('documents', 20), (req, res) => {
  const bk = db.prepare('SELECT * FROM bookings WHERE upload_token=?').get(req.params.token);
  if (!bk) return res.status(404).json({ error: 'Invalid or expired upload link' });
  const docType = req.body.doc_type || 'ID Proof';
  const guestIndex = parseInt(req.body.guest_index) || 0;
  const stmt = db.prepare('INSERT INTO booking_documents (booking_id, customer_id, doc_type, file_path, original_name, guest_index) VALUES (?, ?, ?, ?, ?, ?)');
  const saved = [];
  for (const f of (req.files || [])) {
    const r = stmt.run(bk.id, bk.customer_id, docType, f.path, f.originalname, guestIndex);
    saved.push({ id: r.lastInsertRowid });
  }
  res.json({ ok: true, files: saved });
});

// Test email
app.post('/api/test-email', requireAdmin, async (_, res) => {
  const adminEmail = getSetting('admin_email');
  if (!adminEmail) return res.status(400).json({ error: 'Set Admin Email in Site Content first' });
  try {
    const r = await sendMail({
      to: adminEmail,
      subject: 'Test Email – The Dream Residency',
      text: 'This is a test email. Your SMTP configuration is working correctly.',
      html: '<div style="font-family:sans-serif;padding:24px;"><h2>Test Email</h2><p>Your SMTP configuration is working correctly. ✓</p></div>'
    });
    if (!r.sent) return res.status(400).json({ error: r.reason || 'SMTP not configured' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Hidden admin route
app.get('/admin-dream/login', (_, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/admin-dream', (_, res) => res.redirect('/admin-dream/login'));
app.get('/admin', (_, res) => res.status(404).send('Not found'));

app.listen(PORT, '0.0.0.0', () => console.log(`Dream Residency running on port ${PORT}`));
