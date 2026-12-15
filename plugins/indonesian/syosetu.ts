import { load as parseHTML } from 'cheerio';
import { fetchApi } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
import { Filters, FilterTypes } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';
// @libs/pluginError tidak selalu disediakan runtime LNReader (plugnovindo
// membundel fallback-nya); pakai punya aplikasi bila ada, selain itu fallback
// lokal ini supaya require tidak melempar error saat plugin diinstall.
const pluginErrorFallback = {
  PluginError: {
    Captcha: 'Captcha error, please open in webview',
    Cloudflare: 'Cloudflare is blocking requests. Try again later.',
    RateLimited: 'Too many requests (429). Please try again later.',
    NotFound: 'Content not found (404), it may have been removed from this source.',
    EmptyContent: 'No readable content was found.',
    NetworkError: 'Could not reach site, please try to open in webview.',
  } as Record<string, string>,
  createPluginError: (code: string, opts?: { url?: string }) => {
    const err = new Error(code) as Error & { code?: string; url?: string };
    err.name = 'PluginError';
    err.code = code;
    if (opts?.url) err.url = opts.url;
    return err;
  },
  checkResponse: (
    res: { ok: boolean; status: number; url?: string },
    opts?: { search?: boolean },
  ) => {
    if (res.ok || (opts?.search && res.status === 404)) return res;
    const code =
      res.status === 403 || res.status === 503
        ? pluginErrorFallback.PluginError.Cloudflare
        : res.status === 429
          ? pluginErrorFallback.PluginError.RateLimited
          : res.status === 404
            ? pluginErrorFallback.PluginError.NotFound
            : pluginErrorFallback.PluginError.NetworkError;
    throw pluginErrorFallback.createPluginError(code, { url: res.url });
  },
};
let pluginErrorLib = pluginErrorFallback;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  // Runtime Chimahon mengembalikan {} untuk modul tak dikenal (truthy),
  // jadi validasi bentuknya, jangan cuma cek truthy.
  const lib = require('@libs/pluginError');
  pluginErrorLib = lib && lib.checkResponse ? lib : pluginErrorFallback;
} catch {
  pluginErrorLib = pluginErrorFallback;
}
const { checkResponse, PluginError, createPluginError } = pluginErrorLib;

/**
 * Syosetu / Shosetsuka ni Naro (https://syosetu.com) — novel web Jepang.
 * - Populer/cari/detail metadata: API resmi api.syosetu.com/novelapi
 * - Daftar bab: ncode.syosetu.com/{ncode}/?p=N (100 bab/halaman)
 * - Isi bab: ncode.syosetu.com/{ncode}/{no}/ (.p-novel__text)
 * - Sampul: sbo.syosetu.com/{ncode}/twitter.png (og:image resmi karya)
 * Semua tampilan diterjemahkan ja->id mekanisme Google Translate yang sama
 * seperti plugin WTR-Lab/Kakuyomu. Judul asli + penulis di sinopsis.
 */
const GENRE_ID: Record<number, string> = {
  101: 'Romansa Dunia Lain', 102: 'Romansa Dunia Nyata',
  201: 'Fantasi Tinggi', 202: 'Fantasi Rendah',
  301: 'Sastra Murni', 302: 'Drama Manusia', 303: 'Sejarah',
  304: 'Misteri', 305: 'Horor', 306: 'Aksi', 307: 'Komedi',
  401: 'VR Game', 402: 'Luar Angkasa', 403: 'Fiksi Ilmiah Spekulatif',
  404: 'Panik', 9901: 'Dongeng', 9902: 'Puisi', 9903: 'Esai',
  9904: 'Lainnya', 9999: 'Lainnya',
};

class SyosetuPlugin implements Plugin.PluginBase {
  id = 'syosetu.id';
  name = 'Syosetu';
  icon = 'src/id/syosetu/icon.png';
  site = 'https://ncode.syosetu.com';
  version = '1.0.4';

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
    order: {
      label: 'Urutan',
      value: 'weekly',
      type: FilterTypes.Picker,
      options: [
        { label: 'Mingguan', value: 'weekly' },
        { label: 'Bulanan', value: 'monthly' },
        { label: 'Kuartalan', value: 'quarter' },
        { label: 'Tahunan', value: 'yearly' },
        { label: 'Sepanjang masa', value: 'hyoka' },
        { label: 'Terbaru diperbarui', value: 'new' },
        { label: 'Favorit terbanyak', value: 'favnovelcnt' },
      ],
    },
    genre: {
      label: 'Genre',
      value: '',
      type: FilterTypes.Picker,
      options: [
        { label: 'Semua', value: '' },
        { label: 'Romansa Dunia Lain', value: '101' },
        { label: 'Romansa Dunia Nyata', value: '102' },
        { label: 'Fantasi Tinggi', value: '201' },
        { label: 'Fantasi Rendah', value: '202' },
        { label: 'Drama Manusia', value: '302' },
        { label: 'Sejarah', value: '303' },
        { label: 'Misteri', value: '304' },
        { label: 'Horor', value: '305' },
        { label: 'Aksi', value: '306' },
        { label: 'Komedi', value: '307' },
        { label: 'VR Game', value: '401' },
        { label: 'Luar Angkasa', value: '402' },
        { label: 'Fiksi Ilmiah Spekulatif', value: '403' },
      ],
    },
  } satisfies Filters;

  private coverUrl(ncode: string): string {
    return `https://sbo.syosetu.com/${ncode.toLowerCase()}/twitter.png`;
  }

  private async apiNovels(params: string): Promise<any[]> {
    const res = await fetchApi(
      `https://api.syosetu.com/novelapi/api/?out=json&of=t-n-w-s-g-k-e-nt&${params}`,
    );
    checkResponse(res);
    const json = (await res.json()) as any[];
    return Array.isArray(json) ? json.slice(1) : [];
  }

  private async toNovelItems(rows: any[]): Promise<Plugin.NovelItem[]> {
    const novels: Plugin.NovelItem[] = rows
      .filter(r => r?.ncode && r?.title)
      .map(r => ({
        name: String(r.title).trim(),
        path: `/${String(r.ncode).toLowerCase()}/`,
        cover: this.coverUrl(String(r.ncode)),
      }));
    const names = await this.translateToIndonesian(novels.map(n => n.name));
    novels.forEach((n, i) => (n.name = names[i] || n.name));
    return novels;
  }

  async popularNovels(
    pageNo: number,
    { filters }: Plugin.PopularNovelsOptions<typeof this.filters>,
  ): Promise<Plugin.NovelItem[]> {
    const order = filters?.order?.value || 'weekly';
    const genre = filters?.genre?.value || '';
    const start = (pageNo - 1) * 20 + 1;
    const rows = await this.apiNovels(
      `lim=20&st=${start}&order=${order}${genre ? `&genre=${genre}` : ''}`,
    );
    return this.toNovelItems(rows);
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const start = (pageNo - 1) * 20 + 1;
    const rows = await this.apiNovels(
      `lim=20&st=${start}&order=hyoka&word=${encodeURIComponent(searchTerm.trim())}`,
    );
    return this.toNovelItems(rows);
  }

  private parseTocPage(
    body: string,
    ncode: string,
  ): { chapters: Plugin.ChapterItem[]; lastPage: number } {
    const $ = parseHTML(body);
    const chapters: Plugin.ChapterItem[] = [];
    let currentChapterTitle = '';
    $('.p-eplist > *').each((_, el) => {
      const $el = $(el);
      if ($el.hasClass('p-eplist__chapter-title')) {
        currentChapterTitle = $el.text().trim();
        return;
      }
      const $a = $el.find('.p-eplist__subtitle').first();
      const href = $a.attr('href') || '';
      const m = href.match(new RegExp(`/${ncode}/(\\d+)/`));
      if (!m) return;
      const no = parseInt(m[1], 10);
      const title = $a.text().trim();
      const dateText = $el.find('.p-eplist__update').first().text().trim();
      const dm = dateText.match(/(\d{4})\/(\d{2})\/(\d{2})/);
      chapters.push({
        name: currentChapterTitle ? `${currentChapterTitle} - ${title}` : title,
        path: `/${ncode}/${no}/`,
        chapterNumber: no,
        releaseTime: dm ? `${dm[1]}-${dm[2]}-${dm[3]}` : undefined,
        // tanpa `page`: page = paginasi sumber di LNReader (lihat wtr-lab)
      });
    });
    let lastPage = 1;
    $('a[href*="?p="]').each((_, el) => {
      const m = ($(el).attr('href') || '').match(/\?p=(\d+)/);
      if (m) lastPage = Math.max(lastPage, parseInt(m[1], 10));
    });
    return { chapters, lastPage };
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const ncode = novelPath.replace(/\//g, '').toLowerCase();
    const rows = await this.apiNovels(`ncode=${ncode}`);
    const row = rows[0];
    if (!row) {
      throw createPluginError(PluginError.EmptyContent, {
        url: `${this.site}${novelPath}`,
      });
    }
    const name = String(row.title || 'Tanpa Judul').trim();
    const author = String(row.writer || '').trim();
    const summaryParas = String(row.story || '')
      .split(/\n+/)
      .map(s => s.trim())
      .filter(Boolean);
    const keywords = String(row.keyword || '')
      .split(/\s+/)
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 12);
    const genreLabel = GENRE_ID[Number(row.genre)] || '';

    let chapters: Plugin.ChapterItem[] = [];
    if (Number(row.noveltype) === 2) {
      chapters = [
        { name, path: `/${ncode}/`, chapterNumber: 1 },
      ];
    } else {
      const res = await fetchApi(`${this.site}/${ncode}/`);
      checkResponse(res);
      const first = this.parseTocPage(await res.text(), ncode);
      chapters = first.chapters;
      const pages: number[] = [];
      for (let p = 2; p <= first.lastPage; p++) pages.push(p);
      let next = 0;
      const worker = async () => {
        while (next < pages.length) {
          const p = pages[next++];
          const r = await fetchApi(`${this.site}/${ncode}/?p=${p}`);
          checkResponse(r);
          chapters.push(...this.parseTocPage(await r.text(), ncode).chapters);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(4, pages.length) }, () => worker()),
      );
      chapters.sort(
        (a, b) => (a.chapterNumber || 0) - (b.chapterNumber || 0),
      );
    }

    const batch = [
      name,
      ...summaryParas,
      ...keywords,
      ...chapters.map(c => c.name),
    ];
    const translated = await this.translateToIndonesian(batch);
    let idx = 0;
    const nameId = translated[idx++] || name;
    const summaryBody = summaryParas
      .map(() => translated[idx++])
      .filter(Boolean)
      .join('\n\n');
    const keywordsId = keywords.map(() => translated[idx++]).filter(Boolean);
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
      cover: this.coverUrl(ncode),
      author,
      summary: summaryBody ? `${headerLines}\n\n${summaryBody}` : headerLines,
      status:
        Number(row.end) === 0 ? NovelStatus.Completed : NovelStatus.Ongoing,
      genres: [genreLabel, ...keywordsId].filter(Boolean).join(','),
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
    const res = await fetchApi(`${this.site}${chapterPath}`);
    checkResponse(res);
    const $ = parseHTML(await res.text());
    const title = $('.p-novel__title').first().text().trim();
    const lines: string[] = [];
    $('.p-novel__text p').each((_, el) => {
      const $el = $(el).clone();
      $el.find('rt, rp').remove();
      const text = $el.text().trim();
      if (text) lines.push(text);
    });
    if (!lines.length) {
      throw createPluginError(PluginError.EmptyContent, {
        url: `${this.site}${chapterPath}`,
      });
    }
    const translatedTitle = title
      ? (await this.translateToIndonesian([title]))[0]
      : '';
    const translated = await this.translateToIndonesian(lines);
    const escape = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const parts: string[] = [];
    if (translatedTitle)
      parts.push(`<p><b>${escape(translatedTitle)}</b></p>`);
    return parts
      .concat(translated.map(line => `<p>${escape(line)}</p>`))
      .join('\n');
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${this.site}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new SyosetuPlugin();
