/**
 * Recipes: the prepared charts for workspace table files.
 *
 * A chart is described by a small "spec": which recipe, which columns, a few
 * options. Nothing here writes or runs chart code from outside: a spec only
 * picks from the recipes below, and every column it names is checked against
 * the file (validateSpec). Specs arrive in links, so they are untrusted input.
 *
 *   parseTable(text, fileName)   text of a tsv/csv file -> {columns, rows}
 *   suggest(table)               a reasonable first spec for a table
 *   validateSpec(spec, table)    -> {ok, errors, spec (cleaned)}
 *   shape(spec, table)           -> a plain "model" the drawing code renders
 *   encodeSpec / decodeSpec      spec <-> one URL-safe value
 *   buildLink / parseLink        /view/Visualize/<file path>#spec=<value>
 *   toChartFile / fromChartFile  the saved <name>.chart.json
 *
 * The table reading follows bvbrc-mcp's summarize_file (delimiter by
 * extension, "##" lines skipped, "#" header lines, header detection,
 * column_N names for files with no header), because the Copilot's
 * visualize_file tool checks column names with it.
 *
 * Pure functions (no DOM, no d3), so they are tested with jest.
 */
(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], function () { return factory(); });
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.VizRecipes = factory();
  }
}(typeof window !== 'undefined' ? window : this, function () {

  var VERSION = 1;
  var VIEWER_PATH = '/view/Visualize';
  var CHART_FILE_SUFFIX = '.chart.json';
  var MAX_FILE_BYTES = 10 * 1024 * 1024;
  var MAX_POINTS = 20000;
  var MAX_LINE_POINTS = 2000;
  var MAX_OUTLIERS = 200;
  var NULLS = {
    '': 1, na: 1, nan: 1, none: 1, 'null': 1, 'n/a': 1, '-': 1, '.': 1
  };
  var TABLE_EXTS = {
    tsv: '\t', tab: '\t', csv: ',', vcf: '\t'
  };

  // ------------------------------------------------------------ the recipes
  //
  // fields: the columns a recipe takes. kind 'number' needs a numeric column,
  // 'any' takes either. multiple: a list of columns.
  // options: type 'number' | 'boolean' | 'choice'.

  var RECIPES = [
    {
      id: 'bar',
      label: 'Ranked bars',
      description: 'One bar per name, largest first.',
      fields: [
        {
          key: 'label', label: 'Names', kind: 'any', required: true
        },
        { key: 'value', label: 'Values (empty: count rows)', kind: 'number' }
      ],
      options: [
        {
          key: 'agg', label: 'When a name repeats', type: 'choice', choices: ['sum', 'mean', 'max', 'count'], 'default': 'sum'
        },
        {
          key: 'top', label: 'Show the top', type: 'number', min: 1, max: 200, 'default': 25
        }
      ]
    },
    {
      id: 'stacked_bar',
      label: 'Stacked bars',
      description: 'One bar per name, split into parts: several value columns, or one value column split by a group column.',
      fields: [
        {
          key: 'label', label: 'Names', kind: 'any', required: true
        },
        {
          key: 'values', label: 'Value columns', kind: 'number', required: true, multiple: true
        },
        { key: 'group', label: 'Split by (optional)', kind: 'any' }
      ],
      options: [
        {
          key: 'top', label: 'Show the top', type: 'number', min: 1, max: 100, 'default': 20
        },
        {
          key: 'normalize', label: 'Show as percent', type: 'boolean', 'default': false
        }
      ]
    },
    {
      id: 'histogram',
      label: 'Histogram',
      description: 'How the values of one column are distributed.',
      fields: [
        {
          key: 'value', label: 'Values', kind: 'number', required: true
        }
      ],
      options: [
        {
          key: 'bins', label: 'Bins', type: 'number', min: 2, max: 200, 'default': 30
        },
        {
          key: 'logY', label: 'Log counts', type: 'boolean', 'default': false
        }
      ]
    },
    {
      id: 'box',
      label: 'Box plot',
      description: 'The spread of one column, optionally one box per group.',
      fields: [
        {
          key: 'value', label: 'Values', kind: 'number', required: true
        },
        { key: 'group', label: 'Groups (optional)', kind: 'any' }
      ],
      options: [
        {
          key: 'top', label: 'Most groups shown', type: 'number', min: 1, max: 60, 'default': 20
        }
      ]
    },
    {
      id: 'scatter',
      label: 'Scatter plot',
      description: 'One point per row from two numeric columns.',
      fields: [
        {
          key: 'x', label: 'X', kind: 'number', required: true
        },
        {
          key: 'y', label: 'Y', kind: 'number', required: true
        },
        { key: 'color', label: 'Color by (optional)', kind: 'any' },
        { key: 'label', label: 'Point names (optional)', kind: 'any' }
      ],
      options: [
        {
          key: 'logX', label: 'Log X', type: 'boolean', 'default': false
        },
        {
          key: 'logY', label: 'Log Y', type: 'boolean', 'default': false
        }
      ]
    },
    {
      id: 'volcano',
      label: 'Volcano plot',
      description: 'Fold change against significance, for differential expression tables.',
      fields: [
        {
          key: 'fc', label: 'Log fold change', kind: 'number', required: true
        },
        {
          key: 'p', label: 'P value', kind: 'number', required: true
        },
        { key: 'label', label: 'Names (optional)', kind: 'any' }
      ],
      options: [
        {
          key: 'fcCut', label: 'Fold change cut-off (log)', type: 'number', min: 0, max: 100, 'default': 1
        },
        {
          key: 'pCut', label: 'P value cut-off', type: 'number', min: 0, max: 1, 'default': 0.05
        }
      ]
    },
    {
      id: 'line',
      label: 'Line / coverage',
      description: 'Values along a numeric axis, such as depth by position.',
      fields: [
        { key: 'x', label: 'X (empty: row number)', kind: 'number' },
        {
          key: 'y', label: 'Y columns', kind: 'number', required: true, multiple: true
        }
      ],
      options: [
        {
          key: 'logY', label: 'Log Y', type: 'boolean', 'default': false
        }
      ]
    },
    {
      id: 'heatmap',
      label: 'Heatmap',
      description: 'A grid of colored cells: one row per name, one column per value column (or per value of a group column).',
      fields: [
        { key: 'label', label: 'Row names', kind: 'any', required: true },
        {
          key: 'values', label: 'Value columns (none ticked: all numeric columns)', kind: 'number', multiple: true, max: 40
        },
        { key: 'group', label: 'Columns from (optional)', kind: 'any' }
      ],
      options: [
        {
          key: 'scale', label: 'Color by', type: 'choice', choices: ['value', 'log', 'row'], 'default': 'value'
        },
        {
          key: 'top', label: 'Most rows shown', type: 'number', min: 2, max: 200, 'default': 50
        }
      ]
    }
  ];

  var MAX_HEATMAP_COLUMNS = 40;

  var RECIPE_BY_ID = {};
  RECIPES.forEach(function (r) { RECIPE_BY_ID[r.id] = r; });

  // ------------------------------------------------------------ small helpers

  function num(value) {
    if (value === null || value === undefined) return null;
    var v = String(value).trim();
    if (NULLS[v.toLowerCase()]) return null;
    // Number('0x10') and Number('1e3') differ from Python's float() only on
    // hex/octal/binary prefixes; refuse those.
    if (/^[+-]?0[xob]/i.test(v)) return null;
    var f = Number(v);
    if (v === '' || isNaN(f)) {
      var low = v.toLowerCase().replace(/^[+-]/, '');
      if (low === 'inf' || low === 'infinity') return v.charAt(0) === '-' ? -Infinity : Infinity;
      return null;
    }
    return f;
  }

  function isNull(value) {
    return value === null || value === undefined || !!NULLS[String(value).trim().toLowerCase()];
  }

  function extension(name) {
    var base = String(name || '').toLowerCase().replace(/\.gz$/, '').split('/')
      .pop();
    var dot = base.lastIndexOf('.');
    return dot >= 0 ? base.slice(dot + 1) : '';
  }

  function splitCsvLine(line, delim) {
    var out = [];
    var cur = '';
    var quoted = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (quoted) {
        if (ch === '"') {
          if (line.charAt(i + 1) === '"') { cur += '"'; i++; } else { quoted = false; }
        } else {
          cur += ch;
        }
      } else if (ch === '"' && cur === '') {
        quoted = true;
      } else if (ch === delim) {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  }

  function splitLine(line, delim) {
    return delim === '\t' ? line.split('\t') : splitCsvLine(line, delim);
  }

  function sniffDelimiter(fileName, lines) {
    var ext = extension(fileName);
    if (TABLE_EXTS[ext]) return TABLE_EXTS[ext];
    var data = lines.filter(function (l) { return l.trim() && l.indexOf('##') !== 0; });
    if (!data.length) return '\t';
    var tabbed = data.filter(function (l) { return l.indexOf('\t') >= 0; }).length;
    if (tabbed >= 0.8 * data.length) return '\t';
    var best = '\t';
    var bestScore = 0;
    [',', ';', '|'].forEach(function (d) {
      var counts = data.slice(0, 20).map(function (l) { return splitCsvLine(l, d).length; });
      var same = counts.every(function (c) { return c === counts[0]; });
      if (same && counts[0] > 1 && counts[0] > bestScore) { best = d; bestScore = counts[0]; }
    });
    return best;
  }

  function looksLikeHeader(first, rest) {
    if (!rest.length) return first.every(function (c) { return num(c) === null; });
    for (var i = 0; i < first.length; i++) {
      var cell = first[i];
      var col = [];
      for (var r = 0; r < rest.length; r++) {
        if (i < rest[r].length && !isNull(rest[r][i])) col.push(rest[r][i]);
      }
      if (col.length && num(cell) === null && !isNull(cell)) {
        var numeric = col.filter(function (v) { return num(v) !== null; }).length;
        if (numeric >= 0.8 * col.length) return true;
      }
    }
    if (first.every(function (c) { return num(c) === null; })) {
      var firsts = {};
      rest.forEach(function (r) { if (r.length) firsts[r[0]] = 1; });
      var unique = {};
      first.forEach(function (c) { unique[c] = 1; });
      return !firsts[first[0]] && Object.keys(unique).length === first.length;
    }
    return false;
  }

  // ------------------------------------------------------------ parseTable

  /**
   * @param {string} text      the whole file
   * @param {string} fileName  used for the extension only
   * @returns {{columns: Array, rows: string[][], rowCount: number, delimiter: string,
   *            hasHeader: boolean, notes: string[]}}
   *   columns[i] = {name, index, type: 'number'|'text', filled, distinct}
   */
  function parseTable(text, fileName) {
    var lines = String(text || '').split('\n');
    var notes = [];
    var sniff = [];
    for (var s = 0; s < lines.length && sniff.length < 40; s++) {
      if (lines[s].indexOf('##') !== 0) sniff.push(lines[s].replace(/\r$/, ''));
    }
    var delim = sniffDelimiter(fileName, sniff);

    var hashHeader = null;
    var rows = [];
    var decided = false;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.charAt(line.length - 1) === '\r') line = line.slice(0, -1);
      if (!line.trim()) continue;
      if (line.indexOf('##') === 0) continue;
      if (line.charAt(0) === '#') {
        if (!decided && hashHeader === null && !rows.length) hashHeader = splitLine(line.slice(1), delim);
        continue;
      }
      rows.push(splitLine(line, delim));
      if (rows.length >= 20) decided = true;
    }

    var header = null;
    if (hashHeader !== null) {
      header = hashHeader;
    } else if (rows.length && looksLikeHeader(rows[0], rows.slice(1, 20))) {
      header = rows.shift();
    }

    var widths = {};
    var width = 0;
    var best = 0;
    rows.slice(0, 20).forEach(function (r) {
      widths[r.length] = (widths[r.length] || 0) + 1;
      if (widths[r.length] > best) { best = widths[r.length]; width = r.length; }
    });
    if (!rows.length) width = header ? header.length : 0;

    var names;
    if (header !== null && width > header.length) {
      notes.push('The header row has fewer labels than the data has columns, so columns are numbered.');
      names = [];
      for (var w = 0; w < width; w++) names.push('column_' + (w + 1));
      header = null;
    } else if (header !== null) {
      names = header.map(function (c, k) { return String(c).trim() || 'column_' + (k + 1); });
    } else {
      names = [];
      for (var n = 0; n < width; n++) names.push('column_' + (n + 1));
    }
    var seen = {};
    names = names.map(function (c) {
      seen[c] = (seen[c] || 0) + 1;
      return seen[c] > 1 ? c + '_' + seen[c] : c;
    });
    var maxWidth = names.length;
    rows.forEach(function (r) { if (r.length > maxWidth) maxWidth = r.length; });
    for (var extra = names.length; extra < maxWidth; extra++) names.push('column_' + (extra + 1));

    var columns = names.map(function (name, index) {
      var filled = 0;
      var numeric = 0;
      var values = {};
      var distinct = 0;
      for (var r = 0; r < rows.length; r++) {
        var cell = rows[r][index];
        if (isNull(cell)) continue;
        filled++;
        if (num(cell) !== null) numeric++;
        if (distinct <= 10000 && !values[cell]) { values[cell] = 1; distinct++; }
      }
      return {
        name: name,
        index: index,
        type: (filled && numeric >= 0.9 * filled) ? 'number' : 'text',
        filled: filled,
        distinct: distinct
      };
    });

    return {
      columns: columns,
      rows: rows,
      rowCount: rows.length,
      delimiter: delim,
      hasHeader: header !== null,
      notes: notes
    };
  }

  function findColumn(table, name) {
    if (typeof name !== 'string' || !name) return null;
    var exact = null;
    var loose = null;
    var want = name.trim().toLowerCase();
    table.columns.forEach(function (c) {
      if (c.name === name) exact = c;
      else if (!loose && c.name.trim().toLowerCase() === want) loose = c;
    });
    return exact || loose;
  }

  // ------------------------------------------------------------ specs

  function defaultOptions(recipe) {
    var out = {};
    recipe.options.forEach(function (o) { out[o.key] = o['default']; });
    return out;
  }

  /**
   * Check a spec against a table. Unknown keys are dropped, option values are
   * forced into range, and every column must exist with the right type.
   */
  function validateSpec(spec, table) {
    var errors = [];
    if (!spec || typeof spec !== 'object') return { ok: false, errors: ['No chart settings.'], spec: null };
    var recipe = RECIPE_BY_ID[spec.recipe];
    if (!recipe) {
      return { ok: false, errors: ['Unknown chart type: ' + String(spec.recipe).slice(0, 40)], spec: null };
    }
    var clean = {
      v: VERSION, recipe: recipe.id, cols: {}, opts: defaultOptions(recipe)
    };
    if (typeof spec.title === 'string' && spec.title.trim()) clean.title = spec.title.trim().slice(0, 200);
    var cols = (spec.cols && typeof spec.cols === 'object') ? spec.cols : {};
    var opts = (spec.opts && typeof spec.opts === 'object') ? spec.opts : {};

    recipe.fields.forEach(function (f) {
      var raw = cols[f.key];
      var list = f.multiple ? (Array.isArray(raw) ? raw : (raw ? [raw] : [])) : (raw ? [raw] : []);
      var found = [];
      list.slice(0, f.max || 8).forEach(function (name) {
        var col = findColumn(table, name);
        if (!col) {
          errors.push('The file has no column named "' + String(name).slice(0, 80) + '".');
        } else if (f.kind === 'number' && col.type !== 'number') {
          errors.push('"' + col.name + '" is not a numeric column (' + f.label + ' needs numbers).');
        } else if (found.indexOf(col.name) < 0) {
          found.push(col.name);
        }
      });
      if (f.required && !list.length) errors.push('Choose a column for: ' + f.label.replace(/ \(.*\)$/, '') + '.');
      if (found.length) clean.cols[f.key] = f.multiple ? found : found[0];
    });

    recipe.options.forEach(function (o) {
      var v = opts[o.key];
      if (v === undefined || v === null) return;
      if (o.type === 'boolean') {
        clean.opts[o.key] = v === true || v === 'true' || v === 1;
      } else if (o.type === 'number') {
        var x = Number(v);
        if (!isNaN(x)) clean.opts[o.key] = Math.min(o.max, Math.max(o.min, x));
      } else if (o.type === 'choice' && o.choices.indexOf(v) >= 0) {
        clean.opts[o.key] = v;
      }
    });

    return { ok: !errors.length, errors: errors, spec: clean };
  }

  // distinct values are counted up to 10,000 only
  function mostlyUnique(c) {
    return c.distinct > 10000 || c.distinct >= 0.9 * c.filled;
  }

  /** A first chart for a table: the recipe and columns most likely wanted. */
  function suggest(table) {
    var numeric = table.columns.filter(function (c) { return c.type === 'number' && c.filled; });
    var texts = table.columns.filter(function (c) { return c.type === 'text' && c.filled; });
    function byName(list, re) {
      for (var i = 0; i < list.length; i++) if (re.test(list[i].name)) return list[i];
      return null;
    }
    var spec = function (recipe, cols) { return {
      v: VERSION, recipe: recipe, cols: cols, opts: defaultOptions(RECIPE_BY_ID[recipe])
    }; };

    var fc = byName(numeric, /log\s*_?2?\s*_?(fold|fc)|^lfc$|logfc|log2fc|fold[ _.]?change/i);
    var p = byName(numeric, /padj|adj[._ ]?p|fdr|q[._ ]?val/i) || byName(numeric, /p[._ ]?val|^p$/i);
    if (fc && p) {
      var cols = { fc: fc.name, p: p.name };
      if (texts.length) cols.label = texts[0].name;
      return spec('volcano', cols);
    }

    // A numeric column that only goes up (positions, time points) is an x axis.
    var axis = null;
    if (table.rowCount > 50 && numeric.length >= 2) {
      numeric.forEach(function (c) {
        if (!axis && mostlyUnique(c) && isIncreasing(table, c.index)) axis = c;
      });
    }
    if (axis) {
      return spec('line', {
        x: axis.name,
        y: numeric.filter(function (c) { return c !== axis; }).slice(0, 4).map(function (c) { return c.name; })
      });
    }

    var names = null;
    texts.forEach(function (c) { if (!names && mostlyUnique(c)) names = c; });
    if (names && numeric.length >= 2 && numeric.length <= 8 && table.rowCount <= 500) {
      return spec('stacked_bar', { label: names.name, values: numeric.map(function (c) { return c.name; }) });
    }
    if (names && numeric.length) return spec('bar', { label: names.name, value: numeric[0].name });

    var grouping = null;
    texts.forEach(function (c) { if (!grouping && c.distinct >= 2 && c.distinct <= 30) grouping = c; });
    if (grouping && numeric.length) return spec('box', { value: numeric[0].name, group: grouping.name });
    if (numeric.length >= 2) return spec('scatter', { x: numeric[0].name, y: numeric[1].name });
    if (numeric.length === 1) return spec('histogram', { value: numeric[0].name });
    if (texts.length) return spec('bar', { label: texts[0].name });
    return null;
  }

  /**
   * A first spec for one chosen recipe: the suggestion when it is that recipe,
   * otherwise the first columns that fit each required field.
   */
  function starter(recipeId, table) {
    var recipe = RECIPE_BY_ID[recipeId];
    if (!recipe) return null;
    var suggested = suggest(table);
    if (suggested && suggested.recipe === recipeId) return suggested;
    var used = {};
    var cols = {};
    recipe.fields.forEach(function (f) {
      if (!f.required) return;
      var fits = table.columns.filter(function (c) {
        return c.filled && !used[c.name] && (f.kind === 'number' ? c.type === 'number' : true);
      });
      if (f.kind === 'any') {
        var texts = fits.filter(function (c) { return c.type === 'text'; });
        if (texts.length) fits = texts;
      }
      if (!fits.length) return;
      var picked = f.multiple ? fits.slice(0, 2) : fits.slice(0, 1);
      picked.forEach(function (c) { used[c.name] = 1; });
      cols[f.key] = f.multiple ? picked.map(function (c) { return c.name; }) : picked[0].name;
    });
    return {
      v: VERSION, recipe: recipeId, cols: cols, opts: defaultOptions(recipe)
    };
  }

  function isIncreasing(table, index) {
    var last = -Infinity;
    var limit = Math.min(table.rows.length, 2000);
    for (var i = 0; i < limit; i++) {
      var x = num(table.rows[i][index]);
      if (x === null) continue;
      if (x < last) return false;
      last = x;
    }
    return true;
  }

  // ------------------------------------------------------------ shaping

  function quantile(sorted, q) {
    if (!sorted.length) return null;
    var pos = (sorted.length - 1) * q;
    var lo = Math.floor(pos);
    var hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function count(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function colIndex(table, name) {
    var c = findColumn(table, name);
    return c ? c.index : -1;
  }

  function shapeBar(spec, table, model) {
    var li = colIndex(table, spec.cols.label);
    var vi = spec.cols.value ? colIndex(table, spec.cols.value) : -1;
    var agg = vi < 0 ? 'count' : spec.opts.agg;
    var groups = {};
    var order = [];
    var skipped = 0;
    table.rows.forEach(function (r) {
      var key = isNull(r[li]) ? '(empty)' : r[li];
      var x = vi < 0 ? 1 : num(r[vi]);
      if (x === null) { skipped++; return; }
      var g = groups[key];
      if (!g) { g = groups[key] = { sum: 0, n: 0, max: -Infinity }; order.push(key); }
      g.sum += x; g.n++; if (x > g.max) g.max = x;
    });
    var items = order.map(function (key) {
      var g = groups[key];
      var v = agg === 'count' ? g.n : agg === 'mean' ? g.sum / g.n : agg === 'max' ? g.max : g.sum;
      return { name: key, value: v };
    });
    items.sort(function (a, b) { return b.value - a.value; });
    if (items.length > spec.opts.top) {
      model.notes.push('Showing the top ' + spec.opts.top + ' of ' + count(items.length) + ' names.');
      items = items.slice(0, spec.opts.top);
    }
    if (skipped) model.notes.push(count(skipped) + ' rows without a number were left out.');
    model.kind = 'bars';
    model.categories = items.map(function (d) { return d.name; });
    model.series = [{ name: vi < 0 ? 'rows' : spec.cols.value, values: items.map(function (d) { return d.value; }) }];
    model.stacked = false;
    model.xLabel = vi < 0 ? 'Number of rows' : (agg === 'sum' ? '' : agg + ' of ') + spec.cols.value;
    model.yLabel = spec.cols.label;
  }

  function shapeStacked(spec, table, model) {
    var li = colIndex(table, spec.cols.label);
    var valueCols = spec.cols.values;
    var gi = spec.cols.group ? colIndex(table, spec.cols.group) : -1;
    var cats = {};
    var catOrder = [];
    var seriesTotals = {};
    var seriesOrder = [];
    function add(cat, series, x) {
      if (x === null) return;
      if (!cats[cat]) { cats[cat] = { total: 0, parts: {} }; catOrder.push(cat); }
      if (seriesTotals[series] === undefined) { seriesTotals[series] = 0; seriesOrder.push(series); }
      cats[cat].parts[series] = (cats[cat].parts[series] || 0) + x;
      cats[cat].total += Math.abs(x);
      seriesTotals[series] += Math.abs(x);
    }
    if (gi >= 0) {
      var vi = colIndex(table, valueCols[0]);
      if (valueCols.length > 1) model.notes.push('With "Split by" set, only the first value column (' + valueCols[0] + ') is used.');
      table.rows.forEach(function (r) {
        add(isNull(r[li]) ? '(empty)' : r[li], isNull(r[gi]) ? '(empty)' : r[gi], num(r[vi]));
      });
      var MAX_SERIES = 8;
      if (seriesOrder.length > MAX_SERIES) {
        var ranked = seriesOrder.slice().sort(function (a, b) { return seriesTotals[b] - seriesTotals[a]; });
        var keep = {};
        ranked.slice(0, MAX_SERIES - 1).forEach(function (s) { keep[s] = 1; });
        catOrder.forEach(function (cat) {
          var parts = cats[cat].parts;
          var other = 0;
          Object.keys(parts).forEach(function (s) { if (!keep[s]) { other += parts[s]; delete parts[s]; } });
          if (other) parts.Other = other;
        });
        model.notes.push(count(seriesOrder.length - (MAX_SERIES - 1)) + ' smaller groups are combined as "Other".');
        seriesOrder = ranked.slice(0, MAX_SERIES - 1).concat(['Other']);
      }
    } else {
      var idx = valueCols.map(function (c) { return colIndex(table, c); });
      table.rows.forEach(function (r) {
        var cat = isNull(r[li]) ? '(empty)' : r[li];
        valueCols.forEach(function (c, k) { add(cat, c, num(r[idx[k]])); });
      });
    }
    // File order is kept (samples usually come in a meaningful order); only
    // when there are too many names are the largest picked.
    var ordered = catOrder;
    if (ordered.length > spec.opts.top) {
      model.notes.push('Showing the ' + spec.opts.top + ' largest of ' + count(ordered.length) + ' names.');
      ordered = catOrder.slice().sort(function (a, b) { return cats[b].total - cats[a].total; }).slice(0, spec.opts.top);
    }
    model.kind = 'bars';
    model.categories = ordered;
    model.stacked = true;
    model.normalized = !!spec.opts.normalize;
    model.series = seriesOrder.map(function (s) {
      return {
        name: s,
        values: ordered.map(function (cat) {
          var v = cats[cat].parts[s] || 0;
          return model.normalized ? (cats[cat].total ? 100 * v / cats[cat].total : 0) : v;
        })
      };
    });
    model.xLabel = model.normalized ? 'Percent' : (gi >= 0 ? valueCols[0] : '');
    model.yLabel = spec.cols.label;
  }

  function numericValues(table, index) {
    var out = [];
    for (var i = 0; i < table.rows.length; i++) {
      var x = num(table.rows[i][index]);
      if (x !== null && isFinite(x)) out.push(x);
    }
    return out;
  }

  function shapeHistogram(spec, table, model) {
    var values = numericValues(table, colIndex(table, spec.cols.value));
    var skipped = table.rowCount - values.length;
    if (skipped) model.notes.push(count(skipped) + ' rows without a number were left out.');
    model.kind = 'hist';
    model.bins = [];
    model.logY = !!spec.opts.logY;
    model.xLabel = spec.cols.value;
    model.yLabel = 'Rows';
    if (!values.length) return;
    var min = Infinity;
    var max = -Infinity;
    values.forEach(function (v) { if (v < min) min = v; if (v > max) max = v; });
    var n = Math.round(spec.opts.bins);
    if (min === max) { min -= 0.5; max += 0.5; n = 1; }
    var step = (max - min) / n;
    for (var b = 0; b < n; b++) model.bins.push({ x0: min + b * step, x1: min + (b + 1) * step, count: 0 });
    values.forEach(function (v) {
      var k = Math.min(n - 1, Math.floor((v - min) / step));
      model.bins[k].count++;
    });
  }

  function boxStats(name, values) {
    values.sort(function (a, b) { return a - b; });
    var q1 = quantile(values, 0.25);
    var q3 = quantile(values, 0.75);
    var iqr = q3 - q1;
    var lo = q1 - 1.5 * iqr;
    var hi = q3 + 1.5 * iqr;
    var whiskerLo = values[0];
    var whiskerHi = values[values.length - 1];
    var outliers = [];
    for (var i = 0; i < values.length; i++) { if (values[i] >= lo) { whiskerLo = values[i]; break; } }
    for (var j = values.length - 1; j >= 0; j--) { if (values[j] <= hi) { whiskerHi = values[j]; break; } }
    values.forEach(function (v) { if (v < lo || v > hi) outliers.push(v); });
    var outlierCount = outliers.length;
    if (outliers.length > MAX_OUTLIERS) {
      var stride = outliers.length / MAX_OUTLIERS;
      var kept = [];
      for (var k = 0; k < MAX_OUTLIERS; k++) kept.push(outliers[Math.floor(k * stride)]);
      kept[kept.length - 1] = outliers[outliers.length - 1];
      outliers = kept;
    }
    return {
      name: name,
      n: values.length,
      min: values[0],
      max: values[values.length - 1],
      q1: q1,
      median: quantile(values, 0.5),
      q3: q3,
      whiskerLo: whiskerLo,
      whiskerHi: whiskerHi,
      outliers: outliers,
      outlierCount: outlierCount
    };
  }

  function shapeBox(spec, table, model) {
    var vi = colIndex(table, spec.cols.value);
    var gi = spec.cols.group ? colIndex(table, spec.cols.group) : -1;
    var groups = {};
    var order = [];
    table.rows.forEach(function (r) {
      var x = num(r[vi]);
      if (x === null || !isFinite(x)) return;
      var key = gi < 0 ? spec.cols.value : (isNull(r[gi]) ? '(empty)' : r[gi]);
      if (!groups[key]) { groups[key] = []; order.push(key); }
      groups[key].push(x);
    });
    if (order.length > spec.opts.top) {
      var total = order.length;
      order.sort(function (a, b) { return groups[b].length - groups[a].length; });
      order = order.slice(0, spec.opts.top);
      model.notes.push('Showing the ' + spec.opts.top + ' largest of ' + count(total) + ' groups.');
    }
    model.kind = 'box';
    model.groups = order.map(function (key) { return boxStats(key, groups[key]); });
    model.xLabel = gi < 0 ? '' : spec.cols.group;
    model.yLabel = spec.cols.value;
  }

  function sampleEvenly(list, max, model, what) {
    if (list.length <= max) return list;
    var out = [];
    var stride = list.length / max;
    for (var i = 0; i < max; i++) out.push(list[Math.floor(i * stride)]);
    model.notes.push('Showing ' + count(max) + ' of ' + count(list.length) + ' ' + what + ' (evenly sampled).');
    return out;
  }

  function shapeScatter(spec, table, model) {
    var xi = colIndex(table, spec.cols.x);
    var yi = colIndex(table, spec.cols.y);
    var colorCol = spec.cols.color ? findColumn(table, spec.cols.color) : null;
    var li = spec.cols.label ? colIndex(table, spec.cols.label) : -1;
    var logX = !!spec.opts.logX;
    var logY = !!spec.opts.logY;
    var points = [];
    var skipped = 0;
    var nonPositive = 0;
    table.rows.forEach(function (r) {
      var x = num(r[xi]);
      var y = num(r[yi]);
      if (x === null || y === null || !isFinite(x) || !isFinite(y)) { skipped++; return; }
      if ((logX && x <= 0) || (logY && y <= 0)) { nonPositive++; return; }
      var pt = { x: x, y: y };
      if (colorCol) pt.c = colorCol.type === 'number' ? num(r[colorCol.index]) : (isNull(r[colorCol.index]) ? '(empty)' : r[colorCol.index]);
      if (li >= 0) pt.label = r[li];
      points.push(pt);
    });
    if (skipped) model.notes.push(count(skipped) + ' rows without both numbers were left out.');
    if (nonPositive) model.notes.push(count(nonPositive) + ' rows at or below zero cannot be shown on a log axis.');
    model.kind = 'points';
    model.colorKind = null;
    if (colorCol && colorCol.type === 'number') {
      model.colorKind = 'number';
    } else if (colorCol) {
      model.colorKind = 'category';
      var counts = {};
      points.forEach(function (pt) { counts[pt.c] = (counts[pt.c] || 0) + 1; });
      var ranked = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
      if (ranked.length > 8) {
        var keep = {};
        ranked.slice(0, 7).forEach(function (k) { keep[k] = 1; });
        points.forEach(function (pt) { if (!keep[pt.c]) pt.c = 'Other'; });
        model.notes.push('Colors show the 7 most common values; the rest are "Other".');
        ranked = ranked.slice(0, 7).concat(['Other']);
      }
      model.groups = ranked;
    }
    model.colorLabel = colorCol ? colorCol.name : '';
    model.points = sampleEvenly(points, MAX_POINTS, model, 'points');
    model.logX = logX;
    model.logY = logY;
    model.xLabel = spec.cols.x;
    model.yLabel = spec.cols.y;
  }

  function shapeVolcano(spec, table, model) {
    var fi = colIndex(table, spec.cols.fc);
    var pi = colIndex(table, spec.cols.p);
    var li = spec.cols.label ? colIndex(table, spec.cols.label) : -1;
    var fcCut = spec.opts.fcCut;
    var pCut = spec.opts.pCut;
    var raw = [];
    var skipped = 0;
    var minPositive = Infinity;
    table.rows.forEach(function (r) {
      var fc = num(r[fi]);
      var p = num(r[pi]);
      if (fc === null || p === null || !isFinite(fc) || p < 0 || p > 1) { skipped++; return; }
      if (p > 0 && p < minPositive) minPositive = p;
      raw.push({ fc: fc, p: p, label: li >= 0 ? r[li] : undefined });
    });
    var floor = isFinite(minPositive) ? minPositive / 10 : 1e-300;
    var zeros = 0;
    var tally = { Up: 0, Down: 0, 'Not significant': 0 };
    var points = raw.map(function (d) {
      if (d.p === 0) zeros++;
      var significant = d.p <= pCut && Math.abs(d.fc) >= fcCut;
      var c = !significant ? 'Not significant' : (d.fc > 0 ? 'Up' : 'Down');
      tally[c]++;
      var pt = { x: d.fc, y: -Math.log(d.p === 0 ? floor : d.p) / Math.LN10, c: c };
      if (d.label !== undefined) pt.label = d.label;
      return pt;
    });
    if (skipped) model.notes.push(count(skipped) + ' rows without a fold change and a P value between 0 and 1 were left out.');
    if (zeros) model.notes.push(count(zeros) + ' rows with a P value of 0 are drawn at the top.');
    model.notes.push(count(tally.Up) + ' up, ' + count(tally.Down) + ' down, ' + count(tally['Not significant'])
      + ' not significant (P ≤ ' + pCut + ', |fold change| ≥ ' + fcCut + ').');
    model.kind = 'points';
    model.colorKind = 'category';
    model.groups = ['Up', 'Down', 'Not significant'];
    model.palette = { Up: '#ec4647', Down: '#257de0', 'Not significant': '#b9b9b9' };
    model.counts = tally;
    // Keep every significant point; sample the rest if the table is very large.
    var sig = points.filter(function (pt) { return pt.c !== 'Not significant'; });
    var rest = points.filter(function (pt) { return pt.c === 'Not significant'; });
    rest = sampleEvenly(rest, Math.max(1000, MAX_POINTS - sig.length), model, 'non-significant points');
    model.points = rest.concat(sig);
    model.guides = { x: fcCut > 0 ? [-fcCut, fcCut] : [], y: pCut > 0 ? [-Math.log(pCut) / Math.LN10] : [] };
    model.xLabel = spec.cols.fc;
    model.yLabel = '-log10(' + spec.cols.p + ')';
  }

  /** Keep the shape of a long series in few points: min and max of each bucket. */
  function downsample(points, max) {
    if (points.length <= max) return points;
    var buckets = Math.floor(max / 2);
    var size = points.length / buckets;
    var out = [];
    for (var b = 0; b < buckets; b++) {
      var start = Math.floor(b * size);
      var end = Math.min(points.length, Math.floor((b + 1) * size));
      var lo = points[start];
      var hi = points[start];
      for (var i = start; i < end; i++) {
        if (points[i][1] < lo[1]) lo = points[i];
        if (points[i][1] > hi[1]) hi = points[i];
      }
      if (lo === hi) out.push(lo);
      else if (lo[0] <= hi[0]) out.push(lo, hi);
      else out.push(hi, lo);
    }
    return out;
  }

  function shapeLine(spec, table, model) {
    var xi = spec.cols.x ? colIndex(table, spec.cols.x) : -1;
    var logY = !!spec.opts.logY;
    var reduced = false;
    var dropped = 0;
    model.kind = 'lines';
    model.series = spec.cols.y.map(function (name) {
      var yi = colIndex(table, name);
      var pts = [];
      table.rows.forEach(function (r, rowNumber) {
        var x = xi < 0 ? rowNumber + 1 : num(r[xi]);
        var y = num(r[yi]);
        if (x === null || y === null || !isFinite(x) || !isFinite(y)) return;
        if (logY && y <= 0) { dropped++; return; }
        pts.push([x, y]);
      });
      pts.sort(function (a, b) { return a[0] - b[0]; });
      var small = downsample(pts, MAX_LINE_POINTS);
      if (small.length < pts.length) reduced = true;
      return { name: name, points: small, n: pts.length };
    });
    if (reduced) model.notes.push('Long series are drawn from the lowest and highest value in each stretch, so peaks and dips are kept.');
    if (dropped) model.notes.push(count(dropped) + ' values at or below zero cannot be shown on a log axis.');
    model.logY = logY;
    model.xLabel = xi < 0 ? 'Row' : spec.cols.x;
    model.yLabel = spec.cols.y.length === 1 ? spec.cols.y[0] : '';
  }

  function variance(values) {
    var n = 0;
    var sum = 0;
    var sq = 0;
    values.forEach(function (v) {
      if (v === null) return;
      n++; sum += v; sq += v * v;
    });
    return n > 1 ? (sq - sum * sum / n) / (n - 1) : 0;
  }

  function shapeHeatmap(spec, table, model) {
    var li = colIndex(table, spec.cols.label);
    var gi = spec.cols.group ? colIndex(table, spec.cols.group) : -1;
    var valueCols = spec.cols.values || [];
    var rowOrder = [];
    var rowIndex = {};
    var colNames = [];
    var raw = []; // raw[row][col]
    function rowFor(name) {
      if (rowIndex[name] === undefined) { rowIndex[name] = rowOrder.length; rowOrder.push(name); raw.push([]); }
      return rowIndex[name];
    }
    if (gi >= 0) {
      // long table: one line per (row name, column name, value); repeats are added up
      var numericCols = table.columns.filter(function (c) { return c.type === 'number' && c.index !== li && c.index !== gi; });
      var vName = valueCols.length ? valueCols[0] : (numericCols.length ? numericCols[0].name : null);
      if (!vName) { model.kind = 'heat'; model.rows = []; model.cols = []; model.cells = []; return; }
      if (valueCols.length > 1) model.notes.push('With "Columns from" set, only the first value column (' + vName + ') is used.');
      var vi = colIndex(table, vName);
      var colIndexOf = {};
      var colTotals = [];
      table.rows.forEach(function (r) {
        var x = num(r[vi]);
        if (x === null || !isFinite(x)) return;
        var cname = isNull(r[gi]) ? '(empty)' : r[gi];
        if (colIndexOf[cname] === undefined) { colIndexOf[cname] = colNames.length; colNames.push(cname); colTotals.push(0); }
        var ri = rowFor(isNull(r[li]) ? '(empty)' : r[li]);
        var ci = colIndexOf[cname];
        raw[ri][ci] = (raw[ri][ci] || 0) + x;
        colTotals[ci] += Math.abs(x);
      });
      if (colNames.length > MAX_HEATMAP_COLUMNS) {
        var keepCols = rankDescending(colTotals).slice(0, MAX_HEATMAP_COLUMNS).sort(function (a, b) { return a - b; });
        model.notes.push('Showing the ' + MAX_HEATMAP_COLUMNS + ' largest of ' + count(colNames.length) + ' columns.');
        raw = raw.map(function (r) { return keepCols.map(function (k) { return r[k]; }); });
        colNames = keepCols.map(function (k) { return colNames[k]; });
      }
      model.valueLabel = vName;
    } else {
      if (!valueCols.length) {
        valueCols = table.columns.filter(function (c) { return c.type === 'number' && c.filled && c.index !== li; })
          .map(function (c) { return c.name; });
        if (valueCols.length > MAX_HEATMAP_COLUMNS) {
          model.notes.push('Showing the first ' + MAX_HEATMAP_COLUMNS + ' of ' + count(valueCols.length) + ' numeric columns.');
          valueCols = valueCols.slice(0, MAX_HEATMAP_COLUMNS);
        }
      }
      var idx = valueCols.map(function (c) { return colIndex(table, c); });
      colNames = valueCols.slice();
      var repeats = 0;
      table.rows.forEach(function (r) {
        var name = isNull(r[li]) ? '(empty)' : r[li];
        if (rowIndex[name] !== undefined) { repeats++; return; }
        var ri = rowFor(name);
        idx.forEach(function (k, ci) {
          var x = num(r[k]);
          if (x !== null && isFinite(x)) raw[ri][ci] = x;
        });
      });
      if (repeats) model.notes.push(count(repeats) + ' rows repeat an earlier name; the first row of each name is shown.');
      model.valueLabel = '';
    }
    raw = raw.map(function (r) {
      var out = [];
      for (var c = 0; c < colNames.length; c++) out.push(r[c] === undefined ? null : r[c]);
      return out;
    });

    var scale = spec.opts.scale;
    var negatives = raw.some(function (r) { return r.some(function (v) { return v !== null && v < 0; }); });
    if (scale === 'log' && negatives) {
      model.notes.push('Log colors need values of zero or more; plain values are used instead.');
      scale = 'value';
    }
    var shown = raw.map(function (r) {
      if (scale === 'log') return r.map(function (v) { return v === null ? null : Math.log(v + 1) / Math.LN10; });
      if (scale === 'row') {
        var n = 0;
        var sum = 0;
        r.forEach(function (v) { if (v !== null) { n++; sum += v; } });
        var mean = n ? sum / n : 0;
        var sd = Math.sqrt(variance(r));
        return r.map(function (v) { return v === null ? null : (sd ? (v - mean) / sd : 0); });
      }
      return r.slice();
    });

    var keep = indexRange(rowOrder.length);
    if (rowOrder.length > spec.opts.top) {
      // the rows that differ most across columns say the most; file order is kept among them
      var spread = shown.map(function (r, i) { return variance(scale === 'row' ? raw[i] : r); });
      keep = rankDescending(spread).slice(0, spec.opts.top).sort(function (a, b) { return a - b; });
      model.notes.push('Showing the ' + spec.opts.top + ' rows that vary most, of ' + count(rowOrder.length) + '.');
    }
    var lo = Infinity;
    var hi = -Infinity;
    keep.forEach(function (i) {
      shown[i].forEach(function (v) { if (v !== null) { if (v < lo) lo = v; if (v > hi) hi = v; } });
    });
    model.kind = 'heat';
    model.rows = keep.map(function (i) { return rowOrder[i]; });
    model.cols = colNames;
    model.cells = keep.map(function (i) { return shown[i]; });
    model.raw = keep.map(function (i) { return raw[i]; });
    model.diverging = scale === 'row' || negatives;
    model.min = isFinite(lo) ? lo : 0;
    model.max = isFinite(hi) ? hi : 0;
    model.scale = scale;
    model.legendLabel = scale === 'row' ? 'Compared with the row average (standard deviations)'
      : scale === 'log' ? 'log10(value + 1)' : (model.valueLabel || 'Value');
    model.yLabel = spec.cols.label;
    model.xLabel = gi >= 0 ? spec.cols.group : '';
  }

  function indexRange(n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(i);
    return out;
  }

  /** Indexes ordered by value, largest first. */
  function rankDescending(values) {
    return indexRange(values.length).sort(function (a, b) { return values[b] - values[a]; });
  }

  var SHAPERS = {
    bar: shapeBar,
    stacked_bar: shapeStacked,
    histogram: shapeHistogram,
    box: shapeBox,
    scatter: shapeScatter,
    volcano: shapeVolcano,
    line: shapeLine,
    heatmap: shapeHeatmap
  };

  /**
   * Turn a spec and a table into the plain data the drawing code renders.
   * The spec is validated first; an invalid one returns {error: [...]}.
   */
  function shape(spec, table) {
    var checked = validateSpec(spec, table);
    if (!checked.ok) return { error: checked.errors };
    var model = {
      recipe: checked.spec.recipe, title: checked.spec.title || '', notes: table.notes.slice(), rowCount: table.rowCount
    };
    SHAPERS[checked.spec.recipe](checked.spec, table, model);
    model.empty = (model.kind === 'bars' && !model.categories.length)
      || (model.kind === 'hist' && !model.bins.length)
      || (model.kind === 'box' && !model.groups.length)
      || (model.kind === 'points' && !model.points.length)
      || (model.kind === 'lines' && !model.series.some(function (s) { return s.points.length; }))
      || (model.kind === 'heat' && (!model.rows.length || !model.cols.length));
    return model;
  }

  // ------------------------------------------------------------ links

  function toBase64(str) {
    if (typeof btoa === 'function') return btoa(unescape(encodeURIComponent(str)));
    return Buffer.from(str, 'utf8').toString('base64');
  }

  function fromBase64(b64) {
    if (typeof atob === 'function') return decodeURIComponent(escape(atob(b64)));
    return Buffer.from(b64, 'base64').toString('utf8');
  }

  /** A spec as one value with no "&", "=" or "#" (the site's router splits the hash on those). */
  function encodeSpec(spec) {
    return toBase64(JSON.stringify(spec)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /** The reverse; null when the value is not a spec. Limits the size it will read. */
  function decodeSpec(value) {
    if (typeof value !== 'string' || !value || value.length > 8000) return null;
    try {
      var b64 = value.replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      var spec = JSON.parse(fromBase64(b64));
      return (spec && typeof spec === 'object' && !Array.isArray(spec)) ? spec : null;
    } catch (e) {
      return null;
    }
  }

  // Same rule as util/encodePath: the account name stays readable.
  function encodePath(path) {
    var parts = String(path).split('/');
    var isPublic = parts[1] === 'public';
    return parts.map(function (part, i) {
      if (i === 1 || (isPublic && i === 2)) return part;
      return encodeURIComponent(part);
    }).join('/');
  }

  function buildLink(path, spec) {
    return VIEWER_PATH + encodePath(path) + (spec ? '#spec=' + encodeSpec(spec) : '');
  }

  /**
   * Read a chart link (absolute or site-relative).
   * @returns {{path: string, spec: object|null}|null} null when it is not one
   */
  function parseLink(href) {
    if (typeof href !== 'string') return null;
    var m = /^(?:https?:\/\/[^\/?#]+)?\/view\/Visualize(\/[^?#]+)(?:\?[^#]*)?(?:#(.*))?$/.exec(href.trim());
    if (!m) return null;
    var path;
    try {
      path = m[1].split('/').map(decodeURIComponent).join('/');
    } catch (e) {
      return null;
    }
    var spec = null;
    (m[2] || '').split('&').forEach(function (pair) {
      var eq = pair.indexOf('=');
      if (eq > 0 && pair.slice(0, eq) === 'spec') spec = decodeSpec(pair.slice(eq + 1));
    });
    return { path: path, spec: spec };
  }

  /**
   * The workspace path from the page's state.pathname.  The site's router
   * takes "/view" off before a viewer sees it ("/Visualize/<account>/..."),
   * so both forms are accepted.
   * @returns {string} '' when there is no file in it
   */
  function pathFromPathname(pathname) {
    var m = /^(?:\/view)?\/Visualize(\/.+)$/.exec(String(pathname || ''));
    if (!m) return '';
    try {
      return m[1].split('/').map(decodeURIComponent).join('/');
    } catch (e) {
      return '';
    }
  }

  /**
   * The path the Workspace service knows: "/public" in front of an account is
   * only a prefix the website uses.
   */
  function servicePath(path) {
    return String(path || '').replace(/^\/public(?=\/)/, '');
  }

  /** The reason in an error, which may be an Error, a plain string or empty. */
  function errorText(err, fallback) {
    var text = typeof err === 'string' ? err : (err && err.message);
    // the Workspace service wraps its reason: _ERROR_<reason>!_ERROR_
    var m = /_ERROR_([\s\S]*?)!?_ERROR_/.exec(text || '');
    text = (m ? m[1] : (text || '')).trim();
    return text ? text.slice(0, 300) : fallback;
  }

  // ------------------------------------------------------------ saved charts

  function isChartFile(name) {
    var n = String(name || '').toLowerCase();
    return n.length > CHART_FILE_SUFFIX.length && n.slice(-CHART_FILE_SUFFIX.length) === CHART_FILE_SUFFIX;
  }

  /** The content of a saved <name>.chart.json. */
  function toChartFile(spec, sourcePath) {
    return {
      bvbrc_chart: VERSION, source: sourcePath, spec: spec, saved: new Date().toISOString()
    };
  }

  /** @returns {{source: string, spec: object}|null} */
  function fromChartFile(content) {
    var obj = content;
    if (typeof content === 'string') {
      try { obj = JSON.parse(content); } catch (e) { return null; }
    }
    if (!obj || typeof obj !== 'object' || !obj.bvbrc_chart) return null;
    if (typeof obj.source !== 'string' || obj.source.charAt(0) !== '/') return null;
    if (!obj.spec || typeof obj.spec !== 'object') return null;
    return { source: obj.source, spec: obj.spec };
  }

  /** A workspace-safe file name from a title. */
  function safeName(title) {
    var name = String(title || '').replace(/[\/\\:*?"<>|#%&]+/g, ' ').replace(/\s+/g, ' ').trim();
    return name.slice(0, 80) || 'chart';
  }

  function defaultTitle(spec, sourcePath) {
    var recipe = RECIPE_BY_ID[spec && spec.recipe];
    var file = String(sourcePath || '').split('/').pop();
    return (recipe ? recipe.label : 'Chart') + (file ? ' of ' + file : '');
  }

  return {
    VERSION: VERSION,
    VIEWER_PATH: VIEWER_PATH,
    CHART_FILE_SUFFIX: CHART_FILE_SUFFIX,
    MAX_FILE_BYTES: MAX_FILE_BYTES,
    MAX_POINTS: MAX_POINTS,
    RECIPES: RECIPES,
    recipe: function (id) { return RECIPE_BY_ID[id] || null; },
    num: num,
    parseTable: parseTable,
    findColumn: findColumn,
    defaultOptions: defaultOptions,
    validateSpec: validateSpec,
    suggest: suggest,
    starter: starter,
    shape: shape,
    encodeSpec: encodeSpec,
    decodeSpec: decodeSpec,
    encodePath: encodePath,
    buildLink: buildLink,
    parseLink: parseLink,
    pathFromPathname: pathFromPathname,
    servicePath: servicePath,
    errorText: errorText,
    isChartFile: isChartFile,
    toChartFile: toChartFile,
    fromChartFile: fromChartFile,
    safeName: safeName,
    defaultTitle: defaultTitle
  };
}));
