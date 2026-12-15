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

Catatan: pencarian belum terverifikasi, judul chapter generik "Chapter N",
chapter terkunci login/VIP tidak dibuka.

Manifest `.dist/plugins.min.json` juga memuat entri plugin-plugin
[plugnovindo](https://github.com/rickyond/plugnovindo) (URL JS menunjuk ke
repository mereka) supaya cukup pasang satu repository ini di LNReader.
