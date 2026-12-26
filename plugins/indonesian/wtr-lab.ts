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

/**
 * WTR-Lab (https://wtr-lab.com/id) — novel terjemahan mesin.
 *
 * Struktur situs (dicek 2026-12-14 dari halaman publik):
 * - Daftar : /id/novel-list?page=N&orderBy=view|date|name|reader|chapter&order=desc|asc&status=ongoing|completed|all&genre=<id>
 * - Novel  : /id/novel/{id}/{slug}
 * - Chapter: /id/novel/{id}/{slug}/chapter-{n}  (isi di .chapter-body,
 *            baris-barisnya bertanda data-line / class pr-line-*)
 * - Layanan terjemahan lewat query ?service=ai (default) | web | webplus.
 *
 * Catatan jujur:
 * - Pencarian situs lewat POST /api/search {text} (endpoint publik yang
 *   dipakai kotak pencarian situs; ?search= di novel-list diabaikan situs).
 * - Daftar chapter tidak diambil dari halaman novel (paginasi/AJAX);
 *   jumlah chapter dibaca dari teks "Chapters N" lalu path chapter-1..N
 *   dibuat sendiri. Judul chapter jadi generik "Chapter N".
 * - Sebagian chapter/novel bisa terkunci login/VIP di situsnya; plugin ini
 *   tidak melewati login/paywall/Cloudflare — error diteruskan apa adanya.
 */
class WtrLabPlugin implements Plugin.PluginBase {
  id = 'wtr-lab.id';
  name = 'WTR-Lab';
  icon = 'src/id/wtr-lab/icon.png';
  site = 'https://wtr-lab.com/';
  version = '1.0.16';

  private translationCache = new Map<string, string>();

  /**
   * Decode entitas HTML (&#39; &#x27; &quot; &amp; dll) jadi karakter asli.
   * Body bab dari API situs menyimpan apostrof sebagai &#39; (kejadian
   * Circle of Inevitability, 2026-12-15); tanpa decode, escape() di
   * parseChapter mengubahnya jadi &amp;#39; dan tampil mentah di aplikasi,
   * padahal di browser normal karena browser yang men-decode.
   */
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

  filters = {
    sort: {
      label: 'Urutkan',
      value: 'view',
      type: FilterTypes.Picker,
      options: [
        { label: 'Paling dilihat', value: 'view' },
        { label: 'Terbaru diperbarui', value: 'date' },
        { label: 'Pembaca terbanyak', value: 'reader' },
        { label: 'Bab terbanyak', value: 'chapter' },
        { label: 'Nama A-Z', value: 'name' },
      ],
    },
    status: {
      label: 'Status',
      value: 'all',
      type: FilterTypes.Picker,
      options: [
        { label: 'Semua', value: 'all' },
        { label: 'Berjalan', value: 'ongoing' },
        { label: 'Tamat', value: 'completed' },
      ],
    },
  } satisfies Filters;

  /**
   * Header mirip browser. WTR-Lab membalas 403 / Security Check untuk
   * request tanpa User-Agent browser (terbukti 2026-12-15: UA bawaan
   * library HTTP ditolak, UA Chrome Android lolos). Di LNReader fetchApi
   * sudah membawa UA browser + cookie WebView; di Chimahon request plugin
   * anonim tanpa cookie login, jadi header ini yang membuat request
   * terlihat seperti pembaca web biasa. Referer/Origin meniru web reader.
   */
  private browserHeaders(referer?: string): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
      Accept: 'application/json, text/html;q=0.9, */*;q=0.8',
      'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
    };
    if (referer) {
      headers.Referer = referer;
      headers.Origin = this.site.replace(/\/$/, '');
    }
    return headers;
  }

  /**
   * Cadangan WebView tersembunyi (pola plugnovindo): hanya dipanggil bila
   * fetch biasa kena Captcha/Cloudflare. UA Chrome Android biasa, bukan UA
   * WebView bawaan ("; wv)") yang diperlakukan Cloudflare lebih keras.
   * Guard typeof: runtime Chimahon tidak menyediakan fetchViaWebview,
   * di sana fungsi ini diam-diam mengembalikan undefined (tidak crash)
   * dan pemanggil melempar error bertipe seperti sebelumnya.
   */
  private async fetchViaWebviewHtml(
    url: string,
    waitForSelector: string,
  ): Promise<string | undefined> {
    if (typeof fetchViaWebview !== 'function') return undefined;
    try {
      const result: any = await fetchViaWebview(url, {
        waitForSelector,
        timeoutMs: 20000,
        settleMs: 1500,
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 ' +
          '(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      });
      const html = result && result.html;
      if (html && !isChallengeHtml(html, url, url)) return html;
    } catch {
      // WebView gagal/timeout: biarkan pemanggil melempar error aslinya.
    }
    return undefined;
  }

  /**
   * Satu pintu fetch HTML: fetchApi -> assertNoChallenge -> checkResponse;
   * bila error Captcha/Cloudflare, coba fetchViaWebview sekali (cookie
   * hasil tantangan yang lolos terbagi ke fetchApi berikutnya), lalu
   * parsing lanjut dari HTML WebView. Bila tetap gagal, lempar error
   * bertipe Captcha/Cloudflare dengan pesan Indonesia supaya aplikasi
   * menawarkan "Open in WebView" (error string karangan tidak memicunya).
   */
  private async fetchHtml(
    url: string,
    isSearch = false,
    waitForSelector = 'a[href*="/novel/"], .chapter-body, h1',
    state?: { webviewTried?: boolean },
  ): Promise<string> {
    try {
      const res = await fetchApi(url, { headers: this.browserHeaders(url) });
      const body = await res.text();
      assertNoChallenge(body, url, res.url);
      checkResponse(res, { search: isSearch });
      return body;
    } catch (e: any) {
      const code = e && e.code;
      if (code === PluginError.Captcha || code === PluginError.Cloudflare) {
        if (state) state.webviewTried = true;
        const html = await this.fetchViaWebviewHtml(url, waitForSelector);
        if (html) return html;
        throw createPluginError(code, {
          status: (e && e.status) || 403,
          url,
          message:
            'WTR-Lab meminta Security Check / memblokir permintaan plugin. ' +
            'Buka halaman ini lewat WebView, selesaikan tantangannya, lalu coba lagi. ' +
            'Kalau masih gagal, tunggu sebentar atau ganti jaringan.',
        });
      }
      throw e;
    }
  }

  /** Ambil kartu novel dari halaman daftar/pencarian. */
  private parseNovelList(body: string): Plugin.NovelItem[] {
    const $ = parseHTML(body);
    const novels: Plugin.NovelItem[] = [];
    const seen = new Set<string>();

    $('a[href*="/novel/"]').each((_, el) => {
      const href = ($(el).attr('href') || '').split('?')[0];
      // Hanya tautan novel: /id/novel/{id}/{slug} (tanpa /chapter-N)
      const match = href.match(/\/novel\/(\d+)\/([^/]+)\/?$/);
      if (!match) return;
      const path = `/id/novel/${match[1]}/${match[2]}`;
      if (seen.has(path)) return;

      const name =
        $(el).attr('title')?.trim() ||
        $(el).find('img').attr('alt')?.trim() ||
        $(el).text().trim();
      if (!name || name.length < 2) return;
      seen.add(path);

      const card = $(el).closest('[data-slot="card"]');
      const img =
        $(el).find('img').first().attr('src') ||
        card.find('img[alt]:not([alt=""])').first().attr('src') ||
        card.find('img').first().attr('src') ||
        '';
      novels.push({
        name,
        path,
        cover: img.startsWith('http') ? img : img ? `${this.site.replace(/\/$/, "")}${img}` : '',
      });
    });

    return novels;
  }

  async popularNovels(
    pageNo: number,
    {
      showLatestNovels,
      filters,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const sort = showLatestNovels
      ? 'date'
      : filters?.sort?.value || 'view';
    const status = filters?.status?.value || 'all';
    const url =
      `${this.site}id/novel-list?page=${pageNo}` +
      `&orderBy=${sort}&order=${sort === 'name' ? 'asc' : 'desc'}` +
      `&status=${status}`;
    const novels = this.parseNovelList(await this.fetchHtml(url));
    const names = await this.translateToIndonesian(novels.map(n => n.name));
    novels.forEach((novel, i) => (novel.name = names[i] || novel.name));
    return novels;
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    if (pageNo > 1) return [];
    const attemptSearch = async () => {
      const res = await fetchApi(`${this.site}api/search`, {
        method: 'POST',
        headers: {
          ...this.browserHeaders(`${this.site}id/novel-list`),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text: searchTerm.trim() }),
      });
      // Baca teks dulu: respons Security Check berupa HTML, res.json()
      // langsung akan meledak jadi SyntaxError generik tanpa tawaran
      // WebView. assertNoChallenge mengubahnya jadi error Captcha.
      const text = await res.text();
      assertNoChallenge(text, `${this.site}api/search`, res.url);
      checkResponse(res, { search: true });
      try {
        return JSON.parse(text);
      } catch {
        throw createPluginError(PluginError.InvalidResponse, {
          url: `${this.site}api/search`,
        });
      }
    };
    let json: {
      data?: Array<{
        id: number;
        raw_id?: number;
        slug: string;
        data?: { title?: string; image?: string };
      }>;
    };
    try {
      json = await attemptSearch();
    } catch (e: any) {
      const code = e && e.code;
      if (code !== PluginError.Captcha && code !== PluginError.Cloudflare)
        throw e;
      // API POST tidak bisa diambil lewat WebView, tapi membuka halaman
      // daftar lewat WebView sekali bisa menyelesaikan tantangan JS dan
      // cookie-nya terbagi ke fetchApi; sesudah itu coba cari sekali lagi.
      const html = await this.fetchViaWebviewHtml(
        `${this.site}id/novel-list`,
        'a[href*="/novel/"], h1',
      );
      if (html) {
        try {
          json = await attemptSearch();
        } catch (e2: any) {
          const code2 = e2 && e2.code;
          if (code2 !== PluginError.Captcha && code2 !== PluginError.Cloudflare)
            throw e2;
          throw createPluginError(code2, {
            status: (e2 && e2.status) || 403,
            url: `${this.site}id/novel-list`,
            message:
              'WTR-Lab meminta Security Check / memblokir pencarian plugin. ' +
              'Buka WTR-Lab lewat WebView, selesaikan tantangannya, lalu coba lagi. ' +
              'Kalau masih gagal, tunggu sebentar atau ganti jaringan.',
          });
        }
      } else {
        throw createPluginError(code, {
          status: (e && e.status) || 403,
          url: `${this.site}id/novel-list`,
          message:
            'WTR-Lab meminta Security Check / memblokir pencarian plugin. ' +
            'Buka WTR-Lab lewat WebView, selesaikan tantangannya, lalu coba lagi. ' +
            'Kalau masih gagal, tunggu sebentar atau ganti jaringan.',
        });
      }
    }
    const novels = (json.data || [])
      // URL novel memakai raw_id, bukan id serie: /id/novel/{raw_id}/{slug}.
      // Memakai id membuat novel lain yang terbuka (redirect situs).
      .filter(item => (item.raw_id || item.id) && item.slug && item.data?.title)
      .map(item => ({
        name: item.data!.title!.trim(),
        path: `/id/novel/${item.raw_id || item.id}/${item.slug}`,
        cover: item.data?.image || '',
      }));
    const names = await this.translateToIndonesian(novels.map(n => n.name));
    novels.forEach((novel, i) => (novel.name = names[i] || novel.name));
    return novels;
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const url = this.resolveUrl(novelPath, true);
    // Halaman novel bisa kena Security Check per-IP. JANGAN gagal total:
    // kalau parseNovel melempar error, refresh novel di LNReader batal dan
    // baris bab lama di database HP (page label grup lama) tidak pernah
    // terganti, sehingga bab berikutnya selalu kembali ke bab 1
    // (kejadian 2026-12-15 sesudah 1.0.11). Daftar bab diambil dari API
    // /api/chapters yang terpisah, jadi tetap kembalikan bab-babnya
    // dengan metadata seadanya supaya refresh berhasil dan meng-upsert.
    let body = '';
    try {
      body = await this.fetchHtml(url);
    } catch {
      body = '';
    }
    const $ = parseHTML(body);

    const name =
      $('h1').first().text().trim() ||
      ($('meta[property="og:title"]').attr('content') || '')
        .replace(/^Read\s+/i, '')
        .replace(/\s+RAW Indonesia Translation.*$/i, '')
        .trim() ||
      // Halaman gagal diambil (security check): nama dari slug path,
      // jangan 'Tanpa Judul' supaya refresh tidak merusak nama novel.
      (novelPath.match(/\/novel\/\d+\/([^/]+)/) || [])[1]
        ?.replace(/-/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase()) ||
      'Tanpa Judul';
    const cover =
      $('meta[property="og:image"]').attr('content')?.trim() ||
      $('img').first().attr('src') ||
      '';
    // Sinopsis asli di .desc-wrap .description (og:description hanya generik).
    const summaryParts: string[] = [];
    $('.desc-wrap .description p').each((_, el) => {
      const text = $(el).text().trim();
      if (text) summaryParts.push(text);
    });
    const summary =
      summaryParts.join('\n\n') ||
      $('.desc-wrap .description').first().text().trim() ||
      $('meta[property="og:description"]').attr('content')?.trim() ||
      '';
    // Genre = badge kecil ber-class px-2 (action, adventure, ...).
    const genreList: string[] = [];
    $('span[class*="px-2"]').each((_, el) => {
      const text = $(el).text().trim().toLowerCase();
      if (/^[a-z][a-z-]*$/.test(text) && !genreList.includes(text)) genreList.push(text);
    });
    // Author: tautan /id/author/... (yang terakhir biasanya romanisasi).
    const authors: string[] = [];
    $('a[href*="/author/"]').each((_, el) => {
      const text = $(el).text().trim();
      if (text && !authors.includes(text)) authors.push(text);
    });
    const author = authors.length ? authors[authors.length - 1] : '';

    const pageText = $('body').text();
    const statusMatch = pageText.match(
      /Status\s*(Ongoing|Completed|Hiatus|Dropped)/i,
    );
    const statusText = (statusMatch?.[1] || '').toLowerCase();
    const status =
      statusText === 'completed'
        ? NovelStatus.Completed
        : statusText === 'hiatus'
          ? NovelStatus.OnHiatus
          : NovelStatus.Ongoing;

    const basePath = novelPath.replace(/\/$/, '');
    const rawId = (basePath.match(/\/novel\/(\d+)\//) || [])[1];
    let chapters: Plugin.ChapterItem[] = [];
    // Judul chapter asli dari API publik situs: GET /api/chapters/{raw_id}.
    if (rawId) {
      try {
        const res = await fetchApi(`${this.site}api/chapters/${rawId}`, {
          headers: this.browserHeaders(url),
        });
        checkResponse(res);
        const json = (await res.json()) as {
          chapters?: Array<{
            order: number;
            title?: string;
            updated_at?: string;
          }>;
        };
        chapters = (json.chapters || [])
          .filter(ch => ch.order)
          .sort((a, b) => a.order - b.order)
          .map(ch => ({
            name: (ch.title || `Chapter ${ch.order}`).trim(),
            path: `${basePath}/chapter-${ch.order}`,
            chapterNumber: ch.order,
            page: '1',
            releaseTime: ch.updated_at
              ? ch.updated_at.slice(0, 10)
              : undefined,
            // JANGAN set `page`: di LNReader `page` adalah paginasi sumber
            // (parsePage/totalPages), bukan pengelompokan tampilan.
            // getNextChapter membandingkan castInt(page) + position;
            // label/grup page membuat infinite scroll kembali ke bab 1
            // (kejadian 2026-12-15, masih terjadi sesudah page dibuat
            // angka karena baris lama di database HP belum terganti).
            // Tanpa page semua bab page '1' dan urutan murni position
            // (= indeks array ini), jadi bab berikutnya selalu benar.
          }));
      } catch {
        chapters = [];
      }
    }
    if (!chapters.length) {
      const countMatch = pageText.match(/Chapters?\s*:?\s*([\d.,]+)/i);
      const total = countMatch
        ? parseInt(countMatch[1].replace(/[.,]/g, ''), 10)
        : 0;
      for (let i = 1; i <= total; i++) {
        chapters.push({
          name: `Bab ${i}`,
          path: `${basePath}/chapter-${i}`,
          chapterNumber: i,
          page: '1',
        });
      }
    }

    // Semua tampilan bahasa Indonesia: nama, sinopsis, genre, judul bab
    // diterjemahkan batch (genre pakai kamus lokal, sisanya mekanisme web).
    const genreId: Record<string, string> = {
      action: 'Aksi', adventure: 'Petualangan', comedy: 'Komedi',
      drama: 'Drama', fantasy: 'Fantasi', harem: 'Harem',
      'martial-arts': 'Seni Bela Diri', xianxia: 'Xianxia',
      xuanhuan: 'Xuanhuan', wuxia: 'Wuxia', romance: 'Romansa',
      horror: 'Horor', mystery: 'Misteri', 'sci-fi': 'Fiksi Ilmiah',
      historical: 'Sejarah', 'slice-of-life': 'Kehidupan Sehari-hari',
      supernatural: 'Supernatural', tragedy: 'Tragedi',
      psychological: 'Psikologis', school: 'Sekolah', game: 'Permainan',
      military: 'Militer', urban: 'Perkotaan', reincarnation: 'Reinkarnasi',
      system: 'Sistem', cultivation: 'Kultivasi', mecha: 'Mecha',
      apocalypse: 'Kiamat', business: 'Bisnis', sports: 'Olahraga',
    };
    const summaryParas = summary ? summary.split('\n\n') : [];
    const batch = [name, ...summaryParas, ...chapters.map(ch => ch.name)];
    const translatedBatch = await this.translateToIndonesian(batch);
    const nameId = translatedBatch[0] || name;
    const summaryBody = summaryParas.length
      ? translatedBatch.slice(1, 1 + summaryParas.length).join('\n\n')
      : this.decodeEntities(summary);
    // Judul asli (raw) + penulis di atas sinopsis, biar tahu raw-nya
    // walau semua tampilan lain bahasa Indonesia.
    const summaryHeader = [
      `Judul asli: ${this.decodeEntities(name)}`,
      author ? `Penulis: ${this.decodeEntities(author)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const summaryId = summaryBody
      ? `${summaryHeader}\n\n${summaryBody}`
      : summaryHeader;
    chapters.forEach((ch, i) => {
      ch.name = translatedBatch[1 + summaryParas.length + i] || ch.name;
    });
    const genresId = genreList
      .map(g => genreId[g] || g.replace(/-/g, ' '))
      .join(',');

    return {
      path: novelPath,
      name: nameId,
      cover: cover.startsWith('http') ? cover : cover ? `${this.site.replace(/\/$/, "")}${cover}` : '',
      author: this.decodeEntities(author),
      summary: summaryId,
      status,
      genres: genresId,
      chapters,
    };
  }


  /**
   * Terjemahkan baris chapter Inggris -> Indonesia persis seperti web
   * wtr-lab.com/id: API situs hanya memberi teks Inggris (/en/), lalu
   * browser menerjemahkannya client-side lewat Google Translate
   * (translate-pa.googleapis.com/v1/translateHtml, kunci klien publik
   * yang sama dengan yang dikirim situs ke semua pengunjung).
   * Gagal terjemah -> kembalikan teks Inggris apa adanya.
   */
  private async translateToIndonesian(rawLines: string[]): Promise<string[]> {
    // Entitas HTML (&#39; dll) di-decode dulu supaya tidak ikut diterjemahkan
    // dan tidak tampil mentah.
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

  /**
   * Rapikan header bab yang menyatu dengan paragraf pertama.
   * Sebagian novel (mis. Circle of Inevitability, screenshot Surya
   * 2026-12-26) membuka isi bab dengan satu baris menyatu:
   * "Lingkaran Keniscayaan Volume 1, Bab 55: Harganya. Berdasarkan
   * ritual pemanggilan..." — judul novel + volume + bab + judul bab
   * menempel di awal paragraf isi. Pisahkan jadi baris header rapi
   * tersendiri ("Lingkaran Keniscayaan Volume 1" / "Bab 55: Harganya")
   * dan paragraf isi mulai bersih tanpa pengulangan header.
   * Hanya baris pertama/kedua yang diperiksa dan polanya ketat
   * (wajib ada Volume/Bab/Chapter + nomor + titik dua), jadi bab
   * tanpa pola ini tidak berubah sama sekali.
   */
  private tidyChapterHeader(lines: string[]): {
    header: string[];
    lines: string[];
  } {
    const none = { header: [] as string[], lines };
    if (!lines.length) return none;
    // Pola dari yang paling lengkap ke paling sederhana. Grup terakhir
    // yang terisi adalah sisa paragraf isi (boleh kosong bila header
    // berdiri sendiri sebagai satu baris penuh).
    const cap = (w: string) =>
      w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    const patterns: {
      re: RegExp;
      header: (m: RegExpMatchArray) => string[];
      rest: number;
    }[] = [
      {
        // Judul Volume X, Bab Y: Judul Bab. Isi...
        re: /^(.{2,70}?)\s+Volume\s+(\d+|[IVXL]+)\s*[,，]\s*(Bab|Chapter)\s+(\d+)\s*[:：-]\s*(.{1,80}?)([.!?])\s+(\S.*)$/i,
        header: m => [
          `${m[1].trim()} Volume ${m[2]}`,
          `${cap(m[3])} ${m[4]}: ${m[5].trim()}${m[6] === '.' ? '' : m[6]}`,
        ],
        rest: 7,
      },
      {
        // Judul Volume X, Bab Y: Judul Bab  (baris header saja)
        re: /^(.{2,70}?)\s+Volume\s+(\d+|[IVXL]+)\s*[,，]\s*(Bab|Chapter)\s+(\d+)\s*[:：-]\s*(.{1,80}?)\.?$/i,
        header: m => [
          `${m[1].trim()} Volume ${m[2]}`,
          `${cap(m[3])} ${m[4]}: ${m[5].trim()}`,
        ],
        rest: 0,
      },
      {
        // Volume X, Bab Y: Judul Bab. Isi...
        re: /^Volume\s+(\d+|[IVXL]+)\s*[,，]\s*(Bab|Chapter)\s+(\d+)\s*[:：-]\s*(.{1,80}?)([.!?])\s+(\S.*)$/i,
        header: m => [
          `Volume ${m[1]}`,
          `${cap(m[2])} ${m[3]}: ${m[4].trim()}${m[5] === '.' ? '' : m[5]}`,
        ],
        rest: 6,
      },
      {
        // Judul, Bab Y: Judul Bab. Isi... (tanpa volume)
        re: /^(.{2,70}?)\s*[,，]\s*(Bab|Chapter)\s+(\d+)\s*[:：-]\s*(.{1,80}?)([.!?])\s+(\S.*)$/i,
        header: m => [
          m[1].trim(),
          `${cap(m[2])} ${m[3]}: ${m[4].trim()}${m[5] === '.' ? '' : m[5]}`,
        ],
        rest: 6,
      },
      {
        // Bab Y: Judul Bab. Isi...
        re: /^(Bab|Chapter)\s+(\d+)\s*[:：-]\s*(.{1,80}?)([.!?])\s+(\S.*)$/i,
        header: m => [
          `${cap(m[1])} ${m[2]}: ${m[3].trim()}${m[4] === '.' ? '' : m[4]}`,
        ],
        rest: 5,
      },
    ];
    for (let i = 0; i < Math.min(2, lines.length); i++) {
      const line = lines[i].trim();
      for (const p of patterns) {
        const m = line.match(p.re);
        if (!m) continue;
        const header = p.header(m);
        const rest = p.rest ? (m[p.rest] || '').trim() : '';
        const out = lines.slice();
        if (rest) out[i] = rest;
        else out.splice(i, 1);
        // Baris sebelum header yang cuma judul bab duplikat
        // ("Bab 55 Harga" lalu header "Bab 55: Harganya") dibuang,
        // supaya judul bab tidak tampil dua kali.
        if (i > 0) {
          const prev = out[i - 1].trim();
          const babNo = header.join(' ').match(/(?:Bab|Chapter)\s+(\d+)/i);
          const prevBab = prev.match(/^(?:Bab|Chapter)\s+(\d+)\b/i);
          if (
            prev.length <= 80 &&
            babNo &&
            prevBab &&
            prevBab[1] === babNo[1]
          ) {
            out.splice(i - 1, 1);
          }
        }
        return { header, lines: out.filter(l => l.trim()) };
      }
    }
    return none;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const match = chapterPath.match(/\/novel\/(\d+)\/[^/]+\/chapter-(\d+)/);
    const chapterUrl = this.resolveUrl(chapterPath, false);
    const securityMessage =
      'WTR-Lab meminta Security Check untuk IP kamu (aktivitas membaca dianggap tidak biasa). ' +
      'Buka bab ini lewat WebView, selesaikan tantangannya, lalu coba lagi. ' +
      'Kalau masih gagal, tunggu sebentar atau ganti jaringan.';
    const looksLikeSecurityCheck = (text: string) =>
      /security check|unusual reading activity|complete the challenge|captcha|verify you are human|cloudflare/i.test(
        text || '',
      );
    if (match) {
      let sawSecurityCheck = false;
      let locked = false;
      let lastError = '';
      // Layanan "ai" bisa kena security check per-IP (kejadian Circle of
      // Inevitability bab 1 di HP Surya, 2026-12-15: web menampilkan
      // Security Check Required dan plugin hanya bilang EmptyContent).
      // Coba layanan lain dulu sebelum menyerah.
      for (const service of ['ai', 'webplus', 'web']) {
        try {
          const res = await fetchApi(`${this.site}api/reader/get`, {
            method: 'POST',
            headers: {
              ...this.browserHeaders(chapterUrl),
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              translate: service,
              language: 'id',
              raw_id: parseInt(match[1], 10),
              chapter_no: parseInt(match[2], 10),
            }),
          });
          const rawText = await res.text();
          if (looksLikeSecurityCheck(rawText)) {
            sawSecurityCheck = true;
            continue;
          }
          let json: {
            success?: boolean;
            code?: string;
            error?: string;
            message?: string;
            chapter?: { title?: string; locked?: boolean };
            content_url?: string;
            data?: unknown;
          } | null = null;
          try {
            json = JSON.parse(rawText);
          } catch {
            if (!res.ok) lastError = `HTTP ${res.status}`;
            continue;
          }
          if (!json) continue;
          const apiMessage = `${json.code || ''} ${json.error || ''} ${json.message || ''}`;
          if (looksLikeSecurityCheck(apiMessage)) {
            sawSecurityCheck = true;
            continue;
          }
          if (!json.success || json.chapter?.locked) {
            if (json.code === 'CHAPTER_LOCKED' || json.chapter?.locked) {
              locked = true;
            } else if (json.error || json.message) {
              lastError = json.error || json.message || '';
            }
            continue;
          }
          let data = json.data as
            | { data?: { body?: string[]; glossary_data?: { terms?: string[][] } } }
            | undefined;
          if (!data && json.content_url) {
            const contentRes = await fetchApi(
              json.content_url.startsWith('http')
                ? json.content_url
                : `${this.site.replace(/\/$/, '')}${json.content_url}`,
              { headers: this.browserHeaders(chapterUrl) },
            );
            const contentText = await contentRes.text();
            if (looksLikeSecurityCheck(contentText)) {
              sawSecurityCheck = true;
              continue;
            }
            try {
              const contentJson = JSON.parse(contentText) as {
                success?: boolean;
                data?: typeof data;
              };
              data = contentJson.data;
            } catch {
              if (!contentRes.ok) lastError = `HTTP ${contentRes.status}`;
              continue;
            }
          }
          const inner = data?.data;
          const terms = inner?.glossary_data?.terms || [];
          const lines = (inner?.body || [])
            .map(line =>
              line
                .replace(/※(\d+)[⛬〓]/g, (_, n: string) => {
                  const term = terms[parseInt(n, 10)];
                  return term?.[0] || '';
                })
                .trim(),
            )
            .filter(Boolean);
          if (lines.length) {
            // Judul + isi satu batch translate (hemat satu roundtrip;
            // runtime Chimahon membatasi evaluate 30 detik).
            const rawTitle = this.decodeEntities(json.chapter?.title?.trim() || '');
            const translatedAll = await this.translateToIndonesian(
              rawTitle ? [rawTitle, ...lines] : lines,
            );
            const title = rawTitle ? translatedAll[0] : '';
            const translated = rawTitle ? translatedAll.slice(1) : translatedAll;
            const escape = (t: string) =>
              t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            // Header volume/bab yang menyatu di paragraf pertama
            // dipisah rapi; bila ketemu, judul generik tidak ditambah
            // lagi supaya judul bab tidak dobel.
            const tidy = this.tidyChapterHeader(translated);
            const parts = tidy.header.length
              ? tidy.header.map(h => `<p><b>${escape(h)}</b></p>`)
              : title
                ? [`<p><b>${escape(title)}</b></p>`]
                : [];
            return parts
              .concat(tidy.lines.map(line => `<p>${escape(line)}</p>`))
              .join('\n');
          }
          // success tapi body kosong: coba layanan berikutnya, jangan
          // langsung EmptyContent.
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e || '');
          if (looksLikeSecurityCheck(msg)) sawSecurityCheck = true;
          else if (msg) lastError = msg;
        }
      }
      // Cadangan terakhir: halaman HTML bab langsung (.chapter-body).
      // fetchHtml sudah membawa fallback WebView bila halaman kena
      // Captcha/Cloudflare; jalur fetch biasa pun membawa cookie WebView
      // aplikasi (di Chimahon cookie hasil login/selesai tantangan di
      // WebView diteruskan ke fetch plugin), jadi bisa lolos saat API
      // anonim kena Security Check.
      if (!locked) {
        const extractLines = (html: string): string[] => {
          const $ = parseHTML(html);
          const htmlLines: string[] = [];
          $('.chapter-body [data-line]').each((_, el) => {
            const text = $(el).text().trim();
            if (text) htmlLines.push(text);
          });
          if (!htmlLines.length) {
            $('.chapter-body p').each((_, el) => {
              const text = $(el).text().trim();
              if (text) htmlLines.push(text);
            });
          }
          return htmlLines;
        };
        const renderLines = async (htmlLines: string[]): Promise<string> => {
          const translated = await this.translateToIndonesian(htmlLines);
          const escape = (t: string) =>
            t
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;');
          const tidy = this.tidyChapterHeader(translated);
          return tidy.header
            .map(h => `<p><b>${escape(h)}</b></p>`)
            .concat(tidy.lines.map(line => `<p>${escape(line)}</p>`))
            .join('\n');
        };
        const fetchState: { webviewTried?: boolean } = {};
        try {
          const html = await this.fetchHtml(
            chapterUrl,
            false,
            '.chapter-body',
            fetchState,
          );
          if (!looksLikeSecurityCheck(html)) {
            const htmlLines = extractLines(html);
            if (htmlLines.length > 3) return await renderLines(htmlLines);
          } else {
            sawSecurityCheck = true;
          }
        } catch (e: any) {
          const code = e && e.code;
          if (code === PluginError.Captcha || code === PluginError.Cloudflare)
            sawSecurityCheck = true;
          // error lain: abaikan, jatuh ke pesan error di bawah
        }
        // API kena Security Check tapi halaman HTML fetch biasa tidak
        // memberi isi (mis. isi baru dirender JS sesudah tantangan):
        // coba WebView sekali secara eksplisit, kecuali fetchHtml di atas
        // sudah mencobanya (jangan dua kali).
        if (sawSecurityCheck && !fetchState.webviewTried) {
          const webviewHtml = await this.fetchViaWebviewHtml(
            chapterUrl,
            '.chapter-body',
          );
          if (webviewHtml && !looksLikeSecurityCheck(webviewHtml)) {
            const htmlLines = extractLines(webviewHtml);
            if (htmlLines.length > 3) return await renderLines(htmlLines);
          }
        }
      }
      const failMessage = sawSecurityCheck
        ? securityMessage
        : locked
          ? 'Chapter ini terkunci login/VIP di WTR-Lab.'
          : lastError
            ? `WTR-Lab tidak memberi isi bab (${lastError}). Coba lagi nanti atau buka lewat WebView.`
            : '';
      if (failMessage) {
        // Chimahon menelan error plugin jadi layar kosong "Couldn't load
        // chapter" tanpa pesan. Di runtime Chimahon (penanda
        // __useNativeCheerio selalu terdefinisi) kembalikan pesan sebagai
        // isi bab supaya user tahu harus apa; di LNReader tetap throw
        // supaya tidak tersimpan sebagai teks bab.
        const isChimahon =
          typeof (globalThis as Record<string, unknown>).__useNativeCheerio !==
          'undefined';
        if (isChimahon) {
          return `<p>${failMessage}</p><p>Di Chimahon: buka bab ini lewat WebView, selesaikan Security Check / login di sana, lalu kembali dan muat ulang babnya.</p>`;
        }
        // Error bertipe: Security Check -> Captcha supaya aplikasi
        // menawarkan "Open in WebView" (sebelumnya code = pesan Indonesia
        // itu sendiri, tidak dikenali aplikasi). Terkunci -> AuthRequired.
        throw createPluginError(
          sawSecurityCheck
            ? PluginError.Captcha
            : locked
              ? PluginError.AuthRequired
              : PluginError.NetworkError,
          {
            status: sawSecurityCheck ? 403 : undefined,
            url: chapterUrl,
            message: failMessage,
          },
        );
      }
    }
    throw createPluginError(PluginError.EmptyContent, { url: chapterUrl });
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${this.site.replace(/\/$/, '')}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new WtrLabPlugin();
