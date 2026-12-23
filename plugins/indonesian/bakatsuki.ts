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

type MWPage = {
  title: string;
  missing?: boolean;
  extract?: string;
  thumbnail?: { source: string };
  categories?: { title: string }[];
  revisions?: { timestamp: string }[];
};

type MWResponse = {
  query?: {
    pages?: MWPage[];
    categorymembers?: { title: string }[];
    search?: { title: string }[];
    prefixsearch?: { title: string }[];
    recentchanges?: { title: string }[];
    allpages?: { title: string }[];
  };
  parse?: { title: string; text: string };
  continue?: Record<string, string>;
  error?: { code: string; info: string };
};

/**
 * Baka-Tsuki (https://www.baka-tsuki.org/project/) — adaptasi plugin resmi
 * lnreader/lnreader-plugins english/bakaTsuki v1.1.1 (MIT), versi kami
 * 1.1.2: semua tampilan diterjemahkan en->id mekanisme Google Translate
 * yang sama seperti Royal Road/WTR-Lab, judul asli + penulis (bila ada di
 * halaman) di awal sinopsis, error Indonesia bertipe Captcha + cadangan
 * WebView otomatis sekali, page='1' konsisten (page volume resmi dibuang:
 * page adalah paginasi sumber di LNReader, label volume merusak
 * next-chapter). Katalog = kategori light novel Inggris wiki itu sendiri;
 * gratis tanpa login/VIP untuk membaca.
 */
class BakaTsuki implements Plugin.PluginBase {
  id = 'bakatsuki.id';
  name = 'Baka-Tsuki';
  version = '1.1.2';
  icon = 'src/en/bakatsuki/icon.png';
  site = 'https://www.baka-tsuki.org/project/';

  imageRequestInit = {
    headers: { Referer: 'https://www.baka-tsuki.org/project/' },
  };

  private translationCache = new Map<string, string>();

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

  private readonly apiUrl = this.site + 'api.php';
  private readonly pageSize = 40;

  /**
   * The catalogue is exactly the wiki's own English light novel listing —
   * titles verbatim, romanised as Baka-Tsuki writes them.
   */
  private readonly catalogueCategory = 'Light novel (English)';

  /**
   * Read for status only, not for catalogue membership. These are
   * language-agnostic and would otherwise pull in translation siblings
   * ("Absolute Duo - Français").
   */
  private readonly statusCategories: Record<string, string> = {
    'Active Projects': NovelStatus.Ongoing,
    'Completed Project': NovelStatus.Completed,
    'Stalled Projects': NovelStatus.OnHiatus,
    'Inactive Projects': NovelStatus.Inactive,
    'Hosted Projects': NovelStatus.Ongoing,
  };

  private readonly nonEnglishPattern =
    /(?:^|[\s([~\-_])(?:fran[cç]ais|espa[nñ]ol|spanish|french|german|deutsch|italian|italiano|polski|polish|portugu[eê]s|portuguese|brazilian|russian|swedish|svenska|indonesia|indonesian|vietnamese|chinese|thai|turkish|t[uü]rk[cç]e|arabic|korean|japanese|dutch|nederlands|hungarian|magyar|romanian|greek|hebrew|persian|farsi|czech|bulgarian|serbian|croatian|finnish|danish|norwegian|ukrainian|latvian|lithuanian|estonian|slovak|slovenian|catalan|filipino|tagalog|malay|hindi|bengali|tamil|urdu)(?:$|[\s)\]~\-_:])|[\s\-~_](?:FR|PL|ES|DE|IT|PT|RU|VN|CN|TH|TR|AR|KR|JP|NL|HU|RO|GR|CZ|BG|RS|HR|FI|DK|NO|UA|SE|ID)$/i;

  /**
   * Sub-pages of a project (chapters, illustrations, staff pages). Used to keep
   * them out of novel lists — matching on a bare ":" would be wrong, since real
   * projects contain colons ("Anohana: The Flower We Saw That Day").
   */
  private readonly subPagePattern =
    /:(?:\s*)(?:Volume|Vol\.?|Chapter|Part|Book|Full[_ ]Text|Illustrations?|Prologue|Epilogue|Afterword|Side[_ ]Stor(?:y|ies)|Short[_ ]Stor(?:y|ies)|Names[_ ]and[_ ]Terminology|Registration|Registry|Updates?|Staff|Guidelines|Format|Historique|Enregistrement)/i;

  /**
   * Project scaffolding that shares the chapter prefix but isn't readable
   * content ("Absolute Duo:Registration", "…:Names and Terminology").
   */
  private readonly nonChapterPattern =
    /^(?:Registration|Registry|Archives?|Staff|Guidelines?|Updates?|Format|Names[\s_]and[\s_]Terminology|Terminology|Translation|Translators?|Editors?|Discussion|Sandbox|Talk|Status|References?|Credits?|To-?do|Feedback|Preview|Announcements?)/i;

  private readonly genrePattern = /^Category:Genre\s*-\s*(.+)$/i;

  /**
   * Publisher imprints and structural categories, excluded when guessing the
   * author from a page's category list.
   */
  private readonly nonAuthorCategoryPattern =
    /^(?:Light novel|Web novel|Original light novel|Visual novel|Audio novel|Genre|Hosted|Active|Completed|Inactive|Stalled|Teaser|Licensed|Pages? |Candidates|Articles|Project|Series|Novel|Manga)|(?:Bunko|Books|Publishing|Shoten|Shuppan|Kadokawa|Shueisha|Kodansha|Shogakukan|ASCII|Media Factory|Enterbrain|Hobby Japan|Overlap|SoftBank|Fujimi|Dengeki|Gagaga|Sneaker|Ichijinsha|Earth Star|Micro Magazine|TO Books|Alphapolis|Famitsu|Fantasia|Dash|Kobunsha|Takeshobo|Houbunsha|Media Works)/i;

  /**
   * Catalogue entries that had no sub-pages at all when last surveyed — nothing
   * to read, so they are hidden from search. Treated as *suspicion* only: each
   * is re-checked once per session before being hidden, so a project that gains
   * chapters reappears on its own rather than staying hidden until this list is
   * regenerated.
   */
  private readonly possiblyEmpty = new Set([
    'Allison',
    'Ark',
    'Clotaku Club!',
    'CtG—Zero Kara Sodateru Dennou Shoujo',
    'Etsusa Bridge',
    'Famima!',
    'Hikaru ga Chikyuu ni Itakoro......',
    'Hitotsu no Tairiki no Monogatari',
    "I'm a High School Boy and a Bestselling Light Novel author, strangled by my female classmate who is my junior and a voice actress",
    'Kamisu Reina Series',
    'Kill No More',
    'Lillia to Treize',
    'Maru-MA',
    'Meg to Seron',
    'Mushi to Medama',
    'Ojamajo Doremi 16',
    'Onii-chan Dakedo Ai Sae Areba Kankei Nai yo ne—',
    'Ore ga Ojou-Sama Gakkou ni ‘Shomin Sample’ Toshite Usarareta Ken',
    'Ore no Kanojo to Osananajimi ga Shuraba Sugiru ~Brazilian Portuguese~',
    'Ore no Nounai Sentakushi ga, Gakuen Love Come o Zenryoku de Jama Shiteiru',
    'Puppetmaster',
    'Remembrances for a certain pilot',
    'Sayonara Piano Sonata',
    'Sekai Ichi no Imouto-sama',
    'Sword of the Emperor',
    'Tabi ni Deyou, Horobiyuku Sekai no Hate Made',
    'Tsuki Tsuki!',
    'Tsukumodo Antique Shop',
    'Una Simple Revisión en Español',
    'Vamp!',
    "We Don't Open Anywhere -There are no facts, only interpretations.-",
    'White Album 2 Omake',
  ]);

  private contentCache = new Map<string, boolean>();

  private cataloguePromise: Promise<string[]> | null = null;
  private catalogue: string[] = [];
  private catalogueSet = new Set<string>();
  private statusByTitle = new Map<string, string>();

  filters = {
    status: {
      label: 'Status',
      value: '',
      options: [
        { label: 'Semua', value: '' },
        { label: 'Aktif', value: NovelStatus.Ongoing },
        { label: 'Tamat', value: NovelStatus.Completed },
        { label: 'Mandek', value: NovelStatus.OnHiatus },
        { label: 'Tidak aktif', value: NovelStatus.Inactive },
      ],
      type: FilterTypes.Picker,
    },
    order: {
      label: 'Urutkan',
      value: 'asc',
      options: [
        { label: 'A → Z', value: 'asc' },
        { label: 'Z → A', value: 'desc' },
      ],
      type: FilterTypes.Picker,
    },
  } satisfies Filters;

  /* ------------------------------------------------------------------ */
  /* API plumbing                                                        */
  /* ------------------------------------------------------------------ */

  // Satu pintu fetch API: fetchApi biasa; hanya bila kena Captcha/
  // Cloudflare (403/503 atau halaman tantangan) coba WebView tersembunyi
  // sekali, lalu error bertipe Captcha berbahasa Indonesia supaya aplikasi
  // menawarkan "Open in WebView". Respons WebView untuk URL API adalah
  // JSON di dalam <pre>, diambil teksnya.
  private async fetchApiText(url: string): Promise<string> {
    const response = await fetchApi(url);
    const text = await response.text();
    const blocked =
      response.status === 403 ||
      response.status === 503 ||
      isChallengeHtml(text, url, response.url || url);
    if (response.ok && !blocked) return text;
    if (blocked) {
      const viaWebview = await this.fetchViaWebviewText(url);
      if (viaWebview) return viaWebview;
      throw createPluginError(PluginError.Captcha, {
        status: 403,
        url,
        message:
          'Baka-Tsuki meminta verifikasi / memblokir permintaan plugin. ' +
          'Buka halaman ini lewat WebView, selesaikan tantangannya, lalu coba lagi. ' +
          'Kalau masih gagal, tunggu sebentar atau ganti jaringan.',
      });
    }
    checkResponse(response, {
      message:
        'Permintaan ke Baka-Tsuki gagal (HTTP ' +
        response.status +
        '). Coba lagi nanti.',
    });
    return text;
  }

  private async fetchViaWebviewText(
    url: string,
  ): Promise<string | undefined> {
    if (typeof fetchViaWebview !== 'function') return undefined;
    try {
      const result: any = await fetchViaWebview(url, {
        waitForSelector: 'pre, h1, body',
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
      return text || undefined;
    } catch {
      // WebView gagal: pemanggil melempar error Captcha Indonesia.
    }
    return undefined;
  }

  private async query(params: Record<string, string>): Promise<MWResponse> {
    const search = new URLSearchParams({
      format: 'json',
      formatversion: '2',
      ...params,
    });

    const text = await this.fetchApiText(
      `${this.apiUrl}?${search.toString()}`,
    );
    let json: MWResponse;
    try {
      json = JSON.parse(text) as MWResponse;
    } catch {
      throw createPluginError(PluginError.InvalidResponse, {
        message:
          'Respons Baka-Tsuki tidak bisa dibaca plugin. ' +
          'Coba lagi nanti, atau buka lewat WebView.',
      });
    }
    if (json.error) {
      throw createPluginError(PluginError.InvalidResponse, {
        message: 'Baka-Tsuki menolak permintaan plugin: ' + json.error.info,
      });
    }
    return json;
  }

  /** Page titles use underscores in URLs but spaces in the API. */
  private toTitle = (path: string) => path.replace(/_/g, ' ').trim();
  private toPath = (title: string) => title.replace(/ /g, '_');

  private async categoryMembers(category: string): Promise<string[]> {
    const titles: string[] = [];
    let cmcontinue: string | undefined;

    do {
      const json: MWResponse = await this.query({
        action: 'query',
        list: 'categorymembers',
        cmtitle: `Category:${category}`,
        cmnamespace: '0',
        cmtype: 'page',
        cmlimit: '500',
        ...(cmcontinue ? { cmcontinue } : {}),
      });

      for (const member of json.query?.categorymembers ?? []) {
        titles.push(member.title);
      }
      cmcontinue = json.continue?.cmcontinue;
    } while (cmcontinue);

    return titles;
  }

  /* ------------------------------------------------------------------ */
  /* Catalogue                                                           */
  /* ------------------------------------------------------------------ */

  /**
   * The catalogue is the wiki's English light novel category, taken as-is.
   * Status categories are read alongside it purely to populate the status map.
   * Cached for the session — six requests to build.
   */
  private async getCatalogue(): Promise<string[]> {
    if (this.cataloguePromise) return this.cataloguePromise;

    this.cataloguePromise = (async () => {
      const titles = new Set<string>();

      for (const title of await this.categoryMembers(this.catalogueCategory)) {
        if (!this.subPagePattern.test(title)) titles.add(title);
      }

      for (const [category, status] of Object.entries(this.statusCategories)) {
        for (const title of await this.categoryMembers(category)) {
          if (!this.statusByTitle.has(title)) {
            this.statusByTitle.set(title, status);
          }
        }
      }

      this.catalogue = Array.from(titles).sort((a, b) => a.localeCompare(b));
      this.catalogueSet = new Set(this.catalogue);
      return this.catalogue;
    })();

    try {
      return await this.cataloguePromise;
    } catch (error) {
      this.cataloguePromise = null; // allow a retry after a transient failure
      throw error;
    }
  }

  /** Attaches cover thumbnails to a slice of titles. `titles` accepts 50/request. */
  private async withCovers(titles: string[]): Promise<Plugin.NovelItem[]> {
    const novels: Plugin.NovelItem[] = titles.map(title => ({
      name: title,
      path: this.toPath(title),
    }));

    for (let i = 0; i < titles.length; i += 50) {
      const batch = titles.slice(i, i + 50);
      try {
        const json = await this.query({
          action: 'query',
          titles: batch.join('|'),
          prop: 'pageimages',
          piprop: 'thumbnail',
          pithumbsize: '300',
          pilimit: '50',
        });

        const covers = new Map<string, string>();
        for (const page of json.query?.pages ?? []) {
          if (page.thumbnail?.source)
            covers.set(page.title, page.thumbnail.source);
        }
        for (const novel of novels) {
          const cover = covers.get(novel.name);
          if (cover) novel.cover = cover;
        }
      } catch {
        // Covers are cosmetic — a failed batch keeps the placeholder.
      }
    }

    return novels;
  }

  private async translateNovelNames(
    novels: Plugin.NovelItem[],
  ): Promise<Plugin.NovelItem[]> {
    const names = await this.translateToIndonesian(novels.map(n => n.name));
    novels.forEach((n, i) => (n.name = names[i] || n.name));
    return novels;
  }

  /* ------------------------------------------------------------------ */
  /* Browse                                                              */
  /* ------------------------------------------------------------------ */

  /**
   * "Latest" maps to recently edited pages. Chapter edits are rolled up to
   * their parent project, which is what actually signals a new release.
   */
  private async latestTitles(): Promise<string[]> {
    const catalogue = await this.getCatalogue();
    const json = await this.query({
      action: 'query',
      list: 'recentchanges',
      rcnamespace: '0',
      rclimit: '500',
      rctype: 'edit|new',
      rcprop: 'title',
    });

    const seen = new Set<string>();
    const ordered: string[] = [];

    for (const change of json.query?.recentchanges ?? []) {
      const parent = change.title.split(':')[0].trim();
      const project = this.catalogueSet.has(change.title)
        ? change.title
        : this.catalogueSet.has(parent)
          ? parent
          : null;

      if (project && !seen.has(project)) {
        seen.add(project);
        ordered.push(project);
      }
    }

    // Pad with the catalogue so the list never dead-ends on a quiet wiki.
    for (const title of catalogue) {
      if (!seen.has(title)) {
        seen.add(title);
        ordered.push(title);
      }
    }

    return ordered;
  }

  async popularNovels(
    pageNo: number,
    {
      showLatestNovels,
      filters,
    }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    let titles = showLatestNovels
      ? await this.latestTitles()
      : [...(await this.getCatalogue())];

    const status = filters?.status?.value;
    if (status) {
      titles = titles.filter(title => this.statusByTitle.get(title) === status);
    }

    // Recency order is the point of the "latest" feed, so don't re-sort it.
    if (!showLatestNovels && filters?.order?.value === 'desc') {
      titles.reverse();
    }

    const start = (pageNo - 1) * this.pageSize;
    if (start >= titles.length) return [];

    return this.translateNovelNames(
      await this.withCovers(titles.slice(start, start + this.pageSize)),
    );
  }

  /* ------------------------------------------------------------------ */
  /* Search                                                              */
  /* ------------------------------------------------------------------ */

  private normalize(value: string) {
    return value
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  /**
   * Kata umum yang tidak membedakan judul (partikel Jepang + kata fungsi
   * Inggris). Token seperti ini tidak boleh jadi satu-satunya alasan sebuah
   * judul muncul: "Baka to Test to Shoukanjuu" dulu menyeret 18 judul lain
   * yang hanya cocok "to" (mis. "Kimi ni Todoke").
   */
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

  /**
   * Title-first relevance, so partial and out-of-order queries behave the way a
   * reader expects. The wiki's own full-text search ranks any page mentioning
   * the words, which buries the project page under its own chapters.
   * Skor 0 dibuang, jadi kata acak = 0 hasil.
   *
   * Relevansi token dihitung dari token bermakna saja (bukan stopword,
   * panjang >= 3, tanpa duplikat). Cocok token utuh berbobot 1; cocok
   * awalan berbobot proporsi panjangnya ("test" di "testament" hanya
   * 4/9), begitu pula token judul yang jadi awalan token query
   * ("shoukan" untuk "shoukanjuu"). Query satu token bermakna cukup
   * cocok sebagian (ketikan parsial, mis. "Tsukai"); query multi-token
   * wajib mengumpulkan bobot >= 1, jadi satu awalan lemah atau stopword
   * saja tidak cukup untuk memunculkan judul. Query tanpa token bermakna
   * sama sekali ("to", "Ai") memakai pencocokan lama apa adanya.
   */
  private score(title: string, term: string): number {
    const a = this.normalize(title);
    const b = this.normalize(term);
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
    const term = searchTerm.trim();
    if (!term) return [];

    const catalogue = await this.getCatalogue().catch(() => [] as string[]);

    // Deeper pages fall through to the wiki's full-text search, since the local
    // ranked matches are exhausted by page one.
    if (pageNo > 1) {
      const json = await this.query({
        action: 'query',
        list: 'search',
        srsearch: term,
        srnamespace: '0',
        srlimit: String(this.pageSize),
        sroffset: String((pageNo - 1) * this.pageSize),
      });

      const titles = (json.query?.search ?? [])
        .map(result => result.title)
        .filter(
          title => this.isNovelTitle(title) && this.score(title, term) > 0,
        );

      return this.translateNovelNames(
        await this.withCovers(await this.dropEmptyProjects(titles)),
      );
    }

    const scored = new Map<string, number>();

    for (const title of catalogue) {
      const score = this.score(title, term);
      if (score > 0) scored.set(title, score);
    }

    // Network passes add anything the catalogue missed, at a lower base score.
    const [prefix, fullText] = await Promise.all([
      this.query({
        action: 'query',
        list: 'prefixsearch',
        pssearch: term,
        psnamespace: '0',
        pslimit: '50',
      }).catch(() => ({}) as MWResponse),
      this.query({
        action: 'query',
        list: 'search',
        srsearch: term,
        srnamespace: '0',
        srlimit: '50',
      }).catch(() => ({}) as MWResponse),
    ]);

    const remote = [
      ...(prefix.query?.prefixsearch ?? []).map(r => r.title),
      ...(fullText.query?.search ?? []).map(r => r.title),
    ];

    for (const title of remote) {
      if (!this.isNovelTitle(title) || scored.has(title)) continue;
      const score = this.score(title, term);
      if (score > 0) scored.set(title, score - 50);
    }

    const ranked = Array.from(scored.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, this.pageSize)
      .map(([title]) => title);

    return this.translateNovelNames(
      await this.withCovers(await this.dropEmptyProjects(ranked)),
    );
  }

  /**
   * Chapter pages share namespace 0 with project pages. Catalogue membership is
   * the reliable test; the structural pattern is the fallback so uncategorised
   * projects stay findable.
   */
  /**
   * A handful of catalogue entries are project pages with no chapters behind
   * them, which are noise in search results. Verified with one cheap existence
   * probe, and only for titles already on the suspicion list — so a typical
   * search costs no extra requests.
   */
  private async hasReadableContent(title: string): Promise<boolean> {
    // The short form is a superset: sub-pages of the full title begin with it
    // too, and it also covers projects filed under a shortened prefix.
    const prefix = `${title.split(':')[0].trim()}:`;

    try {
      const json = await this.query({
        action: 'query',
        list: 'allpages',
        apprefix: prefix,
        apnamespace: '0',
        aplimit: '1',
      });
      const hasContent = (json.query?.allpages?.length ?? 0) > 0;
      this.contentCache.set(title, hasContent);
      return hasContent;
    } catch {
      return true; // Never hide a novel because a probe failed.
    }
  }

  /**
   * A catalogue entry not on the suspicion list is known-good and costs nothing.
   * Everything else gets probed: suspicion-list entries so a revived project
   * un-hides itself, and non-catalogue hits because their provenance is unknown
   * — that is how the redirect "Vamp" → "Vamp!" and stray help pages get caught.
   */
  private async dropEmptyProjects(titles: string[]): Promise<string[]> {
    const probeBudget = 12;
    let probes = 0;

    const verdicts = await Promise.all(
      titles.map(title => {
        if (this.catalogueSet.has(title) && !this.possiblyEmpty.has(title)) {
          return true;
        }
        const cached = this.contentCache.get(title);
        if (cached !== undefined) return cached;
        // Bounded so an odd query can't fan out into dozens of requests.
        if (probes >= probeBudget) return true;
        probes++;
        return this.hasReadableContent(title);
      }),
    );

    return titles.filter((_, index) => verdicts[index]);
  }

  private isNovelTitle(title: string) {
    if (this.catalogueSet.has(title)) return true;
    // Outside the catalogue, any colon is treated as a sub-page marker.
    // Enumerating chapter words per language does not scale — the wiki hosts
    // "…:Tome 1 Chapitre 1", ":Tom 1 Rozdział 2", ":Tập 2", ":Act 1". Real
    // colon-bearing projects are already covered by the catalogue check above.
    if (title.includes(':')) return false;
    // Translation siblings are parenthesised ("Fate/Zero (Biełaruś)",
    // "Absolute Duo (Swedish)"). Rejecting the bracket outright beats naming
    // every language; catalogue members are already exempt.
    if (/\([^)]+\)\s*$/.test(title)) return false;
    return (
      !this.subPagePattern.test(title) && !this.nonEnglishPattern.test(title)
    );
  }

  /* ------------------------------------------------------------------ */
  /* Novel                                                               */
  /* ------------------------------------------------------------------ */

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const requestedTitle = this.toTitle(novelPath);

    const novel: Plugin.SourceNovel = {
      path: novelPath,
      name: requestedTitle,
      chapters: [],
    };

    const metaJson = await this.query({
      action: 'query',
      titles: requestedTitle,
      prop: 'extracts|pageimages|categories',
      explaintext: '1',
      exsectionformat: 'raw',
      piprop: 'thumbnail',
      pithumbsize: '400',
      cllimit: 'max',
      clshow: '!hidden',
      redirects: '1',
    });

    const page = metaJson.query?.pages?.[0];
    if (!page || page.missing) {
      throw createPluginError(PluginError.NovelNotFound, {
        status: 404,
        url: this.resolveUrl(novelPath),
        message:
          'Novel ini tidak ditemukan di Baka-Tsuki. ' +
          'Mungkin proyeknya sudah dihapus, dilisensikan, atau dipindah.',
      });
    }

    novel.name = page.title;
    if (page.thumbnail?.source) novel.cover = page.thumbnail.source;

    const summary = this.extractSummary(page.extract);
    if (summary) novel.summary = summary;

    const categories = (page.categories ?? []).map(category => category.title);

    const genres = categories
      .map(category => category.match(this.genrePattern)?.[1]?.trim())
      .filter((genre): genre is string => Boolean(genre));
    if (genres.length) novel.genres = genres.join(', ');

    novel.status = this.resolveStatus(categories, page.title);

    const author = this.resolveAuthor(categories);
    if (author) novel.author = author;

    novel.chapters = await this.parseChapterList(page.title);

    // Terjemahkan nama, sinopsis, genre, judul bab; judul asli + penulis
    // (bila ada di halaman) ditampilkan di awal sinopsis supaya raw-nya
    // ketahuan. Penulis tidak dikarang bila kategori penulis tidak ada.
    const originalName = this.decodeEntities(novel.name || 'Tanpa Judul');
    const summaryParas = (novel.summary || '')
      .split(/\n{2,}/)
      .map(p => p.trim())
      .filter(Boolean);
    const genreList = (novel.genres || '')
      .split(',')
      .map(g => g.trim())
      .filter(Boolean);
    const chapters = novel.chapters || [];
    const batch = [
      originalName,
      ...summaryParas,
      ...genreList,
      ...chapters.map(c => c.name),
    ];
    const translated = await this.translateToIndonesian(batch);
    let idx = 0;
    novel.name = translated[idx++] || originalName;
    const summaryBody = summaryParas
      .map(() => translated[idx++])
      .filter(Boolean)
      .join('\n\n');
    novel.genres = genreList
      .map(() => translated[idx++])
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

  /**
   * Project pages open with wiki housekeeping — a registration prompt, project
   * status, translation notices — so the lead section is rarely the synopsis.
   * Prefer an explicitly titled synopsis section and fall back to the first
   * paragraph that isn't boilerplate.
   */
  private extractSummary(extract?: string): string | undefined {
    if (!extract) return undefined;

    const boilerplate =
      /^(?:only available to registered users|register here|please read|this project|the project|as of |note:|warning:|attention|status:|translation|editing|recruit)|available in the following languages|this project has been|has been (?:restored|licensed|removed|discontinued|taken down)|do you (?:follow|want)/i;

    // exsectionformat=raw menandai judul bagian dengan karakter pengganti
    // (U+FFFD) mengelilingi levelnya, bukan "== Judul =="; normalkan dulu
    // supaya pemecahan bagian resmi di bawah benar-benar bekerja.
    const normalized = extract.replace(
      /\uFFFD+(\d)\uFFFD+([^\n]+)/g,
      '\n== $2 ==\n',
    );
    const sections = normalized.split(/^\s*=+\s*(.+?)\s*=+\s*$/m);
    // split() yields [lead, heading, body, heading, body, ...]
    for (let i = 1; i < sections.length; i += 2) {
      if (!/synopsis|summary|story|plot|description|about/i.test(sections[i])) {
        continue;
      }
      const body = this.cleanParagraphs(sections[i + 1], boilerplate);
      if (body) return body;
    }

    return this.cleanParagraphs(sections[0], boilerplate);
  }

  private cleanParagraphs(
    text: string | undefined,
    boilerplate: RegExp,
  ): string | undefined {
    if (!text) return undefined;

    const kept = text
      .split(/\n+/)
      .map(line => line.replace(/\s+/g, ' ').trim())
      .filter(line => line.length > 40 && !boilerplate.test(line));

    if (!kept.length) return undefined;

    const summary = kept.join('\n\n');
    return summary.length > 1500 ? `${summary.slice(0, 1497)}...` : summary;
  }

  private resolveStatus(categories: string[], title: string): string {
    for (const category of categories) {
      const name = category.replace(/^Category:/, '');
      const status = this.statusCategories[name];
      if (status) return status;
    }
    return this.statusByTitle.get(title) ?? NovelStatus.Unknown;
  }

  /**
   * Baka-Tsuki files projects under a category named after the author, mixed in
   * with publisher imprints and structural tags. An omitted author is correct;
   * a guessed one is not, so anything that doesn't look like a personal name is
   * discarded.
   */
  private resolveAuthor(categories: string[]): string | undefined {
    for (const category of categories) {
      const name = category.replace(/^Category:/, '').trim();
      if (this.genrePattern.test(category)) continue;
      if (this.nonAuthorCategoryPattern.test(name)) continue;
      if (/\d/.test(name)) continue;
      if (name.split(/\s+/).length < 2) continue;
      return name;
    }
    return undefined;
  }

  /* ------------------------------------------------------------------ */
  /* Chapter list                                                        */
  /* ------------------------------------------------------------------ */

  private async parseChapterList(
    novelTitle: string,
  ): Promise<Plugin.ChapterItem[]> {
    const json = await this.query({
      action: 'parse',
      page: novelTitle,
      prop: 'text',
      disableeditsection: '1',
      disabletoc: '1',
      redirects: '1',
    }).catch(() => ({}) as MWResponse);

    const html = json.parse?.text;
    if (!html) return [];

    const $ = parseHTML(html);

    // A project's chapters are not always filed under its full page title:
    // "Anohana: The Flower We Saw That Day" keeps its chapters at
    // "Anohana:Part 1 Chapter 1". Accept the short form as well.
    const fullTitle = novelTitle.replace(/_/g, ' ');
    const prefixes = [`${fullTitle}:`];
    const shortTitle = fullTitle.split(':')[0].trim();
    if (shortTitle && shortTitle !== fullTitle) prefixes.push(`${shortTitle}:`);

    const seen = new Set<string>();

    type Candidate = {
      title: string;
      name: string;
      volume: string;
      isFullText: boolean;
    };
    const candidates: Candidate[] = [];

    // Document order is what preserves reading order — the API's allpages list
    // is alphabetical, which puts Chapter 10 before Chapter 2.
    $('a[href]').each((_, element) => {
      const anchor = $(element);

      const classes = (anchor.attr('class') ?? '').split(/\s+/);
      if (classes.includes('new') || classes.includes('external')) return;

      const href = anchor.attr('href') ?? '';
      if (/^(?:https?:)?\/\//.test(href)) return;
      if (/\.(?:pdf|epub|mobi|zip|rar|7z|docx?)$/i.test(href)) return;
      if (/[?&]action=edit/.test(href)) return;

      const rawTitle = anchor.attr('title')?.trim();
      if (!rawTitle || /\(page does not exist\)$/i.test(rawTitle)) return;

      const title = rawTitle.replace(/_/g, ' ');
      const prefix = prefixes.find(candidate => title.startsWith(candidate));
      if (!prefix) return;
      if (
        /^(?:File|Image|Category|Template|Help|User|Talk|Special):/i.test(title)
      ) {
        return;
      }

      const label = anchor.text().replace(/\s+/g, ' ').trim();
      const suffix = title.slice(prefix.length).trim();

      // Project scaffolding lives under the same prefix as the chapters.
      if (this.nonChapterPattern.test(suffix)) return;

      const path = this.toPath(title);
      if (seen.has(path)) return;
      seen.add(path);

      candidates.push({
        title,
        name: label || suffix,
        volume: suffix.match(/(?:Volume|Vol\.?)[\s_]*(\d+)/i)?.[1] ?? '',
        // The whole-volume page is often titled "…:Volume 1" and only the link
        // text says "Full Text", so both have to be checked.
        isFullText:
          /Full[\s_]*Text/i.test(suffix) || /^Full[\s_]*Text$/i.test(label),
      });
    });

    // A volume's "Full Text" page duplicates its chapters. Keep it only where
    // there is nothing else to read for that volume.
    const chaptersPerVolume = new Map<string, number>();
    for (const candidate of candidates) {
      if (!candidate.isFullText) {
        chaptersPerVolume.set(
          candidate.volume,
          (chaptersPerVolume.get(candidate.volume) ?? 0) + 1,
        );
      }
    }

    const kept = candidates.filter(
      candidate =>
        !candidate.isFullText || !chaptersPerVolume.get(candidate.volume),
    );

    // Volumes ascending, then everything ungrouped last, so the list reads
    // Volume 1 → 2 → 3 → Other. Document order is preserved within each group.
    // Path = judul halaman situs apa adanya (underscore), page='1' semua:
    // label volume resmi tidak dipakai karena page adalah paginasi sumber.
    const chapters: Plugin.ChapterItem[] = kept
      .map((candidate, index) => ({ candidate, index }))
      .sort((a, b) => {
        const left = a.candidate.volume ? Number(a.candidate.volume) : Infinity;
        const right = b.candidate.volume
          ? Number(b.candidate.volume)
          : Infinity;
        return left === right ? a.index - b.index : left - right;
      })
      .map(({ candidate }, index) => ({
        name: candidate.name,
        path: this.toPath(candidate.title),
        chapterNumber: index + 1,
        page: '1',
      }));

    await this.attachReleaseTimes(chapters);
    return chapters;
  }

  /**
   * Last-edit timestamps, batched 50 per request and capped — Baka-Tsuki is a
   * small community server and a long project would otherwise fan out into
   * dozens of calls. Best-effort: failures leave the field unset.
   */
  private async attachReleaseTimes(chapters: Plugin.ChapterItem[]) {
    const maxBatches = 4;
    const byTitle = new Map(
      chapters.map(chapter => [this.toTitle(chapter.path), chapter]),
    );
    const titles = Array.from(byTitle.keys()).slice(0, maxBatches * 50);

    for (let i = 0; i < titles.length; i += 50) {
      const batch = titles.slice(i, i + 50);
      try {
        const json = await this.query({
          action: 'query',
          titles: batch.join('|'),
          prop: 'revisions',
          rvprop: 'timestamp',
        });

        for (const page of json.query?.pages ?? []) {
          const timestamp = page.revisions?.[0]?.timestamp;
          const chapter = byTitle.get(page.title);
          if (timestamp && chapter) {
            chapter.releaseTime = timestamp.slice(0, 10);
          }
        }
      } catch {
        return;
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Chapter                                                             */
  /* ------------------------------------------------------------------ */

  async parseChapter(chapterPath: string): Promise<string> {
    // A deleted or renamed page is an API error, not an empty body.
    const json = await this.query({
      action: 'parse',
      page: this.toTitle(chapterPath),
      prop: 'text',
      disableeditsection: '1',
      disabletoc: '1',
      redirects: '1',
    }).catch((e: any) => {
      // Error Captcha/Cloudflare diteruskan apa adanya; selain itu halaman
      // bab memang tidak ada.
      if (e && e.code === PluginError.Captcha) throw e;
      return {} as MWResponse;
    });

    const html = json.parse?.text;
    if (!html) {
      throw createPluginError(PluginError.ChapterNotFound, {
        status: 404,
        url: this.resolveUrl(chapterPath),
        message:
          'Bab ini tidak ditemukan di Baka-Tsuki. ' +
          'Mungkin halamannya sudah dihapus atau dipindah; refresh daftar bab lalu coba lagi.',
      });
    }

    const $ = parseHTML(sanitizeHtml(html, { baseUrl: this.site }));

    $(
      '.mw-editsection, #toc, .toc, .navbox, .printfooter, .catlinks, ' +
        '.mw-jump-link, .noprint, #siteSub, .mw-empty-elt, #contentSub, ' +
        '.mw-references-wrap ~ .navbox, script, style',
    ).remove();

    // Chapter navigation sits in a table at the top and bottom of most pages,
    // but not reliably in the same position — match on content instead.
    $('table').each((_, element) => {
      const table = $(element);
      if (/Back to|Return to|Forward to|Main Page/i.test(table.text())) {
        table.remove();
      }
    });

    // Isi bab -> baris teks per paragraf -> terjemah en->id (pola Royal
    // Road). Entitas HTML sudah ter-decode cheerio, dan decodeEntities
    // jalan lagi sebelum/sesudah translate di dalam translateToIndonesian.
    // Gambar bab (termasuk halaman Ilustrasi) dipertahankan di posisinya;
    // hanya baris teks yang diterjemahkan.
    const origin = new URL(this.site).origin;
    const blocks: { text?: string; img?: string }[] = [];
    $('h1, h2, h3, h4, h5, h6, p, li, blockquote, img').each(
      (_, element) => {
        const el = $(element);
        if ((element as any).tagName === 'img') {
          const src = el.attr('src') || '';
          if (!src || /\/thumb\.php\?f=.*(?:icon|logo)/i.test(src)) return;
          const absolute = src.startsWith('//')
            ? 'https:' + src
            : src.startsWith('/')
              ? origin + src
              : src;
          blocks.push({ img: absolute });
          return;
        }
        const text = this.decodeEntities(
          el.text().replace(/\s+/g, ' '),
        ).trim();
        if (text) blocks.push({ text });
      },
    );
    const lines = blocks
      .map(b => b.text)
      .filter((t): t is string => Boolean(t));
    if (!lines.length && !blocks.length) {
      $('body')
        .text()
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
          'Isi bab ini kosong di Baka-Tsuki. ' +
          'Mungkin halamannya belum diterjemahkan atau sudah dikosongkan.',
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

  resolveUrl = (path: string) =>
    `${this.site}index.php?title=${encodeURIComponent(this.toTitle(path))}`;
}

export default new BakaTsuki();
