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
 * Kakuyomu (https://kakuyomu.jp) — novel web Jepang, tanpa translate bawaan.
 * Struktur meniru plugin resmi lnreader-plugins (MIT) japanese/kakuyomu:
 * - Populer: /rankings/{genre}/{period}?page=N
 * - Novel  : /works/{id} (data di __NEXT_DATA__ Apollo: Work/UserAccount/
 *            Chapter/TableOfContentsChapter/Episode)
 * - Bab    : /works/{id}/episodes/{episodeId} (.widget-episodeBody)
 * - Cari   : /search?q=...&page=N (Apollo Work)
 * Semua tampilan diterjemahkan ja->id mekanisme Google Translate yang sama
 * seperti plugin WTR-Lab. Judul asli + penulis ditampilkan di sinopsis.
 */
class KakuyomuPlugin implements Plugin.PluginBase {
  id = 'kakuyomu.id';
  name = 'Kakuyomu';
  icon = 'src/id/kakuyomu/icon.png';
  site = 'https://kakuyomu.jp';
  version = '1.0.6';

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
    genre: {
      label: 'Genre',
      value: 'all',
      type: FilterTypes.Picker,
      options: [
        { label: 'Semua', value: 'all' },
        { label: 'Fantasi Dunia Lain', value: 'fantasy' },
        { label: 'Fantasi Modern', value: 'action' },
        { label: 'Fiksi Ilmiah', value: 'sf' },
        { label: 'Romansa', value: 'love_story' },
        { label: 'Komedi Romantis', value: 'romance' },
        { label: 'Drama Modern', value: 'drama' },
        { label: 'Horor', value: 'horror' },
        { label: 'Misteri', value: 'mystery' },
        { label: 'Esai/Nonfiksi', value: 'nonfiction' },
        { label: 'Sejarah', value: 'history' },
        { label: 'Kritik/Teori', value: 'criticism' },
        { label: 'Lainnya', value: 'others' },
      ],
    },
    period: {
      label: 'Periode',
      value: 'entire',
      type: FilterTypes.Picker,
      options: [
        { label: 'Sepanjang masa', value: 'entire' },
        { label: 'Harian', value: 'daily' },
        { label: 'Mingguan', value: 'weekly' },
        { label: 'Bulanan', value: 'monthly' },
        { label: 'Tahunan', value: 'yearly' },
      ],
    },
  } satisfies Filters;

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
   * bila error Captcha/Cloudflare, coba fetchViaWebview sekali, lalu
   * parsing lanjut dari HTML WebView (data __NEXT_DATA__ ikut terbawa).
   * Bila tetap gagal, lempar error bertipe Captcha/Cloudflare dengan
   * pesan Indonesia supaya aplikasi menawarkan "Open in WebView".
   * Sebelumnya halaman tantangan 200 lolos sebagai daftar kosong /
   * EmptyContent generik tanpa tawaran WebView.
   */
  private async fetchHtml(url: string, isSearch = false): Promise<string> {
    try {
      const res = await fetchApi(url);
      const body = await res.text();
      assertNoChallenge(body, url, res.url);
      checkResponse(res, { search: isSearch });
      return body;
    } catch (e: any) {
      const code = e && e.code;
      if (code === PluginError.Captcha || code === PluginError.Cloudflare) {
        const html = await this.fetchViaWebviewHtml(
          url,
          '#__NEXT_DATA__, .widget-episodeBody',
        );
        if (html) return html;
        throw createPluginError(code, {
          status: (e && e.status) || 403,
          url,
          message:
            'Kakuyomu meminta verifikasi / memblokir permintaan plugin. ' +
            'Buka halaman ini lewat WebView, selesaikan tantangannya, lalu coba lagi. ' +
            'Kalau masih gagal, tunggu sebentar atau ganti jaringan.',
        });
      }
      throw e;
    }
  }

  private apolloState(body: string): Record<string, any> {
    const $ = parseHTML(body);
    try {
      const data = JSON.parse(
        $('script#__NEXT_DATA__[type="application/json"]').html() || '{}',
      );
      return data?.props?.pageProps?.__APOLLO_STATE__ || {};
    } catch {
      return {};
    }
  }

  private coverUrl(workId: string): string {
    // Situs tidak mengisi adminCoverImageUrl, tapi tiap karya punya og:image
    // resmi di cdn-static (sampul berwarna + judul) yang bisa diakses tanpa
    // token: /works/{id}/ogimage.png (terverifikasi 200 image/png).
    return `https://cdn-static.kakuyomu.jp/works/${workId}/ogimage.png`;
  }

  async popularNovels(
    pageNo: number,
    { filters }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const genre = filters?.genre?.value || 'all';
    const period = filters?.period?.value || 'entire';
    let url = `${this.site}/rankings/${genre}/${period}`;
    if (pageNo > 1) url += `?page=${pageNo}`;
    const body = await this.fetchHtml(url);
    // Halaman ranking sekarang Next.js: urutan karya dari href /works/{id}
    // pertama yang muncul, judul/cover dari Apollo Work.
    const state = this.apolloState(body);
    const works = new Map<string, any>();
    Object.values(state).forEach((v: any) => {
      if (v?.__typename === 'Work' && v.id) works.set(String(v.id), v);
    });
    const novels: Plugin.NovelItem[] = [];
    const seen = new Set<string>();
    const hrefRe = /href="\/works\/(\d+)"/g;
    let match: RegExpExecArray | null;
    while ((match = hrefRe.exec(body)) !== null) {
      const id = match[1];
      if (seen.has(id)) continue;
      const work = works.get(id);
      if (!work?.title) continue;
      seen.add(id);
      novels.push({
        name: String(work.title).trim(),
        path: `/works/${id}`,
        cover: this.coverUrl(id),
      });
      if (novels.length >= 50) break;
    }
    const names = await this.translateToIndonesian(novels.map(n => n.name));
    novels.forEach((n, i) => (n.name = names[i] || n.name));
    return novels;
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    let url = `${this.site}/search?q=${encodeURIComponent(searchTerm.trim())}`;
    if (pageNo > 1) url += `&page=${pageNo}`;
    const body = await this.fetchHtml(url, true);
    // Kata kunci tanpa hasil: halaman menampilkan "小説は見つかりません
    // でした" tapi Apollo state tetap berisi karya rekomendasi, yang
    // sebelumnya dikembalikan seolah hasil pencarian (kata acak pun
    // dapat 20 novel tak relevan, terbukti 2026-12-18).
    if (body.indexOf('小説は見つかりませんでした') !== -1) return [];
    const state = this.apolloState(body);
    const novels = Object.values(state)
      .filter((v: any) => v?.__typename === 'Work' && v.id && v.title)
      .map((v: any) => ({
        name: String(v.title).trim(),
        path: `/works/${v.id}`,
        cover: this.coverUrl(String(v.id)),
      }));
    const names = await this.translateToIndonesian(novels.map(n => n.name));
    novels.forEach((n, i) => (n.name = names[i] || n.name));
    return novels;
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const body = await this.fetchHtml(`${this.site}${novelPath}`);
    const state = this.apolloState(body);
    const values = Object.values(state) as any[];
    const workId = novelPath.replace('/works/', '').replace(/\/$/, '');
    const work = values.find(
      v => v?.__typename === 'Work' && String(v.id) === workId,
    );
    if (!work) {
      throw createPluginError(PluginError.EmptyContent, {
        url: `${this.site}${novelPath}`,
      });
    }
    const authorId = work.author?.__ref?.replace('UserAccount:', '');
    const authorObj = values.find(
      v => v?.__typename === 'UserAccount' && String(v.id) === authorId,
    );
    const author = authorObj?.activityName || '';
    const chapterObjs = values.filter(v => v?.__typename === 'Chapter');
    const tocChapters = values.filter(
      v => v?.__typename === 'TableOfContentsChapter',
    );
    const episodes = values.filter(v => v?.__typename === 'Episode');
    // Urutan episode mengikuti TableOfContentsChapter bila tersedia.
    const ordered: any[] = [];
    const seenEp = new Set<string>();
    tocChapters.forEach((toc: any) => {
      (toc.episodeUnions || []).forEach((ref: any) => {
        const epId = ref?.__ref?.replace('Episode:', '');
        const ep = episodes.find(e => String(e.id) === epId);
        if (ep && !seenEp.has(String(ep.id))) {
          seenEp.add(String(ep.id));
          const chId = toc.chapter?.__ref?.replace('Chapter:', '');
          ordered.push({
            episode: ep,
            chapter: chapterObjs.find(c => String(c.id) === chId),
          });
        }
      });
    });
    episodes.forEach(ep => {
      if (!seenEp.has(String(ep.id))) ordered.push({ episode: ep });
    });

    const chapters: Plugin.ChapterItem[] = ordered.map((item, i) => {
      return {
        name: item.chapter?.title
          ? `${item.chapter.title} - ${item.episode.title || ''}`.trim()
          : item.episode.title || `Bab ${i + 1}`,
        path: `${novelPath.replace(/\/$/, '')}/episodes/${item.episode.id}`,
        chapterNumber: i + 1,
        releaseTime: item.episode.publishedAt
          ? new Date(item.episode.publishedAt).toISOString().slice(0, 10)
          : undefined,
        // tanpa `page`: page = paginasi sumber di LNReader, grup page
        // membuat infinite scroll kembali ke bab 1 (lihat wtr-lab)
      };
    });

    const name = String(work.title || 'Tanpa Judul').trim();
    const summaryParas = String(work.introduction || '')
      .split(/\n+/)
      .map(s => s.trim())
      .filter(Boolean);
    const genreList: string[] = (work.tagLabels || []).filter(Boolean);
    const batch = [
      name,
      ...summaryParas,
      ...genreList,
      ...chapters.map(c => c.name),
    ];
    const translated = await this.translateToIndonesian(batch);
    let idx = 0;
    const nameId = translated[idx++] || name;
    const summaryBody = summaryParas
      .map(() => translated[idx++])
      .filter(Boolean)
      .join('\n\n');
    const genresId = genreList.map(() => translated[idx++]).filter(Boolean);
    chapters.forEach(ch => {
      ch.name = translated[idx++] || ch.name;
    });
    const headerLines = [
      `Judul asli: ${name}`,
      author ? `Penulis: ${author}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    return {
      path: novelPath,
      name: nameId,
      cover: this.coverUrl(workId),
      author,
      summary: summaryBody ? `${headerLines}\n\n${summaryBody}` : headerLines,
      status:
        work.serialStatus === 'COMPLETED'
          ? NovelStatus.Completed
          : NovelStatus.Ongoing,
      genres: genresId.join(','),
      chapters,
    };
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
              body: JSON.stringify([[chunk, 'ja', 'id'], 'te_lib']),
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


  async parseChapter(chapterPath: string): Promise<string> {
    const body = await this.fetchHtml(`${this.site}${chapterPath}`);
    const $ = parseHTML(body);
    const chapterTitle = $('.chapterTitle').first().text().trim();
    const episodeTitle = $('.widget-episodeTitle').first().text().trim();
    const lines: string[] = [];
    $('.widget-episodeBody p').each((_, el) => {
      const text = $(el).text().trim();
      if (text) lines.push(text);
    });
    if (!lines.length) {
      throw createPluginError(PluginError.EmptyContent, {
        url: `${this.site}${chapterPath}`,
      });
    }
    const titles = [chapterTitle, episodeTitle].filter(Boolean);
    const translatedTitles = await this.translateToIndonesian(titles);
    const translated = await this.translateToIndonesian(lines);
    const escape = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const parts: string[] = [];
    if (translatedTitles[0])
      parts.push(`<p><b>${escape(translatedTitles[0])}</b></p>`);
    if (translatedTitles[1])
      parts.push(`<p><b>${escape(translatedTitles[1])}</b></p>`);
    return parts
      .concat(translated.map(line => `<p>${escape(line)}</p>`))
      .join('\n');
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${this.site}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new KakuyomuPlugin();
