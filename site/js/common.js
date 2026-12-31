// 共通部品：画面の枠（サイドバー・タブ・検索・フッター）と Markdown の描画
// 依存: config.js, rules.js, vendor/marked.umd.js, vendor/purify.min.js
(function () {
  'use strict';

  var cfg = window.WIKI_CONFIG;
  var Rules = window.WikiRules;
  var Wiki = {};

  // ---------------------------------------------------------------------------
  // 小さな道具
  // ---------------------------------------------------------------------------

  /** 要素を作る。attrs の on〜 に関数を渡すとイベントになる。子は文字列か Node */
  function h(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') e.className = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v === true ? '' : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) append(e, arguments[i]);
    return e;
  }
  function append(parent, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(parent, x); }); return; }
    parent.append(c instanceof Node ? c : String(c));
  }
  Wiki.h = h;

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  Wiki.escapeHtml = escapeHtml;

  Wiki.config = cfg;
  Wiki.rules = Rules;

  /** ページ名を整える（Unicode 正規化と前後の空白除去） */
  Wiki.normalizeTitle = function (t) {
    return String(t == null ? '' : t).normalize('NFC').trim();
  };

  Wiki.pageUrl = function (title, hash) {
    return './?p=' + encodeURIComponent(title) + (hash ? '#' + encodeURIComponent(hash) : '');
  };
  Wiki.editUrl = function (title) {
    return 'edit.html' + (title ? '?p=' + encodeURIComponent(title) : '');
  };
  Wiki.historyUrl = function (title) {
    return './?special=history&p=' + encodeURIComponent(title);
  };
  Wiki.revisionUrl = function (id) {
    return './?special=revision&id=' + encodeURIComponent(id);
  };
  Wiki.contributionsUrl = function (userId) {
    return './?special=contributions&user=' + encodeURIComponent(userId);
  };
  /** Discord でログインして、いまの画面に戻ってくる URL（お知らせの印 notice は付けない） */
  Wiki.loginUrl = function () {
    var params = Wiki.params();
    params.delete('notice');
    var q = params.toString();
    return '/auth/login?return=' + encodeURIComponent(location.pathname + (q ? '?' + q : '') + location.hash);
  };

  /** タブのタイトル。空ならメインページ用（サイト名と説明）。Worker が最初に入れるタイトルと同じ形 */
  Wiki.setDocTitle = function (t) {
    document.title = t ? t + ' - ' + cfg.siteName : cfg.siteName + ' - ' + cfg.siteTagline;
  };

  Wiki.params = function () {
    return new URLSearchParams(location.search);
  };

  // ---------------------------------------------------------------------------
  // ページの取得
  // ---------------------------------------------------------------------------

  /** 記事の Markdown と版の番号（{ src, rev }）を取得する。存在しなければ null */
  Wiki.fetchPageInfo = function (title) {
    return fetch('pages/' + encodeURIComponent(title) + '.md', { cache: 'no-cache' }).then(function (res) {
      if (res.status === 404) return null;
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var rev = Number(res.headers.get('X-Wiki-Rev')) || null;
      return res.text().then(function (src) { return { src: src, rev: rev }; });
    });
  };

  /** 記事の Markdown を取得する。存在しなければ null */
  Wiki.fetchPage = function (title) {
    return Wiki.fetchPageInfo(title).then(function (p) { return p ? p.src : null; });
  };

  // ---------------------------------------------------------------------------
  // API とログイン
  // ---------------------------------------------------------------------------

  /** API を呼ぶ（data があれば JSON で POST）。失敗したら Error（message は利用者に見せる日本語） */
  Wiki.api = function (path, data) {
    var opts = { cache: 'no-store', credentials: 'same-origin' };
    if (data !== undefined) {
      opts.method = 'POST';
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(data);
    }
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok) {
          var err = new Error(body.error || ('通信に失敗しました（' + res.status + '）。'));
          err.status = res.status;
          throw err;
        }
        return body;
      });
    }, function () {
      throw new Error('通信に失敗しました。接続を確かめて、もう一度試してください。');
    });
  };

  var mePromise = null;
  /**
   * ログインしている人（{ user, mine, pendingCount }。ログインしていなければ user: null）。
   * ログインの印のクッキー（wiki_login）が無いときは、サーバーに問い合わせない
   */
  Wiki.me = function (refresh) {
    if (!mePromise || refresh) {
      mePromise = /(?:^|;\s*)wiki_login=1/.test(document.cookie)
        ? Wiki.api('/api/me').catch(function () { return { user: null }; })
        : Promise.resolve({ user: null });
    }
    return mePromise;
  };

  Wiki.logout = function () {
    return Wiki.api('/auth/logout', {}).then(function () { location.reload(); }, function () { location.reload(); });
  };

  /** 書いた人の名前（押すとその人の投稿の一覧）と、認証バッジ・運営の印。r: { author か name, userId か id, verified, admin } */
  Wiki.userLabel = function (r) {
    var name = r.author != null ? r.author : r.name;
    var id = r.userId !== undefined ? r.userId : r.id;
    var parts = [id
      ? h('a', { href: Wiki.contributionsUrl(id), class: 'user-link' }, name || '（名前なし）')
      : h('span', { class: 'user-link' }, name || '（不明）')];
    if (r.verified) {
      parts.push(h('span', { class: 'user-badge verified', title: 'VoiceMC の Discord で認証していて、Minecraft のアカウントとも連携している人です' }, '✔ 認証済み'));
    }
    if (r.admin) parts.push(h('span', { class: 'user-badge staff', title: 'Wiki の運営です' }, '運営'));
    return h('span', { class: 'user-label' }, parts);
  };

  // ---------------------------------------------------------------------------
  // 差分（行ごと）
  // ---------------------------------------------------------------------------

  /** Myers の方法で、行の並び a を b にする最短の手順を求める。[{ type: 'same' | 'add' | 'del', text }] */
  function myersDiff(a, b) {
    var n = a.length;
    var m = b.length;
    var add = function (t) { return { type: 'add', text: t }; };
    var del = function (t) { return { type: 'del', text: t }; };
    if (!n) return b.map(add);
    if (!m) return a.map(del);
    var max = n + m;
    var v = { 1: 0 };
    var trace = [];
    for (var d = 0; d <= max; d++) {
      // 違いが大きすぎるときは、全部消して全部足したことにする（ブラウザが固まらないように）
      if (d > 3000) return a.map(del).concat(b.map(add));
      trace.push(Object.assign({}, v));
      for (var k = -d; k <= d; k += 2) {
        var x = (k === -d || (k !== d && v[k - 1] < v[k + 1])) ? v[k + 1] : v[k - 1] + 1;
        var y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x++; y++; }
        v[k] = x;
        if (x >= n && y >= m) return backtrack(trace, a, b);
      }
    }
    return a.map(del).concat(b.map(add));
  }

  function backtrack(trace, a, b) {
    var out = [];
    var x = a.length;
    var y = b.length;
    for (var d = trace.length - 1; d >= 0; d--) {
      var v = trace[d];
      var k = x - y;
      var prevK = (k === -d || (k !== d && v[k - 1] < v[k + 1])) ? k + 1 : k - 1;
      var prevX = v[prevK];
      var prevY = prevX - prevK;
      while (x > prevX && y > prevY) { out.push({ type: 'same', text: a[x - 1] }); x--; y--; }
      if (d > 0) {
        if (x === prevX) out.push({ type: 'add', text: b[y - 1] });
        else out.push({ type: 'del', text: a[x - 1] });
      }
      x = prevX;
      y = prevY;
    }
    return out.reverse();
  }

  /** 2 つの文章の行ごとの差分 */
  Wiki.diffLines = function (oldText, newText) {
    var a = String(oldText || '').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
    var b = String(newText || '').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
    if (oldText == null || oldText === '') a = [];
    if (newText == null || newText === '') b = [];
    var start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    var endA = a.length;
    var endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    var same = function (t) { return { type: 'same', text: t }; };
    return a.slice(0, start).map(same)
      .concat(myersDiff(a.slice(start, endA), b.slice(start, endB)))
      .concat(a.slice(endA).map(same));
  };

  /** 差分の表（変わっていない行は、前後 3 行だけ見せる） */
  Wiki.renderDiff = function (oldText, newText) {
    var ops = Wiki.diffLines(oldText, newText);
    var adds = 0;
    var dels = 0;
    ops.forEach(function (o) { if (o.type === 'add') adds++; else if (o.type === 'del') dels++; });
    var CONTEXT = 3;
    var show = ops.map(function (o) { return o.type !== 'same'; });
    ops.forEach(function (o, i) {
      if (o.type === 'same') return;
      for (var j = Math.max(0, i - CONTEXT); j <= Math.min(ops.length - 1, i + CONTEXT); j++) show[j] = true;
    });
    var tbody = h('tbody');
    var oldNo = 0;
    var newNo = 0;
    var skipped = 0;
    function skipRow() {
      if (!skipped) return;
      tbody.appendChild(h('tr', { class: 'diff-skip' }, h('td', { colspan: 3 }, '… 変わっていない ' + skipped + ' 行 …')));
      skipped = 0;
    }
    ops.forEach(function (o, i) {
      if (o.type !== 'add') oldNo++;
      if (o.type !== 'del') newNo++;
      if (!show[i]) { skipped++; return; }
      skipRow();
      var sign = o.type === 'add' ? '+' : (o.type === 'del' ? '−' : ' ');
      tbody.appendChild(h('tr', { class: 'diff-' + o.type },
        h('td', { class: 'diff-no' }, o.type === 'add' ? '' : String(oldNo)),
        h('td', { class: 'diff-no' }, o.type === 'del' ? '' : String(newNo)),
        h('td', { class: 'diff-text' }, h('span', { class: 'diff-sign', 'aria-hidden': 'true' }, sign), o.text)));
    });
    skipRow();
    return h('div', { class: 'wiki-diff-wrap' },
      h('p', { class: 'diff-summary' }, (adds || dels)
        ? [h('span', { class: 'diff-count-add' }, '＋' + adds + ' 行'), '・', h('span', { class: 'diff-count-del' }, '−' + dels + ' 行')]
        : '変更はありません'),
      (adds || dels) ? h('table', { class: 'wiki-diff' }, tbody) : null);
  };

  /**
   * 一覧（index.json）に無いページは取りに行かずに null を返す（404 を出さないため）。
   * 一覧が読めなかったときは、とりあえず取りに行く。
   */
  Wiki.fetchPageIfListed = function (title) {
    return Wiki.loadIndex().then(function (list) {
      if (list && !list.some(function (p) { return p.title === title; })) return null;
      return Wiki.fetchPage(title);
    });
  };

  var indexPromise = null;
  /** pages/index.json（[{title, excerpt}]）を読む。読めなければ null */
  /** おすすめ記事（選ばれた順。同じ時刻ならページ名の順） */
  Wiki.featuredPages = function (list) {
    return (list || []).filter(function (p) { return p.featured; }).sort(function (a, b) {
      return a.featured < b.featured ? -1 : a.featured > b.featured ? 1 : a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
    });
  };

  /** 今日のおすすめ記事（日本時間の 1 日ごとに、おすすめ記事を順番に出す。だれが見ても同じ） */
  Wiki.todaysFeatured = function (list, now) {
    var items = Wiki.featuredPages(list);
    if (!items.length) return null;
    var day = Math.floor(((now == null ? Date.now() : now) + 9 * 3600 * 1000) / 86400000);
    return items[day % items.length];
  };

  Wiki.loadIndex = function () {
    if (!indexPromise) {
      indexPromise = fetch('pages/index.json', { cache: 'no-cache' })
        .then(function (res) { return res.ok ? res.json() : null; })
        .catch(function () { return null; })
        .then(function (list) {
          if (!Array.isArray(list)) {
            console.warn('pages/index.json を読めませんでした');
            return null;
          }
          return list;
        });
    }
    return indexPromise;
  };

  /** index から存在するページ名の Set を作る。index が無いときは null（＝全部存在扱い） */
  Wiki.pageSet = function (list) {
    if (!list) return null;
    var set = new Set();
    list.forEach(function (p) { set.add(p.title); });
    return set;
  };

  // ---------------------------------------------------------------------------
  // Markdown の描画
  // ---------------------------------------------------------------------------

  /** [[ページ名]] / [[ページ名|表示名]] / [[ページ名#節]] を扱う marked の拡張 */
  function wikiLinkExtension(pageSet, ctx) {
    return {
      name: 'wikilink',
      level: 'inline',
      start: function (src) {
        var i = src.indexOf('[[');
        return i < 0 ? undefined : i;
      },
      tokenizer: function (src) {
        var m = /^\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/.exec(src);
        if (!m) return undefined;
        return { type: 'wikilink', raw: m[0], target: m[1], label: m[2] };
      },
      renderer: function (token) {
        // [[カテゴリ:名前]] は本文には出さず、最後のカテゴリ欄にまとめる
        var raw = token.target.trim();
        var cp = prefixOf(raw, Rules.CATEGORY_PREFIXES);
        if (cp) {
          var cat = Wiki.normalizeTitle(raw.slice(cp.length));
          if (Rules.checkTitle(cat)) return '<span class="wiki-embed-error">' + escapeHtml(token.raw) + '（カテゴリ名が正しくありません）</span>';
          if (ctx && ctx.categories.indexOf(cat) < 0) ctx.categories.push(cat);
          return '';
        }
        var special = renderEmbedOrSkin(token);
        if (special != null) return special;
        var target = token.target.trim();
        var hash = '';
        var hi = target.indexOf('#');
        if (hi >= 0) {
          hash = target.slice(hi + 1).trim().replace(/\s+/g, '_'); // 見出しの id と同じ形にする
          target = target.slice(0, hi);
        }
        var title = Wiki.normalizeTitle(target);
        var label = token.label != null ? token.label.trim() : token.target.trim();
        if (!title && hash) {
          return '<a href="#' + escapeHtml(encodeURIComponent(hash)) + '" class="wikilink">' + escapeHtml(label) + '</a>';
        }
        if (Rules.checkTitle(title)) return escapeHtml(token.raw); // 不正な名前はそのまま文字で出す
        var exists = !pageSet || pageSet.has(title);
        if (exists) {
          return '<a href="' + escapeHtml(Wiki.pageUrl(title, hash)) + '" class="wikilink" title="' +
            escapeHtml(title) + '">' + escapeHtml(label) + '</a>';
        }
        return '<a href="' + escapeHtml(Wiki.editUrl(title)) + '" class="wikilink new" title="' +
          escapeHtml(title + '（存在しないページ）') + '">' + escapeHtml(label) + '</a>';
      },
    };
  }

  function prefixOf(s, prefixes) {
    for (var i = 0; i < prefixes.length; i++) if (s.indexOf(prefixes[i]) === 0) return prefixes[i];
    return null;
  }

  function fillTemplate(tpl, name, size) {
    return tpl.replace('{name}', encodeURIComponent(name)).replace('{size}', String(size));
  }

  /**
   * [[埋め込み:URL]]（X のポスト・YouTube の動画）と [[スキン:MCID]] / [[スキン:MCID|64]] / [[スキン:MCID|顔だけ]]
   * それ以外の [[...]] なら null を返す。
   * 埋め込みはここでは目印の <span> を出すだけで、カードと読み込みは postProcess / Wiki.loadEmbeds が作る。
   */
  function renderEmbedOrSkin(token) {
    var raw = token.target.trim();
    var ep = prefixOf(raw, Rules.EMBED_PREFIXES);
    if (ep) {
      var e = Rules.parseEmbed(raw.slice(ep.length));
      if (!e) return '<span class="wiki-embed-error">' + escapeHtml(token.raw) + '（埋め込めない URL です。X のポストか YouTube の動画の URL を書いてください）</span>';
      var label = e.type === 'x' ? '@' + e.user + ' の X のポスト' : 'YouTube の動画';
      return '<span class="wiki-embed-mark"><a href="' + escapeHtml(e.url) + '">' + escapeHtml(label) + '</a></span>';
    }
    var sp = prefixOf(raw, Rules.SKIN_PREFIXES);
    if (sp) {
      var name = raw.slice(sp.length).trim();
      if (!Rules.isMcid(name)) return '<span class="wiki-embed-error">' + escapeHtml(token.raw) + '（MCID の形が正しくありません）</span>';
      var opt = token.label != null ? token.label.trim() : '';
      var faceOnly = /^\d+$/.test(opt) || opt === '顔だけ';
      var size = /^\d+$/.test(opt) ? Math.max(16, Math.min(128, parseInt(opt, 10))) : (faceOnly ? 32 : 20);
      var skin = cfg.skin;
      return '<a href="' + escapeHtml(fillTemplate(skin.profile, name, size)) + '" class="skin-link" title="' +
        escapeHtml(name + '（NameMC で見る）') + '"><img class="skin-face" src="' +
        escapeHtml(fillTemplate(skin.face, name, Math.min(256, size * 2))) + '" alt="' +
        escapeHtml(faceOnly ? name + ' のスキンの顔' : '') + '" width="' + size + '" height="' + size + '">' +
        (faceOnly ? '' : '<span class="skin-name">' + escapeHtml(name) + '</span>') + '</a>';
    }
    return null;
  }

  var SANITIZE_OPTIONS = {
    RETURN_DOM_FRAGMENT: true,
    // 見た目を乗っ取れるもの・入力欄は使わせない
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'option', 'dialog', 'template'],
    // id / name は描画側で付ける（ページの部品と衝突させない）
    FORBID_ATTR: ['style', 'id', 'name'],
    ALLOW_DATA_ATTR: false,
  };

  /** Markdown を安全な DocumentFragment にする（目次・リンク処理込み） */
  Wiki.renderMarkdown = function (src, pageSet, opts) {
    opts = opts || {};
    var ctx = { categories: [] };
    var md = new window.marked.Marked({ gfm: true, breaks: true, async: false });
    md.use({ extensions: [wikiLinkExtension(pageSet, ctx)] });
    var html = md.parse(String(src));
    // 必ず DOMPurify を通す
    var frag = window.DOMPurify.sanitize(html, SANITIZE_OPTIONS);
    postProcess(frag, opts);
    if (ctx.categories.length && opts.categories !== false) frag.appendChild(categoryBox(ctx.categories));
    return frag;
  };

  Wiki.categoryUrl = function (name) {
    return './?category=' + encodeURIComponent(name);
  };

  /** 記事の下に出すカテゴリ欄（Wikipedia と同じ形） */
  function categoryBox(categories) {
    var list = h('ul');
    categories.forEach(function (c) { list.appendChild(h('li', null, h('a', { href: Wiki.categoryUrl(c) }, c))); });
    return h('div', { class: 'catlinks', role: 'navigation', 'aria-label': 'カテゴリ' },
      h('a', { href: './?special=categories' }, 'カテゴリ'), ': ', list);
  }

  /** ISO の日時を「2026年11月18日 12:34」にする */
  Wiki.formatDate = function (iso, withTime) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var s = d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
    return withTime === false ? s : s + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  };

  var searchPromise = null;
  /** 全文検索用のデータ（pages/search.json）を読む。読めなければ null */
  Wiki.loadSearch = function () {
    if (!searchPromise) {
      searchPromise = fetch('pages/search.json', { cache: 'no-cache' })
        .then(function (res) { return res.ok ? res.json() : null; })
        .catch(function () { return null; })
        .then(function (list) { return Array.isArray(list) ? list : null; });
    }
    return searchPromise;
  };

  // ---------------------------------------------------------------------------
  // 表示の明るさ（自動 / ライト / ダーク）。最初の反映は js/theme.js が行う
  // ---------------------------------------------------------------------------
  var THEMES = ['auto', 'light', 'dark'];
  var THEME_LABELS = { auto: '🌓 表示：自動', light: '☀ 表示：ライト', dark: '🌙 表示：ダーク' };
  Wiki.getTheme = function () {
    var v = null;
    try { v = window.localStorage.getItem('wiki-theme'); } catch (e) { v = null; }
    return THEMES.indexOf(v) >= 0 ? v : 'auto';
  };
  Wiki.setTheme = function (v) {
    try {
      if (v === 'auto') window.localStorage.removeItem('wiki-theme');
      else window.localStorage.setItem('wiki-theme', v);
    } catch (e) { /* 保存できなくても、このページでは切り替える */ }
    if (v === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', v);
    document.querySelectorAll('.theme-toggle').forEach(function (b) { b.textContent = THEME_LABELS[v]; });
  };
  Wiki.isDark = function () {
    var v = document.documentElement.getAttribute('data-theme');
    if (v) return v === 'dark';
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  };
  function themeButton() {
    var b = h('button', { type: 'button', class: 'theme-toggle', title: '表示の明るさを切り替える（自動 → ライト → ダーク）' }, THEME_LABELS[Wiki.getTheme()]);
    b.addEventListener('click', function () {
      var next = THEMES[(THEMES.indexOf(Wiki.getTheme()) + 1) % THEMES.length];
      Wiki.setTheme(next);
    });
    return b;
  }

  /** container の中身を描画結果で置き換える（opts.toc === false で目次を作らない） */
  Wiki.renderInto = function (container, src, pageSet, opts) {
    container.replaceChildren(); // 先に空にする（見出しの id 重複判定のため）
    container.appendChild(Wiki.renderMarkdown(src, pageSet, opts));
  };

  function postProcess(frag, opts) {
    // リンク：外部リンクは別タブ + noopener noreferrer nofollow
    frag.querySelectorAll('a[href]').forEach(function (a) {
      var u;
      try { u = new URL(a.getAttribute('href'), location.href); } catch (e) { return; }
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== location.origin) {
        a.setAttribute('rel', 'noopener noreferrer nofollow');
        a.setAttribute('target', '_blank');
        if (!a.classList.contains('skin-link')) a.classList.add('external');
      }
    });
    // 画像：このサイトの画像とスキンの顔だけ表示する（外部の画像サイトは使わない）
    var skinHost = new URL(cfg.skin.face.replace('{name}', 'x').replace('{size}', '8')).host;
    frag.querySelectorAll('img').forEach(function (img) {
      var u;
      try { u = new URL(img.getAttribute('src') || '', location.href); } catch (e) { u = null; }
      var allowed = u && (u.origin === location.origin || (u.protocol === 'https:' && u.host === skinHost && img.classList.contains('skin-face')));
      if (!allowed) {
        img.replaceWith(h('span', { class: 'external-image-blocked' },
          '［外部の画像は表示できません。画像は編集画面の「画像」ボタンでアップロードしてください］'));
        return;
      }
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
      img.setAttribute('referrerpolicy', 'no-referrer');
    });
    // 埋め込み：押すまで外部から読み込まないカードにする
    frag.querySelectorAll('span.wiki-embed-mark').forEach(function (mark) {
      var a = mark.querySelector('a[href]');
      var e = a && Rules.parseEmbed(a.getAttribute('href'));
      if (!e) { mark.replaceWith(document.createTextNode(mark.textContent)); return; }
      mark.replaceWith(embedCard(e));
    });
    // コード：複数行のコードには「コピー」ボタン。/ で始まる 1 行のコード（コマンド）は押すとコピー
    frag.querySelectorAll('pre').forEach(function (pre) {
      var code = pre.textContent.replace(/\n$/, '');
      var status = h('span', { class: 'code-copy-status', 'aria-live': 'polite' });
      var button = h('button', { type: 'button', class: 'code-copy', title: 'このコードをコピー' }, 'コピー');
      button.addEventListener('click', function () {
        Wiki.copyText(code).then(function (ok) {
          status.textContent = ok ? 'コピーしました' : 'コピーできませんでした';
          setTimeout(function () { status.textContent = ''; }, 1500);
        });
      });
      var wrap = h('div', { class: 'code-block' });
      pre.parentNode.insertBefore(wrap, pre);
      wrap.append(pre, h('div', { class: 'code-copy-bar' }, status, button));
    });
    frag.querySelectorAll('code').forEach(function (code) {
      if (code.closest('pre')) return;
      var text = code.textContent;
      if (!/^\/\S/.test(text) || text.indexOf('\n') >= 0) return;
      code.classList.add('cmd');
      code.setAttribute('role', 'button');
      code.setAttribute('tabindex', '0');
      code.setAttribute('title', 'クリックでコピー');
      function copy() {
        Wiki.copyText(text).then(function (ok) {
          if (!ok) return;
          code.classList.add('copied');
          setTimeout(function () { code.classList.remove('copied'); }, 1200);
        });
      }
      code.addEventListener('click', copy);
      code.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); copy(); } });
    });
    // 入力欄はタスクリストのチェックボックスだけ残す（操作不可）
    frag.querySelectorAll('input').forEach(function (input) {
      if (input.getAttribute('type') === 'checkbox') input.setAttribute('disabled', '');
      else input.remove();
    });
    // 表：Wikipedia 風の枠と、スマホ用の横スクロール
    frag.querySelectorAll('table').forEach(function (t) {
      t.classList.add('wikitable');
      var wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      t.parentNode.insertBefore(wrap, t);
      wrap.appendChild(t);
    });
    // 見出し：id を付けて、3 つ以上なら目次を作る
    var headings = Array.prototype.slice.call(frag.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    var used = Object.create(null);
    headings.forEach(function (hd) {
      var base = (hd.textContent.trim() || '節').replace(/\s+/g, '_');
      var id = base;
      var n = 2;
      while (used[id] || document.getElementById(id)) id = base + '_' + n++;
      used[id] = true;
      hd.id = id;
    });
    if (headings.length >= 3 && opts.toc !== false) insertToc(frag, headings);
  }

  function insertToc(frag, headings) {
    // 見出しの入れ子を作る
    var root = { level: 0, children: [] };
    var stack = [root];
    headings.forEach(function (hd) {
      var level = Number(hd.tagName.charAt(1));
      while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
      var node = { level: level, heading: hd, children: [] };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    });

    function build(nodes, prefix, depth) {
      var ul = h('ul');
      nodes.forEach(function (node, i) {
        var num = prefix ? prefix + '.' + (i + 1) : String(i + 1);
        var li = h('li', { class: 'toclevel-' + depth },
          h('a', { href: '#' + node.heading.id },
            h('span', { class: 'tocnumber' }, num), ' ',
            h('span', { class: 'toctext' }, node.heading.textContent)));
        if (node.children.length) li.appendChild(build(node.children, num, depth + 1));
        ul.appendChild(li);
      });
      return ul;
    }

    var toggle = h('button', { type: 'button', class: 'toctoggle', 'aria-expanded': 'true' }, '非表示');
    var toc = h('div', { id: 'toc', class: 'toc', role: 'navigation', 'aria-labelledby': 'mw-toc-heading' },
      h('div', { class: 'toctitle' },
        h('h2', { id: 'mw-toc-heading' }, '目次'),
        h('span', { class: 'toctogglespan' }, '[', toggle, ']')),
      build(root.children, '', 1));
    toggle.addEventListener('click', function () {
      var hidden = toc.classList.toggle('tochidden');
      toggle.textContent = hidden ? '表示' : '非表示';
      toggle.setAttribute('aria-expanded', hidden ? 'false' : 'true');
    });

    // 最初の見出しの直前（＝導入文のあと）に置く
    var first = headings[0];
    while (first.parentNode && first.parentNode !== frag) first = first.parentNode;
    if (first.parentNode === frag) frag.insertBefore(toc, first);
    else frag.insertBefore(toc, frag.firstChild);
  }

  /** 文字をクリップボードにコピーする。成功したら true（Promise） */
  Wiki.copyText = function (text) {
    function legacy() {
      var helper = h('textarea', { class: 'clipboard-helper', readonly: true, 'aria-hidden': 'true', tabindex: '-1' });
      helper.value = text;
      document.body.appendChild(helper);
      helper.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      helper.remove();
      return ok;
    }
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return legacy(); });
    }
    return Promise.resolve(legacy());
  };

  // ---------------------------------------------------------------------------
  // 埋め込み（X のポスト・YouTube の動画）。見る人が「表示する」を押すまで外部から読み込まない
  // ---------------------------------------------------------------------------

  var EMBED_SERVICES = {
    x: { name: 'X', open: 'X で開く', note: '「表示する」を押すと、X（外部のサービス）から読み込みます。' },
    youtube: { name: 'YouTube', open: 'YouTube で開く', note: '「表示する」を押すと、YouTube（外部のサービス）から読み込みます。' },
  };

  function embedCard(e) {
    var svc = EMBED_SERVICES[e.type];
    var button = h('button', { type: 'button', class: 'mw-ui-button mw-ui-progressive wiki-embed-load' }, '表示する');
    var status = h('span', { class: 'wiki-embed-status', 'aria-live': 'polite' });
    var title = e.type === 'x' ? '@' + e.user + ' のポスト' : '動画';
    var wrap = h('div', { class: 'wiki-embed wiki-embed-' + e.type, 'data-embed-type': e.type, 'data-embed-id': e.id },
      h('div', { class: 'wiki-embed-card' },
        h('div', { class: 'wiki-embed-head' },
          h('span', { class: 'wiki-embed-service' }, svc.name), ' ', title),
        h('div', { class: 'wiki-embed-actions' },
          button, ' ',
          h('a', { href: e.url, target: '_blank', rel: 'noopener noreferrer nofollow' }, svc.open), ' ',
          status),
        h('p', { class: 'wiki-embed-note' }, svc.note)),
      h('div', { class: 'wiki-embed-frame', hidden: true }));
    button.addEventListener('click', function () {
      Wiki.loadEmbeds(e.type, document);
    });
    return wrap;
  }

  var xScriptPromise = null;
  function loadXScript() {
    if (window.twttr && window.twttr.widgets) return Promise.resolve(window.twttr);
    if (xScriptPromise) return xScriptPromise;
    xScriptPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://platform.x.com/widgets.js';
      s.async = true;
      s.charset = 'utf-8';
      s.onload = function () {
        if (window.twttr && typeof window.twttr.ready === 'function') window.twttr.ready(resolve);
        else reject(new Error('twttr not available'));
      };
      s.onerror = function () { reject(new Error('widgets.js failed')); };
      document.head.appendChild(s);
    });
    xScriptPromise.catch(function () { xScriptPromise = null; });
    return xScriptPromise;
  }

  function setEmbedStatus(wrap, text) {
    var status = wrap.querySelector('.wiki-embed-status');
    if (status) status.textContent = text;
  }

  function embedFailed(wrap, text) {
    var button = wrap.querySelector('.wiki-embed-load');
    if (button) { button.disabled = false; button.textContent = 'もう一度表示する'; }
    setEmbedStatus(wrap, text);
    wrap.classList.add('wiki-embed-failed');
  }

  function embedShown(wrap, frame) {
    wrap.querySelector('.wiki-embed-card').hidden = true;
    frame.hidden = false;
    wrap.classList.add('wiki-embed-loaded');
  }

  /** root の中の、まだ読み込んでいない type の埋め込みをすべて表示する */
  Wiki.loadEmbeds = function (type, root) {
    var wraps = Array.prototype.slice.call((root || document).querySelectorAll(
      '.wiki-embed[data-embed-type="' + type + '"]:not(.wiki-embed-loaded):not(.wiki-embed-loading)'));
    wraps.forEach(function (wrap) {
      wrap.classList.remove('wiki-embed-failed');
      wrap.classList.add('wiki-embed-loading');
      var button = wrap.querySelector('.wiki-embed-load');
      if (button) { button.disabled = true; button.textContent = '読み込み中…'; }
      setEmbedStatus(wrap, '');
    });
    if (!wraps.length) return;

    if (type === 'youtube') {
      wraps.forEach(function (wrap) {
        var frame = wrap.querySelector('.wiki-embed-frame');
        var iframe = document.createElement('iframe');
        iframe.src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(wrap.getAttribute('data-embed-id'));
        iframe.title = 'YouTube の動画';
        iframe.setAttribute('allow', 'accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share');
        iframe.setAttribute('allowfullscreen', '');
        iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
        frame.replaceChildren(iframe);
        wrap.classList.remove('wiki-embed-loading');
        embedShown(wrap, frame);
      });
      return;
    }

    loadXScript().then(function (twttr) {
      wraps.forEach(function (wrap) {
        var frame = wrap.querySelector('.wiki-embed-frame');
        frame.replaceChildren();
        frame.hidden = false; // X の部品は見えている場所でないと大きさを決められないため、先に出しておく
        twttr.widgets.createTweet(wrap.getAttribute('data-embed-id'), frame, {
          dnt: true, lang: 'ja', conversation: 'none', align: 'center', theme: Wiki.isDark() ? 'dark' : 'light',
        }).then(function (el) {
          wrap.classList.remove('wiki-embed-loading');
          if (el) embedShown(wrap, frame);
          else { frame.hidden = true; embedFailed(wrap, 'ポストを表示できませんでした（削除されたか、見られない設定のポストです）。'); }
        }, function () {
          wrap.classList.remove('wiki-embed-loading');
          frame.hidden = true;
          embedFailed(wrap, 'ポストを表示できませんでした。');
        });
      });
    }, function () {
      wraps.forEach(function (wrap) {
        wrap.classList.remove('wiki-embed-loading');
        embedFailed(wrap, 'X を読み込めませんでした。通信状況や、広告ブロッカーなどの設定を確認してください。');
      });
    });
  };

  /** URL の #節 へスクロールする（描画が非同期なので手動で） */
  Wiki.scrollToHash = function () {
    if (!location.hash) return;
    var id;
    try { id = decodeURIComponent(location.hash.slice(1)); } catch (e) { return; }
    var target = document.getElementById(id);
    if (target) target.scrollIntoView();
  };

  // ---------------------------------------------------------------------------
  // 画面の枠
  // ---------------------------------------------------------------------------

  var SEARCH_ICON = '<svg viewBox="0 0 20 20" width="13" height="13" aria-hidden="true" focusable="false">' +
    '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2"/>' +
    '<path d="M12.5 12.5 18 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

  function tab(label, href, opt) {
    opt = opt || {};
    var cls = [opt.selected ? 'selected' : '', opt.isNew ? 'new' : ''].filter(Boolean).join(' ');
    var aAttrs = { href: href, title: opt.tip || null, 'aria-current': opt.selected ? 'page' : null };
    if (opt.external) { aAttrs.target = '_blank'; aAttrs.rel = 'noopener noreferrer'; }
    return h('li', { id: opt.id || null, class: cls || null }, h('span', null, h('a', aAttrs, label)));
  }

  function portal(id, label, items) {
    var headingId = id + '-label';
    return h('nav', { id: id, class: 'portal', 'aria-labelledby': label ? headingId : null, 'aria-label': label ? null : 'ナビゲーション' },
      label ? h('h3', { id: headingId }, label) : null,
      h('div', { class: 'body' }, h('ul', null, items.filter(Boolean).map(function (it) {
        if (it.el) return h('li', { id: it.id || null }, it.el);
        var attrs = { href: it.href, title: it.tip || null };
        if (it.external) { attrs.target = '_blank'; attrs.rel = 'noopener noreferrer'; }
        return h('li', { id: it.id || null }, h('a', attrs, it.text));
      }))));
  }

  /**
   * 画面の枠を作って、本文を入れる場所を返す。
   * o.page: 記事名（記事の画面のとき）
   * o.exists: 記事が存在するか
   * o.active: 'view' | 'edit'（記事の画面で選ばれているタブ）
   * o.special: true なら特別ページ（タブは「特別ページ」だけ）
   * o.showSiteSub: 「出典」行を出すか
   */
  Wiki.layout = function (o) {
    o = o || {};
    var body = document.body;
    body.classList.add('skin-vector');
    body.replaceChildren();

    var heading = h('h1', { id: 'firstHeading', class: 'firstHeading' });
    var siteSub = h('div', { id: 'siteSub', hidden: o.showSiteSub ? null : true }, '出典: ' + cfg.siteName);
    var contentSub = h('div', { id: 'contentSub' });
    var contentText = h('div', { id: 'mw-content-text', class: 'mw-body-content' });

    var content = h('main', { id: 'content', class: 'mw-body' },
      heading,
      h('div', { id: 'bodyContent' }, siteSub, contentSub, contentText));

    // タブ
    var leftTabs = h('ul');
    var rightTabs = h('ul');
    if (o.special) {
      leftTabs.appendChild(tab('特別ページ', location.pathname + location.search, { selected: true, id: 'ca-nstab-special' }));
    } else if (o.page) {
      leftTabs.appendChild(tab('ページ', Wiki.pageUrl(o.page), { selected: true, isNew: !o.exists, id: 'ca-nstab-main', tip: '本文を表示' }));
      rightTabs.appendChild(tab('閲覧', Wiki.pageUrl(o.page), { selected: o.active === 'view', id: 'ca-view' }));
      rightTabs.appendChild(tab(o.exists ? '編集' : '作成', Wiki.editUrl(o.page), {
        selected: o.active === 'edit', id: o.exists ? 'ca-edit' : 'ca-create',
        tip: o.exists ? 'このページを編集する' : 'このページを作成する',
      }));
      if (o.exists) {
        rightTabs.appendChild(tab('履歴', Wiki.historyUrl(o.page), { id: 'ca-history', tip: '変更の履歴を見る', selected: o.active === 'history' }));
      }
    }

    var searchInput = h('input', {
      type: 'search', name: 'search', id: 'searchInput', placeholder: cfg.siteName + ' 内を検索',
      'aria-label': 'Wiki 内を検索', autocomplete: 'off', maxlength: 100,
    });
    var current = Wiki.params().get('search');
    if (current) searchInput.value = current;
    var searchButton = h('button', { type: 'submit', id: 'searchButton', class: 'searchButton', title: '検索' });
    searchButton.innerHTML = SEARCH_ICON + '<span class="visually-hidden">検索</span>';

    // 右上：ログイン・自分の投稿・承認待ち（運営）・ログアウト。ログインの状態は、あとから入れる
    var personal = h('ul', null, h('li', { id: 'pt-theme' }, themeButton()));
    var account = h('ul');

    var head = h('div', { id: 'mw-head' },
      h('nav', { id: 'p-personal', 'aria-label': 'ログインと個人用メニュー' }, personal),
      h('div', { id: 'left-navigation' },
        h('nav', { id: 'p-namespaces', class: 'vectorTabs', 'aria-label': '名前空間' }, leftTabs)),
      h('div', { id: 'right-navigation' },
        h('nav', { id: 'p-views', class: 'vectorTabs', 'aria-label': '表示', hidden: rightTabs.children.length ? null : true }, rightTabs),
        h('div', { id: 'p-search', role: 'search' },
          h('form', { action: './', method: 'get', id: 'searchform' },
            h('div', { id: 'simpleSearch' }, searchInput, searchButton)))));

    var toolItems = [];
    if (o.page && !o.special) {
      toolItems.push({ text: o.exists ? 'このページを編集' : 'このページを作成', href: Wiki.editUrl(o.page), id: 't-edit' });
      if (o.exists) toolItems.push({ text: 'リンク元', href: './?special=backlinks&p=' + encodeURIComponent(o.page), id: 't-backlinks', tip: 'このページにリンクしているページ' });
      if (o.exists) toolItems.push({ text: '変更履歴', href: Wiki.historyUrl(o.page), id: 't-history' });
    }
    toolItems.push({ text: '承認待ちの投稿', href: './?special=pending', id: 't-pulls', tip: 'まだ承認されていない投稿の一覧' });
    toolItems.push({ el: themeButton(), id: 't-theme' });

    var panel = h('div', { id: 'mw-panel' },
      h('div', { id: 'p-logo', role: 'banner' },
        h('a', { class: 'mw-wiki-logo', href: './', title: 'メインページに移動する' },
          h('img', { src: 'img/logo.avif', alt: '', width: 88, height: 88 }),
          h('span', { class: 'logo-name' }, cfg.siteName),
          cfg.siteTagline ? h('span', { class: 'logo-tagline' }, cfg.siteTagline) : null)),
      portal('p-navigation', null, [
        { text: 'メインページ', href: './', id: 'n-mainpage' },
        { text: 'かんたん版（はじめての人へ）', href: Wiki.pageUrl(cfg.easyPage), id: 'n-easy' },
        { text: '最近の更新', href: './?special=recent', id: 'n-recentchanges' },
        { text: 'おすすめ記事', href: './?special=featured', id: 'n-featured', tip: '運営が選んだ、読みごたえのある記事' },
        { text: '全ページ一覧', href: './?special=all', id: 'n-allpages' },
        { text: 'カテゴリ一覧', href: './?special=categories', id: 'n-categories' },
        { text: 'おまかせ表示', href: './?special=random', id: 'n-randompage', tip: 'ページをランダムに表示' },
        { text: '新しいページを作る', href: Wiki.editUrl(''), id: 'n-newpage' },
        { text: '投稿のしかた', href: Wiki.pageUrl(cfg.howtoPage), id: 'n-howto' },
        { text: '画像のルール', href: Wiki.pageUrl(cfg.imagesPage), id: 'n-images' },
        { text: 'Wikiの書き方', href: Wiki.pageUrl(cfg.helpPage), id: 'n-help' },
        { text: 'テストページ（練習用）', href: Wiki.pageUrl(cfg.testPage), id: 'n-test' },
        { text: '利用規約', href: Wiki.pageUrl(cfg.termsPage), id: 'n-terms' },
      ]),
      h('nav', { id: 'p-account', class: 'portal', 'aria-labelledby': 'p-account-label' },
        h('h3', { id: 'p-account-label' }, 'アカウント'), h('div', { class: 'body' }, account)),
      portal('p-tb', 'ツール', toolItems),
      (cfg.sidebarLinks && cfg.sidebarLinks.length)
        ? portal('p-links', 'リンク', cfg.sidebarLinks.map(function (l) { return { text: l.text, href: l.url, external: true }; }))
        : null);

    // スマホ用：メニューの開閉
    var overlay = h('div', { id: 'mw-panel-overlay', hidden: true });
    var menuButton = h('button', { type: 'button', id: 'mw-menu-toggle', 'aria-controls': 'mw-panel', 'aria-expanded': 'false' },
      h('span', { class: 'menu-icon', 'aria-hidden': 'true' }), h('span', { class: 'visually-hidden' }, 'メニュー'));
    function setMenu(open) {
      body.classList.toggle('nav-open', open);
      menuButton.setAttribute('aria-expanded', open ? 'true' : 'false');
      overlay.hidden = !open;
    }
    menuButton.addEventListener('click', function () { setMenu(!body.classList.contains('nav-open')); });
    overlay.addEventListener('click', function () { setMenu(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setMenu(false); });

    var mobileHeader = h('div', { id: 'mw-mobile-header' },
      menuButton,
      h('a', { href: './', class: 'mobile-site-name' }, h('img', { src: 'img/logo.avif', alt: '', width: 30, height: 30 }), cfg.siteName));

    var footer = h('footer', { id: 'footer', role: 'contentinfo' },
      h('ul', { id: 'footer-info' },
        h('li', { id: 'footer-info-license' },
          '記事の文章は ', h('a', { href: cfg.contentLicense.url, rel: 'license noopener noreferrer', target: '_blank' }, cfg.contentLicense.name),
          ' のもとで利用できます。埋め込んだ X のポスト・YouTube の動画・スキンの画像は、それぞれの持ち主のものです。詳しくは「',
          h('a', { href: Wiki.pageUrl(cfg.licensePage) }, 'ライセンス'), '」を見てください。'),
        h('li', null, 'この Wiki は Discord のアカウントがあれば、だれでも編集して投稿できます。投稿された内容は、運営が確認してから公開されます。'),
        h('li', null, '記事の内容は投稿者によるものです。最新の情報はゲーム内やサーバーのお知らせも確認してください。'),
        h('li', { id: 'footer-info-minecraft' }, 'Minecraft は Mojang Synergies AB の商標です。この Wiki は Mojang Studios・Microsoft の公式のものではなく、両社とは関係ありません。')),
      h('ul', { id: 'footer-places' },
        h('li', null, h('a', { href: Wiki.pageUrl(cfg.termsPage) }, '利用規約')),
        h('li', null, h('a', { href: Wiki.pageUrl(cfg.licensePage) }, 'ライセンス')),
        h('li', null, h('a', { href: Wiki.pageUrl(cfg.easyPage) }, 'かんたん版')),
        h('li', null, h('a', { href: Wiki.pageUrl(cfg.howtoPage) }, '投稿のしかた')),
        h('li', null, h('a', { href: Wiki.pageUrl(cfg.helpPage) }, 'Wikiの書き方')),
        h('li', null, h('a', { href: './?special=all' }, '全ページ一覧')),
        h('li', null, h('a', { href: 'privacy-policy' }, 'プライバシーポリシー'))));

    body.append(
      h('a', { class: 'mw-jump-link', href: '#content' }, '本文へ移動'),
      mobileHeader,
      h('div', { id: 'mw-page-base', class: 'noprint' }),
      h('div', { id: 'mw-head-base', class: 'noprint' }),
      content,
      h('div', { id: 'mw-navigation' }, head, panel),
      overlay,
      footer);

    fillAccount(personal, account);
    if (Wiki.params().get('notice') === 'login-failed') {
      contentSub.appendChild(Wiki.messageBox('warning', 'ログインできませんでした。もう一度「Discord でログイン」を押してください。', { class: 'login-notice' }));
    }

    return { heading: heading, sub: contentSub, body: contentText, siteSub: siteSub };
  };

  /** 右上と、スマホのメニューの「アカウント」に、ログインの状態に合わせた項目を入れる */
  function fillAccount(personal, account) {
    var themeItem = personal.querySelector('#pt-theme');
    Wiki.me().then(function (me) {
      function items(prefix) {
        var list = [];
        if (!me.user) {
          list.push(h('li', { id: prefix + 'login' }, h('a', { href: Wiki.loginUrl(), class: 'login-link', title: '編集を投稿するには、Discord のアカウントでログインします' }, 'Discord でログイン')));
          list.push(h('li', null, h('a', { href: Wiki.pageUrl(cfg.howtoPage) }, '投稿のしかた')));
          return list;
        }
        list.push(h('li', { id: prefix + 'user' }, Wiki.userLabel(me.user)));
        if (me.user.blocked) list.push(h('li', { class: 'pt-blocked' }, '投稿禁止中'));
        list.push(h('li', null, h('a', { href: Wiki.contributionsUrl(me.user.id), id: prefix + 'mine' }, '自分の投稿')));
        if (me.user.admin) {
          var n = me.pendingCount || 0;
          list.push(h('li', null, h('a', { href: './?special=pending', id: prefix + 'review', class: n ? 'has-pending' : null }, '承認待ち（' + n + '）')));
        }
        list.push(h('li', null, h('button', { type: 'button', class: 'link-button', id: prefix + 'logout', onclick: function () { Wiki.logout(); } }, 'ログアウト')));
        return list;
      }
      items('pt-').forEach(function (li) { personal.insertBefore(li, themeItem); });
      items('pa-').forEach(function (li) { account.appendChild(li); });
    });
  }

  /** お知らせの枠（type: info | warning | error | success） */
  Wiki.messageBox = function (type, children, attrs) {
    var a = attrs || {};
    a.class = 'mw-message-box mw-message-box-' + type + (a.class ? ' ' + a.class : '');
    if (!a.role) a.role = type === 'error' ? 'alert' : 'status';
    return h('div', a, children);
  };

  window.Wiki = Wiki;
})();
