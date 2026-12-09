(function () {
  'use strict';

  var CONFIG = {
    dir: 'Book',
    manifest: 'Book/index.json',
    repo: 'Yefox/neat-reader',
    branch: 'main',
    apiCacheMs: 30 * 60 * 1000
  };

  var KEY = {
    font: 'txtShelf:fontSize',
    line: 'txtShelf:lineHeight',
    dark: 'txtShelf:dark',
    api: 'txtShelf:apiList',
    progress: 'txtShelf:progress:'
  };

  var state = {
    files: [],
    active: null,
    chapters: [],
    view: 'list'
  };

  function store(key, value) {
    try {
      if (value === undefined) return JSON.parse(localStorage.getItem(key) || 'null');
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      return null;
    }
  }

  function tidy(name) {
    return String(name || '').split('/').map(encodeURIComponent).join('/');
  }

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function normalizeManifest(data) {
    var list = Array.isArray(data) ? data : (data && data.files) || [];
    return list.map(function (item) {
      if (typeof item === 'string') return { name: item };
      return { name: item.name || item.file || item.path || '' };
    }).filter(function (item) {
      return item.name && /\.txt$/i.test(item.name);
    });
  }

  function mergeFiles(a, b) {
    var seen = {};
    var out = [];
    a.concat(b).forEach(function (item) {
      if (!item.name || seen[item.name]) return;
      seen[item.name] = 1;
      out.push(item);
    });
    return out.sort(function (x, y) {
      return x.name.localeCompare(y.name, 'zh-CN');
    });
  }

  async function decodeTxt(url) {
    var res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('读取失败 HTTP ' + res.status);
    var buf = await res.arrayBuffer();
    var bytes = new Uint8Array(buf);
    if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return new TextDecoder('utf-8').decode(buf.slice(3));
    }
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) {
      return new TextDecoder('utf-16le').decode(buf.slice(2));
    }
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) {
      return new TextDecoder('utf-16be').decode(buf.slice(2));
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch (e) {
      try {
        return new TextDecoder('gbk').decode(buf);
      } catch (e2) {
        return new TextDecoder('utf-8').decode(buf);
      }
    }
  }

  async function loadFromGithub(force) {
    if (!/(^|\.)github\.io$/i.test(location.hostname)) return [];
    if (!force) {
      var cached = store(KEY.api);
      if (cached && Date.now() - cached.time < CONFIG.apiCacheMs) return cached.files;
    }
    try {
      var api = 'https://api.github.com/repos/' + CONFIG.repo + '/contents/' +
        CONFIG.dir + '?ref=' + CONFIG.branch + '&t=' + Date.now();
      var res = await fetch(api, { cache: 'no-store' });
      if (!res.ok) return [];
      var data = await res.json();
      var files = (Array.isArray(data) ? data : []).filter(function (item) {
        return item.type === 'file' && /\.txt$/i.test(item.name);
      }).map(function (item) {
        return { name: item.name };
      });
      store(KEY.api, { time: Date.now(), files: files });
      return files;
    } catch (e) {
      return [];
    }
  }

  function findChapters(text) {
    var lines = text.split('\n');
    var offset = 0;
    var out = [];
    var pattern = /^\s*第[零〇一二三四五六七八九十百千万两\d]+[章节回卷部篇]/;
    for (var i = 0; i < lines.length && out.length < 400; i++) {
      var line = lines[i].trim();
      if (line && line.length <= 60 && pattern.test(line)) {
        out.push({ title: line, offset: offset + lines[i].indexOf(line.charAt(0)) });
      }
      offset += lines[i].length + 1;
    }
    return out;
  }

  function applyPrefs() {
    var fs = store(KEY.font) || 18;
    var lh = store(KEY.line) || 1.9;
    var dark = store(KEY.dark) || false;
    root.style.setProperty('--ts-font-size', fs + 'px');
    root.style.setProperty('--ts-line-height', lh);
    if (dark) root.classList.add('ts-dark');
    else root.classList.remove('ts-dark');
    themeBtn.textContent = dark ? '日间' : '夜间';
  }

  var root, fab, overlay, listEl, chapterEl, contentEl, readerEl;
  var titleEl, tipsEl, themeBtn, chapterWrap;

  function buildUI() {
    root = make('div', 'ts-root');

    fab = make('button', 'ts-fab', 'TXT 书架');
    fab.type = 'button';
    fab.title = '打开 Book 文件夹中的 TXT 图书';
    root.appendChild(fab);

    overlay = make('div', 'ts-overlay');
    overlay.hidden = true;

    var panel = make('div', 'ts-panel');

    var bar = make('header', 'ts-bar');
    titleEl = make('div', 'ts-bar-title', 'TXT 书架');
    bar.appendChild(titleEl);

    var tools = make('div', 'ts-tools');
    function tool(label, action, title) {
      var btn = make('button', 'ts-tool', label);
      btn.type = 'button';
      btn.dataset.act = action;
      if (title) btn.title = title;
      tools.appendChild(btn);
      return btn;
    }
    tool('书架', 'back', '返回文件列表');
    tool('A−', 'smaller', '缩小字号');
    tool('A＋', 'bigger', '放大字号');
    themeBtn = tool('夜间', 'theme', '切换明暗主题');
    tool('刷新', 'refresh', '重新读取 Book 目录');
    tool('关闭', 'close', '关闭');
    bar.appendChild(tools);
    panel.appendChild(bar);

    var body = make('div', 'ts-body');

    var side = make('aside', 'ts-side');
    var listTitle = make('div', 'ts-side-title', '书架');
    side.appendChild(listTitle);
    listEl = make('div', 'ts-list');
    side.appendChild(listEl);

    chapterWrap = make('div', 'ts-chapter-wrap');
    chapterWrap.hidden = true;
    var chapterTitle = make('div', 'ts-side-title', '章节');
    chapterWrap.appendChild(chapterTitle);
    chapterEl = make('div', 'ts-chapters');
    chapterWrap.appendChild(chapterEl);
    side.appendChild(chapterWrap);
    body.appendChild(side);

    readerEl = make('main', 'ts-reader');
    tipsEl = make('div', 'ts-tips', '从左侧选择一本 TXT 开始阅读');
    readerEl.appendChild(tipsEl);
    contentEl = make('article', 'ts-content');
    contentEl.hidden = true;
    readerEl.appendChild(contentEl);
    body.appendChild(readerEl);

    panel.appendChild(body);
    overlay.appendChild(panel);
    root.appendChild(overlay);
    document.body.appendChild(root);

    fab.addEventListener('click', function () {
      overlay.hidden = false;
      fab.hidden = true;
      loadFiles();
    });

    tools.addEventListener('click', function (event) {
      var btn = event.target.closest('button[data-act]');
      if (!btn) return;
      var action = btn.dataset.act;
      if (action === 'close') {
        overlay.hidden = true;
        fab.hidden = false;
      } else if (action === 'back') {
        showList();
      } else if (action === 'refresh') {
        loadFiles(true);
      } else if (action === 'smaller' || action === 'bigger') {
        var current = store(KEY.font) || 18;
        var next = action === 'smaller' ? Math.max(12, current - 2) : Math.min(34, current + 2);
        store(KEY.font, next);
        applyPrefs();
      } else if (action === 'theme') {
        store(KEY.dark, !store(KEY.dark));
        applyPrefs();
      }
    });

    overlay.addEventListener('click', function (event) {
      if (event.target === overlay) {
        overlay.hidden = true;
        fab.hidden = false;
      }
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !overlay.hidden) {
        overlay.hidden = true;
        fab.hidden = false;
      }
    });

    var timer;
    readerEl.addEventListener('scroll', function () {
      if (!state.active) return;
      clearTimeout(timer);
      timer = setTimeout(function () {
        var max = readerEl.scrollHeight - readerEl.clientHeight;
        var ratio = max > 0 ? readerEl.scrollTop / max : 0;
        store(KEY.progress + state.active, ratio);
      }, 300);
    });

    applyPrefs();
  }

  async function loadFiles(force) {
    var fromManifest = [];
    try {
      var res = await fetch(CONFIG.manifest + '?t=' + Date.now(), { cache: 'no-store' });
      if (res.ok) fromManifest = normalizeManifest(await res.json());
    } catch (e) {}
    var fromGithub = await loadFromGithub(force);
    state.files = mergeFiles(fromManifest, fromGithub);
    renderList();
  }

  function renderList() {
    listEl.textContent = '';
    if (!state.files.length) {
      var empty = make('div', 'ts-empty',
        '没有找到 TXT 文件。请把 .txt 文件放入 Book 文件夹，并更新 Book/index.json（非 GitHub Pages 部署时需要）。');
      listEl.appendChild(empty);
      return;
    }
    state.files.forEach(function (file) {
      var btn = make('button', 'ts-file', file.name);
      btn.type = 'button';
      if (file.name === state.active) btn.classList.add('is-active');
      btn.addEventListener('click', function () { openFile(file.name); });
      listEl.appendChild(btn);
    });
  }

  function showList() {
    state.view = 'list';
    state.active = null;
    titleEl.textContent = 'TXT 书架';
    chapterWrap.hidden = true;
    tipsEl.hidden = false;
    contentEl.hidden = true;
    contentEl.textContent = '';
    renderList();
  }

  async function openFile(name) {
    titleEl.textContent = name;
    tipsEl.textContent = '正在读取 ' + name + ' …';
    tipsEl.hidden = false;
    contentEl.hidden = true;
    contentEl.textContent = '';
    chapterEl.textContent = '';
    chapterWrap.hidden = true;
    state.active = name;

    try {
      var text = await decodeTxt(CONFIG.dir + '/' + tidy(name));
      state.chapters = findChapters(text);
      contentEl.textContent = text;
      contentEl.hidden = false;
      tipsEl.hidden = true;
      renderChapters();

      var saved = store(KEY.progress + name) || 0;
      requestAnimationFrame(function () {
        var max = readerEl.scrollHeight - readerEl.clientHeight;
        readerEl.scrollTop = max * saved;
      });
      renderList();
    } catch (err) {
      tipsEl.textContent = '读取失败：' + err.message;
    }
  }

  function renderChapters() {
    chapterEl.textContent = '';
    state.chapters.forEach(function (chapter) {
      var btn = make('button', 'ts-chapter', chapter.title);
      btn.type = 'button';
      btn.addEventListener('click', function () { jumpTo(chapter.offset); });
      chapterEl.appendChild(btn);
    });
    chapterWrap.hidden = state.chapters.length === 0;
  }

  function jumpTo(offset) {
    var node = contentEl.firstChild;
    if (!node || node.nodeType !== 3) return;
    var range = document.createRange();
    range.setStart(node, Math.min(offset, node.length));
    range.collapse(true);
    var rect = range.getBoundingClientRect();
    var box = readerEl.getBoundingClientRect();
    readerEl.scrollTop += rect.top - box.top - 48;
  }

  function init() {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', buildUI);
    } else {
      buildUI();
    }
  }

  init();
})();
