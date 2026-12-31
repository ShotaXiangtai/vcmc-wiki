// 閲覧画面：?p=ページ名 / ?search=語 / ?category=カテゴリ名
//           ?special=all（全ページ一覧）| random | recent（最近の更新）| categories（カテゴリ一覧）
//                   | backlinks&p=ページ名（リンク元）| pending（承認待ちの投稿）
//                   | history&p=ページ名（変更履歴）| revision&id=番号（版の中身と差分。承認待ちなら承認の画面）
//                   | contributions&user=ID（その人の投稿）| images（承認待ちの画像・運営）| log（運営の記録・運営）
(function () {
  'use strict';

  var Wiki = window.Wiki;
  var cfg = Wiki.config;
  var h = Wiki.h;
  var params = Wiki.params();


  // ---------------------------------------------------------------------------
  // 記事
  // ---------------------------------------------------------------------------
  function showPage(title) {
    var titleError = Wiki.rules.checkTitle(title);
    if (titleError) {
      var bad = Wiki.layout({ special: true });
      bad.heading.textContent = '不正なページ名';
      Wiki.setDocTitle('不正なページ名');
      bad.body.append(Wiki.messageBox('error', ['「', title, '」はページ名として使えません。', h('br'), titleError]));
      return;
    }

    Promise.all([
      Wiki.fetchPageIfListed(title).then(function (src) { return { src: src }; }, function (err) { return { error: err }; }),
      Wiki.loadIndex(),
    ]).then(function (r) {
      var page = r[0];
      var list = r[1];
      var pageSet = Wiki.pageSet(list);

      if (page.error) {
        var ui = Wiki.layout({ page: title, exists: true, active: 'view' });
        ui.heading.textContent = title;
        Wiki.setDocTitle(title);
        ui.body.append(Wiki.messageBox('error', [
          'ページを読み込めませんでした。通信状況を確認して、',
          h('a', { href: location.href }, 'もう一度読み込んで'), 'ください。',
        ]));
        return;
      }

      if (page.src == null) {
        showMissing(title);
        return;
      }

      var view = Wiki.layout({ page: title, exists: true, active: 'view', showSiteSub: true });
      view.heading.textContent = title;
      Wiki.setDocTitle(title === cfg.mainPage ? '' : title);
      view.sub.append(copySourceButton(page.src));
      Wiki.renderInto(view.body, page.src, pageSet);
      var info = list && list.filter(function (p) { return p.title === title; })[0];
      if (title === cfg.mainPage) showFeaturedBox(view.body, list);
      else if (info && info.featured) showFeaturedStar(view.heading);
      if (title !== cfg.mainPage) addFeatureTool(title, !!(info && info.featured));
      showLastModified(list, title);
      Wiki.scrollToHash();
    });
  }

  // ---------------------------------------------------------------------------
  // おすすめ記事（Wikipedia の「今日の一項目」「秀逸な記事」のようなもの）
  // ---------------------------------------------------------------------------

  /** おすすめ記事の小さい絵（本文の最初の画像） */
  function featuredThumb(p, cls) {
    if (!p.image) return null;
    return h('a', { href: Wiki.pageUrl(p.title), class: cls, tabindex: '-1', 'aria-hidden': 'true' },
      h('img', { src: p.image, alt: '', loading: 'lazy', decoding: 'async' }));
  }

  /** メインページの「今日のおすすめ記事」。導入文のあと（目次と最初の見出しの前）に入れる */
  function showFeaturedBox(body, list) {
    var items = Wiki.featuredPages(list);
    var today = Wiki.todaysFeatured(list);
    var anchor = body.querySelector(':scope > #toc') || body.querySelector(':scope > h2');
    function place(el) { body.insertBefore(el, anchor || body.firstChild); }
    if (!today) {
      // まだ選ばれていないとき、運営にだけ選び方を出す
      Wiki.me().then(function (me) {
        if (!me.user || !me.user.admin) return;
        place(h('div', { class: 'featured-box featured-empty' },
          h('p', null, 'おすすめ記事がまだありません。記事を開いて、左の「ツール」の「おすすめ記事にする」で選ぶと、ここに 1 日ごとに順番に出ます（運営にだけ見えるお知らせです）。')));
      });
      return;
    }
    var others = items.filter(function (p) { return p !== today; }).slice(0, 4);
    place(h('div', { class: 'featured-box', role: 'region', 'aria-labelledby': 'featured-heading' },
      h('h2', { id: 'featured-heading', class: 'featured-heading' }, '今日のおすすめ記事'),
      h('div', { class: 'featured-content' },
        featuredThumb(today, 'featured-thumb'),
        h('p', { class: 'featured-text' },
          h('b', null, h('a', { href: Wiki.pageUrl(today.title), class: 'featured-title' }, today.title)),
          today.excerpt ? ' … ' + today.excerpt : ''),
        h('p', { class: 'featured-more' },
          h('a', { href: Wiki.pageUrl(today.title) }, '続きを読む'),
          others.length ? [' ・ ほかのおすすめ：', others.map(function (p, i) {
            return [i ? '・' : '', h('a', { href: Wiki.pageUrl(p.title) }, p.title)];
          })] : '',
          ' ・ ', h('a', { href: './?special=featured' }, 'おすすめ記事の一覧（' + items.length + '）')))));
  }

  /** おすすめ記事の印（Wikipedia と同じく、見出しの右上に星） */
  function showFeaturedStar(heading) {
    var star = h('div', { class: 'mw-indicators' },
      h('a', { href: './?special=featured', class: 'featured-star', title: 'この記事はおすすめ記事です', 'aria-label': 'おすすめ記事' }, '★'));
    heading.parentNode.insertBefore(star, heading);
  }

  /** 運営だけ：左の「ツール」に「おすすめ記事にする・外す」 */
  function addFeatureTool(title, featured) {
    Wiki.me().then(function (me) {
      if (!me.user || !me.user.admin) return;
      var ul = document.querySelector('#p-tb ul');
      if (!ul) return;
      var btn = h('button', { type: 'button', class: 'link-button', id: 't-feature-button' }, featured ? 'おすすめ記事から外す' : 'おすすめ記事にする');
      btn.addEventListener('click', function () {
        btn.disabled = true;
        Wiki.api('/api/feature', { title: title, featured: !featured }).then(function () { location.reload(); }, function (e) {
          btn.disabled = false;
          btn.textContent = 'できませんでした：' + e.message;
        });
      });
      var li = h('li', { id: 't-feature' }, btn);
      var theme = ul.querySelector('#t-theme');
      ul.insertBefore(li, theme || null);
    });
  }

  /** おすすめ記事の一覧 */
  function featuredList(ui, list) {
    var items = Wiki.featuredPages(list);
    var today = Wiki.todaysFeatured(list);
    ui.body.append(h('p', { class: 'results-info' },
      'おすすめ記事は、運営が選んだ読みごたえのある記事です。メインページの「今日のおすすめ記事」に、1 日ごとに順番に出ます（全 ' + items.length + ' 本、選ばれた順）。'));
    if (!items.length) {
      ui.body.append(h('p', null, 'まだおすすめ記事はありません。'));
    } else {
      ui.body.append(h('ul', { class: 'featured-list' }, items.map(function (p) {
        return h('li', null,
          featuredThumb(p, 'featured-list-thumb'),
          h('div', { class: 'featured-list-body' },
            h('a', { href: Wiki.pageUrl(p.title), class: 'featured-list-title' }, p.title),
            p === today ? h('span', { class: 'featured-today' }, '今日のおすすめ') : null,
            p.excerpt ? h('p', { class: 'featured-list-excerpt' }, p.excerpt) : null));
      })));
    }
    Wiki.me().then(function (me) {
      if (me.user && me.user.admin) ui.body.append(h('p', { class: 'results-info' }, '運営の方へ：記事を開いて、左の「ツール」の「おすすめ記事にする」「おすすめ記事から外す」で選べます。'));
    });
  }

  /** フッターに「最終更新」を出す（Wikipedia と同じ場所） */
  function showLastModified(list, title) {
    var info = list && list.filter(function (p) { return p.title === title; })[0];
    var footerInfo = document.getElementById('footer-info');
    if (!info || !info.updated || !footerInfo) return;
    footerInfo.insertBefore(h('li', { id: 'footer-info-lastmod' },
      'このページの最終更新は ' + Wiki.formatDate(info.updated) + ' です' + (info.author ? '（' + info.author + (info.verified ? ' ✔' : '') + '）' : '') + '。'),
    footerInfo.firstChild);
  }

  /** 記事の本文（Markdown）をそのままコピーするボタン。新しいページに貼って試せるように */
  function copySourceButton(src) {
    var status = h('span', { class: 'copy-source-status', 'aria-live': 'polite' });
    var button = h('button', { type: 'button', id: 'copy-source', class: 'copy-source', title: 'この記事の本文（Markdown）をコピーします。編集画面に貼れば、そのまま使えます' },
      '本文をコピー（Markdown）');
    button.addEventListener('click', function () {
      Wiki.copyText(String(src).replace(/\r\n?/g, '\n')).then(function (ok) {
        status.textContent = ok
          ? '✔ コピーしました。編集画面に貼り付けて使えます'
          : 'コピーできませんでした。「編集」タブを開いて、本文を選んでコピーしてください';
        status.classList.toggle('done', ok);
      });
    });
    return h('span', { class: 'copy-source-wrap' }, button, ' ', status);
  }

  function showMissing(title) {
    var ui = Wiki.layout({ page: title, exists: false, active: 'view' });
    ui.heading.textContent = title;
    Wiki.setDocTitle(title);
    ui.body.append(Wiki.messageBox('info', [
      h('p', null, cfg.siteName + ' には現在「', h('b', null, title), '」という名前のページはありません。'),
      h('ul', null,
        h('li', null, h('a', { href: Wiki.editUrl(title), id: 'create-page-link', class: 'new' }, 'このページを作成する')),
        h('li', null, h('a', { href: './?search=' + encodeURIComponent(title) }, '「' + title + '」を含むページを検索する')),
        h('li', null, h('a', { href: './?special=backlinks&p=' + encodeURIComponent(title) }, 'このページにリンクしているページを見る'))),
      // かくし入口（404 ページのミニゲームへ）
      h('a', { href: '404.html#games', class: 'secret-games-link', title: '…？', 'aria-label': 'ひみつのゲームセンター' }, '⛏'),
    ], { class: 'noarticletext' }));
  }

  // ---------------------------------------------------------------------------
  // 特別ページ
  // ---------------------------------------------------------------------------
  // index: true なら、記事の一覧（index.json）を読んでから run(ui, list) を呼ぶ
  var SPECIALS = {
    all: { title: '全ページ一覧', run: allPages, index: true },
    recent: { title: '最近の更新', run: recentChanges },
    categories: { title: 'カテゴリ一覧', run: categoryList, index: true },
    backlinks: { title: 'リンク元', run: backlinks, index: true },
    featured: { title: 'おすすめ記事', run: featuredList, index: true },
    pending: { title: '承認待ちの投稿', run: pendingPosts },
    revision: { title: '版', run: showRevision },
    review: { title: '版', run: showRevision },
    contributions: { title: '投稿の記録', run: contributions },
    images: { title: '承認待ちの画像', run: pendingImages },
    log: { title: '運営の記録', run: staffLog },
  };

  function showSpecial(name) {
    if (name === 'random') {
      Wiki.loadIndex().then(function (list) {
        var target = cfg.mainPage;
        if (list && list.length) target = list[Math.floor(Math.random() * list.length)].title;
        location.replace(Wiki.pageUrl(target));
      });
      return;
    }
    if (name === 'history') { showHistory(Wiki.normalizeTitle(params.get('p') || '')); return; }
    var ui = Wiki.layout({ special: true });
    var sp = SPECIALS[name];
    if (!sp) {
      ui.heading.textContent = '存在しない特別ページ';
      Wiki.setDocTitle('存在しない特別ページ');
      ui.body.append(Wiki.messageBox('error', ['「', name, '」という特別ページはありません。']));
      return;
    }
    ui.heading.textContent = sp.title;
    Wiki.setDocTitle(sp.title);
    if (!sp.index) { sp.run(ui); return; }
    Wiki.loadIndex().then(function (list) {
      if (!list) {
        ui.body.append(Wiki.messageBox('error', 'ページ一覧を読み込めませんでした。'));
        return;
      }
      sp.run(ui, list);
    });
  }

  function pageList(pages, extra) {
    return h('ul', { class: 'mw-allpages-chunk' }, pages.map(function (p) {
      return h('li', null, h('a', { href: Wiki.pageUrl(p.title), title: p.title }, p.title), extra ? extra(p) : null);
    }));
  }

  function byTitle(a, b) { return a.title.localeCompare(b.title, 'ja'); }

  function allPages(ui, list) {
    var sorted = list.slice().sort(byTitle);
    ui.body.append(
      h('p', { class: 'results-info' }, '全 ' + sorted.length + ' ページ（五十音・アルファベット順）'),
      pageList(sorted),
      h('p', null, h('a', { href: Wiki.editUrl('') }, '新しいページを作る')));
  }

  var KIND_LABELS = { create: '新規', delete: '削除', revert: '差し戻し', import: '' };

  /** 版の一覧の 1 行（時刻・ページ・差分・書いた人・要約） */
  function revisionLine(r, opts) {
    opts = opts || {};
    var time = Wiki.formatDate(r.reviewedAt || r.createdAt);
    return h('li', { class: 'rev-line' },
      h('span', { class: 'recent-time' }, opts.timeOnly ? (time.split(' ')[1] || time) : time), ' ',
      opts.showTitle === false ? null : [h('a', { href: Wiki.pageUrl(r.title) }, r.title), ' '],
      h('span', { class: 'recent-meta' }, '（', h('a', { href: Wiki.revisionUrl(r.id) }, r.status === 'pending' ? '中身を見る' : '差分'), '）'), ' ',
      KIND_LABELS[r.kind] ? h('span', { class: 'rev-kind rev-kind-' + r.kind }, KIND_LABELS[r.kind]) : null, ' ',
      opts.showAuthor === false ? null : [h('span', { class: 'recent-author' }, ' … '), Wiki.userLabel(r)],
      r.summary ? h('span', { class: 'rev-summary' }, '（' + r.summary + '）') : null,
      opts.showStatus ? statusBadge(r) : null);
  }

  var STATUS_LABELS = { pending: '承認待ち', approved: '公開', rejected: '差し戻し', withdrawn: '取り下げ' };
  function statusBadge(r) {
    return h('span', { class: 'rev-status rev-status-' + r.status, title: r.note ? '運営から：' + r.note : null },
      STATUS_LABELS[r.status] || r.status, r.status === 'rejected' && r.note ? '：' + r.note : null);
  }

  /** 最近の更新：公開された変更の新しい順。日付ごとに見出しを付ける */
  function recentChanges(ui) {
    var box = h('div', null, h('p', { class: 'results-info' }, '読み込み中…'));
    ui.body.append(box);
    Wiki.api('/api/recent').then(function (data) {
      box.replaceChildren(h('p', { class: 'results-info' }, '最近公開された変更です（新しい順、最大 100 件）。「差分」で、何が変わったかを見られます。'));
      var lastDay = '';
      var ul = null;
      data.revisions.forEach(function (r) {
        var day = Wiki.formatDate(r.reviewedAt || r.createdAt, false);
        if (day !== lastDay) {
          lastDay = day;
          box.append(h('h4', { class: 'recent-day' }, day));
          ul = h('ul', { class: 'recent-list' });
          box.append(ul);
        }
        ul.appendChild(revisionLine(r, { timeOnly: true }));
      });
      if (!data.revisions.length) box.append(h('p', null, 'まだ更新の記録がありません。'));
    }, function (e) {
      box.replaceChildren(Wiki.messageBox('error', e.message));
    });
  }

  /** カテゴリ一覧：カテゴリごとのページ数と、カテゴリが付いていないページ */
  function categoryList(ui, list) {
    var map = {};
    list.forEach(function (p) {
      (p.categories || []).forEach(function (c) { (map[c] = map[c] || []).push(p); });
    });
    var names = Object.keys(map).sort(function (a, b) { return a.localeCompare(b, 'ja'); });
    ui.body.append(h('p', { class: 'results-info' },
      '記事に [[カテゴリ:名前]] と書くと、そのカテゴリに入ります。全 ' + names.length + ' カテゴリ。'));
    ui.body.append(h('ul', { class: 'mw-allpages-chunk category-list' }, names.map(function (c) {
      return h('li', null, h('a', { href: Wiki.categoryUrl(c) }, c), ' (' + map[c].length + ')');
    })));
    var none = list.filter(function (p) { return !(p.categories || []).length; }).sort(byTitle);
    if (none.length) {
      ui.body.append(h('h2', null, 'カテゴリが付いていないページ'), pageList(none));
    }
  }

  function showCategory(name) {
    var ui = Wiki.layout({ special: true });
    ui.heading.textContent = 'カテゴリ: ' + name;
    Wiki.setDocTitle('カテゴリ: ' + name);
    Wiki.loadIndex().then(function (list) {
      if (!list) {
        ui.body.append(Wiki.messageBox('error', 'ページ一覧を読み込めませんでした。'));
        return;
      }
      var pages = list.filter(function (p) { return (p.categories || []).indexOf(name) >= 0; }).sort(byTitle);
      ui.body.append(h('p', { class: 'results-info' },
        pages.length ? 'カテゴリ「' + name + '」に入っている ' + pages.length + ' ページ' : 'カテゴリ「' + name + '」に入っているページはまだありません。'));
      if (pages.length) ui.body.append(pageList(pages));
      ui.body.append(h('p', null, h('a', { href: './?special=categories' }, 'カテゴリ一覧へ')));
    });
  }

  /** リンク元：このページへ [[リンク]] しているページ */
  function backlinks(ui, list) {
    var target = Wiki.normalizeTitle(params.get('p') || '');
    ui.heading.textContent = '「' + target + '」のリンク元';
    Wiki.setDocTitle('「' + target + '」のリンク元');
    var from = list.filter(function (p) { return (p.links || []).indexOf(target) >= 0 && p.title !== target; }).sort(byTitle);
    ui.sub.append(h('a', { href: Wiki.pageUrl(target) }, '←「' + target + '」に戻る'));
    ui.body.append(h('p', { class: 'results-info' },
      from.length ? '「' + target + '」にリンクしている ' + from.length + ' ページ' : '「' + target + '」にリンクしているページはありません。'));
    if (from.length) ui.body.append(pageList(from));
  }

  /** 承認待ちの投稿：運営が承認すると公開される投稿の一覧（中身は書いた本人と運営だけが見られる） */
  function pendingPosts(ui) {
    var box = h('div', { class: 'pending-box' }, h('p', { class: 'results-info' }, '読み込み中…'));
    ui.body.append(h('p', null, '投稿されて、まだ運営が承認していないものです。承認されると、その記事に反映されます。'), box);
    Promise.all([Wiki.api('/api/pending'), Wiki.me()]).then(function (r) {
      var list = r[0].pending;
      var me = r[1].user;
      box.replaceChildren();
      if (me && me.admin) {
        box.append(h('p', null, '運営の方へ：「中身を見る」から、差分を確かめて承認・差し戻しができます。画像だけの確認は ', h('a', { href: './?special=images' }, '承認待ちの画像'), '、操作の記録は ', h('a', { href: './?special=log' }, '運営の記録'), '。'));
      }
      if (!list.length) {
        box.append(h('p', null, 'いま承認待ちの投稿はありません。'));
        return;
      }
      box.append(h('p', { class: 'results-info' }, list.length + ' 件の投稿が承認を待っています（古い順）。'),
        h('ul', { class: 'pending-list' }, list.map(function (p) {
          var canSee = me && (me.admin || me.id === p.userId);
          return h('li', null,
            h('span', { class: 'recent-time' }, Wiki.formatDate(p.createdAt)), ' ',
            h('b', null, p.title), ' ',
            KIND_LABELS[p.kind] ? h('span', { class: 'rev-kind rev-kind-' + p.kind }, KIND_LABELS[p.kind]) : null, ' ',
            canSee ? h('span', { class: 'recent-meta' }, '（', h('a', { href: Wiki.revisionUrl(p.id) }, me.admin ? '中身を見る・承認する' : '中身を見る'), '）') : null, ' … ',
            Wiki.userLabel(p),
            p.summary ? h('span', { class: 'rev-summary' }, '（' + p.summary + '）') : null);
        })));
    }, function (e) {
      box.replaceChildren(Wiki.messageBox('error', e.message));
    });
  }

  /** 変更履歴（記事のタブの「履歴」） */
  function showHistory(title) {
    var ui = Wiki.layout({ page: title, exists: true, active: 'history' });
    ui.heading.textContent = '「' + title + '」の変更履歴';
    Wiki.setDocTitle('「' + title + '」の変更履歴');
    var box = h('div', null, h('p', { class: 'results-info' }, '読み込み中…'));
    ui.body.append(box);
    Promise.all([Wiki.api('/api/history?title=' + encodeURIComponent(title)), Wiki.me()]).then(function (r) {
      var data = r[0];
      var me = r[1].user;
      box.replaceChildren();
      if (!data.revisions.length) {
        box.append(h('p', null, 'このページの履歴はありません。'));
        return;
      }
      box.append(h('p', { class: 'results-info' }, '公開された版の一覧です（新しい順）。「差分」で、ひとつ前の版から何が変わったかを見られます。' +
        (me && me.admin ? '運営は、差分の画面から前の版に戻せます。' : '')));
      box.append(h('ul', { class: 'history-list' }, data.revisions.map(function (rev) {
        var li = revisionLine(rev, { showTitle: false });
        if (rev.id === data.current) li.appendChild(h('span', { class: 'rev-current' }, '（いまの版）'));
        return li;
      })));
    }, function (e) {
      box.replaceChildren(Wiki.messageBox('error', e.message));
    });
  }

  /** 1 つの版：中身・差分。承認待ちのものは、運営には承認・差し戻しのボタン、書いた本人には取り下げのボタン */
  function showRevision(ui) {
    var id = params.get('id');
    var box = h('div', null, h('p', { class: 'results-info' }, '読み込み中…'));
    ui.body.append(box);
    Promise.all([Wiki.api('/api/revision?id=' + encodeURIComponent(id || '')), Wiki.loadIndex(), Wiki.me()]).then(function (r) {
      var data = r[0];
      var rev = data.revision;
      var me = r[2].user;
      var pending = rev.status === 'pending';
      var title = pending ? '「' + rev.title + '」への投稿（版 ' + rev.id + '）' : '「' + rev.title + '」の版 ' + rev.id;
      ui.heading.textContent = title;
      Wiki.setDocTitle(title);
      box.replaceChildren();

      var meta = h('table', { class: 'rev-meta' }, h('tbody', null,
        h('tr', null, h('th', null, 'ページ'), h('td', null, h('a', { href: Wiki.pageUrl(rev.title) }, rev.title), ' ・ ', h('a', { href: Wiki.historyUrl(rev.title) }, '履歴'))),
        h('tr', null, h('th', null, '書いた人'), h('td', null, Wiki.userLabel(rev))),
        h('tr', null, h('th', null, pending ? '投稿' : '日時'), h('td', null, Wiki.formatDate(rev.createdAt), rev.reviewedAt && rev.reviewedAt !== rev.createdAt ? '（' + (rev.status === 'approved' ? '公開' : '対応') + '：' + Wiki.formatDate(rev.reviewedAt) + '）' : '')),
        h('tr', null, h('th', null, '状態'), h('td', null, statusBadge(rev), KIND_LABELS[rev.kind] ? [' ', h('span', { class: 'rev-kind rev-kind-' + rev.kind }, KIND_LABELS[rev.kind])] : null)),
        rev.summary ? h('tr', null, h('th', null, '要約'), h('td', null, rev.summary)) : null,
        rev.note && rev.status !== 'rejected' ? h('tr', null, h('th', null, '運営のメモ'), h('td', null, rev.note)) : null));
      box.append(meta);

      if (pending && data.outdated) {
        box.append(Wiki.messageBox('warning', 'この投稿を書きはじめたあとに、記事が更新されています。下の差分は「いま公開中の版」との比較なので、承認すると、そのあいだの変更が消えることがあります。'));
      }
      if (pending && data.protectedPage) {
        box.append(Wiki.messageBox('warning', 'このページ（利用規約・ライセンス・画像のルール）は、特に注意して確認してください。'));
      }
      var result = h('div', { class: 'review-result', 'aria-live': 'polite' });
      var actions = h('div', { class: 'review-actions' });
      if (pending && data.canReview) {
        var note = h('input', { type: 'text', id: 'review-note', maxlength: 200, placeholder: '差し戻すときは理由を書くと、投稿した人に伝わります（任意）' });
        var approve = h('button', { type: 'button', id: 'review-approve', class: 'mw-ui-button mw-ui-progressive' }, '承認して公開する');
        var reject = h('button', { type: 'button', id: 'review-reject', class: 'mw-ui-button mw-ui-destructive' }, '差し戻す');
        var act = function (action) {
          approve.disabled = true; reject.disabled = true;
          Wiki.api('/api/review', { id: rev.id, action: action, note: note.value }).then(function () {
            result.replaceChildren(Wiki.messageBox('success', action === 'approve'
              ? ['承認して公開しました。', h('a', { href: Wiki.pageUrl(rev.title) }, '記事を見る'), '・', h('a', { href: './?special=pending' }, '承認待ちの一覧へ')]
              : ['差し戻しました。', h('a', { href: './?special=pending' }, '承認待ちの一覧へ')]));
            actions.remove();
          }, function (e) {
            approve.disabled = false; reject.disabled = false;
            result.replaceChildren(Wiki.messageBox('error', e.message));
          });
        };
        approve.addEventListener('click', function () { act('approve'); });
        reject.addEventListener('click', function () { act('reject'); });
        actions.append(h('label', { for: 'review-note', class: 'review-note-label' }, 'メモ'), note, approve, reject);
        if (rev.userId && !rev.admin) actions.append(h('a', { href: Wiki.contributionsUrl(rev.userId), class: 'review-user-link' }, 'この人の投稿の記録・投稿禁止'));
      } else if (pending && me && me.id === rev.userId) {
        var withdraw = h('button', { type: 'button', id: 'withdraw', class: 'mw-ui-button' }, 'この投稿を取り下げる');
        withdraw.addEventListener('click', function () {
          if (!window.confirm('この投稿を取り下げますか？（取り下げたあとは、承認されません）')) return;
          Wiki.api('/api/withdraw', { id: rev.id }).then(function () {
            result.replaceChildren(Wiki.messageBox('success', '取り下げました。'));
            actions.remove();
          }, function (e) { result.replaceChildren(Wiki.messageBox('error', e.message)); });
        });
        actions.append(h('a', { href: Wiki.editUrl(rev.title), class: 'mw-ui-button' }, '書き直す'), withdraw,
          h('span', { class: 'step-note' }, '同じページをもう一度投稿すると、この投稿が新しい内容に置き換わります。'));
      } else if (rev.status === 'approved' && me && me.admin && rev.body != null && rev.id !== data.current) {
        var revertNote = h('input', { type: 'text', id: 'revert-note', maxlength: 80, placeholder: '戻す理由（任意。履歴に残ります）' });
        var revertBtn = h('button', { type: 'button', id: 'revert', class: 'mw-ui-button' }, 'この版に戻す');
        revertBtn.addEventListener('click', function () {
          if (!window.confirm('「' + rev.title + '」を、この版（' + rev.id + '）の内容に戻しますか？')) return;
          revertBtn.disabled = true;
          Wiki.api('/api/revert', { id: rev.id, note: revertNote.value }).then(function () {
            result.replaceChildren(Wiki.messageBox('success', ['この版の内容に戻しました。', h('a', { href: Wiki.pageUrl(rev.title) }, '記事を見る')]));
            actions.remove();
          }, function (e) { revertBtn.disabled = false; result.replaceChildren(Wiki.messageBox('error', e.message)); });
        });
        actions.append(revertNote, revertBtn);
      }
      if (rev.status === 'approved' && me && me.admin && rev.id === data.current) {
        var delBtn = h('button', { type: 'button', id: 'delete-page', class: 'mw-ui-button mw-ui-destructive' }, 'このページを削除する');
        delBtn.addEventListener('click', function () {
          var why = window.prompt('「' + rev.title + '」を削除します。理由を書いてください（履歴に残ります。あとから前の版に戻せます）', '');
          if (why === null) return;
          Wiki.api('/api/delete', { title: rev.title, note: why }).then(function () {
            result.replaceChildren(Wiki.messageBox('success', 'ページを削除しました。'));
            actions.remove();
          }, function (e) { result.replaceChildren(Wiki.messageBox('error', e.message)); });
        });
        actions.append(delBtn);
      }
      if (actions.children.length) box.append(actions);
      box.append(result);

      // 差分
      box.append(h('h2', null, data.compare ? '差分（' + data.compare.label + '・版 ' + data.compare.id + ' → この版）' : (rev.body == null ? '削除' : '差分（新しいページ）')));
      if (rev.body == null) box.append(h('p', null, 'この版で、ページが削除されました。'));
      else box.append(Wiki.renderDiff(data.compare ? data.compare.body : '', rev.body));

      // 中身（描画したもの）
      if (rev.body != null) {
        var rendered = h('div', { class: 'mw-body-content rev-preview' });
        box.append(h('h2', null, 'この版の見た目'), rendered);
        Wiki.renderInto(rendered, rev.body, Wiki.pageSet(r[1]));
      }
    }, function (e) {
      ui.heading.textContent = '版が見つかりません';
      box.replaceChildren(Wiki.messageBox('error', e.status === 404 ? 'その版はありません（承認待ちの投稿は、書いた本人と運営だけが見られます。ログインしているか確かめてください）。' : e.message));
    });
  }

  /** その人の投稿の記録。運営には投稿禁止のボタン */
  function contributions(ui) {
    var box = h('div', null, h('p', { class: 'results-info' }, '読み込み中…'));
    ui.body.append(box);
    Promise.all([Wiki.api('/api/contributions?user=' + encodeURIComponent(params.get('user') || '')), Wiki.me()]).then(function (r) {
      var data = r[0];
      var me = r[1].user;
      var u = data.user;
      var self = me && me.id === u.id;
      ui.heading.textContent = self ? '自分の投稿' : u.name + ' さんの投稿';
      Wiki.setDocTitle(ui.heading.textContent);
      box.replaceChildren(h('p', null, Wiki.userLabel({ name: u.name, verified: u.verified, admin: u.admin })));
      if (self && !u.verified && !u.admin) {
        box.append(h('p', { class: 'field-hint' }, 'VoiceMC の Discord で認証し、Minecraft のアカウントと連携すると「✔ 認証済み」のバッジが付きます（次にログインしたときに反映されます。くわしくは ',
          h('a', { href: Wiki.pageUrl('Discordとの連携') }, 'Discordとの連携'), '）。'));
      }
      if (u.username) {
        box.append(h('p', { class: 'staff-info' }, '運営向け：Discord のユーザー名 ', h('code', null, u.username), '・ID ', h('code', null, u.id), '・はじめてのログイン ' + Wiki.formatDate(u.since),
          u.blocked ? h('b', { class: 'pt-blocked' }, '・投稿禁止中' + (u.blockedReason ? '（' + u.blockedReason + '）' : '')) : null));
      }
      if (data.canModerate) {
        var reason = h('input', { type: 'text', id: 'block-reason', maxlength: 100, placeholder: '理由（本人に見えます）' });
        var btn = h('button', { type: 'button', id: 'block-user', class: 'mw-ui-button' + (u.blocked ? '' : ' mw-ui-destructive') }, u.blocked ? '投稿禁止を解除する' : '投稿禁止にする');
        var res = h('div', { 'aria-live': 'polite' });
        btn.addEventListener('click', function () {
          if (!u.blocked && !window.confirm(u.name + ' さんを投稿禁止にしますか？（承認待ちの投稿は、すべて差し戻しになります）')) return;
          Wiki.api('/api/block', { userId: u.id, blocked: !u.blocked, reason: reason.value }).then(function () {
            res.replaceChildren(Wiki.messageBox('success', u.blocked ? '投稿禁止を解除しました。' : '投稿禁止にしました。'));
            btn.remove(); reason.remove();
          }, function (e) { res.replaceChildren(Wiki.messageBox('error', e.message)); });
        });
        box.append(h('div', { class: 'review-actions' }, u.blocked ? null : reason, btn), res);
      }
      if (!data.revisions.length) {
        box.append(h('p', null, self ? 'まだ投稿していません。' : '公開された投稿はまだありません。'));
        return;
      }
      var all = self || (me && me.admin);
      box.append(h('p', { class: 'results-info' }, all ? '投稿の一覧です（新しい順。承認待ち・差し戻しも出ています）。' : '公開された投稿の一覧です（新しい順）。'),
        h('ul', { class: 'history-list' }, data.revisions.map(function (rev) {
          return revisionLine(rev, { showAuthor: false, showStatus: all });
        })));
    }, function (e) {
      ui.heading.textContent = '投稿の記録';
      box.replaceChildren(Wiki.messageBox('error', e.message));
    });
  }

  /** 承認待ちの画像（運営）。投稿が承認されると、その投稿で使っている画像も公開される */
  function pendingImages(ui) {
    var box = h('div', null, h('p', { class: 'results-info' }, '読み込み中…'));
    ui.body.append(box);
    Wiki.api('/api/images').then(function (data) {
      box.replaceChildren(h('p', null, 'アップロードされて、まだ公開されていない画像です。その画像を使った投稿を承認すると、画像も公開されます。ルールに合わない画像は削除してください（同じ画像は二度と上げられなくなります）。'));
      if (!data.images.length) { box.append(h('p', null, 'いま承認待ちの画像はありません。')); return; }
      box.append(h('ul', { class: 'image-review-list' }, data.images.map(function (img) {
        var li = h('li', null,
          h('a', { href: '/files/' + img.key, target: '_blank', rel: 'noopener' }, h('img', { src: '/files/' + img.key, alt: img.name || img.key, loading: 'lazy' })),
          h('div', null, img.name || img.key, ' ・ ', Math.round(img.size / 1024) + 'KB ・ ', Wiki.formatDate(img.created_at), ' ・ ',
            Wiki.userLabel({ name: img.uploader, id: img.user_id })));
        var del = h('button', { type: 'button', class: 'mw-ui-button mw-ui-destructive' }, '削除');
        del.addEventListener('click', function () {
          if (!window.confirm('この画像を削除しますか？')) return;
          Wiki.api('/api/images/delete', { key: img.key }).then(function () { li.remove(); }, function (e) { window.alert(e.message); });
        });
        li.appendChild(del);
        return li;
      })));
    }, function (e) { box.replaceChildren(Wiki.messageBox('error', e.message)); });
  }

  var LOG_LABELS = { approve: '承認', reject: '差し戻し', revert: '前の版に戻す', delete: 'ページを削除', block: '投稿禁止', unblock: '投稿禁止を解除', feature: 'おすすめ記事にする', unfeature: 'おすすめ記事から外す' };
  /** 運営の操作の記録（運営） */
  function staffLog(ui) {
    var box = h('div', null, h('p', { class: 'results-info' }, '読み込み中…'));
    ui.body.append(box);
    Wiki.api('/api/log').then(function (data) {
      box.replaceChildren(h('p', { class: 'results-info' }, '運営の操作の記録です（新しい順、最大 200 件）。'));
      if (!data.log.length) { box.append(h('p', null, 'まだ記録はありません。')); return; }
      box.append(h('ul', { class: 'history-list' }, data.log.map(function (l) {
        return h('li', null, h('span', { class: 'recent-time' }, Wiki.formatDate(l.at)), ' ', h('b', null, LOG_LABELS[l.action] || l.action), ' ',
          l.target || '', l.detail ? '（' + l.detail + '）' : '', ' … ', l.actor || '');
      })));
    }, function (e) { box.replaceChildren(Wiki.messageBox('error', e.message)); });
  }

  // ---------------------------------------------------------------------------
  // 検索（ページ名と本文の全文）
  // ---------------------------------------------------------------------------
  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /** 文字列を、一致した部分だけ太字の要素にして返す */
  function highlight(text, re) {
    var out = [];
    var last = 0;
    text.replace(re, function (m, offset) {
      if (offset > last) out.push(text.slice(last, offset));
      out.push(h('span', { class: 'searchmatch' }, m));
      last = offset + m.length;
      return m;
    });
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  /** 本文の中で最初に見つかった場所の前後を切り出す */
  function snippet(text, re) {
    re.lastIndex = 0;
    var m = re.exec(text);
    if (!m) return null;
    var start = Math.max(0, m.index - 40);
    var end = Math.min(text.length, m.index + m[0].length + 80);
    return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
  }

  function showSearch(raw) {
    var q = Wiki.normalizeTitle(raw);
    Promise.all([Wiki.loadIndex(), Wiki.loadSearch()]).then(function (r) {
      var list = r[0];
      var full = r[1];
      // ページ名と完全に一致したら、そのページを開く
      if (q && list && list.some(function (p) { return p.title === q; })) {
        location.replace(Wiki.pageUrl(q));
        return;
      }

      var ui = Wiki.layout({ special: true });
      ui.heading.textContent = '検索結果';
      Wiki.setDocTitle(q ? '「' + q + '」の検索結果' : '検索');

      if (!q) {
        ui.body.append(h('p', null, '上の検索ボックスにキーワードを入力してください。'));
        return;
      }
      if (!list) {
        ui.body.append(Wiki.messageBox('error', 'ページ一覧を読み込めなかったため、検索できませんでした。'));
        return;
      }

      if (!Wiki.rules.checkTitle(q)) {
        ui.body.append(h('p', { class: 'mw-search-createlink' },
          'ページ「', h('a', { href: Wiki.editUrl(q), class: 'new', title: q + '（存在しないページ）' }, q), '」を新規作成しましょう。'));
      }

      var textOf = {};
      (full || []).forEach(function (p) { textOf[p.title] = p.text; });
      var re = new RegExp(escapeRegExp(q), 'giu');
      function hit(s) { re.lastIndex = 0; return re.test(s || ''); }
      var results = list.filter(function (p) { return hit(p.title) || hit(textOf[p.title] || p.excerpt); });
      results.sort(function (a, b) {
        var at = hit(a.title) ? 0 : 1;
        var bt = hit(b.title) ? 0 : 1;
        return at - bt || a.title.localeCompare(b.title, 'ja');
      });

      if (!results.length) {
        ui.body.append(h('p', { class: 'mw-search-nonefound' }, '「' + q + '」に一致するページはありませんでした。'));
        return;
      }
      ui.body.append(
        h('p', { class: 'results-info' }, results.length + ' 件見つかりました（ページ名と本文から探しています）'),
        h('ul', { class: 'mw-search-results' }, results.map(function (p) {
          var body = snippet(textOf[p.title] || '', re) || p.excerpt || '';
          re.lastIndex = 0;
          return h('li', { class: 'mw-search-result' },
            h('div', { class: 'mw-search-result-heading' },
              h('a', { href: Wiki.pageUrl(p.title), title: p.title }, highlight(p.title, re))),
            h('div', { class: 'searchresult' }, highlight(body, re)));
        })));
    });
  }

  // 表示するものを決める（上の関数や表を定義したあとに呼ぶ）
  if (params.has('search')) showSearch(params.get('search') || '');
  else if (params.has('category')) showCategory(Wiki.normalizeTitle(params.get('category')));
  else if (params.get('special')) showSpecial(params.get('special'));
  else showPage(params.get('p') ? Wiki.normalizeTitle(params.get('p')) : cfg.mainPage);
})();
