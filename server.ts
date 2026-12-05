import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response } from 'express';
import JSZip from 'jszip';
import { createServer as createViteServer } from 'vite';
import { db, initDatabase, getSiteSettings, UPLOADS_DIR, DEFAULT_SITE_SETTINGS } from './server/db.ts';
import {
  checkRateLimit,
  clearFailedAttempts,
  hasEnvPassword,
  isAdminConfigured,
  recordFailedAttempt,
  requireAdminAuth,
  setInitialAdminPassword,
  signAdminToken,
  updateStoredAdminPassword,
  verifyAdminPassword,
  verifyAdminToken,
} from './server/auth.ts';

initDatabase();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.set('trust proxy', 1);
app.use(express.json({ limit: '5mb' }));

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Serve uploaded images safely
app.get('/uploads/:filename', (req: Request, res: Response) => {
  const filename = path.basename(String(req.params.filename || ''));
  if (!/^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(filename)) {
    res.status(400).send('Geçersiz dosya adı');
    return;
  }
  const resolved = path.resolve(UPLOADS_DIR, filename);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).send('Görsel bulunamadı');
    return;
  }
  res.sendFile(resolved);
});

function sanitizeTurkishSlug(input: string): string {
  const trMap: Record<string, string> = {
    ç: 'c', Ç: 'c', ğ: 'g', Ğ: 'g', ı: 'i', İ: 'i',
    ö: 'o', Ö: 'o', ş: 's', Ş: 's', ü: 'u', Ü: 'u',
  };
  return input
    .split('')
    .map((ch) => trMap[ch] || ch)
    .join('')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function isSafeImageUrl(url: string | null | undefined): boolean {
  if (!url || url.trim() === '') return true;
  const trimmed = url.trim();
  if (trimmed.startsWith('/src/assets/images/') || trimmed.startsWith('/uploads/')) {
    return !trimmed.includes('..');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isSafeExternalUrl(url: string | null | undefined): boolean {
  if (!url || url.trim() === '') return true;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

interface QuoteRow {
  id: number;
  categoryId: number;
  categoryName: string;
  categorySlug: string;
  text: string;
  author: string | null;
  imageUrl: string | null;
  likes: number;
  copies: number;
  shares: number;
  isDaily: number;
  createdAt: string;
}

function mapQuoteRow(row: QuoteRow) {
  return {
    id: row.id,
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    categorySlug: row.categorySlug,
    text: row.text,
    author: row.author,
    imageUrl: row.imageUrl,
    likes: row.likes,
    copies: row.copies,
    shares: row.shares,
    isDaily: Boolean(row.isDaily),
    createdAt: row.createdAt,
  };
}

const QUOTE_SELECT = `
  SELECT q.id, q.category_id as categoryId, c.name as categoryName, c.slug as categorySlug,
         q.text, q.author, q.image_url as imageUrl, q.likes, q.copies, q.shares,
         q.is_daily as isDaily, q.created_at as createdAt
  FROM quotes q
  JOIN categories c ON c.id = q.category_id
`;

// ==================== PUBLIC API ====================

app.get('/api/bootstrap', (_req: Request, res: Response) => {
  const categories = db
    .prepare(
      `SELECT c.id, c.slug, c.name, c.description, c.sort_order as sortOrder,
              c.featured_image as featuredImage, COUNT(q.id) as quoteCount
       FROM categories c
       LEFT JOIN quotes q ON q.category_id = c.id
       GROUP BY c.id
       ORDER BY c.sort_order ASC, c.id ASC`
    )
    .all();

  let dailyQuoteRow = db
    .prepare(`${QUOTE_SELECT} WHERE q.is_daily = 1 ORDER BY q.id DESC LIMIT 1`)
    .get() as QuoteRow | undefined;

  if (!dailyQuoteRow) {
    dailyQuoteRow = db
      .prepare(`${QUOTE_SELECT} ORDER BY q.likes DESC LIMIT 1`)
      .get() as QuoteRow | undefined;
  }

  const topLikedRows = db
    .prepare(`${QUOTE_SELECT} ORDER BY q.likes DESC, q.id ASC LIMIT 6`)
    .all() as unknown as QuoteRow[];

  const latestRows = db
    .prepare(`${QUOTE_SELECT} ORDER BY q.created_at DESC, q.id DESC LIMIT 6`)
    .all() as unknown as QuoteRow[];

  const totalQuotesRow = db.prepare('SELECT COUNT(*) as count FROM quotes').get() as {
    count: number;
  };

  res.json({
    settings: getSiteSettings(),
    categories,
    dailyQuote: dailyQuoteRow ? mapQuoteRow(dailyQuoteRow) : null,
    topLiked: topLikedRows.map(mapQuoteRow),
    latest: latestRows.map(mapQuoteRow),
    totalQuotes: totalQuotesRow.count,
  });
});

app.get('/api/quotes', (req: Request, res: Response) => {
  const categorySlug = typeof req.query.category === 'string' ? req.query.category.trim() : '';
  const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const sort = typeof req.query.sort === 'string' ? req.query.sort : 'latest';
  const idsParam = typeof req.query.ids === 'string' ? req.query.ids.trim() : '';
  const limit = Math.min(Math.max(Number(req.query.limit) || 60, 1), 600);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (categorySlug) {
    conditions.push('c.slug = ?');
    params.push(categorySlug);
  }

  if (search) {
    conditions.push('(q.text LIKE ? OR COALESCE(q.author, "") LIKE ? OR c.name LIKE ?)');
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  if (idsParam) {
    const idList = idsParam
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 100);
    if (idList.length === 0) {
      res.json({ items: [], total: 0 });
      return;
    }
    conditions.push(`q.id IN (${idList.map(() => '?').join(',')})`);
    params.push(...idList);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const orderClause =
    sort === 'likes'
      ? 'ORDER BY q.likes DESC, q.id DESC'
      : sort === 'oldest'
        ? 'ORDER BY q.id ASC'
        : 'ORDER BY q.created_at DESC, q.id DESC';

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) as total FROM quotes q JOIN categories c ON c.id = q.category_id ${whereClause}`
    )
    .get(...params) as { total: number };

  const rows = db
    .prepare(`${QUOTE_SELECT} ${whereClause} ${orderClause} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as unknown as QuoteRow[];

  res.json({
    items: rows.map(mapQuoteRow),
    total: totalRow.total,
  });
});

app.get('/api/quotes/random', (req: Request, res: Response) => {
  const categorySlug = typeof req.query.category === 'string' ? req.query.category.trim() : '';
  const excludeId = Number(req.query.excludeId) || 0;

  let row: QuoteRow | undefined;
  if (categorySlug) {
    row = db
      .prepare(
        `${QUOTE_SELECT} WHERE c.slug = ? AND q.id != ? ORDER BY RANDOM() LIMIT 1`
      )
      .get(categorySlug, excludeId) as QuoteRow | undefined;
  } else {
    row = db
      .prepare(`${QUOTE_SELECT} WHERE q.id != ? ORDER BY RANDOM() LIMIT 1`)
      .get(excludeId) as QuoteRow | undefined;
  }

  if (!row) {
    row = db.prepare(`${QUOTE_SELECT} ORDER BY RANDOM() LIMIT 1`).get() as QuoteRow | undefined;
  }

  res.json({ quote: row ? mapQuoteRow(row) : null });
});

app.post('/api/quotes/:id/like', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Geçersiz söz numarası.' });
    return;
  }
  const delta = req.body?.action === 'unlike' ? -1 : 1;
  db.prepare(
    'UPDATE quotes SET likes = MAX(0, likes + ?) WHERE id = ?'
  ).run(delta, id);

  const updated = db.prepare('SELECT id, likes FROM quotes WHERE id = ?').get(id) as
    | { id: number; likes: number }
    | undefined;
  if (!updated) {
    res.status(404).json({ error: 'Söz bulunamadı.' });
    return;
  }
  res.json(updated);
});

app.post('/api/quotes/:id/track', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const type = req.body?.type;
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Geçersiz söz numarası.' });
    return;
  }
  if (type === 'copy') {
    db.prepare('UPDATE quotes SET copies = copies + 1 WHERE id = ?').run(id);
  } else if (type === 'share') {
    db.prepare('UPDATE quotes SET shares = shares + 1 WHERE id = ?').run(id);
  }
  res.json({ ok: true });
});

app.post('/api/contact', (req: Request, res: Response) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';

  if (name.length < 2 || name.length > 100) {
    res.status(400).json({ error: 'Lütfen geçerli bir ad soyad girin.' });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) {
    res.status(400).json({ error: 'Lütfen geçerli bir e-posta adresi girin.' });
    return;
  }
  if (subject.length < 2 || subject.length > 150) {
    res.status(400).json({ error: 'Lütfen mesaj konusunu yazın.' });
    return;
  }
  if (message.length < 10 || message.length > 2500) {
    res.status(400).json({ error: 'Mesajınız en az 10, en fazla 2500 karakter olmalıdır.' });
    return;
  }

  db.prepare(
    'INSERT INTO contact_messages (name, email, subject, message) VALUES (?, ?, ?, ?)'
  ).run(name, email, subject, message);

  res.status(201).json({
    ok: true,
    message: 'Mesajınız başarıyla iletildi. En kısa sürede dönüş yapılacaktır.',
  });
});

// ==================== SEO: SITEMAP & ROBOTS ====================

app.get('/robots.txt', (req: Request, res: Response) => {
  const baseUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /yonetim\nSitemap: ${baseUrl}/sitemap.xml\n`
  );
});

app.get('/sitemap.xml', (req: Request, res: Response) => {
  const baseUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
  const categories = db
    .prepare('SELECT slug FROM categories ORDER BY sort_order ASC')
    .all() as Array<{ slug: string }>;

  const staticPaths = ['', '/hakkimizda', '/iletisim', '/favorilerim'];
  const urls = [
    ...staticPaths.map((p) => `${baseUrl}${p || '/'}`),
    ...categories.map((c) => `${baseUrl}/${c.slug}`),
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${u}</loc><changefreq>daily</changefreq></url>`).join('\n')}
</urlset>`;

  res.type('application/xml').send(xml);
});

// ==================== ADMIN AUTH ====================

app.get('/api/admin/status', (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  let authenticated = false;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    authenticated = verifyAdminToken(token);
  }
  res.json({
    configured: isAdminConfigured(),
    usingEnv: hasEnvPassword(),
    authenticated,
  });
});

app.post('/api/admin/setup', (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';
  const rate = checkRateLimit(ip);
  if (!rate.allowed) {
    res.status(429).json({
      error: `Çok fazla deneme yapıldı. Lütfen ${rate.retryAfterSec} saniye sonra tekrar deneyin.`,
    });
    return;
  }

  if (isAdminConfigured()) {
    res.status(409).json({ error: 'Yönetici şifresi zaten belirlenmiş.' });
    return;
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'Yönetici şifresi en az 6 karakter olmalıdır.' });
    return;
  }

  const ok = setInitialAdminPassword(password);
  if (!ok) {
    res.status(409).json({ error: 'Yönetici şifresi zaten oluşturulmuş.' });
    return;
  }

  clearFailedAttempts(ip);
  const token = signAdminToken();
  res.status(201).json({ token, usingEnv: false });
});

app.post('/api/admin/login', (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';
  const rate = checkRateLimit(ip);
  if (!rate.allowed) {
    res.status(429).json({
      error: `Çok fazla başarısız giriş denemesi. Lütfen ${rate.retryAfterSec} saniye bekleyin.`,
    });
    return;
  }

  if (!isAdminConfigured()) {
    res.status(400).json({ error: 'Henüz yönetici şifresi oluşturulmamış.' });
    return;
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!verifyAdminPassword(password)) {
    recordFailedAttempt(ip);
    res.status(401).json({ error: 'Yönetici şifresi hatalı.' });
    return;
  }

  clearFailedAttempts(ip);
  const token = signAdminToken();
  res.json({ token, usingEnv: hasEnvPassword() });
});

// ==================== PROTECTED ADMIN ROUTES ====================

app.get('/api/admin/verify', requireAdminAuth, (_req: Request, res: Response) => {
  res.json({ valid: true, usingEnv: hasEnvPassword() });
});

app.post('/api/admin/password', requireAdminAuth, (req: Request, res: Response) => {
  if (hasEnvPassword()) {
    res.status(400).json({
      error: 'Şifre ortam değişkeni (ADMIN_PASSWORD) üzerinden yönetiliyor; buradan değiştirilemez.',
    });
    return;
  }
  const currentPassword =
    typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (!verifyAdminPassword(currentPassword)) {
    res.status(401).json({ error: 'Mevcut şifreniz hatalı.' });
    return;
  }
  if (newPassword.length < 6 || newPassword.length > 128) {
    res.status(400).json({ error: 'Yeni şifre en az 6 karakter olmalıdır.' });
    return;
  }

  updateStoredAdminPassword(newPassword);
  res.json({ ok: true, message: 'Yönetici şifresi güncellendi.' });
});

app.get('/api/admin/stats', requireAdminAuth, (_req: Request, res: Response) => {
  const totals = db
    .prepare(
      `SELECT COUNT(*) as totalQuotes,
              COALESCE(SUM(likes), 0) as totalLikes,
              COALESCE(SUM(copies), 0) as totalCopies,
              COALESCE(SUM(shares), 0) as totalShares
       FROM quotes`
    )
    .get() as {
    totalQuotes: number;
    totalLikes: number;
    totalCopies: number;
    totalShares: number;
  };

  const catCount = db.prepare('SELECT COUNT(*) as count FROM categories').get() as { count: number };
  const unreadRow = db
    .prepare('SELECT COUNT(*) as count FROM contact_messages WHERE is_read = 0')
    .get() as { count: number };

  const categoryBreakdown = db
    .prepare(
      `SELECT c.id, c.name, c.slug, COUNT(q.id) as quoteCount, COALESCE(SUM(q.likes), 0) as totalLikes
       FROM categories c
       LEFT JOIN quotes q ON q.category_id = c.id
       GROUP BY c.id
       ORDER BY c.sort_order ASC, c.id ASC`
    )
    .all();

  res.json({
    totalQuotes: totals.totalQuotes,
    totalCategories: catCount.count,
    totalLikes: totals.totalLikes,
    totalCopies: totals.totalCopies,
    totalShares: totals.totalShares,
    unreadMessages: unreadRow.count,
    categoryBreakdown,
  });
});

app.post('/api/admin/quotes', requireAdminAuth, (req: Request, res: Response) => {
  const categoryId = Number(req.body?.categoryId);
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const author = typeof req.body?.author === 'string' ? req.body.author.trim() : '';
  const imageUrl = typeof req.body?.imageUrl === 'string' ? req.body.imageUrl.trim() : '';
  const isDaily = Boolean(req.body?.isDaily);

  if (!Number.isInteger(categoryId) || categoryId <= 0) {
    res.status(400).json({ error: 'Lütfen geçerli bir kategori seçin.' });
    return;
  }
  if (text.length < 5 || text.length > 800) {
    res.status(400).json({ error: 'Söz metni 5 ile 800 karakter arasında olmalıdır.' });
    return;
  }
  if (!isSafeImageUrl(imageUrl)) {
    res.status(400).json({ error: 'Görsel bağlantısı güvenli bir http/https veya yüklenen dosya yolu olmalıdır.' });
    return;
  }

  const cat = db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId);
  if (!cat) {
    res.status(404).json({ error: 'Seçilen kategori bulunamadı.' });
    return;
  }

  db.exec('BEGIN');
  try {
    if (isDaily) {
      db.prepare('UPDATE quotes SET is_daily = 0').run();
    }
    const result = db
      .prepare(
        'INSERT INTO quotes (category_id, text, author, image_url, is_daily) VALUES (?, ?, ?, ?, ?)'
      )
      .run(categoryId, text, author || null, imageUrl || null, isDaily ? 1 : 0);

    const created = db
      .prepare(`${QUOTE_SELECT} WHERE q.id = ?`)
      .get(Number(result.lastInsertRowid)) as unknown as QuoteRow;
    db.exec('COMMIT');
    res.status(201).json({ quote: mapQuoteRow(created) });
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
});

app.put('/api/admin/quotes/:id', requireAdminAuth, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Geçersiz söz numarası.' });
    return;
  }

  const existing = db.prepare('SELECT id FROM quotes WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'Düzenlenecek söz bulunamadı.' });
    return;
  }

  const categoryId = Number(req.body?.categoryId);
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const author = typeof req.body?.author === 'string' ? req.body.author.trim() : '';
  const imageUrl = typeof req.body?.imageUrl === 'string' ? req.body.imageUrl.trim() : '';
  const isDaily = Boolean(req.body?.isDaily);

  if (!Number.isInteger(categoryId) || categoryId <= 0) {
    res.status(400).json({ error: 'Lütfen geçerli bir kategori seçin.' });
    return;
  }
  if (text.length < 5 || text.length > 800) {
    res.status(400).json({ error: 'Söz metni 5 ile 800 karakter arasında olmalıdır.' });
    return;
  }
  if (!isSafeImageUrl(imageUrl)) {
    res.status(400).json({ error: 'Geçersiz görsel bağlantısı.' });
    return;
  }

  db.exec('BEGIN');
  try {
    if (isDaily) {
      db.prepare('UPDATE quotes SET is_daily = 0').run();
    }
    db.prepare(
      'UPDATE quotes SET category_id = ?, text = ?, author = ?, image_url = ?, is_daily = ? WHERE id = ?'
    ).run(categoryId, text, author || null, imageUrl || null, isDaily ? 1 : 0, id);

    const updated = db.prepare(`${QUOTE_SELECT} WHERE q.id = ?`).get(id) as unknown as QuoteRow;
    db.exec('COMMIT');
    res.json({ quote: mapQuoteRow(updated) });
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
});

app.post('/api/admin/quotes/:id/daily', requireAdminAuth, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Geçersiz söz numarası.' });
    return;
  }
  const existing = db.prepare('SELECT id FROM quotes WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'Söz bulunamadı.' });
    return;
  }

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE quotes SET is_daily = 0').run();
    db.prepare('UPDATE quotes SET is_daily = 1 WHERE id = ?').run(id);
    const updated = db.prepare(`${QUOTE_SELECT} WHERE q.id = ?`).get(id) as unknown as QuoteRow;
    db.exec('COMMIT');
    res.json({ quote: mapQuoteRow(updated) });
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
});

app.delete('/api/admin/quotes/:id', requireAdminAuth, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Geçersiz söz numarası.' });
    return;
  }
  const result = db.prepare('DELETE FROM quotes WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Söz bulunamadı.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/admin/categories', requireAdminAuth, (req: Request, res: Response) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const rawSlug = typeof req.body?.slug === 'string' ? req.body.slug.trim() : name;
  const slug = sanitizeTurkishSlug(rawSlug);
  const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
  const featuredImage =
    typeof req.body?.featuredImage === 'string' ? req.body.featuredImage.trim() : '';

  if (name.length < 2 || name.length > 60) {
    res.status(400).json({ error: 'Kategori adı 2 ile 60 karakter arasında olmalıdır.' });
    return;
  }
  if (!slug || slug.length < 2) {
    res.status(400).json({ error: 'Geçerli bir kategori adresi (slug) oluşturulamadı.' });
    return;
  }
  if (!isSafeImageUrl(featuredImage)) {
    res.status(400).json({ error: 'Geçersiz kategori görseli adresi.' });
    return;
  }

  const maxOrder = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) as maxOrder FROM categories')
    .get() as { maxOrder: number };

  try {
    const result = db
      .prepare(
        'INSERT INTO categories (slug, name, description, sort_order, featured_image) VALUES (?, ?, ?, ?, ?)'
      )
      .run(
        slug,
        name,
        description || `${name} kategorisindeki en seçkin ve özgün Türkçe sözler.`,
        maxOrder.maxOrder + 1,
        featuredImage || null
      );

    const created = db
      .prepare(
        'SELECT id, slug, name, description, sort_order as sortOrder, featured_image as featuredImage FROM categories WHERE id = ?'
      )
      .get(Number(result.lastInsertRowid));
    res.status(201).json({ category: created });
  } catch {
    res.status(409).json({ error: 'Bu kategori adresi (slug) zaten kullanılıyor.' });
  }
});

app.put('/api/admin/categories/:id', requireAdminAuth, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Geçersiz kategori numarası.' });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const rawSlug = typeof req.body?.slug === 'string' ? req.body.slug.trim() : name;
  const slug = sanitizeTurkishSlug(rawSlug);
  const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
  const featuredImage =
    typeof req.body?.featuredImage === 'string' ? req.body.featuredImage.trim() : '';

  if (name.length < 2 || name.length > 60) {
    res.status(400).json({ error: 'Kategori adı 2 ile 60 karakter arasında olmalıdır.' });
    return;
  }
  if (!slug || slug.length < 2) {
    res.status(400).json({ error: 'Geçersiz kategori adresi.' });
    return;
  }
  if (!isSafeImageUrl(featuredImage)) {
    res.status(400).json({ error: 'Geçersiz kategori görseli adresi.' });
    return;
  }

  try {
    const result = db
      .prepare(
        'UPDATE categories SET name = ?, slug = ?, description = ?, featured_image = ? WHERE id = ?'
      )
      .run(name, slug, description, featuredImage || null, id);

    if (result.changes === 0) {
      res.status(404).json({ error: 'Kategori bulunamadı.' });
      return;
    }

    const updated = db
      .prepare(
        'SELECT id, slug, name, description, sort_order as sortOrder, featured_image as featuredImage FROM categories WHERE id = ?'
      )
      .get(id);
    res.json({ category: updated });
  } catch {
    res.status(409).json({ error: 'Bu kategori adresi başka bir kategori tarafından kullanılıyor.' });
  }
});

app.delete('/api/admin/categories/:id', requireAdminAuth, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Geçersiz kategori numarası.' });
    return;
  }
  const catCount = db.prepare('SELECT COUNT(*) as count FROM categories').get() as { count: number };
  if (catCount.count <= 1) {
    res.status(400).json({ error: 'Sistemde en az bir kategori bulunmalıdır.' });
    return;
  }
  const result = db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Kategori bulunamadı.' });
    return;
  }
  res.json({ ok: true });
});

app.put('/api/admin/settings', requireAdminAuth, (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown>;
  const allowedKeys = Object.keys(DEFAULT_SITE_SETTINGS);
  const urlKeys = new Set(['socialInstagram', 'socialTwitter', 'socialFacebook', 'socialYoutube']);

  const upsert = db.prepare(
    'INSERT INTO site_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );

  db.exec('BEGIN');
  try {
    for (const key of allowedKeys) {
      if (typeof body[key] === 'string') {
        const val = body[key].trim();
        if (urlKeys.has(key) && val && !isSafeExternalUrl(val)) {
          db.exec('ROLLBACK');
          res.status(400).json({ error: `${key} için geçerli bir http/https bağlantısı girin.` });
          return;
        }
        upsert.run(key, val);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  res.json({ settings: getSiteSettings() });
});

app.post('/api/admin/upload', requireAdminAuth, (req: Request, res: Response) => {
  const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) {
    res.status(400).json({ error: 'Sadece PNG, JPG veya WEBP görsel dosyaları yüklenebilir.' });
    return;
  }

  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 3 * 1024 * 1024) {
    res.status(400).json({ error: 'Görsel boyutu en fazla 3 MB olabilir.' });
    return;
  }

  const filename = `${crypto.randomUUID()}.${ext}`;
  const targetPath = path.resolve(UPLOADS_DIR, filename);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    res.status(400).json({ error: 'Geçersiz dosya yolu.' });
    return;
  }

  fs.writeFileSync(targetPath, buffer);
  res.status(201).json({ url: `/uploads/${filename}` });
});

app.get('/api/admin/messages', requireAdminAuth, (_req: Request, res: Response) => {
  const rows = db
    .prepare(
      `SELECT id, name, email, subject, message, is_read as isRead, created_at as createdAt
       FROM contact_messages
       ORDER BY id DESC`
    )
    .all() as Array<{
    id: number;
    name: string;
    email: string;
    subject: string;
    message: string;
    isRead: number;
    createdAt: string;
  }>;

  res.json({
    messages: rows.map((m) => ({ ...m, isRead: Boolean(m.isRead) })),
  });
});

app.post('/api/admin/messages/:id/read', requireAdminAuth, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Geçersiz mesaj numarası.' });
    return;
  }
  db.prepare('UPDATE contact_messages SET is_read = 1 WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.delete('/api/admin/messages/:id', requireAdminAuth, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Geçersiz mesaj numarası.' });
    return;
  }
  db.prepare('DELETE FROM contact_messages WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ==================== PROJECT SOURCE ZIP EXPORT ====================

function addDirectoryToZip(zipFolder: JSZip, fsDir: string): void {
  const entries = fs.readdirSync(fsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') {
      continue;
    }
    const fullPath = path.resolve(fsDir, entry.name);
    if (entry.isDirectory()) {
      const sub = zipFolder.folder(entry.name);
      if (sub) addDirectoryToZip(sub, fullPath);
    } else if (entry.isFile()) {
      zipFolder.file(entry.name, fs.readFileSync(fullPath));
    }
  }
}

app.get('/api/export/project.zip', async (_req: Request, res: Response) => {
  try {
    const rootDir = process.cwd();
    const zip = new JSZip();
    const projectRoot = zip.folder('orjinal-sozler');
    if (!projectRoot) {
      res.status(500).json({ error: 'ZIP arşivi oluşturulamadı.' });
      return;
    }

    const rootFiles = [
      'index.html',
      'metadata.json',
      'package.json',
      'tsconfig.json',
      'vite.config.ts',
      'server.ts',
      '.env.example',
      '.gitignore',
      'README.md',
    ];

    for (const file of rootFiles) {
      const target = path.resolve(rootDir, file);
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        projectRoot.file(file, fs.readFileSync(target));
      }
    }

    const sourceDirs = ['src', 'server', 'shared'];
    for (const dirName of sourceDirs) {
      const dirPath = path.resolve(rootDir, dirName);
      if (fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
        const subFolder = projectRoot.folder(dirName);
        if (subFolder) addDirectoryToZip(subFolder, dirPath);
      }
    }

    const buffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="orjinal-sozler-proje.zip"');
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  } catch {
    res.status(500).json({ error: 'Proje ZIP arşivi hazırlanırken bir hata oluştu.' });
  }
});

// ==================== VITE / STATIC SPA SERVING ====================

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ORJİNAL SÖZLER® sunucusu http://localhost:${PORT} adresinde çalışıyor.`);
  });
}

startServer();
