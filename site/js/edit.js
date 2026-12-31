// 編集画面：edit.html?p=ページ名（ページ名なし＝新規作成）
// Wiki で書いてプレビューし、Discord でログインして「投稿する」を押す。運営が承認すると公開される（運営の投稿はすぐ公開）。
(function () {
  'use strict';

  var Wiki = window.Wiki;
  var cfg = Wiki.config;
  var R = Wiki.rules;
  var h = Wiki.h;

  var requested = Wiki.normalizeTitle(Wiki.params().get('p') || '');
  var indexPromise = Wiki.loadIndex();
  var indexList = null;
  indexPromise.then(function (list) { indexList = list; });

  // 一覧に無いページは取りに行かない（404 を出さないため）。版の番号（rev）は、投稿のときに「どの版を直したか」として送る
  var loadPage = (requested && !R.checkTitle(requested))
    ? indexPromise.then(function (list) {
      if (list && !list.some(function (p) { return p.title === requested; })) return { src: null };
      return Wiki.fetchPageInfo(requested).then(function (info) { return info ? info : { src: null }; });
    }).catch(function (err) { return { error: err }; })
    : Promise.resolve({ src: null });

  loadPage.then(function (r) {
    if (r.error) {
      var ui = Wiki.layout({ page: requested, exists: true, active: 'edit' });
      ui.heading.textContent = '「' + requested + '」を編集中';
      Wiki.setDocTitle('編集');
      ui.body.append(Wiki.messageBox('error', [
        'ページを読み込めませんでした。通信状況を確認して、',
        h('a', { href: location.href }, 'もう一度読み込んで'), 'ください。',
      ]));
      return;
    }
    buildEditor(r.src != null, r.src, r.rev || null);
  });

  // 新しいページのひな形（[[カテゴリ:...]] 付き）
  var TEMPLATES = {
    '攻略': [
      '（この攻略で何ができるようになるかを、1〜2行で書きます）',
      '',
      '## 必要なもの',
      '',
      '- ',
      '- ',
      '',
      '## やり方',
      '',
      '1. ',
      '2. ',
      '3. ',
      '',
      '## コツ・注意点',
      '',
      '- ',
      '',
      '## 関連ページ',
      '',
      '- [[はじめかた]]',
      '',
      '[[カテゴリ:攻略]]',
      '',
    ].join('\n'),
    '建築紹介': [
      '（どんな建物かを、ひとことで）',
      '',
      '## 基本情報',
      '',
      '| 項目 | 内容 |',
      '| --- | --- |',
      '| 作った人 | [[スキン:MCID]] |',
      '| 場所 | （ワールドの名前など。座標は作った人がいいと言ったときだけ） |',
      '| 完成した日 | 2026年◯月◯日 |',
      '',
      '## 写真',
      '',
      '（X にポストした写真の URL を、下の行の URL と入れかえます）',
      '',
      '[[埋め込み:https://x.com/ユーザー名/status/1234567890]]',
      '',
      '## 見どころ',
      '',
      '- ',
      '',
      '[[カテゴリ:建築]]',
      '',
    ].join('\n'),
    'イベント': [
      '（どんなイベントかを、ひとことで）',
      '',
      '## 日時・場所',
      '',
      '| 項目 | 内容 |',
      '| --- | --- |',
      '| 日時 | 2026年◯月◯日 ◯時〜 |',
      '| 場所 | |',
      '| 主催 | |',
      '',
      '## ルール',
      '',
      '- ',
      '',
      '## 結果',
      '',
      '- ',
      '',
      '[[カテゴリ:イベント]]',
      '',
    ].join('\n'),
    'プレイヤー紹介': [
      '[[スキン:MCID|64]]',
      '',
      '（どんな人かを、ひとことで。本人に「書いていい？」と聞いてから書いてね）',
      '',
      '## プロフィール',
      '',
      '| 項目 | 内容 |',
      '| --- | --- |',
      '| MCID | [[スキン:MCID]] |',
      '| よくいる場所 | |',
      '| 好きなこと | |',
      '',
      '## 作ったもの・活動',
      '',
      '- ',
      '',
      '[[カテゴリ:プレイヤー]]',
      '',
    ].join('\n'),
    'よくある質問': [
      '## 質問1',
      '',
      '答え',
      '',
      '## 質問2',
      '',
      '答え',
      '',
      '[[カテゴリ:よくある質問]]',
      '',
    ].join('\n'),
  };

  /** localStorage は使えないことがあるので必ず try で囲む */
  function store(key, value) {
    try {
      if (value === undefined) return window.localStorage.getItem(key);
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch (e) { /* 使えなくても動くようにする */ }
    return null;
  }

  function buildEditor(exists, original, baseRev) {
    var hasTitle = !!requested;
    var ui = hasTitle
      ? Wiki.layout({ page: requested, exists: exists, active: 'edit' })
      : Wiki.layout({ special: true });

    function currentTitle() {
      return Wiki.normalizeTitle(exists ? requested : titleInput.value);
    }

    function updateHeading() {
      var t = hasTitle ? requested : currentTitle();
      if (exists) ui.heading.textContent = '「' + t + '」を編集中';
      else if (t) ui.heading.textContent = '「' + t + '」を作成中';
      else ui.heading.textContent = '新しいページを作成';
      Wiki.setDocTitle(ui.heading.textContent);
    }

    // ---- 入力欄 -------------------------------------------------------------
    var titleInput = h('input', {
      type: 'text', id: 'wpTitle', name: 'title', maxlength: R.TITLE_MAX_CHARS * 2, autocomplete: 'off',
      readonly: exists ? true : null, 'aria-describedby': 'title-hint', placeholder: '例: はじめかた',
    });
    titleInput.value = requested;
    var TITLE_HINT = '使える文字：文字・数字・空白・_ - ( ) （ ） ・ ー（60文字まで）';
    var titleHint = h('div', { id: 'title-hint', class: 'field-hint' },
      exists ? '既にあるページの名前は変更できません。' : TITLE_HINT);

    var textarea = h('textarea', {
      id: 'wpTextbox1', name: 'content', rows: 25, spellcheck: 'false',
      'aria-label': '本文（Markdown）', placeholder: '本文を Markdown で書きます。書き方は「Wikiの書き方」を見てください。',
    });
    textarea.value = original || '';
    var counter = h('div', { id: 'size-counter', class: 'size-counter', 'aria-live': 'polite' });

    // ---- 書式ボタン -----------------------------------------------------------
    var tools = [
      { label: '太字', title: '太字', run: function () { wrap('**', '**', '太字'); } },
      { label: '見出し', title: '見出し（行頭に ## を付ける）', run: function () { prefixLines('## ', '見出し', /^#{1,6}\s*/); } },
      { label: 'リスト', title: '箇条書き（行頭に - を付ける）', run: function () { prefixLines('- ', '項目', /^[-*+]\s+/); } },
      { label: '内部リンク', title: 'Wiki 内のページへのリンク [[ページ名]]', run: function () { wrap('[[', ']]', 'ページ名'); } },
      { label: '外部リンク', title: '外部サイトへのリンク [文字](URL)', run: externalLink },
      { label: 'コード', title: 'コード（複数行なら ``` で囲む）', run: code },
      { label: '表', title: '表を挿入', run: table },
      { label: '画像', title: '画像をアップロードして貼る（自分で撮ったスクショ・自分で作った画像だけ。「画像のルール」を見てください）', run: pickImage },
      { label: 'X・YouTube', title: 'X のポスト・YouTube の動画を [[埋め込み:URL]] で貼る（「画像のルール」を見てください）', run: embed },
      { label: 'スキン', title: 'プレイヤーのスキンの顔 [[スキン:MCID]]', run: function () { wrap('[[スキン:', ']]', 'MCID'); } },
    ];
    var toolbar = h('div', { class: 'wikiEditor-toolbar', role: 'toolbar', 'aria-label': '書式' },
      tools.map(function (t) {
        return h('button', { type: 'button', class: 'tool-button', title: t.title, onclick: function () { t.run(); } }, t.label);
      }));

    // ---- タブ（編集 / プレビュー） -------------------------------------------
    var tabEdit = h('button', { type: 'button', role: 'tab', id: 'tab-edit', class: 'edit-tab', 'aria-selected': 'true', 'aria-controls': 'edit-pane' }, '編集');
    var tabPreview = h('button', { type: 'button', role: 'tab', id: 'tab-preview', class: 'edit-tab', 'aria-selected': 'false', 'aria-controls': 'preview-pane' }, 'プレビュー');
    var previewHeading = h('h1', { class: 'firstHeading preview-heading' });
    var previewBody = h('div', { id: 'wikiPreview', class: 'mw-body-content' });
    // ---- 新しいページのひな形 -----------------------------------------------------
    var templateBar = exists ? null : h('div', { class: 'template-bar', role: 'group', 'aria-label': 'ひな形' },
      h('span', { class: 'template-label' }, 'ひな形：'),
      Object.keys(TEMPLATES).map(function (name) {
        return h('button', { type: 'button', class: 'tool-button template-button', title: '「' + name + '」の型を入れる', onclick: function () { applyTemplate(name); } }, name);
      }));
    var draftStatus = h('span', { id: 'draft-status', class: 'draft-status', 'aria-live': 'polite' });
    var uploadStatus = h('div', { id: 'upload-status', class: 'upload-status', 'aria-live': 'polite' });
    var fileInput = h('input', { type: 'file', id: 'image-file', accept: 'image/png,image/jpeg,image/webp,image/avif,image/gif', hidden: true });
    var draftBox = h('div', { id: 'draft-box' });
    var editPane = h('div', { id: 'edit-pane', role: 'tabpanel', 'aria-labelledby': 'tab-edit' },
      templateBar, toolbar, fileInput, uploadStatus, textarea, h('div', { class: 'edit-meta' }, draftStatus, counter));
    var previewPane = h('div', { id: 'preview-pane', role: 'tabpanel', 'aria-labelledby': 'tab-preview', hidden: true },
      Wiki.messageBox('warning', 'これはプレビューです。まだ投稿されていません。', { class: 'previewnote' }),
      previewHeading, previewBody);

    // ---- 投稿する ---------------------------------------------------------------
    var summaryInput = h('input', {
      type: 'text', id: 'wpSummary', name: 'summary', maxlength: R.SUMMARY_MAX_CHARS, autocomplete: 'off',
      placeholder: '例：村人の交易の表を足した', 'aria-describedby': 'summary-hint',
    });
    var agreeBox = h('input', { type: 'checkbox', id: 'wpAgree', name: 'agree' });
    var submitButton = h('button', { type: 'button', id: 'submit-button', class: 'mw-ui-button mw-ui-progressive' }, '投稿する');
    var loginBox = h('div', { id: 'login-box' });
    var result = h('div', { id: 'submit-result', 'aria-live': 'polite' });
    var cancelLink = h('a', { href: hasTitle ? Wiki.pageUrl(requested) : './', id: 'mw-editform-cancel' }, 'キャンセル');

    var licenseLink = h('a', { href: cfg.contentLicense.url, target: '_blank', rel: 'license noopener noreferrer' }, cfg.contentLicense.name);
    var termsLink = h('a', { href: Wiki.pageUrl(cfg.termsPage), target: '_blank' }, '利用規約');

    var steps = h('section', { class: 'editOptions submit-steps', id: 'submit-steps', 'aria-labelledby': 'submit-steps-title' },
      h('h2', { id: 'submit-steps-title', class: 'submit-steps-title' }, '投稿する'),
      loginBox,
      h('div', { class: 'edit-field' },
        h('label', { for: 'wpSummary' }, '編集の要約'),
        summaryInput,
        h('div', { id: 'summary-hint', class: 'field-hint' }, '何を変えたかを短く書くと、運営が確認しやすくなります（' + R.SUMMARY_MAX_CHARS + '文字まで。書かなくてもかまいません）')),
      h('div', { class: 'edit-agree' },
        agreeBox, ' ',
        h('label', { for: 'wpAgree' }, termsLink, 'に同意し、投稿する文章が ', licenseLink,
          ' で公開されることと、他人の文章や画像を勝手に使っていないことを確認しました（',
          h('a', { href: Wiki.pageUrl(cfg.termsEasyPage), target: '_blank' }, 'かんたん版'), '）')),
      h('div', { class: 'editButtons' }, submitButton, ' ', cancelLink),
      result,
      h('p', { class: 'edit-legal' },
        '投稿すると、あなたの Discord の表示名が「だれが書いたか」として履歴に残ります。運営が確認して承認すると、このページに反映されます。'));

    // ---- 画像付きの詳しい手順（「投稿のしかた」ページを読み込んで表示） ---------------
    var guideBody = h('div', { id: 'howto-body', class: 'mw-body-content howto-body' }, h('p', { class: 'preview-empty' }, '読み込み中…'));
    var guide = h('details', { id: 'howto', class: 'howto' },
      h('summary', null, '画像付きの詳しい手順（はじめての方はこちら）'),
      guideBody);
    guide.open = store('wiki-howto-closed') !== '1';
    guide.addEventListener('toggle', function () { store('wiki-howto-closed', guide.open ? null : '1'); });

    var form = h('form', { id: 'editform', novalidate: true },
      Wiki.messageBox('info', [
        'Discord のアカウントがあれば、だれでも編集して投稿できます。ここで書いてプレビューしたあと、下の「投稿する」を押してください。運営が確認してから公開されます。',
        '書き方は ', h('a', { href: Wiki.pageUrl(cfg.helpPage), target: '_blank' }, 'Wikiの書き方'),
        '（', h('a', { href: Wiki.pageUrl(cfg.helpEasyPage), target: '_blank' }, 'かんたん版'), '）を見てください。',
      ], { class: 'editnotice' }),
      draftBox,
      h('div', { class: 'edit-field' }, h('label', { for: 'wpTitle' }, 'ページ名'), titleInput, titleHint),
      h('div', { class: 'edit-tabs', role: 'tablist', 'aria-label': '編集とプレビュー' }, tabEdit, tabPreview),
      editPane,
      previewPane,
      steps,
      guide);

    ui.body.append(form);
    updateHeading();
    updateCounter();
    updateTitleHint();

    // ---- 下書きの自動保存（このブラウザの中だけ） -------------------------------------
    var DRAFT_KEY = 'wiki-draft:' + (exists ? requested : '__new__:' + requested);
    var saveTimer = null;
    function readDraft() {
      try {
        var d = JSON.parse(window.localStorage.getItem(DRAFT_KEY) || 'null');
        return d && typeof d.content === 'string' ? d : null;
      } catch (e) { return null; }
    }
    function discardDraft() {
      try { window.localStorage.removeItem(DRAFT_KEY); } catch (e) { /* 何もしない */ }
    }
    function writeDraft() {
      try {
        if (textarea.value === initialContent && (exists || titleInput.value === initialTitle)) {
          window.localStorage.removeItem(DRAFT_KEY);
          draftStatus.textContent = '';
          return;
        }
        var now = new Date().toISOString();
        window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ title: titleInput.value, content: textarea.value, savedAt: now }));
        draftStatus.textContent = '下書きを自動保存しました（' + (Wiki.formatDate(now).split(' ')[1] || '') + '）';
      } catch (e) {
        draftStatus.textContent = '';
      }
    }
    function scheduleSave() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(writeDraft, 600);
    }
    (function offerDraft() {
      var d = readDraft();
      if (!d) return;
      var norm = function (s) { return String(s || '').replace(/\r\n?/g, '\n').replace(/\n+$/, ''); };
      if (norm(d.content) === norm(original)) { discardDraft(); return; } // もう記事に反映されている
      var useButton = h('button', { type: 'button', id: 'draft-use', class: 'mw-ui-button mw-ui-progressive' }, '下書きを使う');
      var dropButton = h('button', { type: 'button', id: 'draft-discard', class: 'mw-ui-button' }, '下書きを捨てる');
      draftBox.replaceChildren(Wiki.messageBox('warning', [
        h('p', null, h('b', null, '前に書いていた下書きがあります'), '（' + Wiki.formatDate(d.savedAt) + ' に保存）。'),
        h('div', { class: 'editButtons' }, useButton, dropButton),
      ], { class: 'draft-notice' }));
      useButton.addEventListener('click', function () {
        textarea.value = d.content;
        if (!exists && d.title) titleInput.value = d.title;
        updateCounter();
        updateHeading();
        updateTitleHint();
        markChanged();
        draftBox.replaceChildren();
        draftStatus.textContent = '下書きを戻しました';
      });
      // ログインから戻ってきたときは、聞かずに下書きを戻す
      var back = null;
      try { back = window.sessionStorage.getItem('wiki-login-draft'); window.sessionStorage.removeItem('wiki-login-draft'); } catch (e) { back = null; }
      if (back === DRAFT_KEY) useButton.click();
      dropButton.addEventListener('click', function () {
        discardDraft();
        draftBox.replaceChildren();
      });
    })();

    function applyTemplate(name) {
      if (textarea.value.trim() && !window.confirm('いまの本文を「' + name + '」のひな形で置き換えますか？')) return;
      replaceRange(0, textarea.value.length, TEMPLATES[name]);
      textarea.setSelectionRange(0, 0);
      textarea.scrollTop = 0;
    }

    Promise.all([indexPromise, Wiki.fetchPageIfListed(cfg.howtoPage).catch(function () { return null; })]).then(function (r) {
      if (r[1]) {
        Wiki.renderInto(guideBody, r[1], Wiki.pageSet(r[0]), { toc: false, categories: false });
      } else {
        guideBody.replaceChildren(h('p', null, '「', h('a', { href: Wiki.pageUrl(cfg.howtoPage) }, cfg.howtoPage), '」のページを見てください。'));
      }
    });

    // ---- 状態 -----------------------------------------------------------------
    var handedOff = false; // 投稿したか・ログインの画面へ行くところか（このあとは離れるときの確認を出さない）
    var meUser = null;
    Wiki.me().then(function (me) {
      meUser = me.user;
      if (!meUser) {
        submitButton.textContent = 'Discord でログインして投稿する';
        loginBox.replaceChildren(Wiki.messageBox('info', [
          '投稿するには、Discord のアカウントでログインします。書いた内容は、このブラウザに下書きとして残るので、ログインしてから続けられます。',
        ]));
      } else if (meUser.blocked) {
        submitButton.disabled = true;
        loginBox.replaceChildren(Wiki.messageBox('error', '投稿が禁止されています' + (meUser.blockedReason ? '（理由：' + meUser.blockedReason + '）' : '') + '。わからないことは公式 Discord で運営に相談してください。'));
      } else {
        loginBox.replaceChildren(h('p', { class: 'login-as' }, Wiki.userLabel(meUser), ' としてログインしています。',
          meUser.admin ? ' 運営なので、投稿するとすぐ公開されます。' : ''));
        if (meUser.admin) submitButton.textContent = '保存する（すぐ公開）';
      }
    });
    var initialTitle = titleInput.value;
    var initialContent = textarea.value;
    function isDirty() {
      return !handedOff && (textarea.value !== initialContent || (!exists && titleInput.value !== initialTitle));
    }
    window.addEventListener('beforeunload', function (e) {
      if (isDirty()) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    // ---- イベント -------------------------------------------------------------
    textarea.addEventListener('input', function () {
      updateCounter();
      markChanged();
      scheduleSave();
    });
    titleInput.addEventListener('input', function () {
      scheduleSave();
      updateHeading();
      updateTitleHint();
      markChanged();
    });
    tabEdit.addEventListener('click', function () { showTab('edit'); });
    tabPreview.addEventListener('click', function () { showTab('preview'); });
    form.addEventListener('submit', function (e) { e.preventDefault(); });
    submitButton.addEventListener('click', submit);
    fileInput.addEventListener('change', function () {
      var f = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (f) uploadImage(f);
    });

    function markChanged() {
      handedOff = false;
      if (meUser && !meUser.blocked) submitButton.disabled = false;
    }

    function showTab(which) {
      var preview = which === 'preview';
      editPane.hidden = preview;
      previewPane.hidden = !preview;
      tabEdit.setAttribute('aria-selected', preview ? 'false' : 'true');
      tabPreview.setAttribute('aria-selected', preview ? 'true' : 'false');
      if (preview) renderPreview();
      else textarea.focus();
    }

    function renderPreview() {
      previewHeading.textContent = currentTitle() || '（ページ名が未入力です）';
      indexPromise.then(function (list) {
        if (!textarea.value.trim()) {
          previewBody.replaceChildren(h('p', { class: 'preview-empty' }, '本文が空です。'));
          return;
        }
        Wiki.renderInto(previewBody, textarea.value, Wiki.pageSet(list));
      });
    }

    function updateCounter() {
      var bytes = R.byteLength(textarea.value);
      counter.textContent = bytes.toLocaleString('ja-JP') + ' / ' + R.CONTENT_MAX_BYTES.toLocaleString('ja-JP') + ' バイト';
      counter.classList.toggle('over', bytes > R.CONTENT_MAX_BYTES);
    }

    function updateTitleHint() {
      if (exists) return;
      var t = currentTitle();
      titleHint.classList.remove('error');
      var msg = titleInput.value !== '' ? R.checkTitle(titleInput.value.normalize('NFC')) : null;
      if (msg) {
        titleHint.classList.add('error');
        titleHint.textContent = msg;
        return;
      }
      indexPromise.then(function (list) {
        if (t && list && list.some(function (p) { return p.title === t; })) {
          titleHint.classList.add('error');
          titleHint.replaceChildren('「' + t + '」は既にあります。', h('a', { href: Wiki.editUrl(t) }, 'そのページを編集する'), 'か、別の名前にしてください。');
        } else if (!titleHint.classList.contains('error')) {
          titleHint.textContent = TITLE_HINT;
        }
      });
    }

    // ---- 書式ボタンの処理 -----------------------------------------------------
    /** textarea の s〜e を text に置き換える（できれば元に戻す履歴を残す） */
    function replaceRange(s, e, text) {
      textarea.focus();
      textarea.setSelectionRange(s, e);
      var ok = false;
      try { ok = document.execCommand('insertText', false, text); } catch (err) { ok = false; }
      if (!ok || textarea.value.slice(s, s + text.length) !== text) {
        textarea.setRangeText(text, s, e, 'end');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }

    function wrap(before, after, placeholder) {
      var s = textarea.selectionStart;
      var e = textarea.selectionEnd;
      var sel = textarea.value.slice(s, e) || placeholder;
      replaceRange(s, e, before + sel + after);
      textarea.setSelectionRange(s + before.length, s + before.length + sel.length);
    }

    function prefixLines(prefix, placeholder, existing) {
      var v = textarea.value;
      var s = textarea.selectionStart;
      var e = textarea.selectionEnd;
      var ls = v.lastIndexOf('\n', s - 1) + 1;
      if (e > s && v.charAt(e - 1) === '\n') e--;
      var le = v.indexOf('\n', e);
      if (le < 0) le = v.length;
      var lines = v.slice(ls, le).split('\n');
      var out = lines.map(function (line) {
        var body = line.replace(existing, '');
        return prefix + (body || placeholder);
      }).join('\n');
      replaceRange(ls, le, out);
      if (lines.length === 1) textarea.setSelectionRange(ls + prefix.length, ls + out.length);
      else textarea.setSelectionRange(ls, ls + out.length);
    }

    function externalLink() {
      var s = textarea.selectionStart;
      var e = textarea.selectionEnd;
      var sel = textarea.value.slice(s, e);
      if (/^https?:\/\/\S+$/.test(sel)) {
        replaceRange(s, e, '[リンクの文字](' + sel + ')');
        textarea.setSelectionRange(s + 1, s + 7);
      } else {
        var label = sel || 'リンクの文字';
        replaceRange(s, e, '[' + label + '](https://)');
        var urlStart = s + label.length + 3;
        textarea.setSelectionRange(urlStart, urlStart + 8);
      }
    }

    function code() {
      var s = textarea.selectionStart;
      var e = textarea.selectionEnd;
      var sel = textarea.value.slice(s, e);
      if (sel.indexOf('\n') >= 0) {
        var before = (s > 0 && textarea.value.charAt(s - 1) !== '\n') ? '\n' : '';
        replaceRange(s, e, before + '```\n' + sel.replace(/\n$/, '') + '\n```\n');
      } else {
        wrap('`', '`', 'コード');
      }
    }

    /** [[埋め込み:URL]] を、ほかの文と分けて 1 行で入れる（URL を選んだ状態にする） */
    function embed() {
      var s = textarea.selectionStart;
      var e = textarea.selectionEnd;
      var v = textarea.value;
      var sel = v.slice(s, e).trim();
      var url = /^https?:\/\/\S+$/.test(sel) ? sel : 'https://x.com/';
      var before = (s > 0 && v.charAt(s - 1) !== '\n') ? '\n\n' : '';
      var text = before + '[[埋め込み:' + url + ']]\n';
      replaceRange(s, e, text);
      var urlStart = s + before.length + '[[埋め込み:'.length;
      textarea.setSelectionRange(urlStart, urlStart + url.length);
    }

    function table() {
      var s = textarea.selectionStart;
      var v = textarea.value;
      var lead = s === 0 ? '' : (v.slice(Math.max(0, s - 2), s) === '\n\n' ? '' : (v.charAt(s - 1) === '\n' ? '\n' : '\n\n'));
      var tpl = '| 見出し1 | 見出し2 |\n| --- | --- |\n| 内容 | 内容 |\n| 内容 | 内容 |\n';
      replaceRange(s, textarea.selectionEnd, lead + tpl);
    }

    // ---- 投稿 -----------------------------------------------------------------
    function showResult(type, children) {
      result.replaceChildren(Wiki.messageBox(type, children));
    }

    /** 投稿する本文（改行を LF にそろえ、最後に改行を付ける） */
    function currentContent() {
      var c = textarea.value.replace(/\r\n?/g, '\n');
      return c && c.charAt(c.length - 1) !== '\n' ? c + '\n' : c;
    }

    /** 投稿できない理由（なければ null）。クリックの中で同期的に呼ぶ */
    function problem() {
      var title = currentTitle();
      var content = currentContent();
      var err = R.checkTitle(title);
      if (err) return err;
      if (!exists && indexList && indexList.some(function (p) { return p.title === title; })) {
        return '「' + title + '」は既にあります。既存のページを編集してください。';
      }
      if (!content.trim()) return '本文が空です。';
      if (R.byteLength(content) > R.CONTENT_MAX_BYTES) {
        return '本文が長すぎます（' + R.CONTENT_MAX_BYTES.toLocaleString('ja-JP') + ' バイトまで）。ページを分けてください。';
      }
      var bad = R.findForbidden(content);
      if (bad.length) {
        return '使えない記述が含まれています：' + bad.map(function (b) { return b.label + '（' + b.line + '行目）'; }).join('、');
      }
      if (exists && content === currentContentOf(original)) return '内容が変更されていません。';
      return null;
    }
    function currentContentOf(s) {
      var c = String(s || '').replace(/\r\n?/g, '\n');
      return c && c.charAt(c.length - 1) !== '\n' ? c + '\n' : c;
    }

    function submit() {
      if (!meUser) {
        // 下書きを残して、ログインの画面へ。戻ってきたら下書きを自動で戻す
        writeDraft();
        try { window.sessionStorage.setItem('wiki-login-draft', DRAFT_KEY); } catch (e) { /* 戻ったときに「下書きを使う」を押してもらう */ }
        handedOff = true;
        location.href = Wiki.loginUrl();
        return;
      }
      var p = problem();
      if (p) { showResult('error', p); return; }
      if (!agreeBox.checked) {
        showResult('error', '「利用規約に同意し…」にチェックを入れてください。');
        agreeBox.focus();
        return;
      }
      var title = currentTitle();
      submitButton.disabled = true;
      showResult('info', '送っています…');
      Wiki.api('/api/edits', {
        title: title, body: currentContent(), summary: summaryInput.value,
        baseRev: baseRev, newPage: !exists, agree: true,
      }).then(function (res) {
        handedOff = true;
        clearTimeout(saveTimer);
        discardDraft();
        draftStatus.textContent = '';
        if (res.status === 'approved') {
          location.href = Wiki.pageUrl(title);
          return;
        }
        showResult('success', [
          h('p', null, h('b', null, res.replaced
            ? '承認待ちだった投稿を、新しい内容に置き換えました。'
            : '投稿しました。運営が確認して承認すると、このページに反映されます。')),
          h('p', null, h('a', { href: Wiki.revisionUrl(res.id) }, '投稿した内容を見る'), '・',
            h('a', { href: Wiki.contributionsUrl(meUser.id) }, '自分の投稿'), '・',
            h('a', { href: exists ? Wiki.pageUrl(title) : './' }, exists ? 'ページに戻る' : 'メインページへ')),
          h('p', { class: 'step-note' }, '承認される前なら、このまま書き直して、もう一度投稿できます（前の投稿が置き換わります）。'),
        ]);
      }, function (e) {
        submitButton.disabled = false;
        if (e.status === 401) {
          meUser = null;
          submitButton.textContent = 'Discord でログインして投稿する';
          showResult('error', 'ログインが切れました。もう一度ログインしてください（書いた内容は下書きに残ります）。');
          return;
        }
        showResult('error', e.message);
      });
    }

    // ---- 画像のアップロード -------------------------------------------------------
    var MAX_IMAGE_BYTES = 4 * 1024 * 1024;
    var MAX_IMAGE_SIDE = 1600;

    function setUploadStatus(text, isError) {
      uploadStatus.textContent = text;
      uploadStatus.classList.toggle('error', !!isError);
    }

    function pickImage() {
      if (!meUser) {
        setUploadStatus('画像を上げるには、Discord でログインしてください（下の「Discord でログインして投稿する」から）。', true);
        return;
      }
      if (meUser.blocked) {
        setUploadStatus('投稿が禁止されているため、画像を上げられません。', true);
        return;
      }
      fileInput.click();
    }

    function encodeCanvas(canvas, type, quality) {
      return new Promise(function (resolve) { canvas.toBlob(function (b) { resolve(b); }, type, quality); });
    }

    /** 大きい画像を縮め、AVIF（使えなければ WebP）にする。撮った場所などの情報もここで消える。GIF はそのまま */
    function prepareImage(file) {
      if (file.type === 'image/gif') return Promise.resolve(file);
      if (!/^image\/(png|jpeg|webp|avif)$/.test(file.type)) return Promise.reject(new Error('使える画像は PNG・JPEG・WebP・AVIF・GIF です。'));
      if (!window.createImageBitmap) return Promise.resolve(file);
      return createImageBitmap(file).then(function (bmp) {
        var scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bmp.width * scale));
        canvas.height = Math.max(1, Math.round(bmp.height * scale));
        canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
        if (bmp.close) bmp.close();
        return encodeCanvas(canvas, 'image/avif', 0.6).then(function (b) {
          return b && b.type === 'image/avif' ? b : encodeCanvas(canvas, 'image/webp', 0.86);
        }).then(function (b) {
          return b && b.type === 'image/webp' ? b : encodeCanvas(canvas, file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.88);
        });
      }, function () {
        throw new Error('画像を読み込めませんでした。別の画像で試してください。');
      });
    }

    function uploadImage(file) {
      setUploadStatus('画像を準備しています…');
      prepareImage(file).then(function (blob) {
        if (!blob || blob.size > MAX_IMAGE_BYTES) throw new Error('画像が大きすぎます（' + (MAX_IMAGE_BYTES / 1024 / 1024) + 'MB まで）。');
        setUploadStatus('画像を上げています…');
        return fetch('/api/images', {
          method: 'POST', credentials: 'same-origin', body: blob,
          headers: { 'Content-Type': blob.type || 'application/octet-stream', 'X-Wiki-Upload': '1', 'X-File-Name': encodeURIComponent(String(file.name || '').slice(0, 80)) },
        }).then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            if (!res.ok) throw new Error(data.error || '画像を上げられませんでした（' + res.status + '）。');
            return data;
          });
        });
      }).then(function (data) {
        var alt = String(file.name || '').replace(/\.[^.]+$/, '').replace(/[[\]()]/g, '').trim() || '画像の説明';
        var s0 = textarea.selectionStart;
        var e0 = textarea.selectionEnd;
        var v = textarea.value;
        var before = (s0 > 0 && v.charAt(s0 - 1) !== '\n') ? '\n\n' : '';
        replaceRange(s0, e0, before + '![' + alt + '](' + data.url + ')\n');
        var altStart = s0 + before.length + 2;
        textarea.setSelectionRange(altStart, altStart + alt.length);
        setUploadStatus(data.status === 'approved'
          ? '画像を貼りました。選ばれている文字を、何が写っているかの説明に書き換えてください。'
          : '画像を貼りました（運営が投稿を承認するまで、自分と運営にだけ見えます）。選ばれている文字を、何が写っているかの説明に書き換えてください。');
      }).catch(function (e) {
        setUploadStatus(e.message || '画像を上げられませんでした。', true);
      });
    }
  }
})();
