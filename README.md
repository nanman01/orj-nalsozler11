# ORJİNAL SÖZLER® – Profesyonel Türkçe Söz Platformu

> **“Sözün en gerçek hali.”**

Siyah ve altın sarısı premium tasarıma sahip, tam kapsamlı, SEO uyumlu, 528 özgün Türkçe söz ve 16 kategoriden oluşan kalıcı veritabanlı söz paylaşım platformu ve şifreli yönetim paneli.

---

## Temel Özellikler

- **16 Hazır Kategori ve 528 Özgün Söz:** Güzel, Aşk, Anlamlı, Ağır, Damar, Kapak, Sert ve Keskin, Yalnızlık, Hayat ve İnsan, Dostluk, Özlü, Motivasyon, İhanet, Hüzünlü, Duygusal ve Geceye Sözler.
- **Siyah ve Altın Premium Tasarım:** Masaüstü, tablet ve mobil cihazlarla tam uyumlu, akıcı animasyonlu arayüz ve her sözün altında altın renkli `orjinalsözler®` imzası.
- **Okuyucu Etkileşimleri:** Tek tıkla kopyalama, WhatsApp / X / Facebook paylaşımı, beğeni sayacı, tarayıcı tabanlı favorilerim listesi, Günün Sözü, anlık Rastgele Söz ve tam metin arama.
- **Şifreli Yönetim Paneli (`/yonetim`):**
  - Söz ekleme, düzenleme, silme ve Günün Sözü belirleme
  - Sözlere hazır galeri seçimi, URL veya dosya yükleme ile görsel ekleme
  - Kategori oluşturma, düzenleme ve silme
  - Ana sayfa, Hakkımızda, İletişim ve Sosyal Medya içeriklerini canlı güncelleme
  - İletişim formundan gelen mesajları okuma ve yönetme
  - Site istatistiklerini ve kategori dağılımını görüntüleme
- **SEO Altyapısı:** Türkçe `<html lang="tr">`, dinamik sayfa başlıkları (`<title>`) ve meta açıklamalar, OpenGraph/Twitter kartları, Schema.org JSON-LD, dinamik `/sitemap.xml` ve `/robots.txt`.
- **Kalıcı Veritabanı:** Node.js yerleşik `node:sqlite` (`DatabaseSync`) motoru ile sıfır harici veritabanı kurulumu gereksinimi.

---

## Sistem Gereksinimleri

- **Node.js:** `v22.18.0` veya üzeri (yerleşik `node:sqlite` ve TypeScript çalıştırma desteği için önerilen `v22.23+`)
- **Paket Yöneticisi:** `npm` (veya `bun`)

---

## Kurulum ve Çalıştırma

### 1. Bağımlılıkları Yükleyin

```bash
npm install
```

### 2. Ortam Değişkenlerini Ayarlayın

Proje kök dizinindeki `.env.example` dosyasını `.env` olarak kopyalayın:

```bash
cp .env.example .env
```

`.env` dosyası içeriği:

```env
# Uygulamanın çalışacağı port (varsayılan: 3000)
PORT=3000

# Uygulamanın yayınlandığı tam adres (sitemap.xml ve canonical için)
APP_URL="https://siteadresiniz.com"

# Yönetici paneli şifresi (isteğe bağlı).
# Boş bırakılırsa ilk girişte /yonetim sayfasından güvenli şifre belirlenir.
ADMIN_PASSWORD="guclu-yonetici-sifreniz"

# Oturum imzalama anahtarı (isteğe bağlı, üretimde belirlemeniz önerilir)
SESSION_SECRET="rastgele-uzun-gizli-anahtar"
```

### 3. Geliştirme Ortamında Başlatın

```bash
npm run dev
```

Tarayıcıdan `http://localhost:3000` adresini açın. İlk çalıştırmada `data/orjinal_sozler.db` veritabanı otomatik olarak oluşturulur ve 16 kategori ile 528 özgün Türkçe söz veritabanına eklenir.

### 4. Üretim (Production) Derlemesi ve Başlatma

```bash
npm run build
NODE_ENV=production npm start
```

> `npm run build` komutu React uygulamasını `dist/` klasörüne derler ve görselleri kopyalar. `npm start` komutu ise Express sunucusunu `server.ts` üzerinden başlatarak hem API hem de derlenmiş arayüzü tek porttan sunar.

---

## Yönetim Paneli Kullanımı

1. `/yonetim` adresine gidin.
2. Eğer `.env` içinde `ADMIN_PASSWORD` tanımladıysanız o şifre ile giriş yapın. Tanımlamadıysanız ekrandaki **İlk Kurulum** formundan en az 6 karakterli yönetici şifrenizi oluşturun (sunucu tarafında `scrypt` ile özetlenerek veritabanına kaydedilir).
3. Giriş yaptıktan sonra **İstatistikler**, **Söz Yönetimi**, **Kategoriler**, **Ana Sayfa ve İçerikler**, **Mesajlar** ve **Güvenlik** sekmelerini kullanabilirsiniz.
4. Dilerseniz yönetim panelindeki **Kaynak Kodunu İndir (ZIP)** butonunu kullanarak güncel kaynak kodunu indirebilirsiniz.

---

## Veritabanı Şeması (`server/db.ts`)

| Tablo | Açıklama |
| :--- | :--- |
| `categories` | Kategori adı, URL adresi (`slug`), açıklama, sıralama ve görsel |
| `quotes` | Söz metni, kategori bağlantısı, yazar, görsel, beğeni/kopya/paylaşım sayaçları ve günün sözü bayrağı |
| `site_settings` | Ana sayfa, Hakkımızda, İletişim, sosyal medya bağlantıları ve alt bilgi metinleri |
| `contact_messages` | İletişim sayfasından gönderilen ziyaretçi mesajları |
| `admin_credentials` | İlk kurulumda belirlenen tuzlanmış `scrypt` yönetici şifre özeti |

---

## Ücretsiz Hosting ve Yayınlama Seçenekleri

Proje tek bir Node.js sunucusu ve dosya tabanlı SQLite kullandığı için aşağıdaki platformlarda kolayca yayınlanabilir:

- **Render (Web Service):**
  - Build Command: `npm install && npm run build`
  - Start Command: `NODE_ENV=production npm start`
  - Environment Variables: `NODE_ENV=production`, `ADMIN_PASSWORD`, `SESSION_SECRET`, `APP_URL`
  - Kalıcı veri için Render Disk (`/app/data`) bağlayabilirsiniz.
- **Railway / Fly.io / VPS (Ubuntu + PM2 / Nginx):**
  - Node.js 22+ ortamında `npm install && npm run build` ardından `NODE_ENV=production npm start` çalıştırın.
  - `data/` klasörünün kalıcı depolama alanında korunmasını sağlayın.

---

## Klasör Yapısı

```text
├── index.html              # Ana HTML şablonu ve Türkçe SEO / JSON-LD etiketleri
├── metadata.json           # Uygulama kimliği ve açıklaması
├── package.json            # Bağımlılıklar ve çalıştırma komutları
├── server.ts               # Express API sunucusu, kimlik doğrulama ve SPA yönlendirme
├── vite.config.ts          # Vite ve Tailwind CSS yapılandırması
├── tsconfig.json           # TypeScript ayarları
├── .env.example            # Örnek ortam değişkenleri şablonu
├── shared/
│   └── types.ts            # İstemci ve sunucu ortak TypeScript tipleri
├── server/
│   ├── auth.ts             # scrypt şifreleme, HMAC oturum belirteci ve hız sınırlama
│   ├── db.ts               # SQLite veritabanı şeması ve başlangıç veri yükleyici
│   └── seeds/              # 16 kategori ve 528 özgün Türkçe söz veri seti
└── src/
    ├── index.css           # Siyah-altın tema değişkenleri ve tipografi stilleri
    ├── App.tsx             # Yönlendirme, SEO güncellemeleri ve uygulama durumu
    ├── lib/api.ts          # API istemcisi ve güvenlik yardımcıları
    ├── components/         # Navbar, QuoteCard, Footer bileşenleri
    ├── pages/              # Ana Sayfa, Kategori, Favoriler, Hakkımızda, İletişim, Yönetim
    └── assets/images/      # Editoryal siyah-altın görsel varlıklar
```

---

**ORJİNAL SÖZLER®** — *Sözün en gerçek hali.*
