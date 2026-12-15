var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
var wtr_lab_exports = {};
__export(wtr_lab_exports, {
  default: () => wtr_lab_default
});
module.exports = __toCommonJS(wtr_lab_exports);
var import_cheerio = require("cheerio");
var import_fetch = require("@libs/fetch");
var import_filterInputs = require("@libs/filterInputs");
var import_novelStatus = require("@libs/novelStatus");
var import_pluginError = require("@libs/pluginError");
class WtrLabPlugin {
  constructor() {
    __publicField(this, "id", "wtr-lab.id");
    __publicField(this, "name", "WTR-Lab");
    __publicField(this, "icon", "src/id/wtr-lab/icon.png");
    __publicField(this, "site", "https://wtr-lab.com");
    __publicField(this, "version", "1.0.1");
    __publicField(this, "filters", {
      sort: {
        label: "Urutkan",
        value: "view",
        type: import_filterInputs.FilterTypes.Picker,
        options: [
          { label: "Paling dilihat", value: "view" },
          { label: "Terbaru diperbarui", value: "date" },
          { label: "Pembaca terbanyak", value: "reader" },
          { label: "Chapter terbanyak", value: "chapter" },
          { label: "Nama A-Z", value: "name" }
        ]
      },
      status: {
        label: "Status",
        value: "all",
        type: import_filterInputs.FilterTypes.Picker,
        options: [
          { label: "Semua", value: "all" },
          { label: "Ongoing", value: "ongoing" },
          { label: "Completed", value: "completed" }
        ]
      }
    });
    __publicField(this, "resolveUrl", (path, _isNovel) => {
      if (path.startsWith("http")) return path;
      return `${this.site}${path.startsWith("/") ? "" : "/"}${path}`;
    });
  }
  async fetchHtml(url, isSearch = false) {
    const res = await (0, import_fetch.fetchApi)(url);
    (0, import_pluginError.checkResponse)(res, { search: isSearch });
    return await res.text();
  }
  /** Ambil kartu novel dari halaman daftar/pencarian. */
  parseNovelList(body) {
    const $ = (0, import_cheerio.load)(body);
    const novels = [];
    const seen = /* @__PURE__ */ new Set();
    $('a[href*="/novel/"]').each((_, el) => {
      var _a, _b;
      const href = ($(el).attr("href") || "").split("?")[0];
      const match = href.match(/\/novel\/(\d+)\/([^/]+)\/?$/);
      if (!match) return;
      const path = `/id/novel/${match[1]}/${match[2]}`;
      if (seen.has(path)) return;
      const name = ((_a = $(el).attr("title")) == null ? void 0 : _a.trim()) || ((_b = $(el).find("img").attr("alt")) == null ? void 0 : _b.trim()) || $(el).text().trim();
      if (!name || name.length < 2) return;
      seen.add(path);
      const img = $(el).find("img").first().attr("src") || $(el).closest("div").find("img").first().attr("src") || "";
      novels.push({
        name,
        path,
        cover: img.startsWith("http") ? img : img ? `${this.site}${img}` : ""
      });
    });
    return novels;
  }
  async popularNovels(pageNo, {
    showLatestNovels,
    filters
  }) {
    var _a, _b;
    const sort = showLatestNovels ? "date" : ((_a = filters == null ? void 0 : filters.sort) == null ? void 0 : _a.value) || "view";
    const status = ((_b = filters == null ? void 0 : filters.status) == null ? void 0 : _b.value) || "all";
    const url = `${this.site}/id/novel-list?page=${pageNo}&orderBy=${sort}&order=${sort === "name" ? "asc" : "desc"}&status=${status}`;
    return this.parseNovelList(await this.fetchHtml(url));
  }
  async searchNovels(searchTerm, pageNo) {
    const url = `${this.site}/id/novel-list?page=${pageNo}&search=${encodeURIComponent(searchTerm)}`;
    return this.parseNovelList(await this.fetchHtml(url, true));
  }
  async parseNovel(novelPath) {
    var _a, _b, _c;
    const url = this.resolveUrl(novelPath, true);
    const body = await this.fetchHtml(url);
    const $ = (0, import_cheerio.load)(body);
    const name = ((_a = $('meta[property="og:title"]').attr("content")) == null ? void 0 : _a.trim()) || $("h1").first().text().trim() || "Tanpa Judul";
    const cover = ((_b = $('meta[property="og:image"]').attr("content")) == null ? void 0 : _b.trim()) || $("img").first().attr("src") || "";
    const summary = ((_c = $('meta[property="og:description"]').attr("content")) == null ? void 0 : _c.trim()) || "";
    const pageText = $("body").text();
    const statusMatch = pageText.match(/Status[:\s]+(Ongoing|Completed|Hiatus|Dropped)/i);
    const statusText = ((statusMatch == null ? void 0 : statusMatch[1]) || "").toLowerCase();
    const status = statusText === "completed" ? import_novelStatus.NovelStatus.Completed : statusText === "hiatus" ? import_novelStatus.NovelStatus.OnHiatus : import_novelStatus.NovelStatus.Ongoing;
    const countMatch = pageText.match(/Chapters?\s*:?\s*([\d.,]+)/i);
    const total = countMatch ? parseInt(countMatch[1].replace(/[.,]/g, ""), 10) : 0;
    const basePath = novelPath.replace(/\/$/, "");
    const chapters = [];
    for (let i = 1; i <= total; i++) {
      chapters.push({
        name: `Chapter ${i}`,
        path: `${basePath}/chapter-${i}`,
        chapterNumber: i
      });
    }
    return {
      path: novelPath,
      name: name.replace(/\s*-\s*WTR-LAB.*$/i, "").trim(),
      cover: cover.startsWith("http") ? cover : cover ? `${this.site}${cover}` : "",
      author: "",
      summary,
      status,
      genres: "",
      chapters
    };
  }
  async parseChapter(chapterPath) {
    const url = this.resolveUrl(chapterPath, false);
    const body = await this.fetchHtml(url);
    const $ = (0, import_cheerio.load)(body);
    let lines = [];
    const bodyEl = $(".chapter-body").first();
    const scope = bodyEl.length ? bodyEl : $("body");
    scope.find('[data-line], [class*="pr-line-"], p').each((_, el) => {
      const text = $(el).text().trim();
      if (text) lines.push(text);
    });
    lines = lines.filter((line, i) => i === 0 || line !== lines[i - 1]);
    if (!lines.length) {
      throw (0, import_pluginError.createPluginError)(import_pluginError.PluginError.EmptyContent, { url });
    }
    const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return lines.map((line) => `<p>${escape(line)}</p>`).join("\n");
  }
}
var wtr_lab_default = new WtrLabPlugin();
