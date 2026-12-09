/* 관리 페이지: 이용실적 대시보드(기간·필터, 그래프, 표, CSV, 보고서 인쇄)와 만들어진 이미지 보기·지우기.
   키오스크 화면(app.js)처럼 오래된 iPad 브라우저에서도 돌도록 ES5 문법만 쓴다. */
(function () {
  'use strict';

  var REQUEST_TIMEOUT = 15000;
  var state = { tab: window.location.hash === '#images' ? 'images' : 'stats', from: '', to: '', metric: 'sheets', data: null, imgOffset: 0, images: [], viewing: null };

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) { node.className = className; }
    if (text !== undefined && text !== null) { node.textContent = text; }
    return node;
  }

  function clear(node) { while (node.firstChild) { node.removeChild(node.firstChild); } }

  function api(method, url, body) {
    var options = { method: method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    var answer = fetch(url, options).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (response.status === 403 && url.indexOf('/api/admin/login') === -1) { showLogin('로그인이 풀렸어요. 다시 들어가 주세요.'); }
        return { status: response.status, data: data };
      });
    });
    var giveUp = new Promise(function (resolve, reject) {
      setTimeout(function () { reject(new Error('timeout')); }, REQUEST_TIMEOUT);
    });
    return Promise.race([answer, giveUp]);
  }

  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function iso(date) { return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()); }
  function num(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

  // ---------------------------------------------------------------- 로그인

  function showLogin(message) {
    $('login').hidden = false;
    $('stats').hidden = true;
    $('images').hidden = true;
    $('tabs').hidden = true;
    $('logout').hidden = true;
    closeViewer();
    var notice = $('loginNotice');
    notice.textContent = message || '';
    notice.hidden = !message;
    $('pin').value = '';
  }

  function showAdmin() {
    $('login').hidden = true;
    $('tabs').hidden = false;
    $('logout').hidden = false;
    selectTab(state.tab);
  }

  $('loginForm').addEventListener('submit', function (event) {
    event.preventDefault();
    var pin = $('pin').value;
    if (!pin) { return; }
    api('POST', '/api/admin/login', { pin: pin }).then(function (result) {
      if (result.status === 200) { showAdmin(); return; }
      showLogin(result.data.error || '들어가지 못했어요.');
    }).catch(function () { showLogin('키오스크 서버에 연결할 수 없어요.'); });
  });

  $('logout').addEventListener('click', function () {
    api('POST', '/api/admin/logout').then(function () { showLogin(''); }).catch(function () { showLogin(''); });
  });

  // ---------------------------------------------------------------- 탭

  function selectTab(tab) {
    state.tab = tab;
    if (window.history && window.history.replaceState) { window.history.replaceState(null, '', '#' + tab); }
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (node) {
      node.setAttribute('aria-pressed', node.getAttribute('data-tab') === tab ? 'true' : 'false');
    });
    $('stats').hidden = tab !== 'stats';
    $('images').hidden = tab !== 'images';
    if (tab === 'stats') { loadStats(); } else { loadImages(true); }
  }

  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (node) {
    node.addEventListener('click', function () { selectTab(node.getAttribute('data-tab')); });
  });

  // ---------------------------------------------------------------- 이용실적: 기간과 필터

  var FILTERS = ['fGroup', 'fContent', 'fRole', 'fGender', 'fAge'];
  var FILTER_KEYS = { fGroup: 'group', fContent: 'content', fRole: 'role', fGender: 'gender', fAge: 'age' };
  var UNIT = { sheets: '장', jobs: '건' };
  var METRIC_WORD = { sheets: '인쇄 장 수', jobs: '작업 수' };
  var WEEK_FULL = ['월요일', '화요일', '수요일', '목요일', '금요일', '토요일', '일요일'];

  function setPeriod(from, to, preset) {
    state.from = from;
    state.to = to;
    $('from').value = from;
    $('to').value = to;
    Array.prototype.forEach.call(document.querySelectorAll('#presets .chip'), function (node) {
      node.setAttribute('aria-pressed', node === preset ? 'true' : 'false');
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('#presets .chip'), function (node) {
    node.addEventListener('click', function () {
      var today = new Date();
      var days = node.getAttribute('data-days');
      if (days) {
        var start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (parseInt(days, 10) - 1));
        setPeriod(iso(start), iso(today), node);
      } else {
        var shift = parseInt(node.getAttribute('data-month'), 10);
        var first = new Date(today.getFullYear(), today.getMonth() + shift, 1);
        var last = shift === 0 ? today : new Date(today.getFullYear(), today.getMonth() + shift + 1, 0);
        setPeriod(iso(first), iso(last), node);
      }
      loadStats();
    });
  });

  $('apply').addEventListener('click', function () {
    setPeriod($('from').value, $('to').value, null);
    loadStats();
  });

  FILTERS.forEach(function (id) {
    $(id).addEventListener('change', function () {
      if (id === 'fGroup') { $('fContent').value = ''; }   // 묶음을 바꾸면 그 안의 콘텐츠를 다시 고른다
      loadStats();
    });
  });

  $('reset').addEventListener('click', function () {
    FILTERS.forEach(function (id) { $(id).value = ''; });
    loadStats();
  });

  Array.prototype.forEach.call(document.querySelectorAll('.seg__button'), function (node) {
    node.addEventListener('click', function () {
      state.metric = node.getAttribute('data-metric');
      Array.prototype.forEach.call(document.querySelectorAll('.seg__button'), function (other) {
        other.setAttribute('aria-pressed', other === node ? 'true' : 'false');
      });
      if (state.data) { renderStats(state.data); }
    });
  });

  $('print').addEventListener('click', function () { window.print(); });

  function query() {
    var parts = ['from=' + encodeURIComponent(state.from), 'to=' + encodeURIComponent(state.to)];
    FILTERS.forEach(function (id) {
      if ($(id).value) { parts.push(FILTER_KEYS[id] + '=' + encodeURIComponent($(id).value)); }
    });
    return '?' + parts.join('&');
  }

  function loadStats() {
    var notice = $('statsNotice');
    if (state.from && state.to && state.from > state.to) {
      notice.textContent = '시작 날짜가 끝 날짜보다 늦어요.';
      notice.hidden = false;
      return;
    }
    var asked = query();
    $('csv').href = '/api/admin/usage.csv' + asked;
    $('dashboard').className = 'loading';   // 다시 불러오는 동안 이전 화면을 흐리게 둔다
    api('GET', '/api/admin/stats' + asked).then(function (result) {
      if (result.status === 403) { return; }
      if (result.status !== 200) { throw new Error(result.data.error || 'stats'); }
      if (asked !== query()) { return; }   // 그새 필터를 또 바꿨다
      notice.hidden = true;
      $('dashboard').className = '';
      state.data = result.data;
      renderStats(result.data);
    }).catch(function (e) {
      $('dashboard').className = '';
      notice.textContent = '실적을 불러오지 못했어요. ' + (e.message === 'timeout' ? '서버 연결을 확인해 주세요.' : e.message);
      notice.hidden = false;
    });
  }

  function fillSelect(id, items, allLabel) {
    var select = $(id);
    var current = select.value;
    clear(select);
    var all = el('option', '', allLabel || '전체');
    all.value = '';
    select.appendChild(all);
    var found = false;
    items.forEach(function (item) {
      var option = el('option', '', item.label);
      option.value = item.value;
      if (item.value === current) { found = true; }
      select.appendChild(option);
    });
    select.value = found ? current : '';
  }

  function fillFilters(options) {
    var groups = options.groups.map(function (g) { return { value: g.name, label: g.title }; });
    groups.push({ value: 'none', label: '묶음 없음' });
    fillSelect('fGroup', groups);
    var group = $('fGroup').value;
    fillSelect('fContent', options.contents.filter(function (c) {
      return !group || (c.group || 'none') === group;
    }).map(function (c) { return { value: c.name, label: c.title }; }));
    function withNone(list) {
      return list.map(function (v) { return { value: v, label: v }; }).concat([{ value: 'none', label: '기록 없음' }]);
    }
    fillSelect('fGender', withNone(options.genders));
    fillSelect('fAge', withNone(options.ages));
  }

  function chosenWords() {
    var words = [];
    FILTERS.forEach(function (id) {
      var select = $(id);
      if (select.value) { words.push(select.options[select.selectedIndex].textContent); }
    });
    return words;
  }

  // ---------------------------------------------------------------- 이용실적: 그리기 도우미

  function pct(part, whole) { return whole ? Math.round(part * 1000 / whole) / 10 : 0; }

  // 축 눈금: 1, 2, 5 × 10^n 단위로 3~5칸
  function niceMax(max) {
    if (max <= 0) { return { top: 4, step: 1 }; }
    var raw = max / 4;
    var power = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var step = [1, 2, 5, 10].map(function (m) { return m * power; }).filter(function (s) { return s >= raw; })[0];
    step = Math.max(1, step);
    return { top: Math.ceil(max / step) * step, step: step };
  }

  var tip = $('tip');
  function showTip(node, value, label) {
    clear(tip);
    tip.appendChild(el('strong', 'tip__value', value));
    tip.appendChild(el('span', 'tip__label', label));
    tip.hidden = false;
    var box = node.getBoundingClientRect();
    var left = box.left + box.width / 2 - tip.offsetWidth / 2;
    left = Math.max(8, Math.min(left, document.documentElement.clientWidth - tip.offsetWidth - 8));
    var top = box.top - tip.offsetHeight - 8;
    if (top < 8) { top = box.bottom + 8; }
    tip.style.left = left + 'px';
    tip.style.top = (top + window.pageYOffset) + 'px';
  }
  function hideTip() { tip.hidden = true; }
  function hover(node, value, label) {
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-label', label + ' ' + value);
    node.addEventListener('mouseenter', function () { showTip(node, value, label); });
    node.addEventListener('focus', function () { showTip(node, value, label); });
    node.addEventListener('mouseleave', hideTip);
    node.addEventListener('blur', hideTip);
  }
  window.addEventListener('scroll', hideTip);

  function emptyNote(container, text) {
    container.appendChild(el('p', 'chart-empty', text || '이 조건에는 기록이 없어요.'));
  }

  // 표로 보기: 그래프의 값을 숫자로 (마우스 없이도 모든 값을 읽을 수 있게)
  function tableView(container, header, rows) {
    var details = el('details', 'tableview');
    details.appendChild(el('summary', '', '표로 보기'));
    var wrap = el('div', 'scroll');
    var table = el('table', 'table');
    head(table, header);
    var body = el('tbody');
    rows.forEach(function (cells) { body.appendChild(row(cells)); });
    table.appendChild(body);
    wrap.appendChild(table);
    details.appendChild(wrap);
    container.appendChild(details);
  }

  // 세로 막대: items = [{label, short, value}], 아래 축 이름은 every 칸마다
  function columnChart(container, items, opts) {
    clear(container);
    var unit = UNIT[state.metric];
    var max = 0;
    var maxIndex = -1;
    items.forEach(function (item, i) { if (item.value > max) { max = item.value; maxIndex = i; } });
    var scale = niceMax(max);
    var chart = el('div', 'cchart');
    var plot = el('div', 'cchart__plot');
    for (var v = 0; v <= scale.top; v += scale.step) {
      var grid = el('div', 'cchart__grid' + (v === 0 ? ' cchart__grid--base' : ''));
      grid.style.bottom = (v / scale.top * 100) + '%';
      grid.appendChild(el('span', 'cchart__tick', num(v)));
      plot.appendChild(grid);
    }
    var bars = el('div', 'cchart__bars');
    items.forEach(function (item, i) {
      var slot = el('div', 'cchart__slot');
      var bar = el('div', 'cchart__bar' + (item.value ? '' : ' cchart__bar--zero'));
      bar.style.height = (item.value / scale.top * 100) + '%';
      if (i === maxIndex && max > 0) {   // 가장 큰 값 하나만 직접 적는다
        bar.appendChild(el('span', 'cchart__peak', num(item.value)));
      }
      slot.appendChild(bar);
      hover(slot, num(item.value) + unit, item.label);
      bars.appendChild(slot);
    });
    plot.appendChild(bars);
    chart.appendChild(plot);
    var axis = el('div', 'cchart__axis');
    var every = opts && opts.every ? opts.every : 1;
    items.forEach(function (item, i) {
      axis.appendChild(el('span', 'cchart__label', i % every === 0 || i === items.length - 1 ? item.short : ''));
    });
    chart.appendChild(axis);
    container.appendChild(chart);
    if (opts && opts.table) { tableView(container, opts.table.header, opts.table.rows); }
  }

  // 가로 막대 목록: items = [{label, value, button?}]. 값과 비중을 막대 끝에 적는다.
  function barList(container, items, opts) {
    clear(container);
    var unit = UNIT[state.metric];
    var total = 0;
    var max = 0;
    items.forEach(function (item) { total += item.value; max = Math.max(max, item.value); });
    if (!total) { emptyNote(container); return; }
    var list = el('div', 'blist');
    items.forEach(function (item) {
      var line = el('div', 'blist__row' + (item.value ? '' : ' blist__row--zero'));
      line.appendChild(el('span', 'blist__label', item.label));
      var track = el('span', 'blist__track');
      var bar = el('span', 'blist__bar' + (opts && opts.tone ? ' blist__bar--' + opts.tone : ''));
      bar.style.width = (max ? item.value / max * 100 : 0) + '%';
      var area = el('span', 'blist__area');
      area.appendChild(bar);
      area.appendChild(el('span', 'blist__value', num(item.value) + unit + ' · ' + pct(item.value, total) + '%'));
      track.appendChild(area);
      line.appendChild(track);
      list.appendChild(line);
    });
    container.appendChild(list);
  }

  // 연령대별 성별: 연령대마다 성별 막대를 나란히. 색은 성별에 붙는다 (순서가 바뀌어도 그대로).
  var GENDER_TONE = { '남자': 'a', '여자': 'b' };
  function pairList(container, rows, genders) {
    clear(container);
    var unit = UNIT[state.metric];
    var max = 0;
    rows.forEach(function (r) { genders.forEach(function (g) { max = Math.max(max, r.genders[g][state.metric]); }); });
    if (!max) { emptyNote(container, '성별·연령대를 고른 기록이 없어요.'); return; }
    var legend = el('div', 'legend');
    genders.forEach(function (g) {
      var key = el('span', 'legend__item');
      key.appendChild(el('span', 'legend__swatch legend__swatch--' + (GENDER_TONE[g] || 'a')));
      key.appendChild(document.createTextNode(g));
      legend.appendChild(key);
    });
    container.appendChild(legend);
    var list = el('div', 'blist blist--pairs');
    rows.forEach(function (r) {
      var line = el('div', 'blist__row');
      line.appendChild(el('span', 'blist__label', r.age));
      var stack = el('span', 'blist__stack');
      genders.forEach(function (g) {
        var value = r.genders[g][state.metric];
        var track = el('span', 'blist__track blist__track--thin');
        var bar = el('span', 'blist__bar blist__bar--' + (GENDER_TONE[g] || 'a'));
        bar.style.width = (value / max * 100) + '%';
        var area = el('span', 'blist__area');
        area.appendChild(bar);
        area.appendChild(el('span', 'blist__value', g + ' ' + num(value) + unit));
        track.appendChild(area);
        stack.appendChild(track);
      });
      line.appendChild(stack);
      list.appendChild(line);
    });
    container.appendChild(list);
  }

  // 연령대별 성별 표: 그래프 왼쪽에 같은 숫자를 칸으로 놓아 바로 읽게 한다. 맨 아래는 합계
  function ageGenderTable(table, rows, genders) {
    clear(table);
    var metric = state.metric;
    var sums = genders.map(function () { return 0; });
    var all = 0;
    var lines = rows.map(function (r) {
      var values = genders.map(function (g) { return r.genders[g][metric]; });
      var total = values.reduce(function (a, b) { return a + b; }, 0);
      values.forEach(function (v, i) { sums[i] += v; });
      all += total;
      return { age: r.age, values: values, total: total };
    });
    head(table, ['연령대'].concat(genders, ['합계', '비율']));
    var body = el('tbody');
    lines.forEach(function (line) {
      body.appendChild(row([line.age].concat(line.values.map(num), [num(line.total), pct(line.total, all) + '%']),
                           line.total ? '' : 'zero'));
    });
    table.appendChild(body);
    var foot = el('tfoot');
    foot.appendChild(row(['합계'].concat(sums.map(num), [num(all), all ? '100%' : '0%'])));
    table.appendChild(foot);
  }

  // 요일 × 시간대: 한 가지 색의 진하기로 많고 적음을 보인다. 기록이 있는 시간대만 가로로 펼친다.
  function heatColor(t) {
    var low = [232, 237, 248];
    var high = [30, 58, 138];
    var c = low.map(function (l, i) { return Math.round(l + (high[i] - l) * t); });
    return 'rgb(' + c.join(',') + ')';
  }
  function heatmap(container, heat) {
    clear(container);
    var unit = UNIT[state.metric];
    var first = 24;
    var last = -1;
    var max = 0;
    heat.forEach(function (day) {
      day.forEach(function (cell, h) {
        if (cell.jobs) { first = Math.min(first, h); last = Math.max(last, h); }
        max = Math.max(max, cell[state.metric]);
      });
    });
    if (last < 0) { emptyNote(container); return; }
    var wrap = el('div', 'scroll');
    var grid = el('table', 'heat');
    var top = el('tr');
    top.appendChild(el('th', ''));
    for (var h = first; h <= last; h += 1) { top.appendChild(el('th', 'heat__hour', String(h))); }
    var thead = el('thead');
    thead.appendChild(top);
    grid.appendChild(thead);
    var body = el('tbody');
    var tableRows = [];
    heat.forEach(function (day, w) {
      var tr = el('tr');
      tr.appendChild(el('th', 'heat__day', WEEK_FULL[w].charAt(0)));
      var cells = [WEEK_FULL[w]];
      for (var hour = first; hour <= last; hour += 1) {
        var value = day[hour][state.metric];
        var td = el('td', 'heat__cell');
        var dot = el('span', 'heat__fill');
        dot.style.background = value ? heatColor(0.15 + 0.85 * value / max) : '';
        td.appendChild(dot);
        hover(td, num(value) + unit, WEEK_FULL[w] + ' ' + hour + '시');
        tr.appendChild(td);
        cells.push(num(value));
      }
      body.appendChild(tr);
      tableRows.push(cells);
    });
    grid.appendChild(body);
    wrap.appendChild(grid);
    container.appendChild(wrap);
    var scaleRow = el('div', 'heat__scale');
    scaleRow.appendChild(el('span', '', '적음'));
    scaleRow.appendChild(el('span', 'heat__ramp'));
    scaleRow.appendChild(el('span', '', '많음 (가장 많은 칸 ' + num(max) + unit + ')'));
    container.appendChild(scaleRow);
    var header = ['요일'];
    for (var x = first; x <= last; x += 1) { header.push(x + '시'); }
    tableView(container, header, tableRows);
  }

  function tile(label, value, sub, subClass) {
    var node = el('div', 'tile');
    node.appendChild(el('div', 'tile__label', label));
    node.appendChild(el('div', 'tile__value', value));
    if (sub) { node.appendChild(el('div', 'tile__sub' + (subClass ? ' ' + subClass : ''), sub)); }
    return node;
  }

  function delta(now, before, unit) {
    if (!before) { return now ? '지난 기간엔 기록 없음' : '지난 기간과 같음'; }
    var diff = now - before;
    if (!diff) { return '지난 기간과 같음'; }
    var sign = diff > 0 ? '▲ ' : '▼ ';
    return '지난 기간보다 ' + sign + num(Math.abs(diff)) + unit + ' (' + (diff > 0 ? '+' : '−') + Math.abs(pct(diff, before)) + '%)';
  }

  function row(cells, className) {
    var tr = el('tr', className || '');
    cells.forEach(function (cell) {
      if (cell && cell.nodeType) {
        var holder = el('td');
        holder.appendChild(cell);
        tr.appendChild(holder);
        return;
      }
      var td = el('td', cell && cell.className ? cell.className : '', cell && cell.text !== undefined ? cell.text : cell);
      tr.appendChild(td);
    });
    return tr;
  }

  function head(table, labels) {
    var thead = el('thead');
    var tr = el('tr');
    labels.forEach(function (label) { tr.appendChild(el('th', '', label)); });
    thead.appendChild(tr);
    table.appendChild(thead);
  }

  function dayLabel(date) {
    var parts = date.split('-');
    var day = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    return date + ' (' + '일월화수목금토'.charAt(day.getDay()) + ')';
  }

  // ---------------------------------------------------------------- 이용실적: 그리기

  function renderStats(data) {
    // 화면의 날짜 칸을 서버가 실제로 쓴 기간으로 맞춘다 (처음 열었을 때 최근 30일)
    if (!state.from) { setPeriod(data.from, data.to, document.querySelector('#presets .chip[data-days="30"]')); }
    fillFilters(data.options);
    var metric = state.metric;
    var word = METRIC_WORD[metric];
    var t = data.total;
    var p = data.previous.total;
    var words = chosenWords();
    $('reset').hidden = !words.length;
    $('reportLine').textContent = data.from + ' ~ ' + data.to + ' (' + data.days + '일)' +
      ' · 이전 비교 ' + data.previous.from + ' ~ ' + data.previous.to +
      ' · 필터: ' + (words.length ? words.join(', ') : '없음');

    // 요약 칸
    var tiles = $('tiles');
    clear(tiles);
    tiles.appendChild(tile('인쇄한 장 수', num(t.sheets), delta(t.sheets, p.sheets, '장')));
    tiles.appendChild(tile('인쇄 작업', num(t.jobs), delta(t.jobs, p.jobs, '건')));
    var avg = Math.round(t.sheets * 10 / data.days) / 10;
    tiles.appendChild(tile('하루 평균 장 수', String(avg), '요청 ' + num(t.requested) + '장 중 ' + num(t.sheets) + '장 인쇄'));
    tiles.appendChild(tile('방문자 / 운영자 장 수', num(t.visitor_sheets) + ' / ' + num(t.staff_sheets),
      '방문자 ' + pct(t.visitor_sheets, t.sheets) + '%'));
    tiles.appendChild(tile('실패율', pct(t.failed, t.jobs) + '%', '실패 ' + num(t.failed) + '건 · 취소 ' + num(t.cancelled) + '건',
      t.failed ? 'tile__sub--bad' : ''));
    var busyHour = null;
    data.by_hour.forEach(function (h) { if (h[metric] && (!busyHour || h[metric] > busyHour[metric])) { busyHour = h; } });
    var busyDay = null;
    data.by_weekday.forEach(function (d) { if (d[metric] && (!busyDay || d[metric] > busyDay[metric])) { busyDay = d; } });
    tiles.appendChild(tile('가장 붐빈 시간', busyHour ? busyHour.hour + '시' : '-',
      busyDay ? '가장 많은 요일: ' + WEEK_FULL[busyDay.weekday] : ''));

    // 날짜별 추이
    $('trendTitle').textContent = '날짜별 ' + word;
    var dates = data.by_date.map(function (d) {
      return { label: dayLabel(d.date), short: d.date.slice(5).replace('-', '/'), value: d[metric] };
    });
    columnChart($('trend'), dates, {
      every: Math.max(1, Math.ceil(dates.length / 10)),
      table: { header: ['날짜', '작업', '장 수', '실패'], rows: data.by_date.slice().reverse().map(function (d) {
        return [dayLabel(d.date), num(d.jobs), num(d.sheets), { text: num(d.failed), className: d.failed ? 'bad' : '' }];
      }) }
    });

    // 시간대, 요일
    $('hoursTitle').textContent = '시간대별 ' + word;
    columnChart($('hours'), data.by_hour.map(function (h) {
      return { label: h.hour + '시 ~ ' + (h.hour + 1) + '시', short: String(h.hour), value: h[metric] };
    }), { every: 3, table: { header: ['시간', '작업', '장 수'], rows: data.by_hour.filter(function (h) { return h.jobs; }).map(function (h) {
      return [h.hour + '시', num(h.jobs), num(h.sheets)];
    }) } });
    $('weekdaysTitle').textContent = '요일별 ' + word;
    columnChart($('weekdays'), data.by_weekday.map(function (d) {
      return { label: WEEK_FULL[d.weekday], short: d.label, value: d[metric] };
    }), { table: { header: ['요일', '작업', '장 수'], rows: data.by_weekday.map(function (d) {
      return [WEEK_FULL[d.weekday], num(d.jobs), num(d.sheets)];
    }) } });

    $('heatTitle').textContent = '요일 × 시간대 ' + word;
    heatmap($('heat'), data.heat);

    // 성별, 연령대
    function profile(list) {
      return list.map(function (g) { return { label: g.key || '기록 없음', value: g[metric] }; });
    }
    $('gendersTitle').textContent = '성별 ' + word;
    barList($('genders'), profile(data.by_gender));
    $('agesTitle').textContent = '연령대별 ' + word;
    barList($('ages'), profile(data.by_age));
    $('ageGenderTitle').textContent = '연령대별 성별 ' + word;
    pairList($('ageGender'), data.age_gender, data.options.genders);
    ageGenderTable($('ageGenderTable'), data.age_gender, data.options.genders);

    // 묶음, 모드
    $('groupsTitle').textContent = '묶음별 ' + word;
    barList($('groups'), data.by_group.filter(function (g) { return g.name || g.jobs; }).map(function (g) {
      return { label: g.title, value: g[metric] };
    }));
    var picked = $('fContent').value;
    var only = picked ? data.by_content.filter(function (c) { return c.name === picked; })[0] : null;
    $('modesTitle').textContent = only ? only.title + ' 모드별 ' + word : '모드별';
    if (only) {
      barList($('modes'), only.modes.map(function (m) { return { label: m.label, value: m[metric] }; }));
    } else {
      clear($('modes'));
      emptyNote($('modes'), picked ? '이 조건에는 기록이 없어요.' : '콘텐츠를 하나 고르면 모드(난이도)별로 나눠 볼 수 있어요.');
    }

    // 콘텐츠별 표
    var byContent = $('byContent');
    clear(byContent);
    head(byContent, ['콘텐츠', '묶음', '작업', '장 수', '비중', '방문자', '운영자', '실패']);
    var body = el('tbody');
    if (!data.by_content.length) {
      body.appendChild(row(['이 조건에는 기록이 없어요.', '', '', '', '', '', '', ''], 'zero'));
    }
    data.by_content.forEach(function (c) {
      var name = el('button', 'tlink', c.title);
      name.type = 'button';
      name.addEventListener('click', function () {
        var group = $('fGroup').value;
        if (group && group !== (c.group || 'none')) { $('fGroup').value = ''; fillFilters(data.options); }
        $('fContent').value = c.name;
        loadStats();
      });
      var share = el('span', 'share');
      var shareTrack = el('span', 'share__track');
      var shareBar = el('span', 'share__bar');
      shareBar.style.width = pct(c[metric], t[metric]) + '%';
      shareTrack.appendChild(shareBar);
      share.appendChild(shareTrack);
      share.appendChild(el('span', 'share__value', pct(c[metric], t[metric]) + '%'));
      body.appendChild(row([name, c.group_title, num(c.jobs), num(c.sheets), share, num(c.visitor_sheets),
        num(c.staff_sheets), { text: num(c.failed), className: c.failed ? 'bad' : '' }]));
    });
    byContent.appendChild(body);
    var foot = el('tfoot');
    foot.appendChild(row(['합계', '', num(t.jobs), num(t.sheets), '100%', num(t.visitor_sheets), num(t.staff_sheets), num(t.failed)]));
    byContent.appendChild(foot);

    // 최근 실패
    var failures = $('failures');
    clear(failures);
    head(failures, ['시각', '콘텐츠', '모드', '메시지']);
    var fbody = el('tbody');
    if (!data.failures.length) { fbody.appendChild(row(['실패한 작업이 없어요.', '', '', ''], 'zero')); }
    data.failures.forEach(function (f) {
      fbody.appendChild(row([f.time.slice(0, 16), f.title, f.mode_label || f.mode, f.message || '-']));
    });
    failures.appendChild(fbody);
    // 키오스크 이름을 보고서 제목에
    $('reportTitle').textContent = ($('kioskName').textContent || '키오스크') + ' 이용실적 보고서';
  }

  // ---------------------------------------------------------------- 이미지

  $('imgContent').addEventListener('change', function () { loadImages(true); });
  $('imgDate').addEventListener('change', function () { loadImages(true); });
  $('imgClear').addEventListener('click', function () { $('imgDate').value = ''; loadImages(true); });
  $('imgMore').addEventListener('click', function () { loadImages(false); });

  function imageUrl(image) {
    return '/api/admin/images/' + encodeURIComponent(image.content) + '/' + encodeURIComponent(image.file);
  }

  function loadImages(reset) {
    if (reset) { state.imgOffset = 0; state.images = []; }
    var params = '?offset=' + state.imgOffset +
      '&content=' + encodeURIComponent($('imgContent').value || '') +
      '&date=' + encodeURIComponent($('imgDate').value || '');
    api('GET', '/api/admin/images' + params).then(function (result) {
      if (result.status !== 200) { return; }
      var data = result.data;
      fillContentSelect(data.contents);
      state.images = state.images.concat(data.images);
      state.imgOffset = state.images.length;
      $('imgCount').textContent = data.total ? '이미지 ' + num(data.total) + '개 중 ' + num(state.images.length) + '개' : '이미지가 없어요.';
      $('imgMore').hidden = state.images.length >= data.total;
      renderGallery(reset ? data.images : null, data.images);
    }).catch(function () { $('imgCount').textContent = '이미지를 불러오지 못했어요.'; });
  }

  function fillContentSelect(contents) {
    var select = $('imgContent');
    var current = select.value;
    clear(select);
    var all = el('option', '', '전체');
    all.value = '';
    select.appendChild(all);
    contents.forEach(function (c) {
      if (!c.count && c.name !== current) { return; }
      var option = el('option', '', c.title + ' (' + c.count + ')');
      option.value = c.name;
      select.appendChild(option);
    });
    select.value = current;
  }

  function renderGallery(fresh, added) {
    var gallery = $('gallery');
    if (fresh) { clear(gallery); }
    added.forEach(function (image) {
      var card = el('button', 'thumb');
      card.type = 'button';
      var img = el('img', 'thumb__img');
      img.alt = image.title + ' ' + image.time;
      img.loading = 'lazy';
      img.src = imageUrl(image);
      card.appendChild(img);
      var text = el('span', 'thumb__text');
      text.appendChild(el('span', 'thumb__title', image.title));
      text.appendChild(el('span', '', image.time.slice(5, 16) + (image.tag ? ' · ' + image.tag : '')));
      card.appendChild(text);
      card.addEventListener('click', function () { openViewer(image); });
      gallery.appendChild(card);
    });
  }

  function openViewer(image) {
    state.viewing = image;
    $('viewerTitle').textContent = image.title;
    $('viewerMeta').textContent = image.time + (image.tag ? ' · ' + image.tag : '') + ' · ' + image.file;
    $('viewerImg').src = imageUrl(image);
    $('viewerImg').alt = image.title + ' ' + image.time;
    $('viewerOpen').href = imageUrl(image);
    $('viewer').hidden = false;
  }

  function closeViewer() {
    state.viewing = null;
    $('viewer').hidden = true;
    $('viewerImg').removeAttribute('src');
  }

  $('viewerClose').addEventListener('click', closeViewer);
  $('viewer').addEventListener('click', function (event) { if (event.target === $('viewer')) { closeViewer(); } });
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape') { closeViewer(); } });

  $('viewerDelete').addEventListener('click', function () {
    var image = state.viewing;
    if (!image || !window.confirm(image.title + ' (' + image.time + ') 이미지를 지울까요? 되돌릴 수 없어요.')) { return; }
    api('DELETE', imageUrl(image)).then(function (result) {
      if (result.status !== 200) { window.alert(result.data.error || '지우지 못했어요.'); return; }
      closeViewer();
      loadImages(true);
    }).catch(function () { window.alert('지우지 못했어요.'); });
  });

  // ---------------------------------------------------------------- 시작

  api('GET', '/api/admin/me').then(function (result) {
    $('kioskName').textContent = result.data.name || '키오스크';
    document.title = (result.data.name || '키오스크') + ' 관리';
    if (!result.data.admin_enabled) { showLogin('관리자 기능이 꺼져 있어요 (서버에 KIOSK_PIN 이 없습니다).'); $('loginForm').hidden = true; return; }
    if (result.data.role === 'staff') { showAdmin(); } else { showLogin(''); }
  }).catch(function () { showLogin('키오스크 서버에 연결할 수 없어요.'); });
})();
