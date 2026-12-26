# PluginNoVel

Repository plugin LNReader milik ToBHeroX, strukturnya meniru plugnovindo.

## Cara pasang di LNReader

Settings → Repositories → tempel URL ini, lalu refresh dan install pluginnya:

```
https://raw.githubusercontent.com/ToBHeroX/PluginNoVel/main/.dist/plugins.min.json
```

Aktifkan bahasa Indonesia di pengaturan plugin bila plugin tidak muncul.

## Plugin

- **WTR-Lab** (wtr-lab.com/id) — sumber di `plugins/indonesian/wtr-lab.ts`,
  hasil kompilasi ES5 minified di `.js/src/plugins/indonesian/wtr-lab.js`,
  manifest di `.dist/plugins.min.json`.

WTR-Lab: semua tampilan bahasa Indonesia (judul, sinopsis, genre, judul bab,
isi bab), sinopsis diawali judul asli + penulis.
Chapter terkunci login/VIP tidak dibuka.

Manifest `.dist/plugins.min.json` juga memuat plugin-plugin Indonesia dari
[plugnovindo](https://github.com/rickyond/plugnovindo) (lisensi MIT, lihat
`THIRD_PARTY_NOTICES.md`) yang file JS-nya disalin ke repository ini
(`.js/src/plugins/indonesian/`) supaya cukup pasang satu repository ini di
LNReader. Ikon plugin tersebut masih menunjuk ke repository plugnovindo.

- **Kakuyomu** (kakuyomu.jp) — novel web Jepang tanpa translate bawaan;
  struktur meniru plugin resmi lnreader-plugins (MIT). Semua tampilan
  diterjemahkan ja→id (judul, sinopsis, genre, judul bab, isi bab),
  sinopsis diawali judul asli + penulis.

- **Syosetu** (syosetu.com / ncode.syosetu.com) — novel web Jepang;
  metadata dari API resmi Syosetu, daftar/isi bab dari ncode.syosetu.com,
  sampul og:image resmi karya. Semua tampilan diterjemahkan ja→id,
  sinopsis diawali judul asli + penulis.

- **Wattpad** (wattpad.com) — modifikasi sendiri dari plugin plugnovindo:
  pencarian disaring/diurutkan ulang berdasarkan relevansi (hasil bahasa
  Indonesia + semua bahasa, kata acak = 0 hasil), fallback WebView otomatis
  bila kena verifikasi, cover dengan Referer anti-hotlink.

- **MeioNovel** (meionovels.com) — adaptasi plugin resmi lnreader-plugins
  (MIT) dengan pesan error bahasa Indonesia dan fallback WebView otomatis.
  Bab terkunci koin/Premium tidak dibuka.

- **Royal Road** (royalroad.com) — adaptasi plugin resmi lnreader-plugins
  (MIT); semua tampilan diterjemahkan en→id (judul, sinopsis, genre,
  judul bab, isi bab), sinopsis diawali judul asli + penulis, fallback
  WebView otomatis bila kena verifikasi. Bab terkunci/Patreon tidak dibuka.

- **Baka-Tsuki** (baka-tsuki.org/project) — adaptasi plugin resmi
  lnreader-plugins (MIT); katalog light novel Inggris wiki Baka-Tsuki,
  semua tampilan diterjemahkan en→id (judul, sinopsis, genre, judul bab,
  isi bab), sinopsis diawali judul asli + penulis bila ada di halaman,
  fallback WebView otomatis bila kena verifikasi. Gratis tanpa login/VIP.

- **NovelBin** (novelbin.xyz) — adaptasi plugin resmi lnreader-plugins
  (MIT); katalog web novel Inggris (termasuk genre Isekai/LitRPG) lewat
  JSON CDN situsnya, semua tampilan diterjemahkan en→id (judul, sinopsis,
  genre, judul bab, isi bab), sinopsis diawali judul asli + penulis,
  pencarian disaring berdasarkan relevansi (kata acak = 0 hasil),
  fallback WebView otomatis bila kena verifikasi. Gratis tanpa login/VIP.
  Pencarian pertama mengunduh indeks situsnya (±2,9 MB terkompresi)
  sekali per sesi, jadi bisa terasa beberapa detik.

- **Grensia** (grensia.blogspot.com) — adaptasi plugin resmi
  lnreader-plugins (MIT); arsip light novel terjemahan bahasa Indonesia
  (38 seri, sudah bahasa Indonesia tanpa terjemahan mesin), gratis tanpa
  login/VIP. Situsnya tidak aktif sejak 2022, jadi ini koleksi arsip,
  bukan sumber bab baru; sebagian seri tidak tamat di sana.

Plugin salinan plugnovindo lainnya: Archives Novel, Baca Light Novel,
IndoWebNovel, Kaori Translation, MGNovel (dengan patch lokal fallback
WebView), NovelGo, NovelGratis, NovelID, NovelRingan, RanahNovel,
SakuraNovel, Soafp Translation, Kaito Novel.
Total 22 plugin dalam satu repository ini.

## Sesudah update plugin

Update plugin di LNReader, lalu **refresh halaman novelnya** (tarik ke
bawah) supaya daftar bab lama di database diganti yang baru. Bila plugin
meminta verifikasi, buka lewat WebView sekali, selesaikan tantangannya,
lalu refresh lagi. Bab terkunci login/VIP/koin tidak dibuka.

## Cara pasang di Chimahon

Repository yang sama bisa dipakai di Chimahon (Novel extensions →
Extension repositories → Add repository, tempel URL di atas).
Penting: Chimahon mengelompokkan plugin `Bahasa Indonesia` sebagai
bahasa "Other", jadi buka filter bahasa di Novel extensions dan
nyalakan **Other** supaya 22 plugin ini muncul.
