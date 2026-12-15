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
  pluginErrorLib = require('@libs/pluginError') || pluginErrorFallback;
} catch {
  pluginErrorLib = pluginErrorFallback;
}
const { checkResponse, PluginError, createPluginError } = pluginErrorLib;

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
  version = '1.0.4';

  filters = {
    sort: {
      label: 'Urutkan',
      value: 'view',
      type: FilterTypes.Picker,
      options: [
        { label: 'Paling dilihat', value: 'view' },
        { label: 'Terbaru diperbarui', value: 'date' },
        { label: 'Pembaca terbanyak', value: 'reader' },
        { label: 'Chapter terbanyak', value: 'chapter' },
        { label: 'Nama A-Z', value: 'name' },
      ],
    },
    status: {
      label: 'Status',
      value: 'all',
      type: FilterTypes.Picker,
      options: [
        { label: 'Semua', value: 'all' },
        { label: 'Ongoing', value: 'ongoing' },
        { label: 'Completed', value: 'completed' },
      ],
    },
  } satisfies Filters;

  private async fetchHtml(url: string, isSearch = false): Promise<string> {
    const res = await fetchApi(url);
    checkResponse(res, { search: isSearch });
    return await res.text();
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
    return this.parseNovelList(await this.fetchHtml(url));
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    if (pageNo > 1) return [];
    const res = await fetchApi(`${this.site}api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: searchTerm.trim() }),
    });
    checkResponse(res, { search: true });
    const json = (await res.json()) as {
      data?: Array<{
        id: number;
        slug: string;
        data?: { title?: string; image?: string };
      }>;
    };
    return (json.data || [])
      .filter(item => item.id && item.slug && item.data?.title)
      .map(item => ({
        name: item.data!.title!.trim(),
        path: `/id/novel/${item.id}/${item.slug}`,
        cover: item.data?.image || '',
      }));
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const url = this.resolveUrl(novelPath, true);
    const body = await this.fetchHtml(url);
    const $ = parseHTML(body);

    const name =
      $('h1').first().text().trim() ||
      ($('meta[property="og:title"]').attr('content') || '')
        .replace(/^Read\s+/i, '')
        .replace(/\s+RAW Indonesia Translation.*$/i, '')
        .trim() ||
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
        const res = await fetchApi(`${this.site}api/chapters/${rawId}`);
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
          .map(ch => {
            const start = Math.floor((ch.order - 1) / 500) * 500 + 1;
            return {
              name: (ch.title || `Chapter ${ch.order}`).trim(),
              path: `${basePath}/chapter-${ch.order}`,
              chapterNumber: ch.order,
              releaseTime: ch.updated_at
                ? ch.updated_at.slice(0, 10)
                : undefined,
              // Kelompokkan per 500 chapter supaya daftar tidak scroll panjang.
              page: `Chapter ${start}-${start + 499}`,
            };
          });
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
        const start = Math.floor((i - 1) / 500) * 500 + 1;
        chapters.push({
          name: `Chapter ${i}`,
          path: `${basePath}/chapter-${i}`,
          chapterNumber: i,
          page: `Chapter ${start}-${start + 499}`,
        });
      }
    }

    return {
      path: novelPath,
      name,
      cover: cover.startsWith('http') ? cover : cover ? `${this.site.replace(/\/$/, "")}${cover}` : '',
      author,
      summary,
      status,
      genres: genreList.join(','),
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const match = chapterPath.match(/\/novel\/(\d+)\/[^/]+\/chapter-(\d+)/);
    if (match) {
      // Isi chapter dimuat AJAX: POST /api/reader/get lalu GET content_url.
      const res = await fetchApi(`${this.site}api/reader/get`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          translate: 'ai',
          language: 'id',
          raw_id: parseInt(match[1], 10),
          chapter_no: parseInt(match[2], 10),
        }),
      });
      checkResponse(res);
      const json = (await res.json()) as {
        success?: boolean;
        code?: string;
        error?: string;
        chapter?: { title?: string; locked?: boolean };
        content_url?: string;
        data?: unknown;
      };
      if (!json.success || json.chapter?.locked) {
        throw createPluginError(
          json.code === 'CHAPTER_LOCKED' || json.chapter?.locked
            ? 'Chapter ini terkunci login/VIP di WTR-Lab.'
            : json.error || PluginError.EmptyContent,
          { url: this.resolveUrl(chapterPath, false) },
        );
      }
      let data = json.data as
        | { data?: { body?: string[]; glossary_data?: { terms?: string[][] } } }
        | undefined;
      if (!data && json.content_url) {
        const contentRes = await fetchApi(
          json.content_url.startsWith('http')
            ? json.content_url
            : `${this.site.replace(/\/$/, '')}${json.content_url}`,
        );
        checkResponse(contentRes);
        const contentJson = (await contentRes.json()) as {
          success?: boolean;
          data?: typeof data;
        };
        data = contentJson.data;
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
        const escape = (s: string) =>
          s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const title = json.chapter?.title?.trim();
        const parts = title ? [`<p><b>${escape(title)}</b></p>`] : [];
        return parts
          .concat(lines.map(line => `<p>${escape(line)}</p>`))
          .join('\n');
      }
    }
    throw createPluginError(PluginError.EmptyContent, {
      url: this.resolveUrl(chapterPath, false),
    });
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${this.site.replace(/\/$/, '')}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new WtrLabPlugin();
