// 轻量 i18n v3：语义 key 翻译（t/data-i18n）+ 运行时 DOM 翻译（translatePage）。
// - t(key, vars)：按语义 key 查字典，缺失回退 en，再回退 zh，最后回退 key 本身。
// - data-i18n / data-i18n-ph / data-i18n-title：静态元素替换。
// - translatePage()：遍历 DOM 文本节点与 placeholder/title，把中文短语按短语表翻译
//   （用于 app.js 动态渲染内容，无需改源码）。
// - MutationObserver 自动监听整页，渲染后自动翻译（debounce）。
//
// 语言分层：
//   完整包：zh-CN（源语言）、zh-TW（字符转换）、en（1250 条短语，全量英译）
//   核心包：ja / ko / de / fr / es / pt-BR / ru / it / tr
//           —— 骨架 key 全译 + 高频短语母语化，未覆盖长句自动回退英文（不留中文）
// 语言优先级：localStorage['cm_lang'] > navigator.language > 'zh-CN'。切换后整页刷新。
(function () {
  'use strict';
  const STORAGE_KEY = 'cm_lang';
  const SUPPORTED = [
    'zh-CN', 'zh-TW', 'en',
    'ja', 'ko', 'de', 'fr', 'es', 'pt-BR', 'ru', 'it', 'tr',
  ];
  // 浏览器语言 → 支持的语言（前缀匹配；顺序有意义：zh-hant/zh-tw 必须排在 zh 之前）
  const LANG_MATCH = [
    ['zh-tw', 'zh-TW'], ['zh-hk', 'zh-TW'], ['zh-hant', 'zh-TW'], ['zh-mo', 'zh-TW'], ['zh', 'zh-CN'],
    ['ja', 'ja'], ['ko', 'ko'], ['de', 'de'], ['fr', 'fr'], ['es', 'es'],
    ['pt', 'pt-BR'], ['ru', 'ru'], ['it', 'it'], ['tr', 'tr'], ['en', 'en'],
  ];
  // 这些语言保持中文标点观感，不做拉丁化
  const KEEP_CJK_PUNCT = { 'zh-CN': 1, 'zh-TW': 1, ja: 1, ko: 1 };

  const dicts = window.__DICT__ || {};
  let lang = 'zh-CN';
  const listeners = [];
  const sortedCache = Object.create(null);

  // 繁体转换：zh-TW 没有维护整份译文，用 locales/zh-TW.js 的字符对照表运行时转换。
  // 表里没有的字保持原样，不会出现乱码。
  function toTraditional(s) {
    const map = window.__S2T__;
    if (!map) return s;
    return s.replace(/[\u4e00-\u9fff]/g, function (ch) { return map[ch] || ch; });
  }

  function pick() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY) || 'auto';
      if (stored !== 'auto' && SUPPORTED.indexOf(stored) >= 0) return stored;
    } catch (e) { /* ignore */ }
    const nav = (navigator.language || 'zh-CN').toLowerCase();
    for (let i = 0; i < LANG_MATCH.length; i++) {
      if (nav.indexOf(LANG_MATCH[i][0]) === 0) return LANG_MATCH[i][1];
    }
    return 'en';
  }

  function fmt(str, vars) {
    if (!vars) return str;
    return str.replace(/\{(\w+)\}/g, function (m, k) {
      return vars[k] !== undefined ? String(vars[k]) : m;
    });
  }

  // 中文短语 → 目标语言（当前语言短语表优先，缺失用 en 表）
  function phrase(s) {
    if (lang === 'zh-CN') return s;
    if (lang === 'zh-TW') return toTraditional(s);
    const own = (dicts[lang] || {})._phrases || {};
    if (own[s] !== undefined) return own[s];
    const en = (dicts['en'] || {})._phrases || {};
    return en[s] !== undefined ? en[s] : s;
  }

  // 单字安全集合：只在独立 UI 选项语境使用（其余单字一律不参与，防误伤）
  const SAFE_SINGLES = { '弱': 1, '强': 1, '需': 1, '与': 1, '共': 1, '个': 1 };

  function sortedKeysOf(table, tag, minLen) {
    const ck = tag + '@' + (minLen || 2);
    if (sortedCache[ck]) return sortedCache[ck];
    const min = minLen || 2;
    sortedCache[ck] = Object.keys(table)
      .filter(function (k) {
        if (!/[\u4e00-\u9fff]/.test(k)) return false;
        if (k.length >= min) return true;
        return (min === 2 && SAFE_SINGLES[k]) ? true : false;
      })
      .sort(function (a, b) { return b.length - a.length; });
    return sortedCache[ck];
  }

  // 把文本中的中文短语按表替换成占位符（长 key 优先），返回 { out, mine } 供最后统一还原。
  // 为什么不在表内直接还原：日文译文里也含汉字（「インスタンス管理」的「管理」），
  // 提前还原会被英文兜底表当成中文再改一次。
  // 同形词（v === k，如日文「管理」）只保护、不替换，避免被英文表改掉。
  function maskTable(s, table, tag, minLen) {
    if (!table) return { out: s, mine: [] };
    const keys = sortedKeysOf(table, tag, minLen);
    const mine = [];
    let out = s;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = table[k];
      if (out.indexOf(k) < 0) continue;
      out = out.split(k).join('\u0000' + mine.length + '\u0000');
      mine.push(v);
    }
    return { out: out, mine: mine };
  }

  function unmask(s, mine) {
    if (!mine || !mine.length) return s;
    return s.replace(/\u0000(\d+)\u0000/g, function (m, n) {
      const v = mine[Number(n)];
      return v === undefined ? '' : ' ' + v + ' ';
    });
  }

  // 标点本地化：中文标点 → 拉丁标点（日/韩保留原标点）
  function localizePunct(s) {
    if (KEEP_CJK_PUNCT[lang]) {
      return s.replace(/\s{2,}/g, ' ').replace(/\s+([、，。])/g, '$1');
    }
    return s
      .replace(/，/g, ', ')
      .replace(/。/g, '. ')
      .replace(/！/g, '! ')
      .replace(/？/g, '? ')
      .replace(/：/g, ': ')
      .replace(/；/g, '; ')
      .replace(/、/g, ', ')
      .replace(/（/g, ' (')
      .replace(/）/g, ') ')
      .replace(/…/g, '...')
      .replace(/「/g, '"')
      .replace(/」/g, '"')
      .replace(/＝/g, ' = ')
      .replace(/(\d+) 天/g, '$1 day')
      .replace(/\s{2,}/g, ' ')
      .replace(/\s+([,.!?:;)"])/g, '$1')
      .replace(/\(\s+/g, '(');
  }

  function finishText(out) {
    // 拉丁语系：删掉夹在译文里的孤立单字中文（"的""个""时"），中文词保留
    if (!KEEP_CJK_PUNCT[lang]) {
      out = out.replace(/(^|[^\u4e00-\u9fff])([\u4e00-\u9fff])(?=[^\u4e00-\u9fff]|$)/g, '$1 ');
    }
    return localizePunct(out);
  }

  function translateText(s) {
    if (!s || lang === 'zh-CN' || !/[\u4e00-\u9fff]/.test(s)) return s;
    if (lang === 'zh-TW') return toTraditional(s);
    const own = (dicts[lang] || {})._phrases;
    const en = (dicts['en'] || {})._phrases || {};
    const cjk = !!KEEP_CJK_PUNCT[lang];
    const cnTotal = (s.match(/[\u4e00-\u9fff]/g) || []).length;

    // ① 母语短语表优先（同形词一并保护）
    const a = own ? maskTable(s, own, lang, 2) : { out: s, mine: [] };
    const outA = unmask(a.out, a.mine);
    const cnLeft = (outA.match(/[\u4e00-\u9fff]/g) || []).length;
    if (cnLeft === 0) return finishText(outA);

    // ② 长句且母语覆盖不足 → 整句改用英文，避免"外観 Mode"式的中英夹生
    if (cnLeft >= 6 && cnTotal >= 12) {
      const b = maskTable(s, en, 'en', 2);
      const outB = unmask(b.out, b.mine);
      const bLeft = (outB.match(/[\u4e00-\u9fff]/g) || []).length;
      if (bLeft <= cnLeft) return finishText(outB);
    }

    // ③ 残余中文用英文表补齐：日/韩只补 3 字以上片段（保留「管理」这类可读汉字词），
    //    拉丁语系补 2 字以上，尽量不留中文
    const c = maskTable(outA, en, 'en', cjk ? 3 : 2);
    return finishText(unmask(c.out, c.mine));
  }

  // 记下每个文本节点翻译时的源文与语言，防止 MutationObserver 二次翻译已本地化的内容
  const txtCache = typeof WeakMap === 'function' ? new WeakMap() : null;

  let translateTimer = null;
  function translatePage(root) {
    if (lang === 'zh-CN') return;
    const target = root || document.body;
    // 文本节点
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (let i = 0; i < nodes.length; i++) {
      const nd = nodes[i];
      const parent = nd.parentNode;
      if (!parent) continue;
      if (parent.tagName === 'SCRIPT' || parent.tagName === 'STYLE' || parent.tagName === 'TEXTAREA') continue;
      // data-i18n 元素由 applyStatic 用语义 key 精确翻译，这里不插手
      if (parent.nodeType === 1 && parent.closest && parent.closest('[data-i18n]')) continue;
      if (parent.nodeType === 1 && parent.closest && parent.closest('[data-no-i18n]')) continue;
      const rec = txtCache ? txtCache.get(nd) : null;
      if (rec && rec.lang === lang) continue;
      const s = nd.nodeValue;
      if (!s || !/[\u4e00-\u9fff]/.test(s)) continue;
      const t2 = translateText(s);
      if (t2 !== s) nd.nodeValue = t2;
      if (txtCache) txtCache.set(nd, { lang: lang, src: s });
    }
    // placeholder / title
    target.querySelectorAll('[placeholder]').forEach(function (el) {
      if (el.closest('[data-no-i18n]')) return;
      const p = el.getAttribute('placeholder');
      if (p && /[\u4e00-\u9fff]/.test(p)) el.setAttribute('placeholder', translateText(p));
    });
    target.querySelectorAll('[title]').forEach(function (el) {
      if (el.closest('[data-no-i18n]')) return;
      const p = el.getAttribute('title');
      if (p && /[\u4e00-\u9fff]/.test(p)) el.setAttribute('title', translateText(p));
    });
  }

  function scheduleTranslate() {
    if (translateTimer) clearTimeout(translateTimer);
    translateTimer = setTimeout(function () {
      // 动态渲染出来的元素也带着 data-i18n，先把语义 key 重刷一遍，再做短语翻译
      try { i18n.applyStatic(); } catch (e) { /* ignore */ }
      translatePage(document.body);
    }, 100);
  }

  const i18n = {
    get lang() { return lang; },
    get supported() { return SUPPORTED.slice(); },
    // 语言名一律用各自母语书写（设置页下拉直接用，不需要翻译）
    get labels() {
      return {
        auto: 'Follow system', 'zh-CN': '简体中文', 'zh-TW': '繁體中文', en: 'English',
        ja: '日本語', ko: '한국어', de: 'Deutsch', fr: 'Français', es: 'Español',
        'pt-BR': 'Português (Brasil)', ru: 'Русский', it: 'Italiano', tr: 'Türkçe',
      };
    },
    setLang(l, persist) {
      if (l === 'auto') l = pick();
      if (SUPPORTED.indexOf(l) < 0) l = pick();
      lang = l;
      if (persist !== false) {
        try { localStorage.setItem(STORAGE_KEY, lang); } catch (e) { /* ignore */ }
      }
      document.documentElement.lang = lang;
      // 语义 key 的静态元素（侧栏、顶栏、拖拽提示等）立即跟着换
      try { i18n.applyStatic(); } catch (e) { /* ignore */ }
      listeners.forEach(function (fn) { fn(lang); });
      return lang;
    },
    onChanged(fn) { listeners.push(fn); },
    t(key, vars) {
      const d = dicts[lang] || {};
      if (d[key] !== undefined) return fmt(d[key], vars);
      const en = dicts['en'] || {};
      if (en[key] !== undefined) return fmt(en[key], vars);
      const zh = dicts['zh-CN'] || {};
      let fallback = zh[key] !== undefined ? zh[key] : key;
      if (lang === 'zh-TW') fallback = toTraditional(fallback);
      return fmt(fallback, vars);
    },
    phrase: phrase,
    translateText: translateText,
    translatePage: translatePage,
    applyStatic() {
      document.querySelectorAll('[data-i18n]').forEach(function (el) {
        el.textContent = i18n.t(el.getAttribute('data-i18n'));
      });
      document.querySelectorAll('[data-i18n-ph]').forEach(function (el) {
        el.setAttribute('placeholder', i18n.t(el.getAttribute('data-i18n-ph')));
      });
      document.querySelectorAll('[data-i18n-title]').forEach(function (el) {
        el.setAttribute('title', i18n.t(el.getAttribute('data-i18n-title')));
      });
    },
  };

  window.i18n = i18n;
  i18n.setLang(pick(), false);

  // 静态替换 + 内容区自动翻译
  document.addEventListener('DOMContentLoaded', function () {
    i18n.applyStatic();
    i18n.translatePage(document.body);
  });
  // 动态渲染监听：整个 body 子树变化 → debounce 翻译（zh-CN 时立即返回）
  try {
    if ('MutationObserver' in window) {
      const mo = new MutationObserver(function () { scheduleTranslate(); });
      mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    }
  } catch (e) { /* ignore */ }
})();
