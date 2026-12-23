/** レポートのHTMLに埋め込むスクリプト。値は必ずtextContentで表示し、HTMLとして解釈させない */
export const CLIENT_SCRIPT = String.raw`
(function () {
  'use strict';
  var data = JSON.parse(document.getElementById('report-data').textContent);
  var labels = data.labels;
  var PAGE = 50;

  function unpack(table) {
    return table.rows.map(function (row) {
      var item = {};
      table.keys.forEach(function (key, i) { item[key] = table.values[row[i]]; });
      return item;
    });
  }
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function badge(type, value, text) { return el('span', 'badge ' + type + '-' + value, text); }
  function facts(pairs) {
    var list = el('dl');
    pairs.forEach(function (pair) {
      if (pair[1] === null || pair[1] === undefined || pair[1] === '') return;
      list.append(el('dt', '', pair[0]), el('dd', '', pair[1]));
    });
    return list;
  }
  function places(title, items) {
    var box = el('div', 'places');
    box.append(el('p', '', title + '（' + items.length + '件）'));
    var list = el('ul');
    items.slice(0, 200).forEach(function (text) { list.append(el('li', '', text)); });
    if (items.length > 200) list.append(el('li', '', 'ほか' + (items.length - 200) + '件（JSONで確認できます）'));
    box.append(list);
    return box;
  }
  function row(summary, body) {
    var item = el('li');
    var details = el('details');
    var head = el('summary');
    head.append.apply(head, summary);
    details.append(head);
    details.addEventListener('toggle', function () {
      if (details.open && details.childNodes.length === 1) details.append.apply(details, body());
    });
    item.append(details);
    return item;
  }

  function mount(id, items, config) {
    var section = document.getElementById(id);
    if (!section) return;
    var search = section.querySelector('input');
    var selects = Array.from(section.querySelectorAll('select'));
    var list = section.querySelector('.rows');
    var status = section.querySelector('[role=status]');
    var more = section.querySelector('.more');
    var texts = items.map(function (item) { return config.text(item).join('\n').toLowerCase(); });
    var shown = PAGE;

    selects.forEach(function (select) {
      var counts = new Map();
      items.forEach(function (item) {
        new Set([].concat(config.fields[select.name](item))).forEach(function (value) { counts.set(value, (counts.get(value) || 0) + 1); });
      });
      var names = labels[select.name] || {};
      var order = Object.keys(names);
      Array.from(counts.keys()).sort(function (a, b) {
        return order.length ? order.indexOf(a) - order.indexOf(b) : a < b ? -1 : 1;
      }).forEach(function (value) {
        var option = el('option', '', (names[value] || value) + '（' + counts.get(value) + '）');
        option.value = value;
        select.append(option);
      });
    });

    function draw(focusFrom) {
      var words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      var matched = items.filter(function (item, i) {
        return words.every(function (word) { return texts[i].includes(word); }) && selects.every(function (select) {
          return !select.value || [].concat(config.fields[select.name](item)).includes(select.value);
        });
      });
      list.replaceChildren.apply(list, matched.slice(0, shown).map(config.row));
      status.textContent = matched.length === 0 ? '条件に一致するものはありません（全' + items.length + '件）'
        : '全' + items.length + '件中 ' + matched.length + '件が一致、' + Math.min(shown, matched.length) + '件を表示';
      more.hidden = matched.length <= shown;
      if (focusFrom !== undefined && list.children[focusFrom]) list.children[focusFrom].querySelector('summary').focus();
    }
    function reset() { shown = PAGE; draw(); }
    search.addEventListener('input', reset);
    selects.forEach(function (select) { select.addEventListener('change', reset); });
    more.addEventListener('click', function () { var from = shown; shown += PAGE; draw(from); });
    draw();
  }

  if (data.findings) {
    var findings = unpack(data.findings);
    var verdicts = Object.keys(labels.verdict);
    var severities = Object.keys(labels.severity);
    var rank = function (list, value) { var i = list.indexOf(value); return i < 0 ? list.length : i; };
    findings.sort(function (a, b) {
      return rank(verdicts, a.verdict) - rank(verdicts, b.verdict) || rank(severities, a.severity) - rank(severities, b.severity);
    });
    mount('gap', findings, {
      text: function (f) { return [f.ruleId, f.property || '', f.actual || '', f.place, f.detail, f.expected]; },
      fields: {
        verdict: function (f) { return f.verdict; },
        severity: function (f) { return f.severity || 'none'; },
        category: function (f) { return f.category || 'none'; },
        file: function (f) { return f.path || '（ルール全体）'; },
        rule: function (f) { return f.ruleId; }
      },
      row: function (f) {
        var title = f.actual ? (f.property ? f.property + ': ' : '') + f.actual : f.detail;
        return row([badge('verdict', f.verdict, labels.verdict[f.verdict]), el('code', 'what', title), el('span', 'where', f.place)], function () {
          return [facts([
            ['判定の理由', f.detail], ['ルールの内容', f.expected], ['ルールID', f.ruleId],
            ['ルールの場所', f.source], ['重要度', labels.severity[f.severity] || '未設定'], ['カテゴリ', labels.category[f.category]],
            ['同じ値の変数（候補）', f.candidates], ['識別子', f.fingerprint + (f.total > 1 ? '（同じ内容' + f.total + '件中' + f.index + '件目）' : '')]
          ])];
        });
      }
    });
  }

  if (data.changes) {
    var statuses = Object.keys(labels.status);
    mount('changes', unpack(data.changes).sort(function (a, b) { return statuses.indexOf(a.status) - statuses.indexOf(b.status); }), {
      text: function (c) { return [c.ruleId, c.property || '', c.actual || '', c.place]; },
      fields: {
        status: function (c) { return c.status; },
        severity: function (c) { return c.severity || 'none'; },
        category: function (c) { return c.category || 'none'; },
        file: function (c) { return c.path; }
      },
      row: function (c) {
        return row([badge('change', c.status, labels.status[c.status]), el('code', 'what', c.property + ': ' + c.actual), el('span', 'where', c.place)], function () {
          return [facts([
            ['比較できない理由', c.reason], ['場所', c.isCurrent ? '現在のコード' : 'ベースライン作成時のコード'], ['ルールID', c.ruleId],
            ['重要度', labels.severity[c.severity] || '未設定'], ['カテゴリ', labels.category[c.category]],
            ['注意', c.ambiguous ? '同じ内容が複数あるため、どれが増減したかは特定できません' : null]
          ])];
        });
      }
    });
  }

  var groups = new Map();
  unpack(data.tokens).forEach(function (t) {
    var key = JSON.stringify([t.kind, t.category, t.kind === 'definition' ? t.name + ': ' + t.value : t.value || t.name]);
    if (!groups.has(key)) groups.set(key, { kind: t.kind, category: t.category, label: JSON.parse(key)[2], uses: [] });
    groups.get(key).uses.push(t);
  });
  mount('tokens', Array.from(groups.values()).sort(function (a, b) { return b.uses.length - a.uses.length; }), {
    text: function (g) { return [g.label].concat(Array.from(new Set(g.uses.map(function (u) { return u.path + ' ' + (u.property || ''); })))); },
    fields: {
      kind: function (g) { return g.kind; },
      category: function (g) { return g.category; },
      file: function (g) { return g.uses.map(function (u) { return u.path; }); }
    },
    row: function (g) {
      return row([badge('kind', g.kind, labels.kind[g.kind]), el('code', 'what', g.label),
        el('span', 'where', labels.category[g.category] + '・' + g.uses.length + '件')], function () {
        return [places('場所', g.uses.map(function (u) { return u.path + ':' + u.line + (u.property ? '  ' + u.property : '') + (u.inFallback ? '（代替値）' : ''); }))];
      });
    }
  });

  mount('components', data.components, {
    text: function (c) { return [c.name, c.module || '', c.path || ''].concat(c.props); },
    fields: { origin: function (c) { return c.origin; }, file: function (c) { return c.path || c.module; } },
    row: function (c) {
      return row([badge('origin', c.origin, labels.origin[c.origin]), el('code', 'what', c.name),
        el('span', 'where', (c.path || c.module) + '・使用' + c.usages.length + '件')], function () {
        return [facts([['公開名', c.exports.join(', ')], ['props', c.props.join(', ')], ['propsの読み取り', c.propsResolved === false ? '一部のみ' : null],
          ['依存', c.dependencies.join(', ')], ['似ているもの（候補）', c.similar.join(', ')]]), places('使用箇所', c.usages)];
      });
    }
  });
})();
`;
