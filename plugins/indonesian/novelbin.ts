import { load as parseHTML } from 'cheerio';
import { fetchApi, fetchViaWebview } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
import { Filters, FilterTypes } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';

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


type ListNovel = {
  title: string;
  slug: string;
  cover?: string;
};

type ListPage = {
  page: number;
  has_more: boolean;
  data: ListNovel[];
};

type SearchEntry = ListNovel & {
  alternative_titles?: string;
};

type IndexedNovel = {
  item: Plugin.NovelItem;
  title: string;
  normalizedTitle: string;
  normalizedAlt: string;
};

type NovelDetail = {
  id: number;
  title: string;
  slug: string;
  author?: string;
  description?: string;
  cover?: string;
  genres?: string[];
  status?: string;
  total_chapters?: number;
};

type ChapterEntry = {
  title: string;
  index: number;
};

type ChapterContent = {
  title?: string;
  content?: string;
};

const searchPageSize = 50;

/**
 * NovelBin (https://novelbin.xyz/) — adaptasi plugin resmi
 * lnreader/lnreader-plugins english/novelbin v3.0.2 (MIT), versi kami
 * 3.0.4: genre halaman novel memakai kamus lokal yang sama dengan label
 * filter (3.0.3 menerjemahkan genre pakai mesin: Action jadi "Tindakan",
 * Romance jadi "Roman"); genre tak dikenal tetap diterjemahkan mesin.
 * 3.0.3: semua tampilan diterjemahkan en->id mekanisme Google Translate
 * yang sama seperti Baka-Tsuki/Royal Road, judul asli + penulis di awal
 * sinopsis, genre label Indonesia, pencarian relevansi (judul persis di
 * atas, kata acak 0 hasil — indeks situs tidak dikembalikan mentah),
 * error Indonesia bertipe + cadangan WebView otomatis sekali hanya bila
 * CDN JSON kena Captcha/Cloudflare, page='1' konsisten di semua bab.
 * Situs tidak scraping HTML: data JSON di CDN boxnovela.b-cdn.net
 * (lists/, novel/, chapters/, read/), gratis tanpa login/VIP.
 */
class NovelBinPlugin implements Plugin.PluginBase {
  id = 'novelbin.id';
  name = 'NovelBin';
  icon = 'src/en/novelbin/icon.png';
  site = 'https://novelbin.xyz/';
  version = '3.0.4';

  // The site's JSON lives on BunnyCDN, which requires the site's Origin header.
  apiBase = 'https://boxnovela.b-cdn.net/';

  imageRequestInit = {
    headers: { Referer: 'https://novelbin.xyz/' },
  };

  private readonly headers = {
    Origin: this.site.slice(0, -1),
  };

  private translationCache = new Map<string, string>();
  private searchIndex: Promise<IndexedNovel[]> | null = null;
  private novelIds: Record<string, Promise<number>> = {};

  filters = {
    genre: {
      type: FilterTypes.Picker,
      label: 'Genre',
      value: '',
      options: [
        { label: 'Semua', value: '' },
        { label: 'Aksi', value: 'action' },
        { label: 'Petualangan', value: 'adventure' },
        { label: 'Komedi', value: 'comedy' },
        { label: 'Drama', value: 'drama' },
        { label: 'Timur', value: 'eastern' },
        { label: 'Fiksi Penggemar', value: 'fan-fiction' },
        { label: 'Fantasi', value: 'fantasy' },
        { label: 'Permainan', value: 'game' },
        { label: 'Harem', value: 'harem' },
        { label: 'Sejarah', value: 'historical' },
        { label: 'Horor', value: 'horror' },
        { label: 'Isekai', value: 'isekai' },
        { label: 'Josei', value: 'josei' },
        { label: 'LitRPG', value: 'litrpg' },
        { label: 'Sihir', value: 'magic' },
        { label: 'Realisme Magis', value: 'magical-realism' },
        { label: 'Bela Diri', value: 'martial-arts' },
        { label: 'Dewasa', value: 'mature' },
        { label: 'Mecha', value: 'mecha' },
        { label: 'Militer', value: 'military' },
        { label: 'Kehidupan Modern', value: 'modern-life' },
        { label: 'Misteri', value: 'mystery' },
        { label: 'Lainnya', value: 'other' },
        { label: 'Psikologis', value: 'psychological' },
        { label: 'Reinkarnasi', value: 'reincarnation' },
        { label: 'Romansa', value: 'romance' },
        { label: 'Kehidupan Sekolah', value: 'school-life' },
        { label: 'Fiksi Ilmiah', value: 'sci-fi' },
        { label: 'Seinen', value: 'seinen' },
        { label: 'Shoujo', value: 'shoujo' },
        { label: 'Shoujo Ai', value: 'shoujo-ai' },
        { label: 'Shounen', value: 'shounen' },
        { label: 'Shounen Ai', value: 'shounen-ai' },
        { label: 'Potongan Kehidupan', value: 'slice-of-life' },
        { label: 'Olahraga', value: 'sports' },
        { label: 'Supranatural', value: 'supernatural' },
        { label: 'Sistem', value: 'system' },
        { label: 'Thriller', value: 'thriller' },
        { label: 'Tragedi', value: 'tragedy' },
        { label: 'Perkotaan', value: 'urban' },
        { label: 'Perang', value: 'war' },
        { label: 'Wuxia', value: 'wuxia' },
        { label: 'Xianxia', value: 'xianxia' },
        { label: 'Xuanhuan', value: 'xuanhuan' },
        { label: 'Yaoi', value: 'yaoi' },
        { label: 'Yuri', value: 'yuri' },
      ],
    },
    status: {
      type: FilterTypes.Picker,
      label: 'Status (diabaikan bila genre dipilih)',
      value: '',
      options: [
        { label: 'Semua', value: '' },
        { label: 'Berlanjut', value: 'ongoing' },
        { label: 'Tamat', value: 'completed' },
      ],
    },
  } satisfies Filters;

    private decodeEntities(text: string): string {
    if (!text || text.indexOf('&') === -1) return text || '';
    const named: Record<string, string> = {
      amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
      hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’',
      ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', copy: '©',
      reg: '®', trade: '™', deg: '°', middot: '·', bull: '•',
    };
    return text.replace(
      /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g,
      (whole, body: string) => {
        if (body[0] === '#') {
          const code =
            body[1] === 'x' || body[1] === 'X'
              ? parseInt(body.slice(2), 16)
              : parseInt(body.slice(1), 10);
          if (!code || code < 0 || code > 0x10ffff) return whole;
          if (code <= 0xffff) return String.fromCharCode(code);
          const c = code - 0x10000;
          return String.fromCharCode(
            0xd800 + (c >> 10),
            0xdc00 + (c & 0x3ff),
          );
        }
        return named[body] !== undefined ? named[body] : whole;
      },
    );
  }

  private async translateToIndonesian(rawLines: string[]): Promise<string[]> {
    const lines = rawLines.map(line => this.decodeEntities(line || ''));
    // Cache per sesi + dedupe: judul yang sama tidak diterjemahkan ulang.
    const missing: string[] = [];
    const seenMissing = new Set<string>();
    for (const line of lines) {
      if (line && !this.translationCache.has(line) && !seenMissing.has(line)) {
        seenMissing.add(line);
        missing.push(line);
      }
    }
    // Batch besar (judul bab bisa ribuan): chunk ~6000 karakter / 200 baris,
    // maks 4 permintaan bersamaan. Chunk yang gagal dibiarkan Inggris,
    // chunk lain tetap diterjemahkan.
    const chunks: string[][] = [];
    let current: string[] = [];
    let size = 0;
    for (const line of missing) {
      if ((size + line.length > 6000 || current.length >= 200) && current.length) {
        chunks.push(current);
        current = [];
        size = 0;
      }
      current.push(line);
      size += line.length;
    }
    if (current.length) chunks.push(current);

    const clean = (t: string) =>
      this.decodeEntities((t || '').replace(/\s?style=".*?"/g, '')).trim();
    let nextChunk = 0;
    const worker = async () => {
      while (nextChunk < chunks.length) {
        const chunk = chunks[nextChunk++];
        try {
          const res = await fetchApi(
            'https://translate-pa.googleapis.com/v1/translateHtml',
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json+protobuf',
                'X-Goog-API-Key': 'AIzaSyATBXajvzQLTDHEQbcpq0Ihe0vWDHmO520',
              },
              body: JSON.stringify([[chunk, 'en', 'id'], 'te_lib']),
            },
          );
          const json = (await res.json()) as unknown[];
          const translated = Array.isArray(json?.[0])
            ? (json[0] as string[])
            : null;
          if (translated && translated.length === chunk.length) {
            chunk.forEach((line, i) =>
              this.translationCache.set(line, clean(translated[i]) || line),
            );
          }
        } catch {
          // biarkan chunk ini bahasa Inggris
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, chunks.length) }, () => worker()),
    );
    return lines.map(line => this.translationCache.get(line) || line);
  }


  // Satu pintu fetch JSON CDN: fetchApi biasa dengan header Origin situs.
  // Hanya bila kena Captcha/Cloudflare (cf-mitigated, 403 non-JSON, atau
  // halaman tantangan) coba WebView tersembunyi sekali — JSON di WebView
  // tampil di dalam <pre>, diambil teksnya (pola Baka-Tsuki/Wattpad) —
  // lalu error bertipe Captcha berbahasa Indonesia supaya aplikasi
  // menawarkan "Open in WebView". File tidak ada (slug tak dikenal,
  // halaman lewat akhir) dibalas CDN 403/404: 404 dikembalikan null
  // seperti plugin resmi, pemanggil yang menentukan pesan tidak ditemukan.
  private async fetchJson<T>(file: string): Promise<T | null> {
    const url = this.apiBase + file;
    let response: any;
    try {
      response = await fetchApi(url, { headers: this.headers });
    } catch {
      throw createPluginError(PluginError.NetworkError, {
        url,
        message:
          'Tidak bisa menghubungi NovelBin. Periksa koneksi internet, ' +
          'lalu coba lagi. Kalau masih gagal, buka lewat WebView.',
      });
    }
    const contentType =
      (response.headers && response.headers.get('content-type')) || '';
    const text = await response.text();
    const challenged =
      (response.headers &&
        response.headers.get('cf-mitigated') === 'challenge') ||
      (response.status === 403 && contentType.indexOf('json') === -1) ||
      isChallengeHtml(text, url, response.url || url);
    if (challenged) {
      const viaWebview = await this.fetchViaWebviewJson<T>(url);
      if (viaWebview !== undefined) return viaWebview;
      throw createPluginError(PluginError.Captcha, {
        status: 403,
        url,
        message:
          'NovelBin meminta verifikasi / memblokir permintaan plugin. ' +
          'Buka halaman ini lewat WebView, selesaikan tantangannya, lalu coba lagi. ' +
          'Kalau masih gagal, tunggu sebentar atau ganti jaringan.',
      });
    }
    if (response.status === 404) return null;
    if (!response.ok) {
      checkResponse(response, {
        message:
          'Permintaan ke NovelBin gagal (HTTP ' +
          response.status +
          '). Coba lagi nanti, atau buka lewat WebView.',
      });
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw createPluginError(PluginError.InvalidResponse, {
        url,
        message:
          'Respons NovelBin tidak bisa dibaca plugin. ' +
          'Coba lagi nanti, atau buka lewat WebView.',
      });
    }
  }

  private async fetchViaWebviewJson<T>(
    url: string,
  ): Promise<T | null | undefined> {
    if (typeof fetchViaWebview !== 'function') return undefined;
    try {
      const result: any = await fetchViaWebview(url, {
        waitForSelector: 'pre, body',
        timeoutMs: 20000,
        settleMs: 1500,
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 ' +
          '(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      });
      const html = result && result.html;
      if (!html || isChallengeHtml(html, url, url)) return undefined;
      const pre = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
      const raw = pre ? pre[1] : html;
      const text = this.decodeEntities(raw.replace(/<[^>]+>/g, '')).trim();
      if (!text) return undefined;
      return JSON.parse(text) as T;
    } catch {
      // WebView gagal / bukan JSON: pemanggil melempar error Captcha.
    }
    return undefined;
  }

  // The site reads `web_` lists first and falls back to the plain ones.
  private async fetchList<T>(name: string): Promise<T | null> {
    return (
      (await this.fetchJson<T>(`lists/web_${name}.json`)) ||
      this.fetchJson<T>(`lists/${name}.json`)
    );
  }

  private toNovelItem(novel: ListNovel): Plugin.NovelItem {
    return {
      name: this.decodeEntities(novel.title || ''),
      path: 'novel/' + novel.slug,
      cover: novel.cover,
    };
  }

  private async translateNovelNames(
    novels: Plugin.NovelItem[],
  ): Promise<Plugin.NovelItem[]> {
    const names = await this.translateToIndonesian(novels.map(n => n.name));
    novels.forEach((n, i) => (n.name = names[i] || n.name));
    return novels;
  }

  async popularNovels(
    pageNo: number,
    {
      showLatestNovels,
      filters,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    let listName = '';
    if (filters?.genre.value) {
      listName = `genre_${filters.genre.value}_${pageNo}`;
    } else if (filters?.status.value) {
      listName = `status_${filters.status.value}_${pageNo}`;
    } else if (showLatestNovels) {
      listName = `latest_${pageNo}`;
    }

    if (!listName) {
      // The popular list is a single, unpaged list (10 novel).
      if (pageNo > 1) return [];
      const popular = await this.fetchList<ListNovel[]>('popular');
      return this.translateNovelNames(
        (popular || []).map(novel => this.toNovelItem(novel)),
      );
    }

    const page = await this.fetchList<ListPage>(listName);
    return this.translateNovelNames(
      (page?.data || []).map(novel => this.toNovelItem(novel)),
    );
  }

  // Accepts current paths (novel/<slug>, read/<slug>/chapter-<n>) and paths
  // saved by the previous novelbin.com plugin (b/<slug>, b/<slug>/<chapter>).
  private getSlug(path: string): string {
    return path.replace(/^\//, '').split('/')[1] || '';
  }

  private async getNovel(slug: string): Promise<NovelDetail> {
    const novel = slug
      ? await this.fetchJson<NovelDetail>(`novel/${slug}.json`)
      : null;
    if (!novel) {
      throw createPluginError(PluginError.NovelNotFound, {
        status: 404,
        url: this.site + 'novel/' + slug,
        message:
          'Novel ini tidak ditemukan di NovelBin. ' +
          'Mungkin sudah dihapus atau dipindah dari situs ini.',
      });
    }
    this.novelIds[slug] = Promise.resolve(novel.id);
    return novel;
  }

  private getNovelId(slug: string): Promise<number> {
    if (!this.novelIds[slug]) {
      const pending = this.getNovel(slug).then(novel => novel.id);
      pending.catch(() => {
        if (this.novelIds[slug] === pending) delete this.novelIds[slug];
      });
      this.novelIds[slug] = pending;
    }
    return this.novelIds[slug];
  }

  private async getChapterList(novelId: number): Promise<ChapterEntry[]> {
    const chapters = await this.fetchJson<ChapterEntry[]>(
      `chapters/${novelId}.json`,
    );
    return chapters || [];
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const slug = this.getSlug(novelPath);
    const detail = await this.getNovel(slug);

    const novel: Plugin.SourceNovel = {
      path: novelPath,
      name: this.decodeEntities(detail.title || 'Tanpa Judul'),
      cover: detail.cover,
      author: detail.author
        ? this.decodeEntities(detail.author)
        : undefined,
      chapters: [],
    };

    if (detail.status === 'Ongoing') novel.status = NovelStatus.Ongoing;
    else if (detail.status === 'Completed') {
      novel.status = NovelStatus.Completed;
    } else if (detail.status) novel.status = NovelStatus.Unknown;

    // Daftar bab dari CDN: path dari slug + nomor bab situs (stabil),
    // chapterNumber urut, page='1' semua (page adalah paginasi sumber,
    // bukan label grup). Indeks duplikat dibuang supaya path unik.
    const seenPaths = new Set<string>();
    const chapters: Plugin.ChapterItem[] = (await this.getChapterList(detail.id))
      .slice()
      .sort((a, b) => a.index - b.index)
      .filter(chapter => {
        const path = `read/${slug}/chapter-${chapter.index + 1}`;
        if (seenPaths.has(path)) return false;
        seenPaths.add(path);
        return true;
      })
      .map(chapter => ({
        name: this.decodeEntities(chapter.title || ''),
        path: `read/${slug}/chapter-${chapter.index + 1}`,
        chapterNumber: chapter.index + 1,
        page: '1',
      }));
    novel.chapters = chapters;

    // Terjemahkan nama, sinopsis, genre, judul bab; judul asli + penulis
    // di awal sinopsis supaya raw-nya ketahuan.
    const originalName = novel.name;
    const summaryText = this.htmlToText(detail.description || '');
    const summaryParas = summaryText
      .split(/\n{2,}/)
      .map(p => p.trim())
      .filter(Boolean);
    const genreList = (detail.genres || [])
      .map(g => this.decodeEntities(g).trim())
      .filter(Boolean);
    // Genre pakai kamus lokal, labelnya sama persis dengan filter di atas
    // (pola WTR-Lab): terjemahan mesin harfiah, Action jadi "Tindakan" dan
    // Romance jadi "Roman". Genre di luar kamus tetap ikut batch mesin.
    const genreId: Record<string, string> = {
      action: 'Aksi', adventure: 'Petualangan', comedy: 'Komedi',
      drama: 'Drama', eastern: 'Timur', 'fan-fiction': 'Fiksi Penggemar',
      'fan fiction': 'Fiksi Penggemar', fantasy: 'Fantasi',
      game: 'Permainan', harem: 'Harem', historical: 'Sejarah',
      horror: 'Horor', isekai: 'Isekai', josei: 'Josei', litrpg: 'LitRPG',
      magic: 'Sihir', 'magical realism': 'Realisme Magis',
      'martial arts': 'Bela Diri', mature: 'Dewasa', mecha: 'Mecha',
      military: 'Militer', 'modern life': 'Kehidupan Modern',
      mystery: 'Misteri', other: 'Lainnya', psychological: 'Psikologis',
      reincarnation: 'Reinkarnasi', romance: 'Romansa',
      'school life': 'Kehidupan Sekolah', 'sci-fi': 'Fiksi Ilmiah',
      'science fiction': 'Fiksi Ilmiah', seinen: 'Seinen',
      shoujo: 'Shoujo', 'shoujo ai': 'Shoujo Ai', shounen: 'Shounen',
      'shounen ai': 'Shounen Ai', 'slice of life': 'Potongan Kehidupan',
      sports: 'Olahraga', supernatural: 'Supranatural', system: 'Sistem',
      thriller: 'Thriller', tragedy: 'Tragedi', urban: 'Perkotaan',
      war: 'Perang', wuxia: 'Wuxia', xianxia: 'Xianxia',
      xuanhuan: 'Xuanhuan', yaoi: 'Yaoi', yuri: 'Yuri',
      cultivation: 'Kultivasi', apocalypse: 'Kiamat', business: 'Bisnis',
      'gender bender': 'Gender Bender', 'second chance': 'Kesempatan Kedua',
      transmigration: 'Transmigrasi', 'virtual reality': 'Realitas Virtual',
      'weak to strong': 'Lemah Jadi Kuat',
    };
    const genreKnown = genreList.map(
      g => genreId[g.toLowerCase()] || '',
    );
    const genreUnknown = genreList.filter((_, i) => !genreKnown[i]);
    const batch = [
      originalName,
      ...summaryParas,
      ...genreUnknown,
      ...chapters.map(c => c.name),
    ];
    const translated = await this.translateToIndonesian(batch);
    let idx = 0;
    novel.name = translated[idx++] || originalName;
    const summaryBody = summaryParas
      .map(() => translated[idx++])
      .filter(Boolean)
      .join('\n\n');
    const genreTranslated: Record<string, string> = {};
    genreUnknown.forEach(g => {
      genreTranslated[g] = translated[idx++] || g;
    });
    novel.genres = genreList
      .map((g, i) => genreKnown[i] || genreTranslated[g] || g)
      .filter(Boolean)
      .join(', ');
    chapters.forEach(ch => {
      ch.name = translated[idx++] || ch.name;
    });
    const header = [
      'Judul asli: ' + originalName,
      novel.author ? 'Penulis: ' + novel.author : '',
    ]
      .filter(Boolean)
      .join('\n');
    novel.summary = summaryBody ? header + '\n\n' + summaryBody : header;

    return novel;
  }

  private htmlToText(html: string): string {
    if (!html) return '';
    if (html.indexOf('<') === -1) return this.decodeEntities(html).trim();
    const $ = parseHTML(html);
    const paras: string[] = [];
    $('p, div, li, blockquote').each((_, element) => {
      const text = this.decodeEntities(
        $(element).text().replace(/\s+/g, ' '),
      ).trim();
      if (text) paras.push(text);
    });
    if (paras.length) return paras.join('\n\n');
    return this.decodeEntities($.text().replace(/\s+/g, ' ')).trim();
  }

  // Old novelbin.com chapter paths end in a slug of the chapter title,
  // e.g. "chapter-10-first-man-down"; find that chapter's index here.
  private async findLegacyChapterIndex(
    novelId: number,
    chapterSlug: string,
  ): Promise<number> {
    const toSlug = (title: string) =>
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    const chapters = await this.getChapterList(novelId);

    const bySlug = chapters.find(
      chapter => toSlug(chapter.title) === chapterSlug,
    );
    if (bySlug) return bySlug.index;

    const chapterNumber = chapterSlug.match(/^chapter-(\d+)/)?.[1];
    const byNumber = chapterNumber
      ? chapters.find(
          chapter =>
            toSlug(chapter.title).match(/^chapter-(\d+)/)?.[1] ===
            chapterNumber,
        )
      : undefined;
    if (byNumber) return byNumber.index;

    throw createPluginError(PluginError.ChapterNotFound, {
      status: 404,
      message:
        'Bab ini tidak ditemukan di NovelBin. ' +
        'Refresh daftar bab lalu coba lagi.',
    });
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const slug = this.getSlug(chapterPath);
    const chapterSlug = chapterPath.split('/').pop() || '';
    const novelId = await this.getNovelId(slug);

    const index = chapterPath.startsWith('read/')
      ? Number(chapterSlug.replace('chapter-', '')) - 1
      : await this.findLegacyChapterIndex(novelId, chapterSlug);

    const chapter =
      Number.isFinite(index) && index >= 0
        ? await this.fetchJson<ChapterContent>(
            `read/${novelId}/${index}.json`,
          )
        : null;
    if (!chapter?.content) {
      throw createPluginError(PluginError.ChapterNotFound, {
        status: 404,
        url: this.resolveUrl(chapterPath),
        message:
          'Bab ini tidak ditemukan di NovelBin. ' +
          'Mungkin sudah dihapus atau dipindah; refresh daftar bab lalu coba lagi.',
      });
    }

    // Isi bab HTML <p> -> baris teks per paragraf -> terjemah en->id
    // (pola Baka-Tsuki). Entitas HTML ter-decode cheerio dan
    // decodeEntities jalan lagi sebelum/sesudah translate. Gambar bab
    // dipertahankan di posisinya; hanya baris teks yang diterjemahkan.
    const $ = parseHTML(sanitizeHtml(chapter.content, { baseUrl: this.site }));
    $('script, style').remove();
    const blocks: { text?: string; img?: string }[] = [];
    $('h1, h2, h3, h4, h5, h6, p, li, blockquote, img').each(
      (_, element) => {
        const el = $(element);
        if ((element as any).tagName === 'img') {
          const src = el.attr('src') || '';
          if (!src) return;
          const absolute = src.startsWith('//')
            ? 'https:' + src
            : src.startsWith('/')
              ? new URL(this.site).origin + src
              : src;
          blocks.push({ img: absolute });
          return;
        }
        const text = this.decodeEntities(el.text().replace(/\s+/g, ' ')).trim();
        if (text) blocks.push({ text });
      },
    );
    if (!blocks.length) {
      $.text()
        .split(/\n+/)
        .forEach(line => {
          const text = this.decodeEntities(line).trim();
          if (text) blocks.push({ text });
        });
    }
    if (!blocks.length) {
      throw createPluginError(PluginError.EmptyContent, {
        url: this.resolveUrl(chapterPath),
        message:
          'Isi bab ini kosong di NovelBin. ' +
          'Mungkin babnya belum tersedia; coba lagi nanti.',
      });
    }
    const escape = (t: string) =>
      t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const textLines = blocks
      .map(b => b.text)
      .filter((t): t is string => Boolean(t));
    const translated = await this.translateToIndonesian(textLines);
    let ti = 0;
    return blocks
      .map(b =>
        b.img
          ? '<p><img src="' + b.img.replace(/"/g, '&quot;') + '"></p>'
          : '<p>' + escape(translated[ti++] || b.text || '') + '</p>',
      )
      .join('\n');
  }

  private normalize(value: string): string {
    return (value || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  // Kata umum yang tidak membedakan judul; token seperti ini tidak boleh
  // jadi satu-satunya alasan sebuah judul muncul (pola Baka-Tsuki).
  private readonly searchStopwords = new Set([
    'to', 'no', 'the', 'of', 'a', 'an', 'in', 'on', 'wa', 'ga', 'ni', 'wo',
    'mo', 'de', 'da', 'ka', 'ya', 'ne', 'he', 'e', 'o', 'kara', 'made',
    'yori', 'desu', 'and', 'or', 'for', 'with', 'from', 'into', 'over',
    'under', 'that', 'this', 'are', 'was', 'were', 'will', 'has', 'have',
    'had', 'not', 'but', 'all', 'any', 'can', 'her', 'his', 'its', 'our',
    'out', 'who', 'whom', 'than', 'then', 'when', 'where', 'which', 'while',
    'about', 'after', 'before', 'between', 'through', 'per', 'via', 'vs',
    'is', 'it', 'as', 'at', 'by', 'be',
  ]);

  // Relevansi judul (pola Baka-Tsuki): persis > awalan > mengandung >
  // token bermakna. Skor 0 dibuang, jadi kata acak = 0 hasil dan indeks
  // situs tidak pernah dikembalikan mentah. a/b sudah ternormalisasi.
  private scoreNormalized(a: string, b: string): number {
    if (!a || !b) return 0;
    if (a === b) return 1000;
    if (a.startsWith(b)) return 900 - Math.min(a.length - b.length, 99);
    if (a.includes(b)) return 800 - Math.min(a.length - b.length, 99);

    const queryTokens = b.split(' ').filter(Boolean);
    const titleTokens = a.split(' ').filter(Boolean);
    const meaningful: string[] = [];
    for (const token of queryTokens) {
      if (
        token.length >= 3 &&
        !this.searchStopwords.has(token) &&
        meaningful.indexOf(token) === -1
      ) {
        meaningful.push(token);
      }
    }

    if (!meaningful.length) {
      const matched = queryTokens.filter(token =>
        titleTokens.some(candidate => candidate.startsWith(token)),
      ).length;
      if (matched === queryTokens.length) return 700 - Math.min(a.length, 99);
      if (matched > 0)
        return Math.round((matched / queryTokens.length) * 500);
      return 0;
    }

    // Saring cepat untuk indeks besar: cocok token/awalan apa pun berarti
    // 4 huruf pertama salah satu token bermakna muncul di judul.
    const plausible = meaningful.some(token =>
      a.includes(token.slice(0, Math.min(4, token.length))),
    );
    if (!plausible) return 0;

    let weight = 0;
    for (const token of meaningful) {
      let best = 0;
      for (const candidate of titleTokens) {
        if (candidate === token) {
          best = 1;
          break;
        }
        if (candidate.startsWith(token)) {
          best = Math.max(best, token.length / candidate.length);
        } else if (candidate.length >= 4 && token.startsWith(candidate)) {
          best = Math.max(best, candidate.length / token.length);
        }
      }
      weight += best;
    }

    if (weight <= 0) return 0;
    if (meaningful.length > 1 && weight < 1) return 0;
    if (weight >= meaningful.length) return 700 - Math.min(a.length, 99);
    return Math.max(1, Math.round((weight / meaningful.length) * 500));
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const term = this.normalize(searchTerm || '');
    if (!term) return [];

    // Situs mencari di satu indeks klien besar; unduh sekali per sesi,
    // normalisasi judul di muka, dan bagi unduhan yang sedang berjalan
    // (pola plugin resmi). Gagal unduh boleh dicoba lagi pencarian
    // berikutnya.
    if (!this.searchIndex) {
      this.searchIndex = this.fetchList<SearchEntry[]>('search').then(index => {
        if (!index) {
          throw createPluginError(PluginError.InvalidResponse, {
            message:
              'Indeks pencarian NovelBin tidak bisa dimuat. ' +
              'Coba lagi nanti, atau buka lewat WebView.',
          });
        }
        return index
          .filter(novel => novel && novel.slug && novel.title)
          .map(novel => ({
            item: this.toNovelItem(novel),
            title: novel.title,
            normalizedTitle: this.normalize(
              this.decodeEntities(novel.title),
            ),
            normalizedAlt: this.normalize(
              this.decodeEntities(novel.alternative_titles || ''),
            ),
          }));
      });
      this.searchIndex.catch(() => {
        this.searchIndex = null;
      });
    }
    const searchIndex = await this.searchIndex;

    const scored: { entry: IndexedNovel; score: number }[] = [];
    for (const entry of searchIndex) {
      let score = this.scoreNormalized(entry.normalizedTitle, term);
      if (entry.normalizedAlt) {
        // Judul alternatif boleh menemukan novelnya, tapi tidak boleh
        // mengalahkan judul utama yang sama persisnya.
        score = Math.max(
          score,
          this.scoreNormalized(entry.normalizedAlt, term) - 10,
        );
      }
      if (score > 0) scored.push({ entry, score });
    }
    scored.sort(
      (x, y) => y.score - x.score || x.entry.title.localeCompare(y.entry.title),
    );

    const start = (pageNo - 1) * searchPageSize;
    const pageItems = scored
      .slice(start, start + searchPageSize)
      .map(({ entry }) => ({ ...entry.item }));
    return this.translateNovelNames(pageItems);
  }

  resolveUrl = (path: string) => {
    // Covers are already absolute.
    if (/^https?:\/\//i.test(path)) return path;
    // Old novelbin.com paths have no page on this site; open the novel instead.
    if (path.startsWith('b/')) {
      return this.site + 'novel/' + this.getSlug(path);
    }
    return this.site + path;
  };
}

export default new NovelBinPlugin();
