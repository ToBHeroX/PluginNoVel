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
  version = '1.0.3';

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
      $('meta[property="og:title"]').attr('content')?.trim() ||
      $('h1').first().text().trim() ||
      'Tanpa Judul';
    const cover =
      $('meta[property="og:image"]').attr('content')?.trim() ||
      $('img').first().attr('src') ||
      '';
    const summary =
      $('meta[property="og:description"]').attr('content')?.trim() || '';

    const pageText = $('body').text();
    const statusMatch = pageText.match(/Status[:\s]+(Ongoing|Completed|Hiatus|Dropped)/i);
    const statusText = (statusMatch?.[1] || '').toLowerCase();
    const status =
      statusText === 'completed'
        ? NovelStatus.Completed
        : statusText === 'hiatus'
          ? NovelStatus.OnHiatus
          : NovelStatus.Ongoing;

    // Jumlah chapter dari teks halaman, mis. "Chapters 184".
    const countMatch = pageText.match(/Chapters?\s*:?\s*([\d.,]+)/i);
    const total = countMatch
      ? parseInt(countMatch[1].replace(/[.,]/g, ''), 10)
      : 0;

    const basePath = novelPath.replace(/\/$/, '');
    const chapters: Plugin.ChapterItem[] = [];
    for (let i = 1; i <= total; i++) {
      chapters.push({
        name: `Chapter ${i}`,
        path: `${basePath}/chapter-${i}`,
        chapterNumber: i,
      });
    }

    return {
      path: novelPath,
      name: name.replace(/\s*-\s*WTR-LAB.*$/i, '').trim(),
      cover: cover.startsWith('http') ? cover : cover ? `${this.site.replace(/\/$/, "")}${cover}` : '',
      author: '',
      summary,
      status,
      genres: '',
      chapters,
    };
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const url = this.resolveUrl(chapterPath, false);
    const body = await this.fetchHtml(url);
    const $ = parseHTML(body);

    // Isi chapter: .chapter-body, baris bertanda data-line / pr-line-*.
    let lines: string[] = [];
    const bodyEl = $('.chapter-body').first();
    const scope = bodyEl.length ? bodyEl : $('body');
    scope.find('[data-line], [class*="pr-line-"], p').each((_, el) => {
      const text = $(el).text().trim();
      if (text) lines.push(text);
    });
    // Buang duplikat berurutan (judul chapter sering muncul dua kali).
    lines = lines.filter((line, i) => i === 0 || line !== lines[i - 1]);

    if (!lines.length) {
      throw createPluginError(PluginError.EmptyContent, { url });
    }
    const escape = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return lines.map(line => `<p>${escape(line)}</p>`).join('\n');
  }

  resolveUrl = (path: string, _isNovel?: boolean): string => {
    if (path.startsWith('http')) return path;
    return `${this.site.replace(/\/$/, '')}${path.startsWith('/') ? '' : '/'}${path}`;
  };
}

export default new WtrLabPlugin();
