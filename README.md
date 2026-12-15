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

## Cara pasang di Chimahon

Repository yang sama bisa dipakai di Chimahon (Novel extensions →
Extension repositories → Add repository, tempel URL di atas).
Penting: Chimahon mengelompokkan plugin `Bahasa Indonesia` sebagai
bahasa "Other", jadi buka filter bahasa di Novel extensions dan
nyalakan **Other** supaya 18 plugin ini muncul.
