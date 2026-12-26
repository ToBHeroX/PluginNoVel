import { load as parseHTML } from 'cheerio';
import { fetchApi, fetchViaWebview } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
// @libs/pluginError tidak selalu disediakan runtime LNReader (plugnovindo
// membundel fallback-nya); pakai punya aplikasi bila bentuknya lengkap,
// selain itu fallback lokal ini supaya require tidak melempar error saat
// plugin diinstall. Runtime Chimahon mengembalikan {} untuk modul tak
// dikenal (truthy), jadi validasi bentuknya, jangan cuma cek truthy:
// lib yang tidak punya assertNoChallenge/isChallengeHtml juga ditolak,
// karena destructure-nya akan jadi undefined dan crash saat dipanggil.
const pluginErrorFallback = {
  PluginError: {
    Captcha: 'Captcha error, please open in webview',
    Cloudflare: 'Cloudflare is blocking requests. Try again later.',
    RateLimited: 'Too many requests (429). Please try again later.',
    NotFound:
      'Content not found (404), it may have been removed from this source.',
    NovelNotFound:
      'Novel not found (404), it may have been removed from this source.',
    ChapterNotFound:
      'Chapter not found (404), it may have been removed from this source.',
    AuthRequired: 'Authentication required. Please log in via WebView.',
    EmptyContent: 'No readable content was found.',
    InvalidResponse: 'Invalid response from source.',
    NetworkError: 'Could not reach site, please try to open in webview.',
  } as Record<string, string>,
  createPluginError: (
    code: string,
    opts?: { url?: string; message?: string; status?: number },
  ) => {
    // code tetap kode bertipe yang dikenali aplikasi (Captcha/Cloudflare
    // memicu tawaran "Open in WebView"), message boleh bahasa Indonesia.
    const err = new Error(opts?.message || code) as Error & {
      code?: string;
      url?: string;
      status?: number;
    };
    err.name = 'PluginError';
    err.code = code;
    if (opts?.status !== undefined) err.status = opts.status;
    if (opts?.url) err.url = opts.url;
    return err;
  },
  checkResponse: (
    res: { ok: boolean; status: number; url?: string },
    opts?: { search?: boolean; notFoundCode?: string; message?: string },
  ) => {
    if (res.ok || (opts?.search && res.status === 404)) return res;
    if (res.status === 404 && opts?.notFoundCode) {
      throw pluginErrorFallback.createPluginError(opts.notFoundCode, {
        status: res.status,
        message: opts.message,
        url: res.url,
      });
    }
    const code =
      res.status === 401
        ? pluginErrorFallback.PluginError.AuthRequired
        : res.status === 403 || res.status === 503
          ? pluginErrorFallback.PluginError.Cloudflare
          : res.status === 429
            ? pluginErrorFallback.PluginError.RateLimited
            : res.status === 404
              ? pluginErrorFallback.PluginError.NotFound
              : pluginErrorFallback.PluginError.NetworkError;
    throw pluginErrorFallback.createPluginError(code, {
      status: res.status,
      message: opts?.message,
      url: res.url,
    });
  },
  // Deteksi halaman tantangan (pola plugnovindo): judul halaman tantangan
  // Cloudflare, penanda _cf_chl_opt, frasa Security Check khas WTR-Lab,
  // judul 403/Access Denied, atau redirect ke domain lain (mis. login).
  // Kata "captcha"/"cloudflare" di isi bab TIDAK dihitung, supaya bab yang
  // kebetulan membahasnya tidak dikira tantangan.
  isChallengeHtml: (
    html: string,
    requestedUrl?: string,
    finalUrl?: string,
  ): boolean => {
    const body = html || '';
    const registrable = (u?: string): string => {
      const m = (u || '').match(/^https?:\/\/([^/?#]+)/i);
      if (!m) return '';
      const host = m[1].toLowerCase().replace(/^www\./, '');
      const parts = host.split('.');
      return parts.length > 1 ? parts.slice(1).join('.') : host;
    };
    if (requestedUrl && finalUrl) {
      const a = registrable(requestedUrl);
      const b = registrable(finalUrl);
      if (a && b && a !== b) return true;
    }
    const titleMatch = body.match(/<title[^>]*>([^<]*)<\/title>/i);
    const title = titleMatch ? titleMatch[1].trim().toLowerCase() : '';
    const challengeTitles = [
      'bot verification',
      'you are being redirected...',
      'un instant...',
      'one moment...',
      'just a moment...',
      'redirecting...',
      'attention required! | cloudflare',
      '403 forbidden',
      'access denied',
    ];
    if (title && (challengeTitles.indexOf(title) !== -1 || /\bcloudflare\b/.test(title)))
      return true;
    return /_cf_chl_opt|Performing security verification|Enable JavaScript and cookies to continue|security check required|unusual reading activity/i.test(
      body,
    );
  },
  assertNoChallenge: (
    html: string,
    requestedUrl?: string,
    finalUrl?: string,
    message?: string,
  ) => {
    if (/^https?:\/\/(?:play\.google\.com|apps\.apple\.com)(?:[/?#]|$)/i.test(finalUrl || ''))
      throw pluginErrorFallback.createPluginError(
        pluginErrorFallback.PluginError.InvalidResponse,
        {
          message:
            message ||
            'Situs mengalihkan ke toko aplikasi; konten tidak tersedia di web.',
          url: finalUrl,
        },
      );
    if (pluginErrorFallback.isChallengeHtml(html, requestedUrl, finalUrl))
      throw pluginErrorFallback.createPluginError(
        pluginErrorFallback.PluginError.Captcha,
        { status: 403, message, url: finalUrl || requestedUrl },
      );
  },
};
let pluginErrorLib: any = pluginErrorFallback;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const lib = require('@libs/pluginError');
  pluginErrorLib =
    lib &&
    lib.checkResponse &&
    lib.createPluginError &&
    lib.PluginError &&
    lib.assertNoChallenge &&
    lib.isChallengeHtml
      ? lib
      : pluginErrorFallback;
} catch {
  pluginErrorLib = pluginErrorFallback;
}
const PluginError = pluginErrorLib.PluginError;
// Panggil lewat objek lib (bukan destructure) supaya `this` di dalam
// implementasi runtime tidak hilang.
const checkResponse = (res: any, opts?: any) =>
  pluginErrorLib.checkResponse(res, opts);
const createPluginError = (code: string, opts?: any) =>
  pluginErrorLib.createPluginError(code, opts);
const assertNoChallenge = (
  html: string,
  requestedUrl?: string,
  finalUrl?: string,
  message?: string,
) => pluginErrorLib.assertNoChallenge(html, requestedUrl, finalUrl, message);
const isChallengeHtml = (
  html: string,
  requestedUrl?: string,
  finalUrl?: string,
): boolean => pluginErrorLib.isChallengeHtml(html, requestedUrl, finalUrl);

// @libs/sanitize juga tidak selalu ada (Chimahon mengembalikan {} truthy):
// validasi bentuknya sama seperti pluginError, fallback lokal membuang
// script/style saja. Isi bab sesudahnya tetap diekstrak jadi teks paragraf
// dan diterjemahkan, jadi fallback ini tidak mengubah hasil akhir.
const sanitizeFallback = {
  sanitizeHtml: (html: string): string =>
    (html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, ''),
};
let sanitizeLib: any = sanitizeFallback;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const lib = require('@libs/sanitize');
  sanitizeLib =
    lib && lib.sanitizeHtml ? lib : sanitizeFallback;
} catch {
  sanitizeLib = sanitizeFallback;
}
const sanitizeHtml = (html: string, opts?: any): string => {
  try {
    const out = sanitizeLib.sanitizeHtml(html, opts);
    return typeof out === 'string' && out.trim() ? out : html;
  } catch {
    return html;
  }
};

const BASE = 'https://grensia.blogspot.com';
const SEARCH_PAGE_SIZE = 150;
const LIST_LABEL = `${BASE}/search/label/novel?max-results=${SEARCH_PAGE_SIZE}`;
const MAX_PAGES = 30;
const LIST_PAGES = 3;

type Post = {
  title: string;
  description?: string;
  url: string;
  published: string;
  cover?: string;
};

type Landing = {
  name: string;
  url: string;
  cover?: string;
};

const normalize = (text: string) =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, '');

// Blogger chapter titles look like "Series V4 Chapter 12 Part 3", so the series
// name is everything before the volume, chapter, part, or epilogue marker.
const seriesName = (title: string) =>
  title
    .replace(/^Novel\s+/i, '')
    .replace(/\s*\((LN|WN)\)/gi, '')
    .replace(/\s+(Bahasa\s+)?Indonesia\b.*$/i, '')
    .replace(
      /\s+(V\d+|Vol\.?\s*\d+|Volume\s*\d+|Chapter\b|Ch\.?\s*\d|Epilog|Epilogue|Prolog|Prologue|Kata Penutup|Part\s*\d|Side Story|Extra|Bonus|\d+(\.\d+)?$|-\s*\d).*$/i,
      '',
    )
    .replace(/[\s\-–:]+$/, '')
    .trim();

// The "List Novel" index posts are titled "Novel <name> (LN) Indonesia" etc.
const landingName = (title: string) =>
  title
    .replace(/^Novel\s+/i, '')
    .replace(/\s*\((LN|WN)\)/gi, '')
    .replace(/\s+(Bahasa\s+)?Indonesia\b.*$/i, '')
    .replace(/\s+Bahasa.*$/i, '')
    .trim();

// Some series headlines use a romanized alias ("Isekai wa Heiwa deshita Chapter 1"),
// but the structured description repeats the catalog title ("Novel <name> Indonesia").
const descriptionSeries = (description?: string) => {
  const match = /^Novel\s+(.+?)\s+Indonesia\b/i.exec(description || '');
  return match ? match[1].trim() : undefined;
};

// A post belongs to every series its headline or description names.
const seriesNames = (post: Post) => {
  const names = [seriesName(post.title)];
  const fromDescription = descriptionSeries(post.description);
  if (fromDescription) names.push(fromDescription);
  return names;
};

// Some headlines drop words from the catalog title, but the description begins with it.
const belongsTo = (post: Post, key: string) => {
  if (seriesNames(post).some(name => normalize(name) === key)) return true;
  const description = normalize(decodeEntities(post.description || ''));
  return description.replace(/^novel/, '').indexOf(key) === 0;
};

// Some posts point at Blogger's generic "Shoebox" logo (base64 "U2hvZWJveA")
// instead of artwork, so those are treated as having no cover.
const usableCover = (url?: string) =>
  url && url.indexOf('U2hvZWJveA') < 0 ? url : undefined;

// Headlines in the structured data keep HTML entities such as &#9733; for ★.
// Cheerio men-decode-nya saat parse, jadi judul tidak pernah tampil mentah.
const decodeEntities = (text: string) => parseHTML(`<p>${text}</p>`).text();

const chapterNumberOf = (title: string) => {
  const match = /Chapter\s*(\d+(?:\.\d+)?)/i.exec(title);
  return match ? Number(match[1]) : undefined;
};

// Penentu urutan tambahan untuk pos yang terbit di menit yang sama
// (mis. "SAO Progressive V1 ... Part 1" dan "Part 2" sama-sama 12:55;
// tanpa ini urutannya mengikuti relevansi pencarian Blogger).
const volumeNumberOf = (title: string) => {
  const match = /\bV(?:ol\.?|olume)?\s*(\d+)/i.exec(title);
  return match ? Number(match[1]) : undefined;
};

const partNumberOf = (title: string) => {
  const match = /(?:Part|Bagian)\s*(\d+(?:\.\d+)?)/i.exec(title);
  return match ? Number(match[1]) : undefined;
};

// Satu pintu fetch (pola plugnovindo/plugin kita): fetchApi biasa; hanya
// bila kena Captcha/Cloudflare (403/503 atau halaman tantangan) coba
// WebView tersembunyi sekali, lalu error bertipe Captcha berbahasa
// Indonesia supaya aplikasi menawarkan "Open in WebView". Blogger
// biasanya tanpa tantangan, jadi jalur WebView ini cadangan saja.
// Status lain (mis. 404 bab) diteruskan ke checkResponse dengan kode
// bertipe yang diminta pemanggil.
async function fetchText(
  url: string,
  opts?: { notFoundCode?: string; notFoundMessage?: string },
): Promise<string> {
  const response = await fetchApi(url);
  const text = await response.text();
  const blocked =
    response.status === 403 ||
    response.status === 503 ||
    isChallengeHtml(text, url, response.url || url);
  if (response.ok && !blocked) return text;
  if (blocked) {
    const viaWebview = await fetchTextViaWebview(url);
    if (viaWebview) return viaWebview;
    throw createPluginError(PluginError.Captcha, {
      status: 403,
      url,
      message:
        'Grensia meminta verifikasi / memblokir permintaan plugin. ' +
        'Buka halaman ini lewat WebView, selesaikan tantangannya, lalu coba lagi. ' +
        'Kalau masih gagal, tunggu sebentar atau ganti jaringan.',
    });
  }
  checkResponse(response, {
    notFoundCode: opts?.notFoundCode,
    message:
      opts?.notFoundMessage ||
      'Permintaan ke Grensia gagal (HTTP ' +
        response.status +
        '). Coba lagi nanti.',
  });
  return text;
}

async function fetchTextViaWebview(url: string): Promise<string | undefined> {
  if (typeof fetchViaWebview !== 'function') return undefined;
  try {
    const result: any = await fetchViaWebview(url, {
      waitForSelector: '.post-body, body',
      timeoutMs: 20000,
      settleMs: 1500,
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    });
    const html = result && result.html;
    if (!html || isChallengeHtml(html, url, url)) return undefined;
    return html;
  } catch {
    // WebView gagal: pemanggil melempar error Captcha Indonesia.
  }
  return undefined;
}

/**
 * Reads the post cards on a Blogger listing or search page. Each card carries a
 * JSON-LD block with the headline, publish date, canonical URL and image.
 * The "Older Posts" link is followed by the caller to reach every page.
 */
async function readPage(url: string) {
  const body = await fetchText(url);
  const $ = parseHTML(body);
  const posts: Post[] = [];

  $("script[type='application/ld+json']").each((i, el) => {
    try {
      const data = JSON.parse($(el).html() || '{}');
      const link = data.mainEntityOfPage && data.mainEntityOfPage['@id'];
      if (!data.headline || !link) return;
      posts.push({
        title: decodeEntities(String(data.headline)).trim(),
        description: data.description && String(data.description),
        url: link,
        published: data.datePublished,
        cover: usableCover(data.image && data.image.url),
      });
    } catch (error) {
      // Skip malformed structured data rather than failing the whole page.
    }
  });

  const older = $('a.blog-pager-older-link').attr('href');
  return { posts, next: older };
}

async function readAll(startUrl: string, maxPages: number) {
  const posts: Post[] = [];
  let url: string | undefined = startUrl;
  for (let i = 0; url && i < maxPages; i++) {
    const page = await readPage(url);
    posts.push(...page.posts);
    url = page.next;
  }
  return posts;
}

// Genre di halaman indeks ditulis berurutan tanpa koma ("Action Adventure
// Comedy Drama Fantasy Harem Martial Arts School Life"). Pisahkan dengan
// kamus genre umum, cocok terpanjang dulu; sisa tak dikenal dibiarkan apa
// adanya supaya tidak mengarang genre.
const KNOWN_GENRES = [
  'Slice of Life',
  'Martial Arts',
  'School Life',
  'Gender Bender',
  'Supernatural',
  'Psychological',
  'Reincarnation',
  'Historical',
  'Adventure',
  'Comedy',
  'Drama',
  'Fantasy',
  'Harem',
  'Horror',
  'Isekai',
  'Josei',
  'Mature',
  'Mecha',
  'Mystery',
  'Romance',
  'Sci-Fi',
  'Seinen',
  'Shoujo',
  'Shounen',
  'Tragedy',
  'Action',
  'Ecchi',
  'Game',
  'Military',
  'Sports',
  'Smut',
  'Yuri',
  'Yaoi',
];

function splitGenres(raw: string): string {
  let rest =
    ' ' + raw.replace(/[,/&]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  const found: string[] = [];
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const genre of KNOWN_GENRES) {
      const at = rest.toLowerCase().indexOf(' ' + genre.toLowerCase() + ' ');
      if (at >= 0) {
        found.push({ genre, at } as any);
        rest =
          rest.slice(0, at + 1) +
          '\u0001'.repeat(genre.length) +
          rest.slice(at + 1 + genre.length);
        progressed = true;
      }
    }
  }
  const leftover = rest.replace(/[\u0001\s,;]+/g, ' ').trim();
  if (!found.length)
    return raw.trim().length <= 40 && raw.indexOf(':') < 0 ? raw.trim() : '';
  const ordered = (found as any[])
    .sort((a, b) => a.at - b.at)
    .map(item => item.genre);
  // Sisa seperti "Fiction" / "Sub-Genres : ..." bukan genre, jangan tampil.
  if (leftover && leftover.length <= 24 && leftover.indexOf(':') < 0)
    ordered.push(leftover);
  return ordered.join(', ');
}

/**
 * Grensia (https://grensia.blogspot.com/) — adaptasi plugin resmi
 * lnreader/lnreader-plugins indonesian/grensia v1.0.1 (MIT), versi kami
 * 1.0.2. Situsnya arsip Blogger berbahasa Indonesia (terakhir update
 * 2022), gratis tanpa login/VIP, jadi tanpa translate. Modifikasi kami:
 * id grensia.id, error bertipe Indonesia + cadangan WebView otomatis
 * sekali, sanitasi @libs, sinopsis/penulis/genre dari halaman indeks
 * seri bila ada, dedupe path bab, search diurutkan persis-di-atas dan
 * kata acak = 0 hasil, field chapterNumber/page resmi tidak diisi
 * (page adalah paginasi sumber di LNReader; urutan murni posisi array).
 */
class GrensiaPlugin implements Plugin.PluginBase {
  id = 'grensia.id';
  name = 'Grensia';
  icon = 'src/id/grensia/icon.png';
  site = `${BASE}/`;
  version = '1.0.2';
  filters = undefined;

  imageRequestInit = {
    headers: { Referer: 'https://grensia.blogspot.com/' },
  };

  private landingCache?: Promise<Landing[]>;

  // The site's own "List Novel" index: one post per series.
  private getLandings() {
    if (!this.landingCache) {
      this.landingCache = readAll(LIST_LABEL, LIST_PAGES)
        .then(posts => {
          const landings: Landing[] = [];
          posts.forEach(post => {
            if (post.url.indexOf('novel-translate-indonesia') >= 0) return;
            const name = landingName(post.title);
            if (name) landings.push({ name, url: post.url, cover: post.cover });
          });
          return landings;
        })
        .catch(error => {
          // Let the next call retry instead of caching a failed request.
          this.landingCache = undefined;
          throw error;
        });
    }
    return this.landingCache;
  }

  async popularNovels(pageNo: number): Promise<Plugin.NovelItem[]> {
    if (pageNo > 1) return [];

    const landings = await this.getLandings();
    const seen: Record<string, boolean> = {};
    const novels: Plugin.NovelItem[] = [];
    landings.forEach(landing => {
      const key = normalize(landing.name);
      if (seen[key]) return;
      seen[key] = true;
      novels.push({
        name: landing.name,
        path: encodeURIComponent(landing.name),
        cover: landing.cover,
      });
    });
    return novels;
  }

  // Halaman indeks seri memuat "Genre ... Author ... Sinopsis : ..." dalam
  // teks bebas (formatnya tidak seragam antarseri). Ambil seperlunya,
  // best-effort: gagal/kosong berarti field dikosongkan, bukan error.
  private async landingDetails(landing: Landing): Promise<{
    summary?: string;
    author?: string;
    genres?: string;
    aliases: string[];
  }> {
    try {
      const body = await fetchText(landing.url);
      const $ = parseHTML(body);
      const postBody = $('.post-body').first();
      postBody.find('script, style, .pagernav, .blog-pager').remove();
      const text = postBody
        .text()
        .replace(/[\u200b-\u200d\ufeff]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const details: {
        summary?: string;
        author?: string;
        genres?: string;
        aliases: string[];
      } = { aliases: [] };

      // Alias judul seri dari halaman indeks: baris "Novel <alias>
      // Indonesia" dan penanda "Chapter Terbaru <alias>". Judul bab
      // sering memakai alias pendek ini, bukan nama katalog panjangnya
      // (mis. "Evil Lord", "Abnormal Skill", "Isekai Heiwa").
      const seenAlias: Record<string, boolean> = {};
      const addAlias = (alias: string) => {
        const clean = alias.replace(/\s*\((LN|WN)\)\s*$/i, '').trim();
        const key = clean.toLowerCase();
        if (
          !clean ||
          clean.length > 80 ||
          clean === landing.name ||
          seenAlias[key] ||
          /Sinop|Genre|Author|Chapter/i.test(clean)
        )
          return;
        seenAlias[key] = true;
        details.aliases.push(clean);
      };
      const aliasRe = /Novel\s+(.+?)\s+(?:Bahasa\s+)?Indonesia\b/g;
      let aliasMatch: RegExpExecArray | null;
      while ((aliasMatch = aliasRe.exec(text))) addAlias(aliasMatch[1]);
      const latest = /Chapter Terbaru\s+(.+)$/i.exec(text);
      if (latest) addAlias(latest[1]);

      const synopsis = /Sinop\w*\s*:?\s*(.+)$/i.exec(text);
      if (synopsis) {
        let summary = synopsis[1].split(
          /(?:\bChapter Terbaru\b|\bDaftar Chapter\b|\bChapter\s*:|\bNext Post\b|\bPrev Post\b|\bPrevious Post\b)/i,
        )[0];
        // Daftar bab di halaman indeks mengulang "<Judul> Chapter N";
        // potong sinopsis sebelum pengulangan pertama itu.
        const tocAt = summary
          .slice(100)
          .search(
            new RegExp(
              landing.name
                .split(/\s+/)
                .slice(0, 3)
                .map(word =>
                  word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                )
                .join('\\s+') +
                '[^.!?]{0,60}?\\b(?:Chapter|Ch)\\s*\\d',
              'i',
            ),
          );
        if (tocAt >= 0) summary = summary.slice(0, 100 + tocAt);
        summary = summary.trim();
        if (summary.length >= 40)
          details.summary =
            summary.length > 2000 ? summary.slice(0, 1997) + '...' : summary;
      }

      const author =
        /\b(?:Author|Penulis)(?:\(s\))?\s*:?\s*(.+?)(?=\s+(?:Artists?|Sinop\w*|Genre|Novel)\b|$)/i.exec(
          text,
        );
      if (author) {
        const name = author[1].replace(/^\(s\)\s*/, '').trim();
        if (name && name.length <= 80 && name.indexOf(':') < 0)
          details.author = name;
      }

      const genre =
        /\bGenres?\s*:?\s*(.+?)(?=\s+(?:Author|Artists?|Sinop\w*|Chapter Terbaru)\b|$)/i.exec(
          text,
        );
      if (genre) {
        const raw = genre[1].trim();
        if (raw && raw.length <= 160) details.genres = splitGenres(raw);
      }

      return details;
    } catch {
      return { aliases: [] };
    }
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const name = decodeURIComponent(novelPath);
    const landings = await this.getLandings();
    const landing = landings.find(
      item => normalize(item.name) === normalize(name),
    );

    const novel: Plugin.SourceNovel = {
      path: novelPath,
      name: landing ? landing.name : name,
    };

    // Metadata + alias dari halaman indeks dulu: aliasnya dipakai untuk
    // mencocokkan judul bab yang memakai nama pendek seri ini.
    const details = landing
      ? await this.landingDetails(landing)
      : { aliases: [] as string[] };
    if (details.summary) novel.summary = details.summary;
    if (details.author) novel.author = details.author;
    if (details.genres) novel.genres = details.genres;

    const key = normalize(name);
    const aliasKeys = details.aliases.map(alias => normalize(alias));
    // Singkatan alias juga dipakai situs, mis. "SAO Progressive" untuk
    // "Sword Art Online: Progressive".
    [name, ...details.aliases].forEach(title => {
      const words = title.split(/[^a-zA-Z0-9]+/).filter(Boolean);
      if (words.length >= 3) {
        aliasKeys.push(
          words
            .slice(0, -1)
            .map(word => word[0].toLowerCase())
            .join('') + normalize(words[words.length - 1]),
        );
      }
    });

    // The List Novel posts share the series name but are index pages, not chapters.
    const indexUrls = landings.map(item => item.url);
    const belongs = (post: Post): boolean => {
      if (belongsTo(post, key)) return true;
      return seriesNames(post).some(series => {
        const seriesKey = normalize(series);
        if (!seriesKey) return false;
        if (aliasKeys.indexOf(seriesKey) >= 0) return true;
        // Nama pendek seri di judul bab ("Evil Lord", "I Became the
        // Strongest", "Sword Master Childhood Friend") adalah potongan
        // nama katalog/aliasnya. Kolam posnya sendiri hasil pencarian
        // nama seri ini, jadi aturan mengandung ini tidak menarik seri
        // lain yang tidak berhubungan.
        return (
          seriesKey.length >= 8 &&
          (key.indexOf(seriesKey) >= 0 ||
            aliasKeys.some(aliasKey => aliasKey.indexOf(seriesKey) >= 0))
        );
      });
    };

    const seenUrls: Record<string, boolean> = {};
    const matching: Post[] = [];
    const collect = (posts: Post[]) => {
      posts.forEach(post => {
        if (indexUrls.indexOf(post.url) >= 0) return;
        if (seenUrls[post.url]) return;
        if (!belongs(post)) return;
        seenUrls[post.url] = true;
        matching.push(post);
      });
    };

    // Chapters are every post whose series name matches this novel's name.
    // The reader's search is used because it returns the full history, unlike
    // the Atom feed, which truncates long label runs.
    collect(
      await readAll(
        `${BASE}/search?q=${encodeURIComponent(name)}&max-results=${SEARCH_PAGE_SIZE}`,
        MAX_PAGES,
      ),
    );

    // Seri yang babnya memakai alias pendek tidak muncul (atau cuma
    // sebagian) di pencarian nama katalog panjangnya. Bila hasil awal
    // sedikit, coba lagi dengan alias dan nama pendeknya lalu gabung;
    // seri besar yang sudah ketemu banyak bab tidak perlu pencarian
    // tambahan. Bab yang digabung tetap harus lolos aturan belongs.
    if (matching.length < 30 && landing) {
      const queries: string[] = [];
      details.aliases.slice(0, 3).forEach(alias => {
        if (alias.length >= 4) queries.push(alias);
      });
      const shortName = name
        .replace(/^(?:A|An|The)\s+/i, '')
        .split(/\s+/)
        .slice(0, 4)
        .join(' ');
      if (shortName && normalize(shortName) !== key) queries.push(shortName);
      for (const query of queries) {
        collect(
          await readAll(
            `${BASE}/search?q=${encodeURIComponent(query)}&max-results=${SEARCH_PAGE_SIZE}`,
            MAX_PAGES,
          ),
        );
      }
    }

    if (!landing && !matching.length) {
      throw createPluginError(PluginError.NovelNotFound, {
        status: 404,
        url: this.resolveUrl(novelPath, true),
        message:
          'Novel ini tidak ditemukan di Grensia. ' +
          'Mungkin serinya sudah dihapus atau namanya berubah; ' +
          'coba cari lagi dari daftar Grensia.',
      });
    }

    // Oldest first; posts published in the same minute keep chapter order.
    matching.sort(
      (a, b) =>
        Date.parse(a.published) - Date.parse(b.published) ||
        (volumeNumberOf(a.title) || 0) - (volumeNumberOf(b.title) || 0) ||
        (chapterNumberOf(a.title) || 0) - (chapterNumberOf(b.title) || 0) ||
        (partNumberOf(a.title) || 0) - (partNumberOf(b.title) || 0),
    );

    const withCover = matching.find(post => !!post.cover);
    novel.cover = (landing && landing.cover) || (withCover && withCover.cover);

    novel.chapters = matching.map(post => ({
      name: post.title,
      path: post.url.replace(BASE, ''),
      releaseTime: new Date(post.published).toISOString(),
    }));

    return novel;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const body = await fetchText(BASE + chapterPath, {
      notFoundCode: PluginError.ChapterNotFound,
      notFoundMessage:
        'Bab ini tidak ditemukan di Grensia. ' +
        'Mungkin halamannya sudah dihapus atau dipindah; ' +
        'refresh daftar bab lalu coba lagi.',
    });
    const $ = parseHTML(body);
    $(
      '.post-body script, .post-body style, .post-body ins, .post-body iframe, ' +
        '.post-body a[name="more"], .post-body .pagernav, .post-body .blog-pager, ' +
        '.post-body div[data-type="_mgwidget"]',
    ).remove();
    const postBody = $('.post-body').first();
    // Atribut style Blogger (font/ukuran raksasa) membuat HTML bab bengkak
    // dan melawan CSS reader; buang, teks dan gambarnya tetap.
    postBody.find('[style]').removeAttr('style');
    const html = (postBody.html() || '').replace(/[\u200b-\u200d\ufeff]/g, '');
    if (!postBody.text().replace(/\s+/g, ' ').trim()) {
      throw createPluginError(PluginError.EmptyContent, {
        url: BASE + chapterPath,
        message:
          'Isi bab ini kosong di Grensia. ' +
          'Mungkin halamannya belum diisi atau sudah dikosongkan.',
      });
    }
    return sanitizeHtml(html, { baseUrl: this.site });
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    if (pageNo > 1) return [];
    const term = normalize(searchTerm);
    if (!term) return [];
    // Query multi-kata boleh beda urutan ("shadow eminence"), tapi semua
    // kata bermakna wajib ada di nama seri; kata acak tetap 0 hasil.
    const tokens = searchTerm
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(token => token.length >= 3);
    const matches = (key: string) =>
      key.indexOf(term) >= 0 ||
      (tokens.length > 1 && tokens.every(token => key.indexOf(token) >= 0));

    const posts = await readAll(
      `${BASE}/search?q=${encodeURIComponent(searchTerm)}&max-results=${SEARCH_PAGE_SIZE}`,
      1,
    );
    const landings = await this.getLandings();
    const seen: Record<string, boolean> = {};
    const scored: { novel: Plugin.NovelItem; score: number; order: number }[] =
      [];

    const add = (name: string, cover?: string) => {
      const key = normalize(name);
      if (!key || seen[key] || !matches(key)) return;
      seen[key] = true;
      const landing = landings.find(item => normalize(item.name) === key);
      scored.push({
        novel: {
          name,
          path: encodeURIComponent(name),
          cover: (landing && landing.cover) || cover,
        },
        // Judul persis di atas, lalu awalan sama, lalu mengandung kata.
        score: key === term ? 3 : key.indexOf(term) === 0 ? 2 : 1,
        order: scored.length,
      });
    };

    // Seri dari katalog indeks dulu supaya judul persis selalu ketemu walau
    // judul babnya memakai alias; hasil pos pencarian menyusul.
    landings.forEach(landing => add(landing.name, landing.cover));

    const indexUrls = landings.map(item => item.url);
    posts.forEach(post => {
      if (indexUrls.indexOf(post.url) >= 0) return;
      seriesNames(post).forEach(name => add(name, post.cover));
    });

    scored.sort((a, b) => b.score - a.score || a.order - b.order);
    return scored.map(item => item.novel);
  }

  resolveUrl = (path: string, isNovel?: boolean) =>
    isNovel ? `${BASE}/search?q=${path}` : BASE + path;
}

export default new GrensiaPlugin();
