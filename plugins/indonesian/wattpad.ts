import { fetchApi } from '@libs/fetch';
import { FilterTypes } from '@libs/filterInputs';
import { NovelStatus } from '@libs/novelStatus';

// @libs/sanitize dan @libs/pluginError tidak selalu disediakan runtime
// LNReader; build membundel fallback plugnovindo sebagai
// __sanitizeFallback/__pluginErrorFallback di depan file terkompilasi.
declare const __sanitizeFallback: any;
declare const __pluginErrorFallback: any;
let sanitizeLib: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  sanitizeLib = require('@libs/sanitize');
} catch {
  sanitizeLib = null;
}
// Chimahon mengembalikan {} untuk modul tak dikenal; validasi bentuknya.
if (!sanitizeLib || !sanitizeLib.sanitizeHtml) sanitizeLib = __sanitizeFallback;
let pluginErrorLib: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  pluginErrorLib = require('@libs/pluginError');
} catch {
  pluginErrorLib = null;
}
if (!pluginErrorLib || !pluginErrorLib.checkResponse)
  pluginErrorLib = __pluginErrorFallback;
const { sanitizeHtml } = sanitizeLib;
const { assertNoChallenge, checkResponse, createPluginError, PluginError } =
  pluginErrorLib;

/**
 * Wattpad (https://www.wattpad.com) — API publik /api/v3/stories.
 * Pencarian API-nya longgar (kata apa pun dicocokkan, hasil acak bila tidak
 * ada yang cocok, dan filter bahasa Indonesia menyembunyikan judul Inggris),
 * jadi searchNovels mengambil hasil bahasa Indonesia + semua bahasa lalu
 * menyaring/mengurutkan ulang berdasarkan relevansi judul/tag/penulis.
 */
const SITE = 'https://www.wattpad.com';
const API = `${SITE}/api/v3`;
const CATEGORIES: Array<[number, string]> = [
  [4, 'Romance'],
  [14, 'Action'],
  [11, 'Adventure'],
  [3, 'Fantasy'],
  [5, 'Science Fiction'],
  [8, 'Mystery / Thriller'],
  [9, 'Horror'],
  [12, 'Paranormal'],
  [22, 'Werewolf'],
  [18, 'Vampire'],
  [23, 'Historical Fiction'],
  [1, 'Teen Fiction'],
  [24, 'ChickLit'],
  [7, 'Humor'],
  [2, 'Poetry'],
  [17, 'Short Story'],
  [21, 'General Fiction'],
  [13, 'Spiritual'],
  [16, 'Non-Fiction'],
  [10, 'Classics'],
  [6, 'Fanfiction'],
  [19, 'Random'],
];

class WattpadPlugin {
  id = 'wattpad';
  name = 'Wattpad';
  icon = 'src/id/wattpad/icon.png?v=4';
  site = `${SITE}/`;
  version = '1.0.5';

  filters = {
    category: {
      label: 'Kategori',
      value: '',
      type: FilterTypes.Picker,
      options: [{ label: 'Semua', value: '' }].concat(
        CATEGORIES.map(([id, label]) => ({ label, value: String(id) })),
      ),
    },
  };

  resolveUrl = (path: string): string => {
    if (/^(?:https?:)?\/\//i.test(path)) return path.replace(/^\/\//, 'https://');
    if (/^\d+$/.test(path)) return `${SITE}/${path}`;
    return `${SITE}/${path.replace(/^\/+/, '')}`;
  };

  private async fetchJson(url: string): Promise<any> {
    const res = await fetchApi(url, { headers: { Accept: 'application/json' } });
    const text = await res.text();
    assertNoChallenge(text, url, res.url);
    checkResponse(res);
    try {
      return JSON.parse(text);
    } catch {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }
  }

  private toCards(data: any): any[] {
    const cards: any[] = [];
    const seen = new Set<string>();
    for (const story of data.stories || []) {
      if (!story || !story.id || !story.title) continue;
      const id = String(story.id);
      if (seen.has(id)) continue;
      seen.add(id);
      cards.push({
        name: String(story.title).trim(),
        path: `story/${id}`,
        cover: story.cover,
      });
    }
    return cards;
  }

  private async fetchCards(
    page: number,
    extra: Record<string, string>,
  ): Promise<any[]> {
    const offset = 50 * (Math.max(1, page) - 1);
    if (offset >= 1500) return [];
    const params = new URLSearchParams({
      limit: '50',
      offset: String(offset),
      language: '20',
      fields: 'stories(id,title,cover)',
      ...extra,
    });
    return this.toCards(await this.fetchJson(`${API}/stories?${params}`));
  }

  async popularNovels(
    page: number,
    options: { filters?: any; showLatestNovels?: boolean },
  ): Promise<any[]> {
    const category = options.filters?.category?.value;
    if (options.showLatestNovels && !category) {
      return this.fetchCards(page, { filter: 'new' });
    }
    const extra: Record<string, string> = { filter: 'hot' };
    if (category) extra.category = category;
    return this.fetchCards(page, extra);
  }

  private normalize(text: string): string {
    let value = String(text || '').toLowerCase();
    if (typeof (value as any).normalize === 'function') {
      value = (value as any)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '');
    }
    return value.replace(/[^a-z0-9]+/g, ' ').trim();
  }

  private scoreStory(
    story: any,
    query: string,
    tokens: string[],
  ): { score: number; matched: number } {
    const title = this.normalize(story.title);
    const titleWords = title ? title.split(' ') : [];
    const tags = (story.tags || []).map((tag: string) => this.normalize(tag));
    const author = this.normalize(story.user?.name || '');
    const description = this.normalize(story.description || '');
    let score = 0;
    if (title === query) score += 1000;
    else if (title.indexOf(query) === 0) score += 700;
    else if (title.indexOf(query) !== -1) score += 600;
    let titleTokens = 0;
    let matched = 0;
    for (const token of tokens) {
      let tokenMatched = false;
      if (titleWords.indexOf(token) !== -1) {
        score += 120;
        titleTokens += 1;
      } else if (title.indexOf(token) !== -1) {
        score += 60;
        titleTokens += 1;
      }
      if (tags.indexOf(token) !== -1) score += 40;
      else if (tags.some((tag: string) => tag.indexOf(token) !== -1)) score += 15;
      if (author && author.indexOf(token) !== -1) score += 40;
      if (token.length >= 4 && description.indexOf(token) !== -1) score += 10;
      tokenMatched =
        title.indexOf(token) !== -1 ||
        tags.some((tag: string) => tag.indexOf(token) !== -1) ||
        (author !== '' && author.indexOf(token) !== -1);
      if (tokenMatched) matched += 1;
    }
    if (tokens.length > 1 && titleTokens === tokens.length) score += 200;
    if (author && author.indexOf(query) !== -1) score += 80;
    if (description && description.indexOf(query) !== -1) score += 50;
    return { score, matched };
  }

  async searchNovels(searchTerm: string, page: number): Promise<any[]> {
    const term = searchTerm.trim();
    if (!term) return [];
    const offset = 50 * (Math.max(1, page) - 1);
    if (offset >= 1500) return [];
    const fields =
      'stories(id,title,cover,description,tags,user(name),language,readCount)';
    const fetchSet = async (indonesianOnly: boolean): Promise<any[]> => {
      const params = new URLSearchParams({
        limit: '50',
        offset: String(offset),
        fields,
        query: term,
      });
      if (indonesianOnly) params.set('language', '20');
      const data = await this.fetchJson(`${API}/stories?${params}`);
      return data.stories || [];
    };
    const settled = await Promise.all([
      fetchSet(true).catch(() => null),
      fetchSet(false).catch(() => null),
    ]);
    if (settled[0] === null && settled[1] === null) {
      // Kedua permintaan gagal: lempar error aslinya lewat percobaan ulang.
      await fetchSet(true);
      return [];
    }
    const query = this.normalize(term);
    const stopwords = [
      'of', 'the', 'a', 'an', 'and', 'or', 'di', 'ke', 'dari', 'dan',
      'yang', 'ini', 'itu',
    ];
    let tokens = query.split(' ').filter((token) => token.length >= 2);
    const meaningful = tokens.filter(
      (token) => stopwords.indexOf(token) === -1,
    );
    if (meaningful.length) tokens = meaningful;
    if (!tokens.length) tokens = query.split(' ').filter(Boolean);

    const merged = new Map<string, { story: any; indonesian: boolean; order: number }>();
    let order = 0;
    settled.forEach((stories, setIndex) => {
      for (const story of stories || []) {
        if (!story || !story.id || !story.title) continue;
        const id = String(story.id);
        const indonesian =
          setIndex === 0 || story.language?.id === 20;
        const existing = merged.get(id);
        if (existing) {
          existing.indonesian = existing.indonesian || indonesian;
        } else {
          merged.set(id, { story, indonesian, order: order++ });
        }
      }
    });

    const scored: Array<{
      card: any;
      score: number;
      matched: number;
      order: number;
    }> = [];
    merged.forEach(({ story, indonesian, order: storyOrder }) => {
      const { score: relevance, matched } = this.scoreStory(
        story,
        query,
        tokens,
      );
      if (relevance <= 0) return;
      const popularity = Math.min(
        20,
        Math.log10(Math.max(1, Number(story.readCount) || 1)),
      );
      scored.push({
        card: {
          name: String(story.title).trim(),
          path: `story/${String(story.id)}`,
          cover: story.cover,
        },
        score: relevance + (indonesian ? 30 : 0) + popularity,
        matched,
        order: storyOrder,
      });
    });
    // Bila ada hasil yang cocok semua kata kunci, buang yang cuma cocok
    // sebagian (sumber utama hasil "aneh" dari API Wattpad).
    const complete =
      tokens.length > 1
        ? scored.filter((entry) => entry.matched === tokens.length)
        : scored;
    const results = complete.length ? complete : scored;
    results.sort((a, b) => b.score - a.score || a.order - b.order);
    return results.slice(0, 50).map((entry) => entry.card);
  }

  private storyId(path: string): number | undefined {
    const match = path.match(/story\/(\d+)/) || path.match(/\/(\d{4,})/);
    return match ? Number(match[1]) : undefined;
  }

  async parseNovel(path: string): Promise<any> {
    const id = this.storyId(path);
    if (!id) {
      throw createPluginError(PluginError.NovelNotFound, { url: path });
    }
    const url = `${API}/stories/${id}`;
    const res = await fetchApi(url, { headers: { Accept: 'application/json' } });
    const text = await res.text();
    if (res.status === 400 || res.status === 404) {
      throw createPluginError(PluginError.NovelNotFound, {
        status: res.status,
        url: `${SITE}/story/${id}`,
      });
    }
    assertNoChallenge(text, url, res.url);
    checkResponse(res);
    let story: any;
    try {
      story = JSON.parse(text);
    } catch {
      throw createPluginError(PluginError.InvalidResponse, { url });
    }
    const chapters = (story.parts || [])
      .filter((part: any) => part.id && !part.draft)
      .map((part: any, index: number) => ({
        name: part.title?.trim() || `Bagian ${index + 1}`,
        path: String(part.id),
        chapterNumber: index + 1,
        releaseTime: (part.createDate || part.modifyDate)?.slice(0, 10),
      }));
    return {
      path: `story/${id}`,
      name: String(story.title).trim(),
      cover: story.cover,
      author: story.user?.name,
      summary: story.description?.trim() || undefined,
      genres: (story.tags || []).slice(0, 10).join(', ') || undefined,
      status: story.completed ? NovelStatus.Completed : NovelStatus.Ongoing,
      chapters,
    };
  }

  async parseChapter(path: string): Promise<string> {
    const id = path.match(/(\d+)/)?.[1];
    if (!id) {
      throw createPluginError(PluginError.ChapterNotFound, { url: path });
    }
    const url = `${SITE}/apiv2/storytext?id=${id}`;
    const res = await fetchApi(url);
    const text = await res.text();
    assertNoChallenge(text, url, res.url);
    checkResponse(res, { notFoundCode: PluginError.ChapterNotFound });
    if (!text.trim().startsWith('<')) {
      throw createPluginError(PluginError.ChapterNotFound, {
        status: res.status,
        url,
      });
    }
    const html = sanitizeHtml(text, { baseUrl: `${SITE}/${id}` });
    if (!html) {
      throw createPluginError(PluginError.EmptyContent, { url: path });
    }
    return html;
  }
}

export default new WattpadPlugin();
