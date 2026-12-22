import { CheerioAPI, load as parseHTML } from 'cheerio';
import { fetchApi, fetchViaWebview } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
import { NovelStatus } from '@libs/novelStatus';
import { Filters, FilterTypes } from '@libs/filterInputs';
type PluginErrorCode = string;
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
 * ADOPSI PluginNoVel (BELUM AKTIF di manifest, 2026-12-18): sumber resmi
 * lnreader/lnreader-plugins plugins/indonesian/meionovel.ts v3.0.0
 * (lisensi MIT, Copyright (c) 2021 Rajarshee Chatterjee dan kontributor
 * lnreader-plugins; atribusi lengkap di THIRD_PARTY_NOTICES.md bila nanti
 * diaktifkan). Modifikasi kami: validasi bentuk @libs/pluginError +
 * fallback lokal (Chimahon mengembalikan {} untuk modul tak dikenal),
 * pesan error bahasa Indonesia, header UA browser, imageRequestInit
 * Referer, dan fallback fetchViaWebview sekali bila anti-bot menolak
 * halaman GET (POST /baca/* tidak di-WebView-kan). Bab terkunci
 * koin/Premium tetap tidak dibuka. @libs/sanitize tidak dipakai plugin
 * ini (isi bab hasil decode dikembalikan apa adanya seperti resmi),
 * jadi tidak ada yang perlu divalidasi dari lib itu.
 *
 * MeioNovel replaced its Madara (WordPress) site with its own Laravel app, so
 * it no longer fits the madara multisrc template. Novel and chapter URLs kept
 * their old shape (`novel/<slug>/`, `novel/<slug>/<chapter-slug>/`), so paths
 * saved by the madara version still resolve.
 *
 * - Listing and search: `/jelajahi?q=…&page=…`.
 * - Novel page: details are in the HTML; the chapter list is loaded by the
 *   page's own script from `POST /baca/daftar` with a short-lived token the
 *   page embeds.
 * - Chapter page: the text is not in the HTML. The page's script fetches it
 *   from `POST /baca/isi` with a short-lived, session-bound token and gets
 *   `{ k, p: [[offset, base64], …] }`: each part is XORed with the key `k`
 *   (offset into the key = the part's byte offset). The plugin makes the same
 *   two requests the page makes and decodes the parts the same way.
 * - A chapter page without a content token, or a refused content request, is
 *   reported as "not available here, may be locked (coins/Premium)". This was
 *   built from the free-chapter page structure; no real locked chapter was
 *   available to check it against.
 * - The chapter list contains hidden `.trap-link` rows (honeypot links to
 *   `baca/arsip/…`); they are skipped and must never be requested.
 * - The site blocks visitors it thinks are automated (403 with
 *   `kode: "diblokir"`); that is reported to the reader instead of an empty
 *   chapter.
 */
// UA Chrome Android biasa (bukan UA WebView bawaan "; wv)" yang
// diperlakukan Cloudflare lebih keras). Dipakai fetchApi dan WebView
// supaya cookie hasil melewati tantangan tetap cocok dengan UA-nya.
const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

class MeioNovel implements Plugin.PagePlugin {
  id = 'meionovel';
  name = 'MeioNovel';
  version = '3.0.2';
  icon = 'src/id/meionovel/icon.png';
  site = 'https://meionovels.com/';
  // Cover dari CDN situs: kirim Referer supaya tidak kena anti-hotlink.
  imageRequestInit = { headers: { Referer: this.site } };

  private url(path: string): string {
    if (/^https?:\/\//.test(path)) return path;
    return this.site + path.replace(/^\/+/, '');
  }

  private toPath(href: string | undefined): string | undefined {
    if (!href) return undefined;
    const match = href.match(/^https?:\/\/(?:www\.)?meionovels\.com\/(.*)$/);
    const path = match ? match[1] : href.replace(/^\/+/, '');
    return path.split('#')[0] || undefined;
  }

  /** Parses a JSON body, throwing if it is the site's own block response. */
  private parseBody(
    text: string,
    url: string,
  ): Record<string, unknown> | undefined {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (data?.kode === 'diblokir') {
      throw createPluginError(PluginError.RateLimited, {
        status: 403,
        url,
        message:
          'MeioNovel memblokir akses untuk sementara' +
          (typeof data.pesan === 'string' ? ': "' + data.pesan + '"' : '.') +
          '. Tunggu sebentar, lalu buka situsnya lewat WebView dan coba lagi.',
      });
    }
    return data;
  }

  private lockedError(url: string) {
    return createPluginError(PluginError.AuthRequired, {
      url,
      message:
        'Bab ini tidak tersedia di sini — kemungkinan terkunci di MeioNovel (koin atau Premium). Bab terkunci tidak dibuka plugin; buka lewat WebView bila kamu punya aksesnya.',
    });
  }

  /**
   * Cadangan WebView tersembunyi (pola plugnovindo): hanya untuk halaman
   * GET yang ditolak anti-bot. Guard typeof: runtime Chimahon tidak
   * menyediakan fetchViaWebview, di sana fungsi ini diam-diam
   * mengembalikan undefined (tidak crash) dan pemanggil melempar error
   * bertipe seperti sebelumnya. Cookie hasil user melewati tantangan
   * sekali terbagi ke fetchApi, jadi POST /baca/* sesudahnya ikut jalan.
   */
  private async fetchViaWebviewHtml(
    url: string,
  ): Promise<string | undefined> {
    if (typeof fetchViaWebview !== 'function') return undefined;
    try {
      const result: any = await fetchViaWebview(url, {
        waitForSelector: 'main',
        timeoutMs: 20000,
        settleMs: 1500,
        userAgent: BROWSER_UA,
      });
      const html = result && result.html;
      if (
        html &&
        !isChallengeHtml(html, url, url) &&
        html.indexOf('"kode":"diblokir"') === -1 &&
        html.indexOf('"kode": "diblokir"') === -1
      ) {
        return html;
      }
    } catch {
      // WebView gagal/timeout: biarkan pemanggil melempar error aslinya.
    }
    return undefined;
  }

  private async fetchHtml(
    url: string,
    notFoundCode: PluginErrorCode,
  ): Promise<string> {
    try {
      // Header plek resmi: UA bawaan aplikasi. UA karangan kami (Pixel 8)
      // dicurigai membuat anti-bot menolak POST /baca/* walau GET daftar
      // lolos (bug 2026-12-22: popular jalan, parseNovel gagal umum).
      const res = await fetchApi(url);
      const html = await res.text();
      // The Cloudflare check answers 403: report it as "open in WebView".
      assertNoChallenge(html, url, res.url);
      this.parseBody(html, url);
      checkResponse(res, { notFoundCode });
      return html;
    } catch (e: any) {
      const code = e && e.code;
      const antiBot =
        code === PluginError.Captcha ||
        code === PluginError.Cloudflare ||
        code === PluginError.RateLimited ||
        // Koneksi diputus anti-bot di tengah jalan (bukan error bertipe).
        !code;
      if (antiBot) {
        const html = await this.fetchViaWebviewHtml(url);
        if (html) return html;
        if (!code) {
          throw createPluginError(PluginError.NetworkError, {
            url,
            message:
              'Koneksi ke MeioNovel diputus (kemungkinan anti-bot). ' +
              'Buka situsnya lewat WebView, selesaikan tantangannya bila ada, lalu coba lagi. ' +
              'Kalau masih gagal, tunggu sebentar atau ganti jaringan.',
          });
        }
        if (code !== PluginError.RateLimited) {
          throw createPluginError(code, {
            status: (e && e.status) || 403,
            url,
            message:
              'MeioNovel meminta verifikasi / memblokir permintaan plugin. ' +
              'Buka halaman ini lewat WebView, selesaikan tantangannya, lalu coba lagi. ' +
              'Kalau masih gagal, tunggu sebentar atau ganti jaringan.',
          });
        }
      }
      throw e;
    }
  }

  /** POST to one of the site's `/baca/*` endpoints the way its own script does. */
  private async postJson(
    endpoint: string,
    csrf: string,
    referer: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const res = await fetchApi(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-CSRF-TOKEN': csrf,
        'X-Requested-With': 'XMLHttpRequest',
        'Referer': referer,
        'Origin': this.site.replace(/\/+$/, ''),
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    const parsed = this.parseBody(text, endpoint);
    if (!parsed) assertNoChallenge(text, endpoint, res.url);
    const data = parsed || {};
    if (res.status === 419) {
      throw createPluginError(PluginError.InvalidResponse, {
        status: 419,
        url: endpoint,
        message:
          'Sesi MeioNovel kedaluwarsa. Buka situsnya lewat WebView, lalu coba lagi.',
      });
    }
    if (!res.ok) {
      throw createPluginError(
        res.status === 429 ? PluginError.RateLimited : PluginError.NetworkError,
        {
          status: res.status,
          url: endpoint,
          message:
            typeof data.pesan === 'string'
              ? data.pesan
              : res.status === 429
                ? 'MeioNovel membatasi permintaan untuk sementara. Tunggu sebentar, lalu coba lagi.'
                : undefined,
        },
      );
    }
    return data;
  }

  /**
   * The novel page loads its chapter list with `POST /baca/daftar`, using a
   * token embedded in `chapterList(JSON.parse('…'))`. Long lists are split
   * into pages of 100 (`?page=N`); like the site, each page is one page load
   * plus one list request.
   */
  private async fetchChapterList(
    html: string,
    pageUrl: string,
    novelPath: string,
    page: string,
  ): Promise<{ chapters: Plugin.ChapterItem[]; totalPages: number }> {
    const configMatch = html.match(/chapterList\(JSON\.parse\('([^']+)'\)\)/);
    const csrf = html.match(/<meta name="csrf-token" content="([^"]+)"/);
    if (!configMatch || !csrf) {
      throw createPluginError(PluginError.InvalidResponse, {
        url: pageUrl,
        message:
          'Halaman novel MeioNovel tidak memuat token daftar bab (struktur situs mungkin berubah atau halaman terhalang verifikasi).',
      });
    }
    const config = JSON.parse(
      // A JS string literal holding JSON: `\u0022` is `"`, `\\\/` is `/`.
      configMatch[1].replace(/\\u0022/g, '"').replace(/\\+\//g, '/'),
    ) as { url?: string; novel?: number; token?: string };
    if (!config.url || !config.token) {
      throw createPluginError(PluginError.InvalidResponse, {
        url: pageUrl,
        message: 'Token daftar bab MeioNovel tidak lengkap.',
      });
    }

    const data = await this.postJson(config.url, csrf[1], pageUrl, {
      novel: config.novel,
      token: config.token,
      params: page === '1' ? {} : { page },
    });
    if (typeof data.html !== 'string') {
      throw createPluginError(PluginError.InvalidResponse, {
        url: config.url,
        message:
          'MeioNovel tidak mengembalikan daftar bab' +
          (typeof data.pesan === 'string' ? ': "' + data.pesan + '"' : '.'),
      });
    }

    return this.parseChapterRows(data.html, novelPath, page);
  }

  /**
   * Parse baris bab dari fragmen HTML /baca/daftar maupun DOM halaman novel
   * yang sudah ter-render di WebView (struktur barisnya sama). Bab berbayar
   * ditandai 🔒 di nama (ikon gembok / label Premium-Koin di barisnya);
   * bab terkunci tidak dibuka paksa — parseChapter tetap menolaknya dengan
   * pesan terkunci.
   */
  private parseChapterRows(
    html: string,
    novelPath: string,
    page: string,
  ): { chapters: Plugin.ChapterItem[]; totalPages: number } {
    const $ = parseHTML(html);
    const chapters: Plugin.ChapterItem[] = [];
    const seen: Record<string, boolean> = {};
    $('[data-chapter-scroll]').each((_, group) => {
      const volume = $(group).prev('h3').find('span').first().text().trim();
      $(group)
        .find('a[id^="ch-"]')
        .not('.trap-link')
        .each((_, el) => {
          const path = this.toPath($(el).attr('href'));
          if (!path || path === novelPath || path.indexOf(novelPath) !== 0) {
            return;
          }
          if (seen[path]) return;
          seen[path] = true;
          const label = $(el).children('span').first().text().trim();
          const title = $(el).children('span').eq(1).text().trim();
          const number = label.match(/(\d+(?:\.\d+)?)/);
          const rowText = $(el).text();
          const locked =
            /premium|koin|berbayar|terkunci/i.test(rowText) ||
            $(el).find('svg, i, span').filter((__, n) =>
              /lock|gembok/i.test(
                ($(n).attr('class') || '') + ' ' + ($(n).attr('data-icon') || ''),
              ),
            ).length > 0;
          chapters.push({
            name:
              (locked ? '🔒 ' : '') +
              (volume ? volume + ' ' : '') +
              (label || 'Bab') +
              (title ? ' - ' + title : ''),
            path,
            releaseTime: $(el).find('time').attr('datetime') || undefined,
            chapterNumber:
              !volume && number ? parseFloat(number[1]) : undefined,
            page,
          });
        });
    });

    let totalPages = 1;
    $('nav a[href*="page="]').each((_, el) => {
      const match = ($(el).attr('href') || '').match(/[?&]page=(\d+)/);
      if (match && Number(match[1]) > totalPages) {
        totalPages = Number(match[1]);
      }
    });
    return { chapters, totalPages };
  }

  /**
   * Daftar bab dengan cadangan berlapis (bug 2026-12-22: popular jalan di
   * HP Surya tapi parseNovel gagal umum — langkah yang hanya ada di
   * parseNovel adalah POST /baca/daftar bertoken sesi):
   * 1. POST seperti biasa dari HTML halaman yang sudah diambil.
   * 2. Bila gagal, ambil ulang halaman novel (token + csrf segar) lalu
   *    POST lagi — token bersifat singkat/terikat sesi dan bisa kedaluwarsa
   *    atau terkonsumsi script halaman di WebView.
   * 3. Bila masih gagal, render halaman novel di WebView tersembunyi dan
   *    tunggu baris babnya muncul (script situs sendiri yang memuat daftar
   *    bab di sana), lalu parse DOM ter-render itu.
   * Error terakhir dilempar apa adanya bila semua cadangan gagal.
   */
  private async fetchChapterListResilient(
    html: string,
    pageUrl: string,
    novelPath: string,
    page: string,
  ): Promise<{ chapters: Plugin.ChapterItem[]; totalPages: number }> {
    try {
      return await this.fetchChapterList(html, pageUrl, novelPath, page);
    } catch (firstError) {
      try {
        const freshHtml = await this.fetchHtml(
          pageUrl,
          PluginError.NovelNotFound,
        );
        return await this.fetchChapterList(
          freshHtml,
          pageUrl,
          novelPath,
          page,
        );
      } catch {
        const rendered = await this.fetchRenderedChapterList(
          pageUrl,
          novelPath,
          page,
        );
        if (rendered && rendered.chapters.length) return rendered;
        throw firstError;
      }
    }
  }

  private async fetchRenderedChapterList(
    pageUrl: string,
    novelPath: string,
    page: string,
  ): Promise<{ chapters: Plugin.ChapterItem[]; totalPages: number } | undefined> {
    if (typeof fetchViaWebview !== 'function') return undefined;
    try {
      const result: any = await fetchViaWebview(pageUrl, {
        waitForSelector: 'a[id^="ch-"]',
        timeoutMs: 30000,
        settleMs: 2000,
        userAgent: BROWSER_UA,
      });
      const html = result && result.html;
      if (!html || isChallengeHtml(html, pageUrl, pageUrl)) return undefined;
      return this.parseChapterRows(html, novelPath, page);
    } catch {
      return undefined;
    }
  }

  async parsePage(novelPath: string, page: string): Promise<Plugin.SourcePage> {
    const path = this.novelPathOf(novelPath);
    const url = this.url(path) + (page === '1' ? '' : '?page=' + page);
    const html = await this.fetchHtml(url, PluginError.NovelNotFound);
    const list = await this.fetchChapterListResilient(html, url, path, page);
    return { chapters: list.chapters };
  }

  /** Paths saved by the madara version look like `novel/<slug>/`. */
  private novelPathOf(novelPath: string): string {
    return novelPath.replace(/^\/+/, '').replace(/\/*$/, '/');
  }

  private readConfig(html: string, key: string): string | undefined {
    const match = html.match(new RegExp(key + ":\\s*'([^']*)'"));
    return match ? match[1].replace(/\\\//g, '/') : undefined;
  }

  private parseCards($: CheerioAPI): Plugin.NovelItem[] {
    const novels: Plugin.NovelItem[] = [];
    $('main article').each((_, el) => {
      const link = $(el).find('h3 a').first();
      const path = this.toPath(link.attr('href'));
      if (!path || !/^novel\/[^/]+\/$/.test(path)) return;
      // Novel berbayar ditandai 🔒 supaya kelihatan sebelum dibuka;
      // sebagian novel MeioNovel gratis, sebagian koin/Premium.
      const paid = /premium|berbayar/i.test($(el).text());
      novels.push({
        name: (paid ? '🔒 ' : '') + link.text().trim(),
        path,
        cover: $(el).find('img').first().attr('src'),
      });
    });
    return novels;
  }

  private async browse(params: string[]): Promise<Plugin.NovelItem[]> {
    const html = await this.fetchHtml(
      this.site + 'jelajahi?' + params.join('&'),
      PluginError.NotFound,
    );
    return this.parseCards(parseHTML(html));
  }

  async popularNovels(
    pageNo: number,
    {
      showLatestNovels,
      filters,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const params = [
      'sort=' + (showLatestNovels ? 'terbaru' : filters.sort.value),
      'page=' + pageNo,
    ];
    if (filters.type.value) params.push('type=' + filters.type.value);
    if (filters.status.value) params.push('status=' + filters.status.value);
    if (filters.jalur.value) params.push('jalur=' + filters.jalur.value);
    if (filters.genres.value.length) {
      for (const genre of filters.genres.value) {
        params.push('genre%5B%5D=' + genre);
      }
      params.push('op=' + filters.genreMode.value);
    }
    return this.browse(params);
  }

  async parseNovel(
    novelPath: string,
  ): Promise<Plugin.SourceNovel & { totalPages: number }> {
    const path = this.novelPathOf(novelPath);
    const url = this.url(path);
    const html = await this.fetchHtml(url, PluginError.NovelNotFound);
    const $ = parseHTML(html);

    const title = $('main h1').first();
    const details = title.parent();
    const novel: Plugin.SourceNovel & { totalPages: number } = {
      path,
      totalPages: 1,
      name: title.text().trim() || 'Tanpa Judul',
      cover: $('main img[alt^="Cover"]').first().attr('src'),
      author: details
        .find('a[href*="/novel-author/"]')
        .map((_, el) => $(el).text().trim())
        .get()
        .join(', '),
      artist: details
        .find('a[href*="/novel-artist/"]')
        .map((_, el) => $(el).text().trim())
        .get()
        .join(', '),
      genres: details
        .find('a[href*="/novel-genre/"]')
        .map((_, el) => $(el).text().trim())
        .get()
        .join(','),
      summary: details
        .find('p.m-0.mb-3')
        .map((_, el) => $(el).text().trim())
        .get()
        .filter(Boolean)
        .join('\n\n'),
    };

    // The badge above the title reads "<type> · <status>".
    const badge = details.find('span').first().text();
    const status = badge.split('·').pop()?.trim().toLowerCase();
    if (status === 'berjalan') novel.status = NovelStatus.Ongoing;
    else if (status === 'tamat') novel.status = NovelStatus.Completed;
    else if (status === 'hiatus') novel.status = NovelStatus.OnHiatus;
    else if (status === 'dihentikan') novel.status = NovelStatus.Cancelled;

    const rating = parseFloat(
      $('[data-rating-average]').first().text().replace(',', '.'),
    );
    if (rating > 0) {
      novel.rating = rating;
      const count = parseInt(
        $('[data-rating-total]').first().text().replace(/\D/g, ''),
        10,
      );
      if (count) novel.ratingCount = count;
    }

    const list = await this.fetchChapterListResilient(html, url, path, '1');
    novel.chapters = list.chapters;
    novel.totalPages = list.totalPages;
    return novel;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = this.url(chapterPath);
    const html = await this.fetchHtml(url, PluginError.ChapterNotFound);

    const token = this.readConfig(html, 'contentToken');
    const contentUrl = this.readConfig(html, 'contentUrl');
    const chapterId = html.match(/chapterId:\s*(\d+)/);
    const csrf = html.match(/<meta name="csrf-token" content="([^"]+)"/);
    // A free chapter's page always embeds a content token. Without one the
    // text is not offered to an anonymous reader (most likely a coin/Premium
    // chapter), so say so instead of returning an empty chapter.
    if (!token) {
      throw this.lockedError(url);
    }
    if (!contentUrl || !chapterId || !csrf) {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }

    let data: Record<string, unknown>;
    try {
      data = await this.postJson(contentUrl, csrf[1], url, {
        chapter: Number(chapterId[1]),
        token,
      });
    } catch (error) {
      const { code, status } = error as { code?: string; status?: number };
      if (
        code === PluginError.NetworkError &&
        (status === 401 || status === 402 || status === 403)
      ) {
        throw this.lockedError(url);
      }
      throw error;
    }
    if (typeof data.k !== 'string' || !Array.isArray(data.p)) {
      throw createPluginError(PluginError.InvalidResponse, {
        url: contentUrl,
      });
    }
    const content = decodeContent(data.k, data.p as [number, string][]);
    if (!content.trim()) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    return content;
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    return this.browse([
      'q=' + encodeURIComponent(searchTerm.trim()),
      'page=' + pageNo,
    ]);
  }

  resolveUrl = (path: string) => this.url(path);

  filters = {
    sort: {
      label: 'Urutkan',
      value: 'populer',
      options: [
        { label: 'Terbaru', value: 'terbaru' },
        { label: 'Paling Populer', value: 'populer' },
        { label: 'Rating Tertinggi', value: 'rating' },
        { label: 'Paling Banyak Dibaca', value: 'dibaca' },
        { label: 'A–Z', value: 'az' },
      ],
      type: FilterTypes.Picker,
    },
    type: {
      label: 'Tipe',
      value: '',
      options: [
        { label: 'Semua', value: '' },
        { label: 'Light Novel Jepang', value: 'light_novel_jepang' },
        { label: 'Web Novel China', value: 'web_novel_china' },
        { label: 'Web Novel Korea', value: 'web_novel_korea' },
        { label: 'Web Novel Jepang', value: 'web_novel_jepang' },
        { label: 'Web Novel Original', value: 'web_novel_original' },
      ],
      type: FilterTypes.Picker,
    },
    status: {
      label: 'Status',
      value: '',
      options: [
        { label: 'Semua', value: '' },
        { label: 'Berjalan', value: 'ongoing' },
        { label: 'Tamat', value: 'completed' },
        { label: 'Hiatus', value: 'hiatus' },
        { label: 'Dihentikan', value: 'dropped' },
      ],
      type: FilterTypes.Picker,
    },
    jalur: {
      label: 'Jalur',
      value: '',
      options: [
        { label: 'Semua', value: '' },
        { label: 'HTL', value: 'htl' },
      ],
      type: FilterTypes.Picker,
    },
    genres: {
      label: 'Genre',
      value: [],
      options: [
        { label: 'Action', value: 'action' },
        { label: 'Adventure', value: 'adventure' },
        { label: 'Comedy', value: 'comedy' },
        { label: 'Cooking', value: 'cooking' },
        { label: 'Drama', value: 'drama' },
        { label: 'Ecchi', value: 'ecchi' },
        { label: 'Fanfiction', value: 'fanfiction' },
        { label: 'Fantasy', value: 'fantasy' },
        { label: 'Gender Bender', value: 'gender-bender' },
        { label: 'Harem', value: 'harem' },
        { label: 'Historical', value: 'historical' },
        { label: 'Horror', value: 'horror' },
        { label: 'Isekai', value: 'isekai' },
        { label: 'Josei', value: 'josei' },
        { label: 'Magic', value: 'magic' },
        { label: 'Martial Arts', value: 'martial-arts' },
        { label: 'Mature', value: 'mature' },
        { label: 'Mecha', value: 'mecha' },
        { label: 'Musik', value: 'musik' },
        { label: 'Mystery', value: 'mystery' },
        { label: 'One shot', value: 'one-shot' },
        { label: 'Psychological', value: 'psychological' },
        { label: 'Reverse Harem', value: 'reverse-harem' },
        { label: 'Romance', value: 'romance' },
        { label: 'School Life', value: 'school-life' },
        { label: 'Sci-fi', value: 'sci-fi' },
        { label: 'Seinen', value: 'seinen' },
        { label: 'Shoujo', value: 'shoujo' },
        { label: 'Shoujo Ai', value: 'shoujo-ai' },
        { label: 'Shounen', value: 'shounen' },
        { label: 'Slice of Life', value: 'slice-of-life' },
        { label: 'Smut', value: 'smut' },
        { label: 'Sports', value: 'sports' },
        { label: 'Supernatural', value: 'supernatural' },
        { label: 'Tragedy', value: 'tragedy' },
        { label: 'Virtual Reality', value: 'virtual-reality' },
        { label: 'Wuxia', value: 'wuxia' },
        { label: 'Xianxia', value: 'xianxia' },
        { label: 'Xuanhuan', value: 'xuanhuan' },
        { label: 'Yuri', value: 'yuri' },
      ],
      type: FilterTypes.CheckboxGroup,
    },
    genreMode: {
      label: 'Bila memilih lebih dari satu genre',
      value: 'dan',
      options: [
        { label: 'Punya semua genre terpilih', value: 'dan' },
        { label: 'Punya salah satu', value: 'atau' },
      ],
      type: FilterTypes.Picker,
    },
  } satisfies Filters;
}

const BASE64 =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Hermes has no atob/TextDecoder, so base64 and UTF-8 are decoded by hand.
function base64ToBytes(input: string): number[] {
  const clean = input.replace(/[^A-Za-z0-9+/]/g, '');
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    buffer = ((buffer << 6) | BASE64.indexOf(char)) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return bytes;
}

function utf8Decode(bytes: number[]): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i++];
    let cp: number;
    if (b < 0x80) {
      cp = b;
    } else if (b >= 0xf0) {
      cp =
        ((b & 0x07) << 18) |
        ((bytes[i++] & 0x3f) << 12) |
        ((bytes[i++] & 0x3f) << 6) |
        (bytes[i++] & 0x3f);
    } else if (b >= 0xe0) {
      cp =
        ((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    } else {
      cp = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f);
    }
    if (cp > 0xffff) {
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else {
      out += String.fromCharCode(cp);
    }
  }
  return out;
}

/** Same decoding as the site's reader script (`wa()` in its app bundle). */
function decodeContent(key: string, parts: [number, string][]): string {
  const keyBytes = base64ToBytes(key);
  // Join the decrypted bytes of every part first and decode UTF-8 once, so a
  // character split across two parts is still decoded correctly.
  const bytes: number[] = [];
  for (const [offset, chunk] of parts.slice().sort((a, b) => a[0] - b[0])) {
    const partBytes = base64ToBytes(chunk);
    for (let i = 0; i < partBytes.length; i++) {
      bytes.push(partBytes[i] ^ keyBytes[(i + offset) % keyBytes.length]);
    }
  }
  return utf8Decode(bytes);
}

export default new MeioNovel();
