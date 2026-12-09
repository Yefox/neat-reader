(function () {
  'use strict';

  // 通过原应用自带的 .change-book-file 输入框添加图书，
  // 复用它内置的 EPUB(Readium) / TXT / PDF / MOBI 解析、封面生成和 IndexedDB 存储能力。
  var CONFIG = {
    dir: 'Book',
    manifest: 'Book/index.json',
    repo: 'Yefox/neat-reader',
    branch: 'main',
    apiCacheMs: 30 * 60 * 1000,
    maxSizeMB: 30
  };

  var KEY = {
    added: 'bookShelf:added:v1',
    api: 'bookShelf:apiList'
  };

  var SUPPORTED = /\.(epub|pdf|txt|mobi|azw|azw3)$/i;

  var state = {
    files: [],
    added: {},
    importing: false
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
      return item.name && SUPPORTED.test(item.name);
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
        return item.type === 'file' && SUPPORTED.test(item.name);
      }).map(function (item) {
        return { name: item.name, size: item.size };
      });
      store(KEY.api, { time: Date.now(), files: files });
      return files;
    } catch (e) {
      return [];
    }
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

  function guessMime(name) {
    var ext = name.split('.').pop().toLowerCase();
    if (ext === 'epub') return 'application/epub+zip';
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'txt') return 'text/plain';
    if (ext === 'mobi') return 'application/x-mobipocket-ebook';
    if (ext === 'azw' || ext === 'azw3') return 'application/vnd.amazon.ebook';
    return 'application/octet-stream';
  }

  // 把 URL 指向的文件转成浏览器原生 File 对象，供原应用直接读取
  async function fetchAsFile(name) {
    var url = CONFIG.dir + '/' + tidy(name);
    var res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var blob = await res.blob();
    return new File([blob], name, { type: guessMime(name) });
  }

  // 把 File 注入原应用隐藏的 input，并触发 React 能识别的 change 事件
  function feedToApp(file) {
    var input = document.querySelector('input.change-book-file');
    if (!input) throw new Error('未找到原应用的添加图书入口');
    var dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    var event = new Event('change', { bubbles: true });
    input.dispatchEvent(event);
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function markAdded(name) {
    state.added[name] = Date.now();
    store(KEY.added, state.added);
  }

  function log(msg) {
    var line = make('div', 'ts-log-line', msg);
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
  }

  async function importOne(item) {
    log('读取 ' + item.name + ' …');
    var file = await fetchAsFile(item.name);
    if (file.size > CONFIG.maxSizeMB * 1024 * 1024) {
      throw new Error('文件超过 ' + CONFIG.maxSizeMB + 'MB，原应用拒绝添加');
    }
    feedToApp(file);
    markAdded(item.name);
    log('✓ 已交给原应用处理：' + item.name + '（' + (file.size / 1024).toFixed(0) + ' KB）');
  }

  async function importAll(force) {
    if (state.importing) return;
    var targets = state.files.filter(function (f) {
      return force || !state.added[f.name];
    });
    if (!targets.length) {
      log('没有需要导入的文件（都已导入过，或列表为空）。');
      return;
    }
    state.importing = true;
    importBtn.disabled = true;
    log('开始导入，共 ' + targets.length + ' 本…');
    var ok = 0;
    var failed = 0;
    for (var i = 0; i < targets.length; i++) {
      try {
        await importOne(targets[i]);
        ok++;
        await wait(600);
      } catch (e) {
        failed++;
        log('✗ ' + targets[i].name + ' 失败：' + e.message);
      }
    }
    log('完成：成功 ' + ok + ' 本，失败 ' + failed + ' 本。请到原书架查看。');
    state.importing = false;
    importBtn.disabled = false;
    renderList();
  }

  var root, fab, overlay, listEl, logEl, importBtn, statusEl;

  function renderList() {
    listEl.textContent = '';
    if (!state.files.length) {
      listEl.appendChild(make('div', 'ts-empty',
        '没有找到可添加的图书。请把 epub / txt 文件放入 Book 文件夹，并在 Book/index.json 中列出文件名。'));
      return;
    }
    state.files.forEach(function (file) {
      var row = make('div', 'ts-file-row');
      var name = make('span', 'ts-file-name', file.name);
      row.appendChild(name);
      var badge = state.added[file.name]
        ? make('span', 'ts-badge ts-badge-done', '已导入')
        : make('span', 'ts-badge', '未导入');
      row.appendChild(badge);
      listEl.appendChild(row);
    });
  }

  function buildUI() {
    state.added = store(KEY.added) || {};

    root = make('div', 'ts-root');

    fab = make('button', 'ts-fab', 'Book 书架');
    fab.type = 'button';
    fab.title = '把 Book 文件夹中的 epub / txt 添加到原应用书架';
    root.appendChild(fab);

    overlay = make('div', 'ts-overlay');
    overlay.hidden = true;

    var panel = make('div', 'ts-panel');

    var bar = make('header', 'ts-bar');
    bar.appendChild(make('div', 'ts-bar-title', 'Book 书架 · 导入到原应用'));
    var tools = make('div', 'ts-tools');
    function tool(label, action, title) {
      var btn = make('button', 'ts-tool', label);
      btn.type = 'button';
      btn.dataset.act = action;
      if (title) btn.title = title;
      tools.appendChild(btn);
      return btn;
    }
    tool('刷新列表', 'refresh', '重新读取 Book 目录');
    tool('清空记录', 'reset', '清除已导入记录（不会删除书架中的书）');
    tool('关闭', 'close', '关闭');
    bar.appendChild(tools);
    panel.appendChild(bar);

    var body = make('div', 'ts-body');

    var side = make('div', 'ts-side');
    side.appendChild(make('div', 'ts-side-title', 'Book 目录中的图书'));
    listEl = make('div', 'ts-list');
    side.appendChild(listEl);
    body.appendChild(side);

    var main = make('div', 'ts-main');
    statusEl = make('div', 'ts-status', '说明：导入实际由原应用完成，EPUB 会调用 Readium 解析并生成封面，TXT 直接入库。');
    main.appendChild(statusEl);
    logEl = make('div', 'ts-log');
    main.appendChild(logEl);
    var bottom = make('div', 'ts-bottom');
    importBtn = make('button', 'ts-primary', '导入未添加的图书');
    importBtn.type = 'button';
    importBtn.addEventListener('click', function () { importAll(false); });
    bottom.appendChild(importBtn);
    var forceBtn = make('button', 'ts-secondary', '重新导入全部');
    forceBtn.type = 'button';
    forceBtn.addEventListener('click', function () { importAll(true); });
    bottom.appendChild(forceBtn);
    main.appendChild(bottom);
    body.appendChild(main);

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
      } else if (action === 'refresh') {
        loadFiles(true);
      } else if (action === 'reset') {
        state.added = {};
        store(KEY.added, {});
        renderList();
        log('已清空导入记录。');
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

    renderList();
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
