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
 *   applyFilters(table, filters) the table with only the rows the spec's filters keep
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
        },
        {
          key: 'sort', label: 'Order', type: 'choice', choices: ['largest', 'smallest', 'file', 'name'], labels: ['Largest first', 'Smallest first', 'File order', 'A to Z'], 'default': 'largest'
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
        },
        {
          key: 'sort', label: 'Order', type: 'choice', choices: ['largest', 'smallest', 'file', 'name'], labels: ['Largest total first', 'Smallest total first', 'File order', 'A to Z'], 'default': 'file'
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
        },
        {
          key: 'sort', label: 'Order', type: 'choice', choices: ['largest', 'smallest', 'file', 'name'], labels: ['Highest median first', 'Lowest median first', 'File order', 'A to Z'], 'default': 'file'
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
          key: 'values', label: 'Value columns', kind: 'number', multiple: true, max: 40
        },
        { key: 'group', label: 'Columns from (optional)', kind: 'any' }
      ],
      options: [
        {
          key: 'scale', label: 'Color by', type: 'choice', choices: ['value', 'log', 'row'], 'default': 'value'
        },
        {
          key: 'top', label: 'Most rows shown', type: 'number', min: 2, max: 200, 'default': 50
        },
        {
          key: 'sort', label: 'Row order', type: 'choice', choices: ['largest', 'smallest', 'file', 'name'], labels: ['Highest average first', 'Lowest average first', 'File order', 'A to Z'], 'default': 'file'
        }
      ]
    }
  ];

  var MAX_HEATMAP_COLUMNS = 40;

  // Row filters, kept in the spec as filters: [{col, op, value}].
  // kind: the columns a condition fits. value: what it needs beside the column.
  var MAX_FILTERS = 6;
  var MAX_FILTER_VALUES = 30;
  var MAX_FILTER_TEXT = 100;
  var MAX_SPEC_CHARS = 32000;
  // Colors a chart may be given, kept in the spec as colors: {main, series, up, down, scale, diverging, reverse}.
  // A color is always "#rrggbb"; a scale is one of the names below (the drawing code holds their colors).
  var MAX_SERIES_COLORS = 12;
  var MAX_SERIES_NAME = 200;
  var COLOR_SCALES = [
    { id: 'blue', label: 'Blue' }, { id: 'green', label: 'Green' }, { id: 'orange', label: 'Orange' },
    { id: 'violet', label: 'Violet' }, { id: 'gray', label: 'Gray' }
  ];
  var DIVERGING_SCALES = [{ id: 'blue_red', label: 'Blue to red' }, { id: 'purple_green', label: 'Purple to green' }];
  // Text and axis settings, kept in the spec as text: {subtitle, caption, notes} and
  // axes: {x, y}, each {title, hideTitle, min, max, format: {style, decimals, suffix}}.
  var MAX_AXIS_TITLE = 80;
  var MAX_SUBTITLE = 200;
  var MAX_CAPTION = 500;
  var MAX_SUFFIX = 8;
  // Figure settings: size {width, height, unit, dpi}, labels {values, top, names},
  // lines [{axis, value, label}], marks {pointSize, opacity, lineWidth}, legend.
  var MAX_LINES = 4;
  var MAX_LABEL_NAMES = 30;
  var MAX_POINT_LABELS = 80;
  var SIZE_LIMITS = { px: { width: [200, 4000], height: [120, 4000] }, mm: { width: [50, 500], height: [30, 500] } };
  var PNG_DPI = [96, 150, 300, 600];
  var LEGEND_PLACES = [
    { id: 'top', label: 'Above the chart' }, { id: 'bottom', label: 'Below the chart' },
    { id: 'right', label: 'To the right' }, { id: 'none', label: 'Hidden' }
  ];
  var TEXT_SIZES = [5, 6, 7, 8, 9, 10, 12, 14]; // points
  var NUMBER_STYLES = [
    { id: 'auto', label: 'Automatic' }, { id: 'plain', label: 'Plain (1,234.50)' }, { id: 'scientific', label: 'Scientific (1.23e+3)' }
  ];
  var EMPTY_LABEL = '(empty)'; // how a cell with no value is named in charts and in filter value lists
  var FILTER_OPS = [
    // id, label, kind, value
    ['gt', 'is more than', 'number', 'number'],
    ['ge', 'is at least', 'number', 'number'],
    ['lt', 'is less than', 'number', 'number'],
    ['le', 'is at most', 'number', 'number'],
    ['between', 'is between', 'number', 'range'],
    ['eq', 'equals', 'number', 'number'],
    ['ne', 'does not equal', 'number', 'number'],
    ['in', 'is one of', 'any', 'list'],
    ['not_in', 'is not one of', 'any', 'list'],
    ['contains', 'contains', 'text', 'text'],
    ['not_contains', 'does not contain', 'text', 'text'],
    ['filled', 'has a value', 'any', 'none'],
    ['empty', 'is empty', 'any', 'none']
  ].map(function (o) {
    return {
      id: o[0], label: o[1], kind: o[2], value: o[3]
    };
  });
  var FILTER_OP_BY_ID = {};
  FILTER_OPS.forEach(function (o) { FILTER_OP_BY_ID[o.id] = o; });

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

    var colors = cleanColors(spec.colors);
    if (colors) clean.colors = colors;
    var axes = cleanAxes(spec.axes);
    if (axes) clean.axes = axes;
    var text = cleanText(spec.text);
    if (text) clean.text = text;
    var size = cleanSize(spec.size);
    if (size) clean.size = size;
    var labels = cleanLabels(spec.labels);
    if (labels) clean.labels = labels;
    var lines = cleanLines(spec.lines);
    if (lines) clean.lines = lines;
    var marks = cleanMarks(spec.marks);
    if (marks) clean.marks = marks;
    if (hasId(LEGEND_PLACES, spec.legend) && spec.legend !== 'top') clean.legend = spec.legend;

    if (Array.isArray(spec.filters)) {
      var filters = [];
      spec.filters.slice(0, MAX_FILTERS).forEach(function (f) {
        var kept = cleanFilter(f, table, errors);
        if (kept) filters.push(kept);
      });
      if (filters.length) clean.filters = filters;
    }

    return { ok: !errors.length, errors: errors, spec: clean };
  }

  // ------------------------------------------------------------ text and axes

  function plainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function cleanAxis(a) {
    if (!plainObject(a)) return null;
    var out = {};
    if (typeof a.title === 'string' && a.title.trim()) out.title = a.title.trim().slice(0, MAX_AXIS_TITLE);
    if (a.hideTitle === true) out.hideTitle = true;
    var min = filterNumber(a.min);
    var max = filterNumber(a.max);
    if (min !== null && max !== null && min >= max) { min = null; max = null; } // not a range
    if (min !== null) out.min = min;
    if (max !== null) out.max = max;
    if (plainObject(a.format)) {
      var format = {};
      if (a.format.style === 'plain' || a.format.style === 'scientific') {
        format.style = a.format.style;
        var d = filterNumber(a.format.decimals);
        if (d !== null) format.decimals = Math.min(6, Math.max(0, Math.round(d)));
      }
      if (typeof a.format.suffix === 'string' && a.format.suffix.trim()) format.suffix = a.format.suffix.slice(0, MAX_SUFFIX);
      if (Object.keys(format).length) out.format = format;
    }
    return Object.keys(out).length ? out : null;
  }

  function cleanAxes(axes) {
    if (!plainObject(axes)) return null;
    var out = {};
    ['x', 'y'].forEach(function (which) {
      var a = cleanAxis(axes[which]);
      if (a) out[which] = a;
    });
    return Object.keys(out).length ? out : null;
  }

  function cleanText(t) {
    if (!plainObject(t)) return null;
    var out = {};
    if (typeof t.subtitle === 'string' && t.subtitle.trim()) out.subtitle = t.subtitle.trim().slice(0, MAX_SUBTITLE);
    if (typeof t.caption === 'string' && t.caption.trim()) out.caption = t.caption.trim().slice(0, MAX_CAPTION);
    if (t.notes === true) out.notes = true;
    var size = filterNumber(t.size);
    if (size !== null) out.size = Math.min(16, Math.max(5, size));
    var nameLength = filterNumber(t.nameLength);
    if (nameLength !== null) out.nameLength = Math.min(80, Math.max(8, Math.round(nameLength)));
    return Object.keys(out).length ? out : null;
  }

  function within(value, range) {
    return Math.min(range[1], Math.max(range[0], value));
  }

  /** Figure size: a width, optionally a height, in pixels or millimetres; and the PNG resolution. */
  function cleanSize(s) {
    if (!plainObject(s)) return null;
    var out = {};
    var unit = s.unit === 'mm' ? 'mm' : 'px';
    var width = filterNumber(s.width);
    if (width !== null) {
      out.width = within(width, SIZE_LIMITS[unit].width);
      out.unit = unit;
      var height = filterNumber(s.height);
      if (height !== null) out.height = within(height, SIZE_LIMITS[unit].height);
    }
    if (PNG_DPI.indexOf(s.dpi) >= 0) out.dpi = s.dpi;
    return Object.keys(out).length ? out : null;
  }

  function cleanLabels(l) {
    if (!plainObject(l)) return null;
    var out = {};
    if (l.values === false) out.values = false;
    var top = filterNumber(l.top);
    if (top !== null && top >= 1) out.top = Math.min(50, Math.round(top));
    if (Array.isArray(l.names)) {
      var names = [];
      l.names.forEach(function (n) {
        if (typeof n !== 'string' && typeof n !== 'number') return;
        var text = String(n).trim().slice(0, MAX_FILTER_TEXT);
        if (text && names.indexOf(text) < 0 && names.length < MAX_LABEL_NAMES) names.push(text);
      });
      if (names.length) out.names = names;
    }
    return Object.keys(out).length ? out : null;
  }

  function cleanLines(list) {
    if (!Array.isArray(list)) return null;
    var out = [];
    list.forEach(function (l) {
      if (!plainObject(l) || out.length >= MAX_LINES || (l.axis !== 'x' && l.axis !== 'y')) return;
      var value = filterNumber(l.value);
      if (value === null) return;
      var line = { axis: l.axis, value: value };
      if (typeof l.label === 'string' && l.label.trim()) line.label = l.label.trim().slice(0, 40);
      out.push(line);
    });
    return out.length ? out : null;
  }

  function cleanMarks(m) {
    if (!plainObject(m)) return null;
    var out = {};
    var pointSize = filterNumber(m.pointSize);
    if (pointSize !== null) out.pointSize = within(pointSize, [1, 10]);
    var opacity = filterNumber(m.opacity);
    if (opacity !== null) out.opacity = within(opacity, [0.1, 1]);
    var lineWidth = filterNumber(m.lineWidth);
    if (lineWidth !== null) out.lineWidth = within(lineWidth, [0.5, 6]);
    return Object.keys(out).length ? out : null;
  }

  /**
   * Which of the detail settings mean something for a drawn chart, so the
   * editor only offers those.
   */
  function detailUse(model) {
    var series = model.colorUse.type === 'series' ? model.colorUse.names.length : 0;
    var named = model.kind === 'points' && model.points.some(function (p) { return p.label !== undefined && !isNull(p.label); });
    return {
      points: model.kind === 'points',
      pointNames: named,
      barValues: model.kind === 'bars' && model.series.length === 1,
      lineWidth: model.kind === 'lines',
      legend: series > 1 || model.colorUse.type === 'updown',
      names: model.kind === 'bars' || model.kind === 'box' || model.kind === 'heat' || series > 1,
      lines: ['x', 'y'].filter(function (which) { return model.axisUse[which] === 'number'; })
    };
  }

  /** The reference lines that can be drawn: on a numeric axis, and above zero on a log axis. */
  function effectiveLines(lines, model) {
    return (lines || []).filter(function (l) {
      if (model.axisUse[l.axis] !== 'number') return false;
      return !((l.axis === 'x' ? model.logX : model.logY) && l.value <= 0);
    });
  }

  /**
   * The points to write a name beside: those asked for by name, then the top
   * N. "Top" is the most significant for a volcano plot, and the furthest
   * from the middle of the cloud for a scatter plot.
   * @returns {Array<{x, y, text}>} in the order they should be placed
   */
  function pointLabels(model, labels) {
    if (model.kind !== 'points' || !labels || (!labels.top && !labels.names)) return [];
    var pts = model.points.filter(function (p) { return p.label !== undefined && !isNull(p.label); });
    var out = [];
    var taken = [];
    var add = function (p) {
      if (taken.indexOf(p) >= 0 || out.length >= MAX_POINT_LABELS) return;
      taken.push(p);
      out.push({ x: p.x, y: p.y, text: String(p.label).trim() });
    };
    if (labels.names) {
      var wanted = {};
      labels.names.forEach(function (n) { wanted['$' + n.toLowerCase()] = 1; });
      pts.forEach(function (p) { if (wanted['$' + String(p.label).trim().toLowerCase()]) add(p); });
    }
    if (labels.top) {
      var ranked;
      if (model.recipe === 'volcano') {
        var hits = pts.filter(function (p) { return p.c !== 'Not significant'; });
        ranked = (hits.length ? hits : pts).slice().sort(function (a, b) { return b.y - a.y || Math.abs(b.x) - Math.abs(a.x); });
      } else {
        var place = function (v, log) { return log ? Math.log(v) : v; };
        var stat = function (key, log) {
          var values = pts.map(function (p) { return place(p[key], log); });
          var mean = values.reduce(function (a, b) { return a + b; }, 0) / (values.length || 1);
          return { mean: mean, sd: Math.sqrt(variance(values)) || 1 };
        };
        var sx = stat('x', model.logX);
        var sy = stat('y', model.logY);
        var far = function (p) {
          var dx = (place(p.x, model.logX) - sx.mean) / sx.sd;
          var dy = (place(p.y, model.logY) - sy.mean) / sy.sd;
          return dx * dx + dy * dy;
        };
        ranked = pts.slice().sort(function (a, b) { return far(b) - far(a); });
      }
      var before = out.length;
      for (var i = 0; i < ranked.length && out.length - before < labels.top; i++) add(ranked[i]);
    }
    return out;
  }

  /**
   * What each axis of a drawn chart is: 'number' (title, range and number
   * format apply), 'title' (names along it; only the title applies) or null.
   */
  function axisUse(model) {
    if (model.kind === 'bars') return { x: 'number', y: null };
    if (model.kind === 'hist') return { x: 'number', y: 'number' };
    if (model.kind === 'box') return { x: model.xLabel ? 'title' : null, y: 'number' };
    if (model.kind === 'heat') return { x: model.xLabel ? 'title' : null, y: null };
    return { x: 'number', y: 'number' };
  }

  /** The axis settings that apply to this chart; a note says why one is left out. */
  function effectiveAxes(axes, model) {
    var out = {};
    ['x', 'y'].forEach(function (which) {
      var use = model.axisUse[which];
      var a = axes && axes[which];
      if (!use || !a) return;
      var e = {};
      if (a.title) e.title = a.title;
      if (a.hideTitle) e.hideTitle = true;
      if (use === 'number') {
        var log = which === 'x' ? model.logX : model.logY;
        if (a.format) e.format = a.format;
        if (a.min !== undefined) {
          if (log && a.min <= 0) model.notes.push('A log axis cannot start at or below zero, so its lowest value is left automatic.');
          else e.min = a.min;
        }
        if (a.max !== undefined && !(log && a.max <= 0)) e.max = a.max;
      }
      if (Object.keys(e).length) out[which] = e;
    });
    return out;
  }

  /** A note for what an axis range leaves out, so a range never hides data silently. */
  function rangeNotes(model) {
    var ax = model.axes;
    var limited = function (a) { return !!a && (a.min !== undefined || a.max !== undefined); };
    var out = function (v, a) { return !!a && ((a.min !== undefined && v < a.min) || (a.max !== undefined && v > a.max)); };
    if (model.empty || (!limited(ax.x) && !limited(ax.y))) return;
    var n = 0;
    if (model.kind === 'points') {
      model.points.forEach(function (p) { if (out(p.x, ax.x) || out(p.y, ax.y)) n++; });
      if (n) model.notes.push(count(n) + ' points are outside the axis range and are not shown.');
    } else if (model.kind === 'lines') {
      model.series.forEach(function (s) {
        s.points.forEach(function (p) { if (p[1] !== null && (out(p[0], ax.x) || out(p[1], ax.y))) n++; });
      });
      if (n) model.notes.push(count(n) + ' values are outside the axis range and are not shown.');
    } else if (model.kind === 'bars') {
      model.categories.forEach(function (c, i) {
        var pos = 0;
        var neg = 0;
        model.series.forEach(function (s) { if (s.values[i] > 0) pos += s.values[i]; else neg += s.values[i]; });
        if ((pos > 0 && out(pos, ax.x)) || (neg < 0 && out(neg, ax.x))) n++;
      });
      if (n) model.notes.push(count(n) + ' bars are cut short or hidden by the axis range.');
    } else if (model.kind === 'hist') {
      var cut = 0;
      model.bins.forEach(function (b) {
        if (ax.x && ((ax.x.min !== undefined && b.x1 <= ax.x.min) || (ax.x.max !== undefined && b.x0 >= ax.x.max))) n += b.count;
        else if (b.count && out(b.count, ax.y)) cut++;
      });
      if (n) model.notes.push(count(n) + ' rows are outside the axis range and are not shown.');
      if (cut) model.notes.push(count(cut) + ' bars are cut short or hidden by the axis range.');
    } else if (model.kind === 'box') {
      model.groups.forEach(function (d) { if (out(d.min, ax.y) || out(d.max, ax.y)) n++; });
      if (n) model.notes.push(count(n) + ' boxes have values outside the axis range.');
    }
  }

  // ------------------------------------------------------------ order

  /** Names in the order people expect: "gene2" before "gene10", case ignored. */
  function byName(a, b) {
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  }

  /** Names put in a chosen order: largest, smallest (by valueOf), name, or as in fileOrder. */
  function sortNames(names, sort, fileOrder, valueOf) {
    var out = names.slice();
    if (sort === 'name') return out.sort(byName);
    if (sort === 'largest') return out.sort(function (a, b) { return valueOf(b) - valueOf(a); });
    if (sort === 'smallest') return out.sort(function (a, b) { return valueOf(a) - valueOf(b); });
    var at = {};
    fileOrder.forEach(function (name, i) { at['$' + name] = i; });
    return out.sort(function (a, b) { return at['$' + a] - at['$' + b]; });
  }

  // ------------------------------------------------------------ colors

  function hexColor(v) {
    return (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) ? v.toLowerCase() : null;
  }

  function hasId(list, id) {
    return list.some(function (item) { return item.id === id; });
  }

  /** The colors of a spec with everything unknown dropped; null when nothing is left. */
  function cleanColors(c) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
    var out = {};
    ['main', 'up', 'down'].forEach(function (key) {
      var hex = hexColor(c[key]);
      if (hex) out[key] = hex;
    });
    if (Array.isArray(c.series)) {
      var seen = {};
      var series = [];
      c.series.forEach(function (pair) {
        if (!Array.isArray(pair) || series.length >= MAX_SERIES_COLORS) return;
        var name = pair[0];
        var hex = hexColor(pair[1]);
        if (typeof name !== 'string' || !name || name.length > MAX_SERIES_NAME || !hex || seen['$' + name]) return;
        seen['$' + name] = 1;
        series.push([name, hex]);
      });
      if (series.length) out.series = series;
    }
    if (hasId(COLOR_SCALES, c.scale)) out.scale = c.scale;
    if (hasId(DIVERGING_SCALES, c.diverging)) out.diverging = c.diverging;
    if (c.reverse === true) out.reverse = true;
    return Object.keys(out).length ? out : null;
  }

  /**
   * Give one series (a legend entry, by name) a color, or take its color away
   * with null. The color belongs to the name, so it stays with that series
   * when filters change which series are drawn. Changes spec.colors.
   * @returns {boolean} false when the color cannot be kept
   */
  function setSeriesColor(spec, name, hex) {
    var colors = (spec.colors && typeof spec.colors === 'object') ? spec.colors : {};
    var list = (Array.isArray(colors.series) ? colors.series : []).filter(function (pair) {
      return Array.isArray(pair) && pair[0] !== name;
    });
    if (hex !== null) {
      var color = hexColor(hex);
      if (!color || typeof name !== 'string' || !name || name.length > MAX_SERIES_NAME || list.length >= MAX_SERIES_COLORS) return false;
      list.push([name, color]);
    }
    if (list.length) colors.series = list; else delete colors.series;
    if (Object.keys(colors).length) spec.colors = colors; else delete spec.colors;
    return true;
  }

  function oklab(hex) {
    var n = parseInt(hex.slice(1), 16);
    var rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) {
      v /= 255;
      return v <= 0.04045 ? v / 12.92 : Math.exp(2.4 * Math.log((v + 0.055) / 1.055));
    });
    var l = Math.cbrt(0.4122214708 * rgb[0] + 0.5363325363 * rgb[1] + 0.0514459929 * rgb[2]);
    var m = Math.cbrt(0.2119034982 * rgb[0] + 0.6806995451 * rgb[1] + 0.1073969566 * rgb[2]);
    var s = Math.cbrt(0.0883024619 * rgb[0] + 0.2817188376 * rgb[1] + 0.6299787005 * rgb[2]);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ];
  }

  /**
   * How different two colors look (OKLab distance x 100). Under about 15, two
   * marks are hard to tell apart. Infinity when either is not a color.
   */
  function colorDistance(a, b) {
    var x = hexColor(a);
    var y = hexColor(b);
    if (!x || !y) return Infinity;
    var p = oklab(x);
    var q = oklab(y);
    var d = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
    return 100 * Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
  }

  /**
   * What color means in a drawn chart, which decides what may be changed:
   * main (one color), series (one per legend name), updown (volcano) or scale.
   */
  function colorUse(model) {
    var names = function (list) { return list.map(function (s) { return s.name; }); };
    if (model.kind === 'bars') return model.stacked ? { type: 'series', names: names(model.series) } : { type: 'main' };
    if (model.kind === 'lines') return { type: 'series', names: names(model.series) };
    if (model.kind === 'heat') return { type: 'scale', diverging: !!model.diverging };
    if (model.kind === 'points') {
      if (model.recipe === 'volcano') return { type: 'updown' };
      if (model.colorKind === 'category') return { type: 'series', names: model.groups.slice() };
      if (model.colorKind === 'number') return { type: 'scale', diverging: false };
    }
    return { type: 'main' };
  }

  // ------------------------------------------------------------ row filters

  function filterNumber(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    var x = num(v);
    return x !== null && isFinite(x) ? x : null;
  }

  /** A cell as the text "is one of" compares: trimmed, and no longer than a filter value can be. */
  function filterText(cell) {
    if (isNull(cell)) return EMPTY_LABEL;
    return String(cell === undefined || cell === null ? '' : cell).trim().slice(0, MAX_FILTER_TEXT);
  }

  /**
   * One filter checked against the table. A filter that is not finished (no
   * column or no value yet) is left out without a message; one that names a
   * missing column or does not fit the column's type is left out with one.
   */
  function cleanFilter(f, table, errors) {
    if (!f || typeof f !== 'object' || typeof f.col !== 'string' || !f.col) return null;
    var col = findColumn(table, f.col);
    if (!col) {
      errors.push('The file has no column named "' + f.col.slice(0, 80) + '" to filter by.');
      return null;
    }
    var op = FILTER_OP_BY_ID[f.op];
    if (!op) {
      errors.push('Unknown filter condition: ' + String(f.op).slice(0, 40));
      return null;
    }
    if (op.kind === 'number' && col.type !== 'number') {
      errors.push('"' + col.name + '" is not a numeric column, so the filter "' + op.label + '" cannot be used on it.');
      return null;
    }
    var out = { col: col.name, op: op.id };
    if (op.value === 'number') {
      var x = filterNumber(f.value);
      if (x === null) return null;
      out.value = x;
    } else if (op.value === 'range') {
      if (!Array.isArray(f.value) || f.value.length !== 2) return null;
      var lo = filterNumber(f.value[0]);
      var hi = filterNumber(f.value[1]);
      if (lo === null || hi === null) return null;
      out.value = lo <= hi ? [lo, hi] : [hi, lo];
    } else if (op.value === 'text') {
      if (typeof f.value !== 'string' || !f.value.trim()) return null;
      out.value = f.value.trim().slice(0, MAX_FILTER_TEXT);
    } else if (op.value === 'list') {
      var list = [];
      (Array.isArray(f.value) ? f.value : []).forEach(function (v) {
        if (typeof v !== 'string' && typeof v !== 'number') return;
        var text = filterText(v);
        if (text && list.indexOf(text) < 0 && list.length < MAX_FILTER_VALUES) list.push(text);
      });
      if (!list.length) return null;
      out.value = list;
    }
    return out;
  }

  /** A cleaned filter as a function of one row. Numeric conditions only keep rows that have a number. */
  function filterTest(f, table) {
    var i = colIndex(table, f.col);
    var v = f.value;
    var op = f.op;
    if (op === 'filled') return function (r) { return !isNull(r[i]); };
    if (op === 'empty') return function (r) { return isNull(r[i]); };
    if (op === 'contains' || op === 'not_contains') {
      var want = v.toLowerCase();
      var keepWith = op === 'contains';
      return function (r) {
        return (String(r[i] === undefined ? '' : r[i]).toLowerCase().indexOf(want) >= 0) === keepWith;
      };
    }
    if (op === 'in' || op === 'not_in') {
      var set = {};
      v.forEach(function (text) { set['$' + text] = 1; });
      var keepIn = op === 'in';
      return function (r) { return (set['$' + filterText(r[i])] === 1) === keepIn; };
    }
    return function (r) {
      var x = num(r[i]);
      if (x === null) return false;
      if (op === 'gt') return x > v;
      if (op === 'ge') return x >= v;
      if (op === 'lt') return x < v;
      if (op === 'le') return x <= v;
      if (op === 'eq') return x === v;
      if (op === 'ne') return x !== v;
      return x >= v[0] && x <= v[1]; // between
    };
  }

  /**
   * The table with only the rows every filter keeps. Filters must be cleaned
   * (validateSpec). rowNumbers holds each kept row's number in the file.
   */
  function applyFilters(table, filters) {
    if (!filters || !filters.length) return table;
    var tests = filters.map(function (f) { return filterTest(f, table); });
    var rows = [];
    var rowNumbers = [];
    table.rows.forEach(function (r, i) {
      for (var k = 0; k < tests.length; k++) {
        if (!tests[k](r)) return;
      }
      rows.push(r);
      rowNumbers.push(table.rowNumbers ? table.rowNumbers[i] : i + 1);
    });
    return {
      columns: table.columns,
      rows: rows,
      rowCount: rows.length,
      rowNumbers: rowNumbers,
      delimiter: table.delimiter,
      hasHeader: table.hasHeader,
      notes: table.notes
    };
  }

  /**
   * Add one value to the values a spec leaves out of a column (an "is not one
   * of" filter), which is what clicking a bar does. Changes spec.filters.
   * @returns {boolean} false when the value is already left out or there is no room for it
   */
  function leaveOut(spec, colName, value) {
    var text = filterText(value);
    var filters = Array.isArray(spec.filters) ? spec.filters : [];
    var room = null;
    for (var i = 0; i < filters.length; i++) {
      var f = filters[i];
      if (f && f.col === colName && f.op === 'not_in' && Array.isArray(f.value)) {
        if (f.value.indexOf(text) >= 0) return false;
        if (!room && f.value.length < MAX_FILTER_VALUES) room = f;
      }
    }
    if (room) {
      room.value.push(text);
    } else {
      if (filters.length >= MAX_FILTERS) return false;
      filters.push({ col: colName, op: 'not_in', value: [text] });
    }
    spec.filters = filters;
    return true;
  }

  /** The conditions that fit a column, for the editor. */
  function filterOps(col) {
    var numeric = !!col && col.type === 'number';
    return FILTER_OPS.filter(function (o) {
      return o.kind === 'any' || (numeric ? o.kind === 'number' : o.kind === 'text');
    });
  }

  /**
   * The values of a column, most common first, for the "is one of" list.
   * Cells with no value are counted together as "(empty)".
   * Every value is counted (files are limited in size), so a search of the
   * list can find a value wherever it is in the file.
   * @returns {{values: Array<{value: string, count: number}>}}
   */
  function columnValues(table, name) {
    var i = colIndex(table, name);
    var counts = {};
    var order = [];
    if (i >= 0) {
      table.rows.forEach(function (r) {
        var key = '$' + filterText(r[i]);
        if (counts[key] === undefined) {
          counts[key] = 0;
          order.push(key);
        }
        counts[key]++;
      });
    }
    var values = order.map(function (key) { return { value: key.slice(1), count: counts[key] }; });
    // ties go by name, with numbers in number order (2 before 10)
    var asNumber = function (text) { return text !== '' && isFinite(text) ? Number(text) : null; };
    values.sort(function (a, b) {
      if (b.count !== a.count) return b.count - a.count;
      var x = asNumber(a.value);
      var y = asNumber(b.value);
      if (x !== null && y !== null && x !== y) return x - y;
      return byName(a.value, b.value) || (a.value < b.value ? -1 : 1);
    });
    return { values: values };
  }

  /** The lowest and highest number in a column, or null when it has none. */
  function columnRange(table, name) {
    var values = numericValues(table, colIndex(table, name));
    if (!values.length) return null;
    var min = Infinity;
    var max = -Infinity;
    values.forEach(function (v) { if (v < min) min = v; if (v > max) max = v; });
    return { min: min, max: max };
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
    // "smallest" keeps the lowest; every other order keeps the largest, then arranges them
    var sort = spec.opts.sort;
    items.forEach(function (d, at) { d.at = at; });
    items.sort(function (a, b) { return sort === 'smallest' ? a.value - b.value : b.value - a.value; });
    if (items.length > spec.opts.top) {
      model.notes.push('Showing the ' + (sort === 'smallest' ? 'lowest ' : 'top ') + spec.opts.top + ' of ' + count(items.length) + ' names.');
      items = items.slice(0, spec.opts.top);
    }
    if (sort === 'file') items.sort(function (a, b) { return a.at - b.at; });
    if (sort === 'name') items.sort(function (a, b) { return byName(a.name, b.name); });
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
    ordered = sortNames(ordered, spec.opts.sort, catOrder, function (name) { return cats[name].total; });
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
    var fileOrder = order.slice();
    if (order.length > spec.opts.top) {
      var total = order.length;
      order.sort(function (a, b) { return groups[b].length - groups[a].length; });
      order = order.slice(0, spec.opts.top);
      model.notes.push('Showing the ' + spec.opts.top + ' largest of ' + count(total) + ' groups.');
    }
    model.kind = 'box';
    var stats = {};
    order.forEach(function (key) { stats['$' + key] = boxStats(key, groups[key]); });
    order = sortNames(order, spec.opts.sort, fileOrder, function (key) { return stats['$' + key].median; });
    model.groups = order.map(function (key) { return stats['$' + key]; });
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
    var chosen = spec.colors || {};
    model.palette = { Up: chosen.up || '#ec4647', Down: chosen.down || '#257de0', 'Not significant': '#b9b9b9' };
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

  /**
   * The rows to draw for long series: for each stretch of rows, those holding
   * the lowest and highest value of every series, so peaks and dips are kept.
   * All series share these rows, so one x always names one row of the file.
   * @param {Array} rows  [{x, ys: [number|null, ...]}] ordered by x
   * @returns {Array} [{row, bucket}]
   */
  function pickRows(rows, seriesCount, max) {
    if (rows.length <= max) return rows.map(function (r, i) { return { row: r, bucket: i }; });
    var buckets = Math.floor(max / 2);
    var size = rows.length / buckets;
    var out = [];
    for (var b = 0; b < buckets; b++) {
      var start = Math.floor(b * size);
      var end = Math.min(rows.length, Math.floor((b + 1) * size));
      var keep = {};
      for (var s = 0; s < seriesCount; s++) {
        var lo = -1;
        var hi = -1;
        for (var i = start; i < end; i++) {
          var y = rows[i].ys[s];
          if (y !== null) {
            if (lo < 0 || y < rows[lo].ys[s]) lo = i;
            if (hi < 0 || y > rows[hi].ys[s]) hi = i;
          }
        }
        if (lo >= 0) { keep[lo] = 1; keep[hi] = 1; }
      }
      var kept = Object.keys(keep).map(Number).sort(function (m, n) { return m - n; });
      if (!kept.length) kept = [start]; // no series has a value here: keep the gap
      for (var k = 0; k < kept.length; k++) out.push({ row: rows[kept[k]], bucket: b });
    }
    return out;
  }

  /**
   * Cut one series into the pieces a line may join. A stretch with no value
   * ends a piece, so a line never crosses missing data.
   */
  function lineSegments(picked, s) {
    var hasValue = {};
    picked.forEach(function (p) { if (p.row.ys[s] !== null) hasValue[p.bucket] = 1; });
    var segments = [];
    var current = null;
    picked.forEach(function (p) {
      if (p.row.ys[s] !== null) {
        if (!current) { current = []; segments.push(current); }
        current.push([p.row.x, p.row.ys[s]]);
      } else if (!hasValue[p.bucket]) {
        current = null;
      }
    });
    return segments;
  }

  /**
   * model.series[i] = {name, n, points: [[x, y|null]], segments: [[[x, y]]]}
   * points has the same rows, in the same order, for every series.
   */
  function shapeLine(spec, table, model) {
    var xi = spec.cols.x ? colIndex(table, spec.cols.x) : -1;
    var yis = spec.cols.y.map(function (name) { return colIndex(table, name); });
    var logY = !!spec.opts.logY;
    var dropped = 0;
    var missing = yis.map(function () { return 0; });
    var filled = yis.map(function () { return 0; });
    var rows = [];
    table.rows.forEach(function (r, rowNumber) {
      var x = xi < 0 ? (table.rowNumbers ? table.rowNumbers[rowNumber] : rowNumber + 1) : num(r[xi]);
      if (x === null || !isFinite(x)) return;
      rows.push({
        x: x,
        ys: yis.map(function (yi, s) {
          var y = num(r[yi]);
          if (y === null || !isFinite(y)) { missing[s]++; return null; }
          if (logY && y <= 0) { dropped++; return null; }
          filled[s]++;
          return y;
        })
      });
    });
    rows.sort(function (a, b) { return a.x - b.x; });
    var picked = pickRows(rows, yis.length, MAX_LINE_POINTS);
    model.kind = 'lines';
    model.series = spec.cols.y.map(function (name, s) {
      return {
        name: name,
        n: filled[s],
        points: picked.map(function (p) { return [p.row.x, p.row.ys[s]]; }),
        segments: lineSegments(picked, s)
      };
    });
    if (rows.length > MAX_LINE_POINTS) model.notes.push('Long series are drawn from the lowest and highest value in each stretch, so peaks and dips are kept.');
    var gaps = spec.cols.y.map(function (name, s) {
      return missing[s] ? name + ' (' + count(missing[s]) + ')' : '';
    }).filter(Boolean);
    if (gaps.length) model.notes.push('Rows without a value, out of ' + count(rows.length) + ': ' + gaps.join(', ') + '. Lines are not drawn across missing values.');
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

  /**
   * The value columns a heatmap uses when its settings name none: every
   * numeric column but the row names, or the first one when "Columns from" is
   * set. Not limited to MAX_HEATMAP_COLUMNS.
   */
  function defaultHeatmapColumns(cols, table) {
    var li = colIndex(table, cols.label);
    var gi = cols.group ? colIndex(table, cols.group) : -1;
    var names = table.columns.filter(function (c) { return c.type === 'number' && c.filled && c.index !== li && c.index !== gi; })
      .map(function (c) { return c.name; });
    return gi >= 0 ? names.slice(0, 1) : names;
  }

  /** The value columns a heatmap really draws, for the editor's tick list. */
  function heatmapColumns(spec, table) {
    var named = spec.cols.values || [];
    var used = named.length ? named : defaultHeatmapColumns(spec.cols, table);
    return used.slice(0, spec.cols.group ? 1 : MAX_HEATMAP_COLUMNS);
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
      var vName = valueCols[0] || defaultHeatmapColumns(spec.cols, table)[0];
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
        valueCols = defaultHeatmapColumns(spec.cols, table);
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
    var rowSort = spec.opts.sort;
    if (rowSort === 'name') {
      keep.sort(function (a, b) { return byName(rowOrder[a], rowOrder[b]); });
    } else if (rowSort === 'largest' || rowSort === 'smallest') {
      var average = raw.map(function (r) {
        var n = 0;
        var sum = 0;
        r.forEach(function (v) { if (v !== null) { n++; sum += v; } });
        return n ? sum / n : 0;
      });
      keep.sort(function (a, b) { return rowSort === 'largest' ? average[b] - average[a] : average[a] - average[b]; });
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

  var PICK_FIELD = { bar: 'label', stacked_bar: 'label', box: 'group' };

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
    var data = applyFilters(table, checked.spec.filters);
    var model = {
      recipe: checked.spec.recipe, title: checked.spec.title || '', notes: table.notes.slice(), rowCount: data.rowCount, totalRows: table.rowCount
    };
    if (data !== table) {
      model.filtered = true;
      model.notes.push('Filters keep ' + count(data.rowCount) + ' of ' + count(table.rowCount) + ' rows.');
    }
    model.colors = checked.spec.colors || {};
    SHAPERS[checked.spec.recipe](checked.spec, data, model);
    model.colorUse = colorUse(model);
    model.text = checked.spec.text || {};
    model.axisUse = axisUse(model);
    model.axes = effectiveAxes(checked.spec.axes, model);
    model.size = checked.spec.size || {};
    model.marks = checked.spec.marks || {};
    model.labels = checked.spec.labels || {};
    model.legend = checked.spec.legend || 'top';
    model.lines = effectiveLines(checked.spec.lines, model);
    model.detailUse = detailUse(model);
    model.pointLabels = pointLabels(model, checked.spec.labels);
    // the column whose values are the bars or boxes, so one can be left out by clicking it
    var named = PICK_FIELD[checked.spec.recipe];
    if (named && checked.spec.cols[named]) model.pickColumn = checked.spec.cols[named];
    model.empty = (model.kind === 'bars' && !model.categories.length)
      || (model.kind === 'hist' && !model.bins.length)
      || (model.kind === 'box' && !model.groups.length)
      || (model.kind === 'points' && !model.points.length)
      || (model.kind === 'lines' && !model.series.some(function (s) { return s.n; }))
      || (model.kind === 'heat' && (!model.rows.length || !model.cols.length));
    rangeNotes(model);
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
    if (typeof value !== 'string' || !value || value.length > MAX_SPEC_CHARS) return null;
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

  // ------------------------------------------------------------ the Copilot in the editor

  /**
   * A checked spec as the arguments of the Copilot's visualize_file tool
   * (bvbrc-mcp), so the model can send them back with one thing changed.
   * Options still at their default are left out.
   */
  function toolArguments(spec) {
    var recipe = RECIPE_BY_ID[spec.recipe];
    var out = { chart: spec.recipe, columns: spec.cols || {} };
    var options = {};
    recipe.options.forEach(function (o) {
      var v = (spec.opts || {})[o.key];
      if (v !== undefined && v !== o['default']) options[o.key] = v;
    });
    if (Object.keys(options).length) out.options = options;
    if (spec.title) out.title = spec.title;
    if (spec.filters) out.filters = spec.filters;
    if (spec.colors) {
      out.colors = {};
      Object.keys(spec.colors).forEach(function (key) {
        if (key !== 'series') { out.colors[key] = spec.colors[key]; return; }
        out.colors.series = {};
        spec.colors.series.forEach(function (pair) { out.colors.series[pair[0]] = pair[1]; });
      });
    }
    if (spec.labels) out.labels = spec.labels;
    if (spec.lines) out.lines = spec.lines;
    var appearance = {};
    ['text', 'axes', 'legend', 'marks', 'size'].forEach(function (key) {
      if (spec[key] !== undefined) appearance[key] = spec[key];
    });
    if (Object.keys(appearance).length) out.appearance = appearance;
    return out;
  }

  /** What the Copilot is told about the chart open in the editor. Read by the workspace agent's prompt. */
  function editorContext(path, spec) {
    var args = toolArguments(spec);
    args.path = servicePath(path);
    return 'CHART EDITOR: the user is in the chart editor, and their message asks for a change to the chart that is open.\n'
      + 'The open chart, as visualize_file arguments:\n' + JSON.stringify(args);
  }

  /** The last chart link in a Copilot answer, read with parseLink; null when it has none. */
  function chartLinkIn(answer) {
    var found = String(answer || '').match(/(?:https?:\/\/[^\/\s<>()]+)?\/view\/Visualize\/[^\s<>()\]]+/g) || [];
    for (var i = found.length - 1; i >= 0; i--) {
      var link = parseLink(found[i]);
      if (link && link.spec) return link;
    }
    return null;
  }

  /** A Copilot answer as plain text: links and markdown marks taken out. */
  function plainAnswer(answer) {
    return String(answer || '')
      .replace(/!?\[([^\]]*)\]\(<[^>]*>\)/g, '')
      .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, '')
      .replace(/(?:https?:\/\/[^\/\s<>()]+)?\/view\/Visualize\/[^\s<>()\]]+/g, '')
      .replace(/[*_`#>]+/g, '')
      .replace(/\s+/g, ' ')
      .replace(/\s+([.,;:])/g, '$1')
      .trim()
      .slice(0, 600);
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
    MAX_FILTERS: MAX_FILTERS,
    MAX_FILTER_VALUES: MAX_FILTER_VALUES,
    FILTER_OPS: FILTER_OPS,
    filterOps: filterOps,
    applyFilters: applyFilters,
    leaveOut: leaveOut,
    heatmapColumns: heatmapColumns,
    COLOR_SCALES: COLOR_SCALES,
    NUMBER_STYLES: NUMBER_STYLES,
    LEGEND_PLACES: LEGEND_PLACES,
    TEXT_SIZES: TEXT_SIZES,
    PNG_DPI: PNG_DPI,
    SIZE_LIMITS: SIZE_LIMITS,
    MAX_LINES: MAX_LINES,
    DIVERGING_SCALES: DIVERGING_SCALES,
    setSeriesColor: setSeriesColor,
    colorDistance: colorDistance,
    canLeaveOut: function (recipeId) { return !!PICK_FIELD[recipeId]; },
    EMPTY_LABEL: EMPTY_LABEL,
    columnValues: columnValues,
    columnRange: columnRange,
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
    toolArguments: toolArguments,
    editorContext: editorContext,
    chartLinkIn: chartLinkIn,
    plainAnswer: plainAnswer,
    isChartFile: isChartFile,
    toChartFile: toChartFile,
    fromChartFile: fromChartFile,
    safeName: safeName,
    defaultTitle: defaultTitle
  };
}));
