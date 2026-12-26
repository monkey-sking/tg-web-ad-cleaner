// ==UserScript==
// @name         Telegram Web 智能去广告（官方赞助 + 非官方软广防误杀）
// @namespace    https://github.com/monkey-sking/tg-web-ad-cleaner
// @version      1.0.1
// @description  同时支持 Telegram Web A (/a/) 与 Web K (/k/)：隐藏官方赞助广告、折叠频道非官方硬广/软广/置顶广告，内置签名尾巴剥离与多特征组合防误杀机制，支持自定义关键词与频道白名单。
// @author       RunKing
// @homepageURL  https://github.com/monkey-sking/tg-web-ad-cleaner
// @supportURL   https://github.com/monkey-sking/tg-web-ad-cleaner/issues
// @updateURL    https://raw.githubusercontent.com/monkey-sking/tg-web-ad-cleaner/main/tg-web-ad-cleaner.user.js
// @downloadURL  https://raw.githubusercontent.com/monkey-sking/tg-web-ad-cleaner/main/tg-web-ad-cleaner.user.js
// @match        https://web.telegram.org/a/*
// @match        https://web.telegram.org/k/*
// @match        https://web.telegram.org/
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  "use strict";

  const STORAGE_KEY = "tgac_config_v1";
  const VERSION = "1.0.1";

  // =========================================================================
  // 1. Default Configuration & Layered Rules (Tested on Real CN TG Channels)
  // =========================================================================

  const DEFAULT_CONFIG = {
    enabled: true,
    hideOfficialSponsored: true,
    foldUnofficialAds: true,
    foldPinnedAds: true,
    channelsOnly: true, // Never filter personal DMs or Saved Messages
    customKeywords: [], // User-added keywords or /regex/
    whitelistKeywords: [], // Messages containing these are never folded
    whitelistedPeers: [], // Array of { id, title }
  };

  // Recurring channel footer lines stripped BEFORE ad matching to prevent false positives
  // (e.g. "频道名｜海外云服务器", "合集 群组 恰饭 联系推广", "合作&推广：@example", "商务")
  const FOOTER_LINE_RE =
    /(合集\s+群组|恰饭\s+联系推广|恰饭推荐|合作&推广|合作联系|商务合作|投稿机器人|^[^\n]{1,16}[｜|]\s*海外云服务器$|承接频道\/群广告|^[\s📢🎈🪬🗒👥📝📌🔗]*((频道|群组|投稿|商务|推特|合作|标签|来源频道)\s*[:：]?(\s|$)))/i;

  // Tier 1: High-confidence single-hit rules (applied AFTER stripping channel footers)
  const HARD_RULES = [
    {
      name: "显式广告标签",
      re: /(?:^|[\s\u00A0])#(?:ad|ads|广告|推广|赞助|恰饭|广子|aff)(?=[\s\u00A0]|$)/i,
    },
    {
      name: "广告展示区",
      re: /广告展示区/,
    },
    {
      name: "菠菜/灰产引流",
      re: /(真人.{0,6}电子.{0,6}彩票|官方飞投|USDT娱乐平台|娱乐平台.{0,20}捕鱼|电子\|棋牌\|捕鱼|百家乐起步返水)/i,
    },
    {
      name: "红包/返利短链",
      re: /(shrtm\.nu|u\.jd\.com|s\.click\.taobao|领今日.{0,8}红包|支付宝.{0,8}消费红包)/i,
    },
    {
      name: "机场返佣/一元机场",
      re: /(循环返佣|诚招分站代理|一元机场|1元100G|性价比机场|晚高峰[48]K|三网优化.{0,30}倍率)/i,
    },
  ];

  // Tier 2: Multi-signal combo scoring (threshold >= 3) to catch untagged ads without killing normal posts
  const COMBO_RULES = [
    {
      weight: 2,
      name: "VPN/加速器推广",
      re: /((?:永久)?免费\s*(?:VPN|加速器)|极速加速器|科学上网|翻墙软件|梯子推荐|免费节点)/i,
    },
    {
      weight: 2,
      name: "机场/节点营销",
      re: /(机场|倍率\s*\d|低倍率|专线级体验|不限时间不限流量|防墙加密|Xboard|V2Board|SSPanel|一键出包|定制你的专属品牌)/i,
    },
    {
      weight: 2,
      name: "强推广CTA",
      re: /(立即点击注册|直达下载|优惠购买|点击购买|强烈推荐购买|新用户注册另得|首充额外赠送|限时\s*\d\s*折起)/,
    },
    {
      weight: 2,
      name: "AI/U卡/代充营销",
      re: /(破甲\s*AI|破甲视频|无审查版模型|渗透\s*API|正规代充|稳定续费|刷卡返现|U\s*卡.{0,12}返现)/i,
    },
    {
      weight: 1,
      name: "推广/邀请链接",
      re: /(invite_code=|\?invite=|utm_source=promo|register\?code=|\/promotion\/|gift-promotion)/i,
    },
    {
      weight: 1,
      name: "营销话术",
      re: /(七大核心优势|加量不加价|低到离谱的价格|告别广告轰炸|无需看广告|全网最低价|五端全覆盖)/,
    },
  ];

  // Protects legitimate OSS shares, App Store freebies, and factual security news
  const SAFE_DAMPEN_RE =
    /(#应用限免|github\.com\/|apps\.apple\.com\/|来源：|声明称|发布声明|安全通知|已验证账户)/i;

  // =========================================================================
  // 2. Pure Classification Engine (Exported for Node.js Automated Backtest)
  // =========================================================================

  const TEXT_SKIP_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "SVG",
    "CANVAS",
  ]);
  const TEXT_BLOCK_TAGS = new Set([
    "DIV",
    "P",
    "LI",
    "UL",
    "OL",
    "BLOCKQUOTE",
    "PRE",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "SECTION",
    "ARTICLE",
    "HEADER",
    "FOOTER",
    "TR",
    "DD",
    "DT",
  ]);

  function hasClass(el, name) {
    return Boolean(el && el.classList && el.classList.contains(name));
  }

  function shouldSkipTextElement(el) {
    const tag = el.tagName ? String(el.tagName).toUpperCase() : "";
    if (TEXT_SKIP_TAGS.has(tag)) return true;
    if (
      hasClass(el, "tgac-fold-bar") ||
      hasClass(el, "tgac-pinned-bar") ||
      hasClass(el, "MessageMeta") ||
      hasClass(el, "Reactions") ||
      hasClass(el, "reactions") ||
      hasClass(el, "message-views") ||
      hasClass(el, "message-time") ||
      (tag === "SPAN" && hasClass(el, "time"))
    ) {
      return true;
    }
    if (hasClass(el, "Transition_slide") && !hasClass(el, "Transition_slide-active")) {
      return true;
    }
    return false;
  }

  function isInlineWidgetElement(el) {
    return (
      hasClass(el, "custom-emoji") ||
      hasClass(el, "emoji") ||
      hasClass(el, "sticker")
    );
  }

  // Layout-independent DOM text extraction: returns identical line-broken text
  // whether the container is visible or hidden via display:none (unlike innerText,
  // which degrades to textContent and drops <br> line breaks when display:none).
  function extractReadableText(root) {
    if (!root) return "";
    const chunks = [];
    const pushSpaceIfNeeded = () => {
      if (chunks.length === 0) return;
      const last = chunks[chunks.length - 1];
      if (last && !/[\s\u00A0]$/.test(last)) {
        chunks.push(" ");
      }
    };
    const pushNewlineIfNeeded = () => {
      if (chunks.length === 0) return;
      const last = chunks[chunks.length - 1];
      if (last && !last.endsWith("\n")) {
        chunks.push("\n");
      }
    };

    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) {
        if (node.nodeValue) chunks.push(node.nodeValue);
        return;
      }
      if (node.nodeType !== 1) return;
      if (shouldSkipTextElement(node)) return;

      const tag = node.tagName ? String(node.tagName).toUpperCase() : "";
      if (tag === "BR") {
        chunks.push("\n");
        return;
      }

      if (isInlineWidgetElement(node)) {
        const beforeLen = chunks.length;
        const children = node.childNodes || [];
        for (let i = 0; i < children.length; i++) {
          walk(children[i]);
        }
        if (chunks.length === beforeLen) {
          pushSpaceIfNeeded();
        }
        return;
      }

      const isBlock = TEXT_BLOCK_TAGS.has(tag);
      if (isBlock) pushNewlineIfNeeded();
      const children = node.childNodes || [];
      for (let i = 0; i < children.length; i++) {
        walk(children[i]);
      }
      if (isBlock) pushNewlineIfNeeded();
    }

    walk(root);
    return chunks
      .join("")
      .replace(/\r\n?/g, "\n")
      .replace(/\u00A0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function stripChannelFooter(text) {
    if (!text) return "";
    const kept = [];
    const lines = text.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.length <= 50 && FOOTER_LINE_RE.test(line)) continue;
      kept.push(line);
    }
    return kept.join("\n");
  }

  function compileUserPattern(raw) {
    const s = String(raw || "").trim();
    if (!s) return null;
    if (s.length >= 2 && s.startsWith("/") && s.lastIndexOf("/") > 0) {
      const last = s.lastIndexOf("/");
      const pattern = s.slice(1, last);
      const flags = s.slice(last + 1) || "i";
      try {
        return { label: s, re: new RegExp(pattern, flags) };
      } catch {
        // fallback to literal substring
      }
    }
    const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return { label: s, re: new RegExp(escaped, "i") };
  }

  function classifyMessage(text, links = [], config = DEFAULT_CONFIG) {
    const rawText = String(text || "");
    const linkList = Array.isArray(links) ? links.filter(Boolean) : [];
    const body = stripChannelFooter(rawText);
    const full = body + (linkList.length ? "\n" + linkList.join(" ") : "");

    // 1. User whitelist keywords always win
    for (const kw of config.whitelistKeywords || []) {
      const compiled = compileUserPattern(kw);
      if (compiled && compiled.re.test(rawText + " " + linkList.join(" "))) {
        return { isAd: false, score: -10, reasons: ["命中白名单词:" + compiled.label] };
      }
    }

    // 2. User custom blacklist keywords (evaluated on footer-stripped body + links)
    for (const kw of config.customKeywords || []) {
      const compiled = compileUserPattern(kw);
      if (compiled && compiled.re.test(full)) {
        return { isAd: true, score: 10, reasons: ["自定义:" + compiled.label] };
      }
    }

    // 3. Tier 1: Hard single-hit rules
    const hardReasons = [];
    for (const rule of HARD_RULES) {
      if (rule.re.test(full)) {
        hardReasons.push(rule.name);
      }
    }
    if (hardReasons.length > 0) {
      return { isAd: true, score: 10, reasons: hardReasons };
    }

    // 4. Tier 2: Combo scoring with safe-content dampener
    let score = 0;
    const comboReasons = [];
    for (const rule of COMBO_RULES) {
      if (rule.re.test(full)) {
        score += rule.weight;
        comboReasons.push(rule.name);
      }
    }
    if (SAFE_DAMPEN_RE.test(full) && score < 4) {
      score -= 2;
    }

    return {
      isAd: score >= 3,
      score,
      reasons: comboReasons,
    };
  }

  function detectIsChannelOrGroup(hash, peerId, hasViews) {
    const h = String(hash || "").split("?")[0].trim();
    const p = String(peerId || "").replace(/^#/, "").trim();
    // Negative numeric ID always represents a channel or group
    if (h.startsWith("#-") || p.startsWith("-")) return true;
    // Positive numeric ID always represents a personal DM or Saved Messages
    // (never treat it as a channel even if a forwarded channel post has a views counter)
    if (/^#\d+$/.test(h) || /^\d+$/.test(p)) return false;
    return Boolean(hasViews);
  }

  // Allow Node.js automated test harness to import the pure classifier directly
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      DEFAULT_CONFIG,
      stripChannelFooter,
      classifyMessage,
      extractReadableText,
      detectIsChannelOrGroup,
    };
    return;
  }

  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }

  // Prevent double-injection if both userscript and extension are installed
  if (window.__TGAC_LOADED__) {
    return;
  }
  window.__TGAC_LOADED__ = true;

  // =========================================================================
  // 3. Config Storage
  // =========================================================================

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_CONFIG };
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_CONFIG,
        ...parsed,
        customKeywords: Array.isArray(parsed.customKeywords) ? parsed.customKeywords : [],
        whitelistKeywords: Array.isArray(parsed.whitelistKeywords) ? parsed.whitelistKeywords : [],
        whitelistedPeers: Array.isArray(parsed.whitelistedPeers) ? parsed.whitelistedPeers : [],
      };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  function saveConfig(cfg) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {
      // ignore quota errors
    }
  }

  let config = loadConfig();
  let currentChatLogs = new Map(); // key -> { id, reasons, preview, el, kind }
  let lastPeerKey = "";
  let domObserver = null;

  // =========================================================================
  // 4. Platform Helpers (Web A /a/ & Web K /k/)
  // =========================================================================

  function isWebA() {
    return location.pathname.startsWith("/a");
  }

  function getCurrentPeer() {
    const hash = (location.hash || "").split("?")[0];
    if (isWebA()) {
      const title =
        document.querySelector(".MiddleHeader .fullName, .MiddleHeader .title")?.textContent?.trim() ||
        "";
      const isChannelOrGroup = detectIsChannelOrGroup(
        hash,
        "",
        Boolean(document.querySelector(".Message.has-views"))
      );
      return { id: hash || "unknown", title, isChannelOrGroup };
    }
    // Web K
    const activeChat = document.querySelector(".chat.active");
    const peerId = activeChat?.getAttribute("data-peer-id") || hash.replace(/^#/, "");
    const title =
      document.querySelector(".chat.active .top .peer-title, .chat-info .peer-title")?.textContent?.trim() ||
      "";
    const isChannelOrGroup = detectIsChannelOrGroup(
      hash,
      peerId,
      Boolean(document.querySelector(".chat.active .bubble .views"))
    );
    return { id: peerId ? "#" + String(peerId).replace(/^#/, "") : hash || "unknown", title, isChannelOrGroup };
  }

  function isPeerWhitelisted(peerId) {
    return config.whitelistedPeers.some((p) => p.id === peerId);
  }

  function makePreview(text) {
    const body = stripChannelFooter(text).replace(/\s+/g, " ").trim();
    if (!body) return "广告内容";
    const chars = [...body];
    return chars.length > 36 ? chars.slice(0, 36).join("") + "…" : body;
  }

  function quickSig(prefix, text) {
    const len = text.length;
    const head = text.slice(0, 48);
    const tail = text.slice(-24);
    return `${prefix}|${len}|${head}|${tail}`;
  }

  // =========================================================================
  // 5. Styles (Light & Dark Theme Aware for Both Web A and Web K)
  // =========================================================================

  const STYLE_ID = "tgac-injected-style";

  function injectStyles() {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(style);
    }

    const officialCss =
      config.enabled && config.hideOfficialSponsored
        ? `
      .SponsoredMessage,
      .search-result:has(.search-sponsored-badge),
      .bubble.is-sponsored,
      .pinned-sponsored {
        display: none !important;
      }
    `
        : "";

    style.textContent = `
      ${officialCss}

      /* Web A folded message: use data attributes so Teact className updates never unfold it */
      .Message[data-tgac-folded="1"]:not([data-tgac-expanded="1"]) > :not(.tgac-fold-bar):not(.bottom-marker) {
        display: none !important;
      }
      .Message[data-tgac-folded="1"][data-tgac-expanded="1"] {
        flex-wrap: wrap !important;
      }
      .Message[data-tgac-folded="1"][data-tgac-expanded="1"] > .tgac-fold-bar {
        order: -1;
        flex: 0 0 100%;
        max-width: 100%;
        margin: 4px 0 6px;
        box-sizing: border-box;
      }
      /* Web K folded bubble */
      .bubble[data-tgac-folded="1"]:not([data-tgac-expanded="1"]) > :not(.tgac-fold-bar) {
        display: none !important;
      }
      .bubble[data-tgac-folded="1"][data-tgac-expanded="1"] {
        flex-wrap: wrap !important;
      }
      .bubble[data-tgac-folded="1"][data-tgac-expanded="1"] > .tgac-fold-bar {
        order: -1;
        flex: 0 0 100%;
        max-width: 100%;
        margin: 4px 0 6px;
        box-sizing: border-box;
      }

      /* Folded message bar */
      .tgac-fold-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        box-sizing: border-box;
        margin: 4px auto;
        padding: 5px 10px;
        max-width: min(30rem, calc(100% - 1rem));
        border-radius: 10px;
        background: var(--color-background-secondary, var(--surface-color, rgba(128, 128, 128, 0.14)));
        border: 1px dashed var(--color-borders, var(--border-color, rgba(128, 128, 128, 0.35)));
        color: var(--color-text-secondary, var(--secondary-text-color, #707579));
        font-size: 12px;
        line-height: 1.4;
        cursor: pointer;
        user-select: none;
        transition: opacity 0.15s ease;
      }
      .tgac-fold-bar:hover {
        opacity: 0.92;
      }
      .tgac-fold-info {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        overflow: hidden;
      }
      .tgac-fold-tag {
        flex-shrink: 0;
        padding: 1px 6px;
        border-radius: 999px;
        background: rgba(235, 87, 87, 0.12);
        color: #d94b4b;
        font-weight: 600;
        font-size: 11px;
      }
      .tgac-fold-preview {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        opacity: 0.85;
      }
      .tgac-fold-btn {
        flex-shrink: 0;
        border: none;
        background: transparent;
        color: var(--color-primary, var(--primary-color, #3390ec));
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        padding: 0 2px;
      }

      /* Folded pinned ad bar (Web A & Web K) */
      .HeaderPinnedMessageWrapper[data-tgac-folded="1"]:not([data-tgac-expanded="1"]) > :not(.tgac-pinned-bar),
      .chat-pinned-message[data-tgac-folded="1"]:not([data-tgac-expanded="1"]) > :not(.tgac-pinned-bar) {
        display: none !important;
      }
      .HeaderPinnedMessageWrapper[data-tgac-folded="1"][data-tgac-expanded="1"] > .tgac-pinned-bar,
      .chat-pinned-message[data-tgac-folded="1"][data-tgac-expanded="1"] > .tgac-pinned-bar {
        order: -1;
        width: auto;
        flex-shrink: 0;
        margin-left: 6px;
      }
      .HeaderPinnedMessageWrapper[data-tgac-folded="1"][data-tgac-expanded="1"] > .tgac-pinned-bar .tgac-fold-info,
      .chat-pinned-message[data-tgac-folded="1"][data-tgac-expanded="1"] > .tgac-pinned-bar .tgac-fold-info {
        display: none;
      }
      .tgac-pinned-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 10px;
        width: 100%;
        box-sizing: border-box;
        min-height: 28px;
        border-radius: 8px;
        background: var(--color-background-secondary, var(--surface-color, rgba(128, 128, 128, 0.12)));
        color: var(--color-text-secondary, var(--secondary-text-color, #707579));
        font-size: 12px;
        cursor: pointer;
        user-select: none;
      }

      /* Floating Shield FAB */
      #tgac-fab {
        position: fixed;
        right: 16px;
        bottom: 72px;
        z-index: 9998;
        display: flex;
        align-items: center;
        gap: 5px;
        padding: 6px 10px;
        border-radius: 999px;
        border: 1px solid var(--color-borders, var(--border-color, rgba(128, 128, 128, 0.3)));
        background: var(--color-background, var(--surface-color, #ffffff));
        color: var(--color-text, var(--primary-text-color, #111111));
        box-shadow: 0 3px 12px rgba(0, 0, 0, 0.16);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        opacity: 0.78;
        transition: opacity 0.15s ease, transform 0.15s ease;
      }
      #tgac-fab:hover {
        opacity: 1;
        transform: translateY(-1px);
      }
      #tgac-fab.tgac-off {
        opacity: 0.45;
      }
      #tgac-fab-count {
        min-width: 16px;
        height: 16px;
        padding: 0 4px;
        border-radius: 999px;
        background: var(--color-primary, var(--primary-color, #3390ec));
        color: #fff;
        font-size: 11px;
        line-height: 16px;
        text-align: center;
      }

      /* Settings Panel */
      #tgac-panel {
        position: fixed;
        right: 16px;
        bottom: 116px;
        z-index: 9999;
        width: min(360px, calc(100vw - 32px));
        max-height: min(74vh, 620px);
        overflow-y: auto;
        border-radius: 14px;
        border: 1px solid var(--color-borders, var(--border-color, rgba(128, 128, 128, 0.3)));
        background: var(--color-background, var(--surface-color, #ffffff));
        color: var(--color-text, var(--primary-text-color, #111111));
        box-shadow: 0 12px 36px rgba(0, 0, 0, 0.24);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        padding: 14px;
        display: none;
      }
      #tgac-panel.open {
        display: block;
      }
      .tgac-hd {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 10px;
      }
      .tgac-title {
        font-weight: 700;
        font-size: 14px;
      }
      .tgac-close {
        border: none;
        background: transparent;
        color: var(--color-text-secondary, #707579);
        font-size: 16px;
        cursor: pointer;
        padding: 2px 6px;
      }
      .tgac-sec {
        margin-bottom: 12px;
        padding-bottom: 10px;
        border-bottom: 1px solid var(--color-borders, rgba(128, 128, 128, 0.2));
      }
      .tgac-sec:last-child {
        border-bottom: none;
        margin-bottom: 0;
        padding-bottom: 0;
      }
      .tgac-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px 0;
        gap: 8px;
      }
      .tgac-row label {
        cursor: pointer;
        flex: 1;
      }
      .tgac-label {
        font-size: 12px;
        font-weight: 600;
        color: var(--color-text-secondary, #707579);
        margin-bottom: 4px;
        display: block;
      }
      .tgac-textarea {
        width: 100%;
        min-height: 54px;
        box-sizing: border-box;
        padding: 6px 8px;
        border-radius: 8px;
        border: 1px solid var(--color-borders, rgba(128, 128, 128, 0.35));
        background: var(--color-background-secondary, rgba(128, 128, 128, 0.08));
        color: inherit;
        font-size: 12px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        resize: vertical;
      }
      .tgac-btn {
        padding: 6px 10px;
        border-radius: 8px;
        border: 1px solid var(--color-borders, rgba(128, 128, 128, 0.35));
        background: var(--color-background-secondary, rgba(128, 128, 128, 0.1));
        color: inherit;
        font-size: 12px;
        cursor: pointer;
      }
      .tgac-btn.primary {
        background: var(--color-primary, #3390ec);
        border-color: transparent;
        color: #fff;
        font-weight: 600;
      }
      .tgac-log-list {
        max-height: 150px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .tgac-log-item {
        padding: 5px 7px;
        border-radius: 6px;
        background: var(--color-background-secondary, rgba(128, 128, 128, 0.08));
        font-size: 11.5px;
        line-height: 1.35;
      }
      .tgac-log-reason {
        color: #d94b4b;
        font-weight: 600;
      }
    `;
  }

  // =========================================================================
  // 6. DOM Folding & Unfolding
  // =========================================================================

  function unfoldMessage(el) {
    delete el.dataset.tgacFolded;
    delete el.dataset.tgacExpanded;
    el.classList.remove("tgac-ad-folded", "tgac-ad-expanded");
    const bar = el.querySelector(":scope > .tgac-fold-bar");
    if (bar) bar.remove();
  }

  function foldMessage(el, result, rawText, msgId) {
    let bar = el.querySelector(":scope > .tgac-fold-bar");
    const reasonText = result.reasons.slice(0, 2).join(" / ");
    const preview = makePreview(rawText);

    if (!bar) {
      bar = document.createElement("div");
      bar.className = "tgac-fold-bar";
      bar.innerHTML =
        '<div class="tgac-fold-info">' +
        '<span class="tgac-fold-tag"></span>' +
        '<span class="tgac-fold-preview"></span>' +
        "</div>" +
        '<button type="button" class="tgac-fold-btn">展开</button>';

      bar.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const expanded = el.dataset.tgacExpanded !== "1";
        if (expanded) {
          el.dataset.tgacExpanded = "1";
          el.classList.add("tgac-ad-expanded");
        } else {
          delete el.dataset.tgacExpanded;
          el.classList.remove("tgac-ad-expanded");
        }
        const btn = bar.querySelector(".tgac-fold-btn");
        if (btn) btn.textContent = expanded ? "收起" : "展开";
      });
      // Append instead of prepend so host virtual-DOM child indices stay intact
      el.append(bar);
    }

    const tagEl = bar.querySelector(".tgac-fold-tag");
    const prevEl = bar.querySelector(".tgac-fold-preview");
    const btnEl = bar.querySelector(".tgac-fold-btn");
    const isExpanded = el.dataset.tgacExpanded === "1";
    const nextTag = "广告 · " + reasonText;
    const nextBtn = isExpanded ? "收起" : "展开";
    if (tagEl && tagEl.textContent !== nextTag) tagEl.textContent = nextTag;
    if (prevEl && prevEl.textContent !== preview) prevEl.textContent = preview;
    if (btnEl && btnEl.textContent !== nextBtn) btnEl.textContent = nextBtn;

    if (el.dataset.tgacFolded !== "1") el.dataset.tgacFolded = "1";
    if (!el.classList.contains("tgac-ad-folded")) el.classList.add("tgac-ad-folded");
    currentChatLogs.set("msg:" + msgId, {
      id: msgId,
      kind: "消息",
      reasons: result.reasons,
      preview,
    });
  }

  function unfoldPinned(el) {
    delete el.dataset.tgacFolded;
    delete el.dataset.tgacExpanded;
    el.classList.remove("tgac-pinned-folded", "tgac-pinned-expanded");
    const bar = el.querySelector(":scope > .tgac-pinned-bar");
    if (bar) bar.remove();
  }

  function foldPinned(el, result, rawText) {
    let bar = el.querySelector(":scope > .tgac-pinned-bar");
    const reasonText = result.reasons.slice(0, 2).join(" / ");
    const preview = makePreview(rawText.replace(/^Pinned message(?:\s*#\d+)?\s*/i, ""));

    if (!bar) {
      bar = document.createElement("div");
      bar.className = "tgac-pinned-bar";
      bar.innerHTML =
        '<div class="tgac-fold-info">' +
        '<span class="tgac-fold-tag"></span>' +
        '<span class="tgac-fold-preview"></span>' +
        "</div>" +
        '<button type="button" class="tgac-fold-btn">展开置顶</button>';

      bar.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const expanded = el.dataset.tgacExpanded !== "1";
        if (expanded) {
          el.dataset.tgacExpanded = "1";
          el.classList.add("tgac-pinned-expanded");
        } else {
          delete el.dataset.tgacExpanded;
          el.classList.remove("tgac-pinned-expanded");
        }
        const btn = bar.querySelector(".tgac-fold-btn");
        if (btn) btn.textContent = expanded ? "收起置顶" : "展开置顶";
      });
      // Append instead of prepend so host virtual-DOM child indices stay intact
      el.append(bar);
    }

    const tagEl = bar.querySelector(".tgac-fold-tag");
    const prevEl = bar.querySelector(".tgac-fold-preview");
    const btnEl = bar.querySelector(".tgac-fold-btn");
    const isExpanded = el.dataset.tgacExpanded === "1";
    const nextTag = "置顶广告 · " + reasonText;
    const nextBtn = isExpanded ? "收起置顶" : "展开置顶";
    if (tagEl && tagEl.textContent !== nextTag) tagEl.textContent = nextTag;
    if (prevEl && prevEl.textContent !== preview) prevEl.textContent = preview;
    if (btnEl && btnEl.textContent !== nextBtn) btnEl.textContent = nextBtn;

    if (el.dataset.tgacFolded !== "1") el.dataset.tgacFolded = "1";
    if (!el.classList.contains("tgac-pinned-folded")) el.classList.add("tgac-pinned-folded");
    currentChatLogs.set("pinned", {
      id: "pinned",
      kind: "置顶",
      reasons: result.reasons,
      preview,
    });
  }

  // =========================================================================
  // 7. Scanner Loop (Debounced MutationObserver + Route Change Detection)
  // =========================================================================

  function extractMessageData(el) {
    if (isWebA()) {
      const id = el.getAttribute("data-message-id") || el.id || "";
      const textNode = el.querySelector(".text-content") || el.querySelector(".message-content");
      const text = extractReadableText(textNode);
      const links = [...el.querySelectorAll("a[href]")]
        .filter((a) => !a.closest(".tgac-fold-bar"))
        .map((a) => a.getAttribute("href"))
        .filter((h) => h && h.startsWith("http"));
      return { id, text, links };
    }
    // Web K
    const id = el.getAttribute("data-mid") || "";
    const textNode = el.querySelector(".message");
    const text = extractReadableText(textNode);
    const links = [...el.querySelectorAll(".message a[href]")]
      .filter((a) => !a.closest(".tgac-fold-bar"))
      .map((a) => a.getAttribute("href"))
      .filter((h) => h && h.startsWith("http"));
    return { id, text, links };
  }

  function scanAll(force = false) {
    const peer = getCurrentPeer();
    if (peer.id !== lastPeerKey) {
      lastPeerKey = peer.id;
      currentChatLogs.clear();
      force = true;
    }

    const activeForPeer =
      config.enabled &&
      (!config.channelsOnly || peer.isChannelOrGroup) &&
      !isPeerWhitelisted(peer.id);

    // 1. Scan messages (exclude official SponsoredMessage / is-sponsored already handled by CSS)
    const msgSelector = isWebA()
      ? ".Message:not(.SponsoredMessage)"
      : ".chat.active .bubble:not(.is-date):not(.is-sponsored)";
    const msgEls = document.querySelectorAll(msgSelector);

    if (!activeForPeer || !config.foldUnofficialAds) {
      for (const el of msgEls) {
        if (el.dataset.tgacFolded === "1" || el.classList.contains("tgac-ad-folded")) {
          unfoldMessage(el);
        }
        delete el.dataset.tgacSig;
        delete el.dataset.tgacAd;
      }
      for (const key of [...currentChatLogs.keys()]) {
        if (key.startsWith("msg:")) currentChatLogs.delete(key);
      }
    } else {
      for (const el of msgEls) {
        const { id, text, links } = extractMessageData(el);
        if (!text && !links.length) {
          if (el.dataset.tgacFolded === "1" || el.classList.contains("tgac-ad-folded")) {
            unfoldMessage(el);
          }
          delete el.dataset.tgacSig;
          delete el.dataset.tgacAd;
          if (id) currentChatLogs.delete("msg:" + id);
          continue;
        }
        const sig = quickSig(id, text + "|" + links.join(","));
        if (!force && el.dataset.tgacSig === sig) {
          const expectedAd = el.dataset.tgacAd === "1";
          const isFolded = el.dataset.tgacFolded === "1";
          const hasBar = Boolean(el.querySelector(":scope > .tgac-fold-bar"));
          if (expectedAd === isFolded && (!expectedAd || hasBar)) {
            continue;
          }
        }
        el.dataset.tgacSig = sig;

        const res = classifyMessage(text, links, config);
        el.dataset.tgacAd = res.isAd ? "1" : "0";
        if (res.isAd) {
          foldMessage(el, res, text, id || sig);
        } else {
          if (el.dataset.tgacFolded === "1" || el.classList.contains("tgac-ad-folded")) {
            unfoldMessage(el);
          }
          currentChatLogs.delete("msg:" + (id || sig));
        }
      }
    }

    // 2. Scan pinned bar
    const pinnedEl = document.querySelector(
      isWebA() ? ".HeaderPinnedMessageWrapper" : ".chat.active .chat-pinned-message"
    );
    if (pinnedEl) {
      if (!activeForPeer || !config.foldPinnedAds) {
        if (pinnedEl.dataset.tgacFolded === "1" || pinnedEl.classList.contains("tgac-pinned-folded")) {
          unfoldPinned(pinnedEl);
        }
        delete pinnedEl.dataset.tgacSig;
        delete pinnedEl.dataset.tgacAd;
        currentChatLogs.delete("pinned");
      } else {
        const parts = extractReadableText(pinnedEl);
        const sig = quickSig(peer.id, parts);
        const sigMatch = !force && pinnedEl.dataset.tgacSig === sig;
        const expectedAd = pinnedEl.dataset.tgacAd === "1";
        const isFolded = pinnedEl.dataset.tgacFolded === "1";
        const hasBar = Boolean(pinnedEl.querySelector(":scope > .tgac-pinned-bar"));
        if (!sigMatch || expectedAd !== isFolded || (expectedAd && !hasBar)) {
          pinnedEl.dataset.tgacSig = sig;
          const res = classifyMessage(parts, [], config);
          pinnedEl.dataset.tgacAd = res.isAd ? "1" : "0";
          if (res.isAd) {
            foldPinned(pinnedEl, res, parts);
          } else {
            if (pinnedEl.dataset.tgacFolded === "1" || pinnedEl.classList.contains("tgac-pinned-folded")) {
              unfoldPinned(pinnedEl);
            }
            currentChatLogs.delete("pinned");
          }
        }
      }
    } else {
      currentChatLogs.delete("pinned");
    }

    updateFabBadge();
    // Discard DOM mutations synchronously triggered by our own fold/unfold/badge updates
    if (domObserver) {
      domObserver.takeRecords();
    }
  }

  let scanTimer = null;
  function scheduleScan(force = false) {
    if (force) {
      clearTimeout(scanTimer);
      scanAll(true);
      return;
    }
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanAll(false);
    }, 140);
  }

  // =========================================================================
  // 8. Floating Control Button & Settings Panel
  // =========================================================================

  function updateFabBadge() {
    const fab = document.getElementById("tgac-fab");
    const countEl = document.getElementById("tgac-fab-count");
    if (!fab || !countEl) return;
    const isOff = !config.enabled;
    if (fab.classList.contains("tgac-off") !== isOff) {
      fab.classList.toggle("tgac-off", isOff);
    }
    const nextCount = String(currentChatLogs.size);
    if (countEl.textContent !== nextCount) {
      countEl.textContent = nextCount;
    }
  }

  function renderPanelBody() {
    const panel = document.getElementById("tgac-panel");
    if (!panel) return;
    const peer = getCurrentPeer();
    const whitelisted = isPeerWhitelisted(peer.id);

    const logsHtml =
      currentChatLogs.size === 0
        ? '<div class="tgac-log-item" style="opacity:0.7">当前会话暂无折叠记录</div>'
        : [...currentChatLogs.values()]
            .map(
              (item) =>
                `<div class="tgac-log-item"><span class="tgac-log-reason">[${item.kind} · ${escapeHtml(
                  item.reasons.join("/")
                )}]</span> ${escapeHtml(item.preview)}</div>`
            )
            .join("");

    panel.innerHTML = `
      <div class="tgac-hd">
        <span class="tgac-title">🛡️ TG 网页去广告 v${VERSION}</span>
        <button class="tgac-close" id="tgac-close-btn" title="关闭">✕</button>
      </div>

      <div class="tgac-sec">
        <div class="tgac-row">
          <label for="tgac-opt-enabled">启用去广告过滤</label>
          <input type="checkbox" id="tgac-opt-enabled" ${config.enabled ? "checked" : ""}>
        </div>
        <div class="tgac-row">
          <label for="tgac-opt-official">隐藏官方赞助消息 (Sponsored)</label>
          <input type="checkbox" id="tgac-opt-official" ${config.hideOfficialSponsored ? "checked" : ""}>
        </div>
        <div class="tgac-row">
          <label for="tgac-opt-unofficial">折叠频道非官方软广/硬广</label>
          <input type="checkbox" id="tgac-opt-unofficial" ${config.foldUnofficialAds ? "checked" : ""}>
        </div>
        <div class="tgac-row">
          <label for="tgac-opt-pinned">折叠频道顶部广告置顶栏</label>
          <input type="checkbox" id="tgac-opt-pinned" ${config.foldPinnedAds ? "checked" : ""}>
        </div>
        <div class="tgac-row">
          <label for="tgac-opt-chonly">仅在频道/群组生效（跳过私聊）</label>
          <input type="checkbox" id="tgac-opt-chonly" ${config.channelsOnly ? "checked" : ""}>
        </div>
      </div>

      <div class="tgac-sec">
        <div class="tgac-row">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
            当前：<b>${escapeHtml(peer.title || peer.id)}</b>
          </span>
          <button class="tgac-btn" id="tgac-wl-peer-btn">
            ${whitelisted ? "移出白名单" : "此频道加白名单"}
          </button>
        </div>
      </div>

      <div class="tgac-sec">
        <label class="tgac-label" for="tgac-custom-kw">自定义拦截词（每行一个，支持 /正则/）</label>
        <textarea class="tgac-textarea" id="tgac-custom-kw" placeholder="例如：&#10;某机场名&#10;/返利|代充/i">${escapeHtml(
          config.customKeywords.join("\n")
        )}</textarea>
        <label class="tgac-label" for="tgac-wl-kw" style="margin-top:8px;">白名单词（命中永不折叠，每行一个）</label>
        <textarea class="tgac-textarea" id="tgac-wl-kw" placeholder="例如：&#10;开源发布">${escapeHtml(
          config.whitelistKeywords.join("\n")
        )}</textarea>
        <div style="margin-top:8px;display:flex;justify-content:flex-end;gap:8px;">
          <button class="tgac-btn primary" id="tgac-save-kw">保存并立即重扫</button>
        </div>
      </div>

      <div class="tgac-sec">
        <span class="tgac-label">本会话已折叠 (${currentChatLogs.size})</span>
        <div class="tgac-log-list">${logsHtml}</div>
      </div>
    `;

    panel.querySelector("#tgac-close-btn")?.addEventListener("click", () => {
      panel.classList.remove("open");
    });

    const bindToggle = (id, key) => {
      panel.querySelector("#" + id)?.addEventListener("change", (e) => {
        config[key] = Boolean(e.target.checked);
        saveConfig(config);
        injectStyles();
        scheduleScan(true);
        renderPanelBody();
      });
    };
    bindToggle("tgac-opt-enabled", "enabled");
    bindToggle("tgac-opt-official", "hideOfficialSponsored");
    bindToggle("tgac-opt-unofficial", "foldUnofficialAds");
    bindToggle("tgac-opt-pinned", "foldPinnedAds");
    bindToggle("tgac-opt-chonly", "channelsOnly");

    panel.querySelector("#tgac-wl-peer-btn")?.addEventListener("click", () => {
      const p = getCurrentPeer();
      if (!p.id || p.id === "unknown") return;
      if (isPeerWhitelisted(p.id)) {
        config.whitelistedPeers = config.whitelistedPeers.filter((x) => x.id !== p.id);
      } else {
        config.whitelistedPeers.push({ id: p.id, title: p.title || p.id });
      }
      saveConfig(config);
      scheduleScan(true);
      renderPanelBody();
    });

    panel.querySelector("#tgac-save-kw")?.addEventListener("click", () => {
      const ck = (panel.querySelector("#tgac-custom-kw")?.value || "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const wk = (panel.querySelector("#tgac-wl-kw")?.value || "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      config.customKeywords = ck;
      config.whitelistKeywords = wk;
      saveConfig(config);
      scheduleScan(true);
      renderPanelBody();
    });
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function mountUI() {
    if (!document.getElementById("tgac-fab")) {
      const fab = document.createElement("button");
      fab.id = "tgac-fab";
      fab.type = "button";
      fab.title = "Telegram 网页去广告设置";
      fab.innerHTML = '<span>🛡️</span><span id="tgac-fab-count">0</span>';
      fab.addEventListener("click", () => {
        const panel = document.getElementById("tgac-panel");
        if (!panel) return;
        const willOpen = !panel.classList.contains("open");
        if (willOpen) renderPanelBody();
        panel.classList.toggle("open", willOpen);
      });
      document.body.appendChild(fab);
    }

    if (!document.getElementById("tgac-panel")) {
      const panel = document.createElement("div");
      panel.id = "tgac-panel";
      document.body.appendChild(panel);
    }
  }

  // =========================================================================
  // 9. Bootstrap
  // =========================================================================

  function isInternalNode(node) {
    const el = node instanceof Element ? node : node?.parentElement;
    if (!el) return false;
    return Boolean(
      el.id === "tgac-fab" ||
        el.id === "tgac-panel" ||
        el.id === STYLE_ID ||
        el.classList.contains("tgac-fold-bar") ||
        el.classList.contains("tgac-pinned-bar") ||
        el.closest("#tgac-fab, #tgac-panel, .tgac-fold-bar, .tgac-pinned-bar")
    );
  }

  function init() {
    injectStyles();
    mountUI();

    domObserver = new MutationObserver((mutations) => {
      let hasExternalChange = false;
      for (const m of mutations) {
        if (isInternalNode(m.target)) continue;
        const touched = [...m.addedNodes, ...m.removedNodes];
        if (touched.length > 0 && touched.every((n) => isInternalNode(n))) {
          continue;
        }
        hasExternalChange = true;
        break;
      }
      if (hasExternalChange) {
        scheduleScan(false);
      }
    });
    domObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });

    scheduleScan(true);

    window.addEventListener("hashchange", () => {
      scheduleScan(true);
    });

    // Expose debug/inspection handle
    window.__TGAC__ = {
      version: VERSION,
      getConfig: () => ({ ...config }),
      getLogs: () => [...currentChatLogs.values()],
      rescan: () => scheduleScan(true),
      classifyMessage: (text, links) => classifyMessage(text, links, config),
      extractReadableText,
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
