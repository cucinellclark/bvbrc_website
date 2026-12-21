/**
 * ChartView: draws the prepared charts (widget/viz/Recipes.js) with D3 v5,
 * loads a workspace table file for them, and exports or saves the result.
 *
 *   load(path)                      -> Promise {table, meta, path}
 *   render(node, model, options)    draws Recipes.shape() output into node
 *   svgString(svg) / downloadSVG / downloadPNG
 *   openSaveDialog({spec, sourcePath, svg})   Save to workspace (user's click only)
 *
 * Everything from the file is put on the page as text (d3 .text(),
 * textContent), never as HTML. The whole chart, title and legend included, is
 * one SVG with its styling in attributes, so an exported SVG looks the same.
 *
 * Kept to ES5 syntax: it is loaded on demand and must also pass the build.
 */
define([
  'd3.v5/d3.min', './Recipes', '../../WorkspaceManager',
  'dojo/_base/Deferred', 'dojo/dom-construct', 'dijit/Dialog'
], function (d3, Recipes, WS, Deferred, domConstruct, Dialog) {

  // Categorical colors in fixed order (validated set; see the dataviz notes in
  // current_plans). "Other" and "not significant" are gray, never a series hue.
  var SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
  var OTHER = '#b9b9b9';
  var SEQUENTIAL = ['#cce3fd', '#84b9f3', '#338ced', '#1b64be', '#0e3d7e'];
  var INK = '#191919';
  var INK_2 = '#666666';
  var GRID = '#e7e7e7';
  var AXIS = '#c2c2c2';
  var SURFACE = '#ffffff';
  var FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
  // Every text size in a chart, and the width a character is taken to have when
  // margins are worked out (SVG text cannot be measured before it is drawn).
  var BASE_TEXT = {
    tick: 11, label: 12, title: 15, charW: 6.4, k: 1
  };
  var TEXT = BASE_TEXT; // the sizes of the chart being drawn; set by render() for the length of one draw

  /** Text sizes for a chart: the usual ones, or all scaled to the text size asked for (in points). */
  function theme(m) {
    var points = m.text && m.text.size;
    if (!points) return BASE_TEXT;
    var k = (points * 96 / 72) / BASE_TEXT.tick;
    var round = function (v) { return Math.round(v * 10) / 10; };
    return {
      tick: round(BASE_TEXT.tick * k), label: round(BASE_TEXT.label * k), title: round(BASE_TEXT.title * k), charW: BASE_TEXT.charW * k, k: k
    };
  }

  /** How many characters of a name are shown: the chart's own usual length unless one is set. */
  function nameMax(m, usual) {
    return (m.text && m.text.nameLength) || usual;
  }

  /** How far below the plot the horizontal axis title sits. */
  function xDrop() {
    return 13 + TEXT.tick + TEXT.label;
  }

  /**
   * A number as text. format (an axis's number format, optional):
   * {style: 'plain'|'scientific', decimals, suffix}. With no style the form
   * is picked by size: 1.88M, 12,340, 0.0123, 3.2e-12.
   */
  function fmt(v, format) {
    if (v === null || v === undefined || isNaN(v)) return '';
    var suffix = (format && format.suffix) || '';
    var style = format && format.style;
    var decimals = (format && format.decimals !== undefined) ? format.decimals : 2;
    if (style === 'plain') return d3.format(',.' + decimals + 'f')(v) + suffix;
    if (style === 'scientific') return d3.format('.' + decimals + 'e')(v) + suffix;
    var a = Math.abs(v);
    var text;
    if (a !== 0 && a < 1e-3) text = d3.format('.3~e')(v);
    else if (a >= 1e6) text = d3.format('.3~s')(v);
    else if (a >= 1000) text = d3.format(',.4~r')(v);
    else text = d3.format('.4~g')(v);
    return text + suffix;
  }

  function axisSettings(m, which) {
    return (m.axes && m.axes[which]) || {};
  }

  /** fmt for the values of one axis ('x' or 'y'), with that axis's number format. */
  function formatter(m, which) {
    var format = axisSettings(m, which).format;
    return function (v) { return fmt(v, format); };
  }

  /** The title drawn on an axis: the one typed in, nothing when hidden, otherwise the column name. */
  function axisText(m, which, log) {
    var a = axisSettings(m, which);
    if (a.hideTitle) return '';
    if (a.title) return a.title;
    return ((which === 'x' ? m.xLabel : m.yLabel) || '') + (log ? ' (log)' : '');
  }

  /** Apply an axis's lowest and highest value, when set, to a scale whose domain was found from the data. */
  function limit(scale, m, which) {
    var a = axisSettings(m, which);
    var d = scale.domain();
    var lo = a.min !== undefined ? a.min : d[0];
    var hi = a.max !== undefined ? a.max : d[1];
    if (lo < hi) scale.domain([lo, hi]);
    return scale;
  }

  function isLimited(m) {
    var has = function (a) { return a.min !== undefined || a.max !== undefined; };
    return has(axisSettings(m, 'x')) || has(axisSettings(m, 'y'));
  }

  /**
   * The group the marks go in. With an axis range set it is clipped to the
   * plot area, so marks beyond the range do not run over the axes.
   */
  var clipCount = 0;
  function markLayer(svg, g, m, plotW, plotH) {
    if (!isLimited(m)) return g;
    var id = 'viz-clip-' + (++clipCount);
    svg.append('clipPath').attr('id', id).append('rect')
      .attr('x', -1)
      .attr('y', -1)
      .attr('width', plotW + 2)
      .attr('height', plotH + 2);
    return g.append('g').attr('clip-path', 'url(#' + id + ')');
  }

  /** Text broken into lines of at most max characters, at spaces where it can be. */
  function wrap(text, max) {
    var lines = [];
    var line = '';
    String(text).split(/\s+/).forEach(function (word) {
      while (word.length > max) {
        if (line) { lines.push(line); line = ''; }
        lines.push(word.slice(0, max));
        word = word.slice(max);
      }
      if (line && line.length + 1 + word.length > max) { lines.push(line); line = word; }
      else line = line ? line + ' ' + word : word;
    });
    if (line) lines.push(line);
    return lines;
  }

  function clip(text, max) {
    text = String(text === undefined || text === null ? '' : text);
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }

  /** Shorten in the middle: names in one file often differ only at the end. */
  function clipMiddle(text, max) {
    text = String(text === undefined || text === null ? '' : text);
    if (text.length <= max) return text;
    var tail = Math.floor((max - 1) / 3);
    return text.slice(0, max - 1 - tail) + '…' + text.slice(text.length - tail);
  }

  var COLOR_NAMES = ['Blue', 'Orange', 'Aqua', 'Yellow', 'Magenta', 'Green', 'Violet', 'Red'];
  // One-hue scales, light to dark (Recipes.COLOR_SCALES), and two-ended ones with a gray middle (Recipes.DIVERGING_SCALES).
  var SCALES = {
    blue: SEQUENTIAL,
    green: ['#d3eed6', '#93d29b', '#44ad53', '#1f7f30', '#0d5a1d'],
    orange: ['#fde2cf', '#f8b78d', '#ee8642', '#c35b17', '#853a0b'],
    violet: ['#e2dcfb', '#b9abf4', '#8b74e9', '#5f45c8', '#3c2a8b'],
    gray: ['#e8e8e8', '#bfbfbf', '#8e8e8e', '#5e5e5e', '#2f2f2f']
  };
  var DIVERGING_SETS = {
    blue_red: ['#1b64be', '#84b9f3', '#efefef', '#f2a3a3', '#c9302f'],
    purple_green: ['#762a83', '#af8dc3', '#efefef', '#7fbf7b', '#1b7837']
  };

  /** The colors given to series by name (model.colors.series), as a lookup. */
  function seriesColors(m) {
    var lookup = {};
    ((m && m.colors && m.colors.series) || []).forEach(function (pair) { lookup['$' + pair[0]] = pair[1]; });
    return lookup;
  }

  function mainColor(m) {
    return (m && m.colors && m.colors.main) || SERIES[0];
  }

  /**
   * The color of one series. A color set for the name wins; otherwise the
   * palette in fixed order. "Other" is always gray. Charts where color names
   * nothing (model.colorUse.type 'main') use the one main color.
   */
  function colorFor(name, index, m) {
    if (m && m.colorUse && m.colorUse.type === 'main') return mainColor(m);
    if (name === 'Other') return OTHER;
    return (m && seriesColors(m)['$' + name]) || SERIES[index % SERIES.length];
  }

  function sequentialColors(m) {
    return SCALES[m.colors && m.colors.scale] || SEQUENTIAL;
  }

  function divergingColors(m) {
    var set = DIVERGING_SETS[m.colors && m.colors.diverging] || DIVERGING_SETS.blue_red;
    return (m.colors && m.colors.reverse) ? set.slice().reverse() : set;
  }

  /**
   * Plain-language warnings about colors the user chose: too faint on the
   * white surface, or two series too alike to tell apart. The built-in
   * palette is not checked against itself.
   */
  function colorWarnings(m) {
    var use = m.colorUse || {};
    var colors = m.colors || {};
    var out = [];
    var faint = function (hex) { return Recipes.colorDistance(hex, SURFACE) < 15; };
    var items = [];
    if (use.type === 'main' && colors.main && faint(colors.main)) out.push('This color is hard to see on white.');
    if (use.type === 'updown' && m.palette) {
      items = [
        { name: 'Up', color: m.palette.Up, set: !!colors.up },
        { name: 'Down', color: m.palette.Down, set: !!colors.down },
        { name: 'Not significant', color: m.palette['Not significant'], set: false }
      ];
    } else if (use.type === 'series') {
      var given = seriesColors(m);
      items = use.names.map(function (name, i) {
        return { name: name, color: colorFor(name, i, m), set: name !== 'Other' && !!given['$' + name] };
      });
    }
    items.forEach(function (a, i) {
      if (a.set && faint(a.color)) out.push('"' + clip(a.name, 30) + '" is hard to see on white.');
      items.slice(i + 1).forEach(function (b) {
        if ((a.set || b.set) && Recipes.colorDistance(a.color, b.color) < 15) {
          out.push('"' + clip(a.name, 30) + '" and "' + clip(b.name, 30) + '" are hard to tell apart.');
        }
      });
    });
    return out.slice(0, 3);
  }

  // ------------------------------------------------------------ loading

  /**
   * Read a workspace table file in the browser (the download address allows
   * our site, so no proxy is involved). Files over the size limit are refused
   * rather than drawn in part.
   */
  var recent = []; // the last few files read, so a chat redrawn while it streams does not fetch again

  function load(path) {
    var now = Date.now();
    recent = recent.filter(function (r) { return now - r.at < 120000; });
    for (var i = 0; i < recent.length; i++) {
      if (recent[i].path === path) return recent[i].promise;
    }
    var promise = fetchTable(path);
    var entry = { path: path, at: now, promise: promise };
    recent.push(entry);
    if (recent.length > 4) recent.shift();
    promise.then(null, function () {
      recent = recent.filter(function (r) { return r !== entry; }); // a failure is tried again next time
    });
    return promise;
  }

  function fetchTable(shownPath) {
    var path = Recipes.servicePath(shownPath);
    return Deferred.when(WS.getObject(path, true), function (meta) {
      if (!meta || meta.type === 'folder' || meta.type === 'job_result') {
        throw new Error('This is not a file.');
      }
      if (/\.gz$/i.test(meta.name || path)) {
        throw new Error('Compressed files cannot be charted here yet. Download and unpack the file first.');
      }
      if (meta.size > Recipes.MAX_FILE_BYTES) {
        throw new Error('This file is ' + (meta.size / 1048576).toFixed(1) + ' MB. Charts are limited to files up to '
          + Math.round(Recipes.MAX_FILE_BYTES / 1048576) + ' MB, so nothing is drawn from part of a file.');
      }
      return Deferred.when(WS.getDownloadUrls(path), function (url) {
        if (!url) throw new Error('The file could not be opened.');
        return window.fetch(url).then(function (res) {
          if (!res.ok) throw new Error('The file could not be read (status ' + res.status + ').');
          return res.text();
        }).then(function (text) {
          if (text.indexOf('\u0000') >= 0) throw new Error('This looks like a binary file, not a table.');
          var table = Recipes.parseTable(text, meta.name || path);
          if (!table.rowCount || !table.columns.length) throw new Error('No table rows were found in this file.');
          return { table: table, meta: meta, path: path };
        });
      });
    });
  }

  // ------------------------------------------------------------ drawing helpers

  function styleAxis(g, hideDomain) {
    g.selectAll('.domain').attr('stroke', hideDomain ? 'none' : AXIS);
    g.selectAll('.tick line').attr('stroke', AXIS);
    g.selectAll('.tick text').attr('fill', INK_2).attr('font-size', TEXT.tick).attr('font-family', FONT);
  }

  function gridY(g, scale, width, ticks) {
    g.append('g').selectAll('line').data(ticks).enter()
      .append('line')
      .attr('x1', 0)
      .attr('x2', width)
      .attr('y1', function (d) { return scale(d) + 0.5; })
      .attr('y2', function (d) { return scale(d) + 0.5; })
      .attr('stroke', GRID);
  }

  function gridX(g, scale, height, ticks) {
    g.append('g').selectAll('line').data(ticks).enter()
      .append('line')
      .attr('y1', 0)
      .attr('y2', height)
      .attr('x1', function (d) { return scale(d) + 0.5; })
      .attr('x2', function (d) { return scale(d) + 0.5; })
      .attr('stroke', GRID);
  }

  function axisTitle(svg, text, x, y, rotate) {
    if (!text) return;
    var t = svg.append('text').text(clip(text, 60))
      .attr('fill', INK_2).attr('font-size', TEXT.label)
      .attr('font-family', FONT)
      .attr('text-anchor', 'middle');
    if (rotate) t.attr('transform', 'translate(' + x + ',' + y + ') rotate(-90)');
    else t.attr('x', x).attr('y', y);
  }

  /** Left margin wide enough for the y tick labels and the axis title. */
  function leftFor(ticks, format) {
    var longest = d3.max(ticks, function (t) { return (format || fmt)(t).length; }) || 1;
    return Math.max(40 + TEXT.label, 22 + TEXT.label + longest * TEXT.charW);
  }

  function logTicks(scale, count) {
    var ticks = scale.ticks(count).filter(function (t) {
      var p = Math.log(t) / Math.LN10;
      return Math.abs(p - Math.round(p)) < 1e-9;
    });
    return ticks.length >= 2 ? ticks : scale.ticks(count);
  }

  /** Legend rows laid out left to right, wrapping. Returns the height used. */
  function drawLegend(svg, items, x, y, width, label, longest) {
    if (!items.length) return 0;
    var step = TEXT.tick + 7;
    var g = svg.append('g').attr('transform', 'translate(' + x + ',' + y + ')');
    var cx = 0;
    var cy = 0;
    if (label) {
      g.append('text').text(clip(label, 30) + ':').attr('x', 0).attr('y', TEXT.tick - 1)
        .attr('fill', INK_2)
        .attr('font-size', TEXT.tick)
        .attr('font-family', FONT);
      cx = Math.min(30, label.length + 1) * TEXT.charW + 8;
    }
    items.forEach(function (item) {
      var text = clip(item.name, longest || 28);
      var w = 16 + text.length * TEXT.charW + 14;
      if (cx > 0 && cx + w > width) { cx = 0; cy += step; }
      var e = g.append('g').attr('transform', 'translate(' + cx + ',' + cy + ')');
      if (item.line) {
        e.append('line').attr('x1', 0).attr('x2', 12).attr('y1', 6)
          .attr('y2', 6)
          .attr('stroke', item.color)
          .attr('stroke-width', 2);
      } else {
        e.append('rect').attr('x', 0).attr('y', 1).attr('width', 10)
          .attr('height', 10)
          .attr('rx', 2)
          .attr('fill', item.color);
      }
      e.append('text').text(text).attr('x', 16).attr('y', TEXT.tick - 1)
        .attr('fill', INK_2)
        .attr('font-size', TEXT.tick)
        .attr('font-family', FONT);
      e.append('title').text(item.name);
      cx += w;
    });
    return cy + step + 4;
  }

  var NO_LEGEND = { top: 0, right: 0, finish: function (h) { return h; } };

  /**
   * Put a series legend where the chart asks for it (model.legend).
   * @returns {{top, right, finish}} space taken above and to the right of the
   *   plot, and finish(height): the chart's height once a legend below is drawn
   */
  function placeLegend(ctx, items, left, top, label) {
    var m = ctx.model;
    var place = m.legend || 'top';
    var longest = nameMax(m, 28);
    if (!items.length || place === 'none') return NO_LEGEND;
    var across = ctx.width - left - 8;
    if (place === 'bottom') {
      return { top: 0, right: 0, finish: function (h) { return h + drawLegend(ctx.svg, items, left, h + 2, across, label, longest); } };
    }
    if (place === 'right') {
      var most = d3.max(items, function (item) { return Math.min(longest, String(item.name).length); }) || 1;
      var w = Math.min(ctx.width * 0.35, 30 + most * TEXT.charW);
      var fits = Math.max(4, Math.floor((w - 30) / TEXT.charW));
      // a width of nothing puts each entry on its own line
      var used = drawLegend(ctx.svg, items, ctx.width - w, top + 4, 0, null, Math.min(longest, fits));
      return { top: 0, right: w + 4, finish: function (h) { return Math.max(h, top + used + 8); } };
    }
    return { top: drawLegend(ctx.svg, items, left, top, across, label, longest), right: 0, finish: NO_LEGEND.finish };
  }

  /** Reference lines (model.lines): a dashed line at a value on a numeric axis, with its label. */
  function drawRefLines(ctx, layer, x, y, plotW, plotH) {
    (ctx.model.lines || []).forEach(function (l) {
      var scale = l.axis === 'x' ? x : y;
      if (!scale) return;
      var d = scale.domain();
      if (l.value < Math.min(d[0], d[1]) || l.value > Math.max(d[0], d[1])) return;
      var at = scale(l.value);
      var line = layer.append('line').attr('stroke', INK).attr('stroke-width', 1.2).attr('stroke-dasharray', '3,3');
      var text = l.label ? layer.append('text').text(l.label)
        .attr('fill', INK)
        .attr('font-size', TEXT.tick)
        .attr('font-family', FONT)
        .attr('stroke', SURFACE)
        .attr('stroke-width', 3)
        .attr('paint-order', 'stroke') : null;
      if (l.axis === 'x') {
        line.attr('x1', at).attr('x2', at).attr('y1', 0).attr('y2', plotH);
        if (text) {
          var fitsRight = at + 4 + l.label.length * TEXT.charW <= plotW;
          text.attr('x', fitsRight ? at + 4 : at - 4).attr('y', TEXT.tick + 1).attr('text-anchor', fitsRight ? 'start' : 'end');
        }
      } else {
        line.attr('x1', 0).attr('x2', plotW).attr('y1', at).attr('y2', at);
        if (text) text.attr('x', plotW - 4).attr('y', at < TEXT.tick + 8 ? at + TEXT.tick + 2 : at - 4).attr('text-anchor', 'end');
      }
    });
  }

  /**
   * Names written beside chosen points (model.pointLabels, in order of
   * importance). Each tries four places around its point; one that would
   * cover an earlier label or leave the plot is left out, and counted.
   */
  function drawPointLabels(ctx, layer, x, y, plotW, plotH, r) {
    var list = ctx.model.pointLabels || [];
    if (!list.length) return;
    var longest = nameMax(ctx.model, 24);
    var h = TEXT.tick + 2;
    var xd = x.domain();
    var yd = y.domain();
    var placed = [];
    var skipped = 0;
    list.forEach(function (p) {
      if (p.x < xd[0] || p.x > xd[1] || p.y < yd[0] || p.y > yd[1]) return; // outside the axis range
      var text = clip(p.text, longest);
      var w = text.length * TEXT.charW;
      var px = x(p.x);
      var py = y(p.y);
      var corners = [[px + r + 3, py - h / 2], [px - r - 3 - w, py - h / 2], [px - w / 2, py - r - 3 - h], [px - w / 2, py + r + 3]];
      var spot = null;
      corners.forEach(function (c) {
        if (spot || c[0] < 0 || c[1] < 0 || c[0] + w > plotW || c[1] + h > plotH) return;
        var hit = placed.some(function (b) { return c[0] < b[0] + b[2] && c[0] + w > b[0] && c[1] < b[1] + h && c[1] + h > b[1]; });
        if (!hit) spot = c;
      });
      if (!spot) { skipped++; return; }
      placed.push([spot[0], spot[1], w]);
      layer.append('circle').attr('cx', px).attr('cy', py).attr('r', r + 1.5)
        .attr('fill', 'none')
        .attr('stroke', INK)
        .attr('stroke-width', 1);
      layer.append('text').text(text).attr('x', spot[0]).attr('y', spot[1] + TEXT.tick - 1)
        .attr('fill', INK)
        .attr('font-size', TEXT.tick)
        .attr('font-family', FONT)
        .attr('stroke', SURFACE)
        .attr('stroke-width', 3)
        .attr('stroke-linejoin', 'round')
        .attr('paint-order', 'stroke');
    });
    if (skipped) ctx.notes.push(skipped + ' labels did not fit without covering another and were left out.');
  }

  function Tooltip(wrapper) {
    var node = domConstruct.create('div', { 'class': 'viz-tooltip' }, wrapper);
    node.style.display = 'none';
    return {
      /** rows: [[label, value]] or plain strings; all placed as text. */
      show: function (evt, title, rows) {
        while (node.firstChild) node.removeChild(node.firstChild);
        if (title !== undefined && title !== null && title !== '') {
          var h = domConstruct.create('div', { 'class': 'viz-tooltip-title' }, node);
          h.textContent = clip(title, 120);
        }
        (rows || []).forEach(function (row) {
          var line = domConstruct.create('div', { 'class': 'viz-tooltip-row' }, node);
          if (Array.isArray(row)) {
            if (row[2]) {
              var sw = domConstruct.create('span', { 'class': 'viz-tooltip-swatch' }, line);
              sw.style.background = row[2];
            }
            var k = domConstruct.create('span', { 'class': 'viz-tooltip-key' }, line);
            k.textContent = clip(row[0], 60);
            var v = domConstruct.create('span', { 'class': 'viz-tooltip-value' }, line);
            v.textContent = clip(row[1], 80);
          } else {
            line.textContent = clip(row, 140);
          }
        });
        node.style.display = 'block';
        var box = wrapper.getBoundingClientRect();
        var x = evt.clientX - box.left + 14;
        var y = evt.clientY - box.top + 14;
        if (x + node.offsetWidth > box.width) x = Math.max(0, evt.clientX - box.left - node.offsetWidth - 14);
        if (y + node.offsetHeight > box.height) y = Math.max(0, evt.clientY - box.top - node.offsetHeight - 14);
        node.style.left = x + 'px';
        node.style.top = y + 'px';
      },
      hide: function () { node.style.display = 'none'; }
    };
  }

  // ------------------------------------------------------------ the five drawings
  //
  // Each gets ctx = {svg, tip, width, top (y where the plot may start), height
  // (asked-for plot height), model} and returns the total SVG height it used.

  var PICK_HINT = 'Click to leave this out';

  function barPath(x, y, w, h, r, toRight) {
    // square at the baseline, rounded at the data end
    r = Math.min(r, Math.abs(w), h / 2);
    if (toRight) {
      return 'M' + x + ',' + y + 'h' + (w - r) + 'a' + r + ',' + r + ' 0 0 1 ' + r + ',' + r
        + 'v' + (h - 2 * r) + 'a' + r + ',' + r + ' 0 0 1 ' + (-r) + ',' + r + 'h' + (-(w - r)) + 'z';
    }
    return 'M' + (x + w) + ',' + y + 'h' + (-(w - r)) + 'a' + r + ',' + r + ' 0 0 0 ' + (-r) + ',' + r
      + 'v' + (h - 2 * r) + 'a' + r + ',' + r + ' 0 0 0 ' + r + ',' + r + 'h' + (w - r) + 'z';
  }

  function drawBars(ctx) {
    var m = ctx.model;
    var svg = ctx.svg;
    var cats = m.categories;
    var fx = formatter(m, 'x');
    var xTitle = axisText(m, 'x');
    var shown = nameMax(m, 34);
    var longest = d3.max(cats, function (c) { return Math.min(shown, String(c).length); }) || 4;
    var left = Math.min(Math.max(60, longest * TEXT.charW + 16), ctx.width * (shown > 34 ? 0.6 : 0.45));
    var right = 56;
    var top = ctx.top;
    var legend = placeLegend(ctx, m.series.length > 1 ? m.series.map(function (s, i) { return { name: s.name, color: colorFor(s.name, i, m) }; }) : [], left, top);
    top += legend.top;
    right += legend.right;
    var row = Math.max(cats.length > 40 ? 16 : cats.length > 20 ? 22 : 28, Math.round(TEXT.tick * 1.3));
    var plotH = ctx.fit ? Math.max(cats.length * 6, ctx.height) : cats.length * row; // a set figure height shares itself among the bars
    var plotW = Math.max(60, ctx.width - left - right);
    var totals = cats.map(function (c, i) {
      var pos = 0;
      var neg = 0;
      m.series.forEach(function (s) { if (s.values[i] >= 0) pos += s.values[i]; else neg += s.values[i]; });
      return [neg, pos];
    });
    var lo = Math.min(0, d3.min(totals, function (t) { return t[0]; }) || 0);
    var hi = Math.max(0, d3.max(totals, function (t) { return t[1]; }) || 0);
    if (lo === hi) hi = lo + 1;
    var x = d3.scaleLinear().domain([lo, hi]).range([0, plotW]);
    if (m.normalized) x.domain([0, 100]); else x.nice(5);
    limit(x, m, 'x');
    var y = d3.scaleBand().domain(d3.range(cats.length)).range([0, plotH]).paddingInner(0.25)
      .paddingOuter(0.15);
    var thick = Math.min(24, y.bandwidth());
    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    gridX(g, x, plotH, x.ticks(5));
    var plot = markLayer(svg, g, m, plotW, plotH);

    cats.forEach(function (cat, i) {
      var yy = y(i) + (y.bandwidth() - thick) / 2;
      svg.append('text').text(clipMiddle(cat, shown))
        .attr('x', left - 8).attr('y', top + yy + thick / 2 + 4)
        .attr('text-anchor', 'end')
        .attr('fill', INK)
        .attr('font-size', TEXT.tick)
        .attr('font-family', FONT)
        .attr('cursor', ctx.pick ? 'pointer' : null)
        .on('click', ctx.pick ? function () { ctx.pick(cat); } : null)
        .append('title')
        .text(ctx.pick ? String(cat) + ' (click to leave out)' : String(cat));
      var pos = 0;
      var neg = 0;
      var lastPos = -1;
      var lastNeg = -1;
      m.series.forEach(function (s, k) { if (s.values[i] > 0) lastPos = k; else if (s.values[i] < 0) lastNeg = k; });
      m.series.forEach(function (s, k) {
        var v = s.values[i];
        if (!v) return;
        var from = v > 0 ? pos : neg;
        var to = from + v;
        if (v > 0) pos = to; else neg = to;
        var x0 = x(Math.min(from, to));
        var w = Math.abs(x(to) - x(from));
        var gap = m.series.length > 1 ? Math.min(2, w / 2) : 0; // surface gap between stacked parts
        var isEnd = (v > 0 && k === lastPos) || (v < 0 && k === lastNeg);
        var node;
        if (isEnd) {
          node = plot.append('path').attr('d', v > 0 ? barPath(x0, yy, Math.max(0.5, w - gap), thick, 4, true)
            : barPath(x0 + gap, yy, Math.max(0.5, w - gap), thick, 4, false));
        } else {
          node = plot.append('rect').attr('x', v > 0 ? x0 : x0 + gap).attr('y', yy)
            .attr('width', Math.max(0.5, w - gap))
            .attr('height', thick);
        }
        node.attr('fill', colorFor(s.name, k, m))
          .on('mousemove', function () {
            var lines = m.series.length > 1
              ? m.series.map(function (ss, kk) { return [ss.name, fx(ss.values[i]) + (m.normalized ? '%' : ''), colorFor(ss.name, kk, m)]; })
              : [[s.name, fx(v)]];
            ctx.tip.show(d3.event, cat, lines.concat(ctx.pick ? [PICK_HINT] : []));
          })
          .on('mouseleave', ctx.tip.hide);
        if (ctx.pick) node.attr('cursor', 'pointer').on('click', function () { ctx.pick(cat); });
      });
      if (m.series.length === 1 && cats.length <= 40 && (m.labels || {}).values !== false) {
        var v1 = m.series[0].values[i];
        if (v1 < x.domain()[0] || v1 > x.domain()[1]) return; // the bar's end is outside the axis range
        g.append('text').text(fx(v1))
          .attr('x', v1 >= 0 ? x(v1) + 5 : x(v1) - 5).attr('y', yy + thick / 2 + 4)
          .attr('text-anchor', v1 >= 0 ? 'start' : 'end')
          .attr('fill', INK_2)
          .attr('font-size', TEXT.tick)
          .attr('font-family', FONT);
      }
    });
    drawRefLines(ctx, plot, x, null, plotW, plotH);
    if (x.domain()[0] < 0 && x.domain()[1] >= 0) { g.append('line').attr('x1', x(0)).attr('x2', x(0)).attr('y1', 0)
      .attr('y2', plotH)
      .attr('stroke', AXIS); }
    var ax = g.append('g').attr('transform', 'translate(0,' + plotH + ')')
      .call(d3.axisBottom(x).ticks(5).tickFormat(function (d) { return fx(d) + (m.normalized ? '%' : ''); }).tickSizeOuter(0));
    styleAxis(ax);
    axisTitle(svg, xTitle, left + plotW / 2, top + plotH + xDrop());
    return legend.finish(top + plotH + (xTitle ? xDrop() + 12 : 19 + TEXT.tick));
  }

  function drawHist(ctx) {
    var m = ctx.model;
    var svg = ctx.svg;
    var left = 58;
    var right = 30;
    var top = ctx.top + 6;
    var plotW = Math.max(60, ctx.width - left - right);
    var plotH = ctx.height;
    var bins = m.bins;
    var fx = formatter(m, 'x');
    var fy = formatter(m, 'y');
    var x = limit(d3.scaleLinear().domain([bins[0].x0, bins[bins.length - 1].x1]).range([0, plotW]), m, 'x');
    var maxCount = d3.max(bins, function (b) { return b.count; }) || 1;
    var y = m.logY ? d3.scaleLog().domain([0.8, maxCount]).range([plotH, 0]).nice()
      : d3.scaleLinear().domain([0, maxCount]).range([plotH, 0]).nice(5);
    limit(y, m, 'y');
    var yTicks = m.logY ? logTicks(y, 5) : y.ticks(5);
    left = leftFor(yTicks, fy);
    plotW = Math.max(60, ctx.width - left - right);
    x.range([0, plotW]);
    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    gridY(g, y, plotW, yTicks);
    var plot = markLayer(svg, g, m, plotW, plotH);
    bins.forEach(function (b) {
      if (!b.count) return;
      var x0 = x(b.x0);
      var w = Math.max(1, x(b.x1) - x0 - (bins.length <= 80 ? 2 : 0.5));
      var yy = y(b.count);
      var h = plotH - yy;
      if (h <= 0) return; // below the lowest value of the axis
      var r = Math.min(4, w / 2, h);
      plot.append('path')
        .attr('d', 'M' + x0 + ',' + plotH + 'v' + (-(h - r)) + 'a' + r + ',' + r + ' 0 0 1 ' + r + ',' + (-r)
          + 'h' + (w - 2 * r) + 'a' + r + ',' + r + ' 0 0 1 ' + r + ',' + r + 'v' + (h - r) + 'z')
        .attr('fill', mainColor(m))
        .on('mousemove', function () {
          ctx.tip.show(d3.event, fx(b.x0) + ' to ' + fx(b.x1), [['Rows', d3.format(',')(b.count)]]);
        })
        .on('mouseleave', ctx.tip.hide);
    });
    drawRefLines(ctx, plot, x, y, plotW, plotH);
    var ax = g.append('g').attr('transform', 'translate(0,' + plotH + ')')
      .call(d3.axisBottom(x).ticks(Math.max(3, Math.floor(plotW / 80))).tickFormat(fx).tickSizeOuter(0));
    styleAxis(ax);
    var ay = g.append('g').call(d3.axisLeft(y).tickValues(yTicks).tickFormat(fy).tickSize(0)
      .tickPadding(6));
    styleAxis(ay, true);
    axisTitle(svg, axisText(m, 'x'), left + plotW / 2, top + plotH + xDrop());
    axisTitle(svg, axisText(m, 'y', m.logY), 2 + TEXT.label, top + plotH / 2, true);
    return top + plotH + xDrop() + 12;
  }

  function drawBox(ctx) {
    var m = ctx.model;
    var svg = ctx.svg;
    var groups = m.groups;
    var fy = formatter(m, 'y');
    var xTitle = axisText(m, 'x');
    var left = leftFor([d3.min(groups, function (d) { return d.min; }), d3.max(groups, function (d) { return d.max; })], fy) + 6;
    var right = 16;
    var top = ctx.top + 6;
    var plotW = Math.max(60, ctx.width - left - right);
    var plotH = ctx.height;
    var slot = plotW / groups.length;
    var shown = nameMax(m, 24);
    var longest = d3.max(groups, function (d) { return Math.min(shown, String(d.name).length); }) || 1;
    var slanted = longest * TEXT.charW > slot - 6;
    var bottom = slanted ? Math.min(120, longest * TEXT.charW * 0.6 + 26) : 26;
    var lo = d3.min(groups, function (d) { return d.min; });
    var hi = d3.max(groups, function (d) { return d.max; });
    if (lo === hi) { lo -= 1; hi += 1; }
    var y = limit(d3.scaleLinear().domain([lo, hi]).range([plotH, 0]).nice(5), m, 'y');
    var x = d3.scaleBand().domain(d3.range(groups.length)).range([0, plotW]).padding(0.3);
    var bw = Math.min(44, x.bandwidth());
    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    gridY(g, y, plotW, y.ticks(5));
    var plot = markLayer(svg, g, m, plotW, plotH);
    groups.forEach(function (d, i) {
      var cx = x(i) + x.bandwidth() / 2;
      var b = plot.append('g');
      b.append('line').attr('x1', cx).attr('x2', cx).attr('y1', y(d.whiskerLo))
        .attr('y2', y(d.whiskerHi))
        .attr('stroke', INK_2);
      [d.whiskerLo, d.whiskerHi].forEach(function (w) {
        b.append('line').attr('x1', cx - bw / 4).attr('x2', cx + bw / 4).attr('y1', y(w))
          .attr('y2', y(w))
          .attr('stroke', INK_2);
      });
      b.append('rect').attr('x', cx - bw / 2).attr('y', y(d.q3)).attr('width', bw)
        .attr('height', Math.max(1, y(d.q1) - y(d.q3)))
        .attr('rx', 2)
        .attr('fill', mainColor(m))
        .attr('fill-opacity', 0.25)
        .attr('stroke', mainColor(m))
        .attr('stroke-width', 1.5);
      b.append('line').attr('x1', cx - bw / 2).attr('x2', cx + bw / 2).attr('y1', y(d.median))
        .attr('y2', y(d.median))
        .attr('stroke', mainColor(m))
        .attr('stroke-width', 2.5);
      d.outliers.forEach(function (o) {
        b.append('circle').attr('cx', cx).attr('cy', y(o)).attr('r', 2.5)
          .attr('fill', INK_2)
          .attr('fill-opacity', 0.55);
      });
      // one hover target for the whole column, larger than the marks
      g.append('rect').attr('x', x(i)).attr('y', 0).attr('width', x.bandwidth())
        .attr('height', plotH)
        .attr('fill', 'transparent')
        .on('mousemove', function () {
          ctx.tip.show(d3.event, d.name, [
            ['Rows', d3.format(',')(d.n)], ['Highest', fy(d.max)], ['Upper quartile', fy(d.q3)], ['Median', fy(d.median)],
            ['Lower quartile', fy(d.q1)], ['Lowest', fy(d.min)], ['Outliers', d3.format(',')(d.outlierCount)]
          ].concat(ctx.pick ? [PICK_HINT] : []));
        })
        .on('mouseleave', ctx.tip.hide)
        .attr('cursor', ctx.pick ? 'pointer' : null)
        .on('click', ctx.pick ? function () { ctx.pick(d.name); } : null);
      var label = svg.append('text').text(clip(d.name, shown))
        .attr('fill', INK).attr('font-size', TEXT.tick)
        .attr('font-family', FONT);
      if (slanted) {
        label.attr('text-anchor', 'end').attr('transform', 'translate(' + (left + cx + 4) + ',' + (top + plotH + 14) + ') rotate(-35)');
      } else {
        label.attr('text-anchor', 'middle').attr('x', left + cx).attr('y', top + plotH + 16);
      }
      label.append('title').text(String(d.name));
    });
    drawRefLines(ctx, plot, null, y, plotW, plotH);
    g.append('line').attr('x1', 0).attr('x2', plotW).attr('y1', plotH + 0.5)
      .attr('y2', plotH + 0.5)
      .attr('stroke', AXIS);
    var ay = g.append('g').call(d3.axisLeft(y).ticks(5).tickFormat(fy).tickSize(0)
      .tickPadding(6));
    styleAxis(ay, true);
    axisTitle(svg, axisText(m, 'y'), 2 + TEXT.label, top + plotH / 2, true);
    axisTitle(svg, xTitle, left + plotW / 2, top + plotH + bottom + 12);
    return top + plotH + bottom + (xTitle ? 22 : 6);
  }

  function drawPoints(ctx) {
    var m = ctx.model;
    var seqColors = sequentialColors(m);
    var svg = ctx.svg;
    var pts = m.points;
    var fx = formatter(m, 'x');
    var fy = formatter(m, 'y');
    var yExtent = d3.extent(pts, function (d) { return d.y; });
    var left = leftFor(yExtent, fy) + 6;
    var right = 30;
    var top = ctx.top;
    var plotW = Math.max(60, ctx.width - left - right);
    var plotH = ctx.height;
    var color;
    var legend = NO_LEGEND;
    var marks = m.marks || {};
    if (m.colorKind === 'category') {
      var index = {};
      m.groups.forEach(function (gname, i) { index[gname] = i; });
      color = function (d) { return m.palette ? m.palette[d.c] : colorFor(d.c, index[d.c], m); };
      legend = placeLegend(ctx, m.groups.map(function (gname, i) {
        return { name: gname + (m.counts ? ' (' + d3.format(',')(m.counts[gname]) + ')' : ''), color: m.palette ? m.palette[gname] : colorFor(gname, i, m) };
      }), left, top, m.colorLabel);
      top += legend.top;
      right += legend.right;
      plotW = Math.max(60, ctx.width - left - right);
    } else if (m.colorKind === 'number') {
      var ext = d3.extent(pts, function (d) { return d.c; });
      if (ext[0] === undefined || ext[0] === ext[1]) ext = [0, 1];
      var seq = d3.scaleLinear().domain(d3.range(seqColors.length).map(function (i) {
        return ext[0] + (ext[1] - ext[0]) * i / (seqColors.length - 1);
      })).range(seqColors);
      color = function (d) { return d.c === null ? OTHER : seq(d.c); };
      var lg = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
      lg.append('text').text(clip(m.colorLabel, 30) + ':  ' + fmt(ext[0])).attr('x', 0).attr('y', 10)
        .attr('fill', INK_2)
        .attr('font-size', TEXT.tick)
        .attr('font-family', FONT);
      var lx = (Math.min(30, m.colorLabel.length) + 3 + fmt(ext[0]).length) * TEXT.charW + 6;
      seqColors.forEach(function (c, i) {
        lg.append('rect').attr('x', lx + i * 18).attr('y', 1).attr('width', 18)
          .attr('height', 10)
          .attr('fill', c);
      });
      lg.append('text').text(fmt(ext[1])).attr('x', lx + seqColors.length * 18 + 6).attr('y', 10)
        .attr('fill', INK_2)
        .attr('font-size', TEXT.tick)
        .attr('font-family', FONT);
      top += 22;
    } else {
      color = function () { return mainColor(m); };
    }
    top += 6;

    function scaleFor(log, accessor, range) {
      var ext = d3.extent(pts, accessor);
      if (ext[0] === ext[1]) ext = log ? [ext[0] / 2, ext[1] * 2] : [ext[0] - 1, ext[1] + 1];
      return (log ? d3.scaleLog() : d3.scaleLinear()).domain(ext).range(range).nice();
    }
    var x = limit(scaleFor(m.logX, function (d) { return d.x; }, [0, plotW]), m, 'x');
    var y = limit(scaleFor(m.logY, function (d) { return d.y; }, [plotH, 0]), m, 'y');
    var xTicks = m.logX ? logTicks(x, 6) : x.ticks(Math.max(3, Math.floor(plotW / 90)));
    var yTicks = m.logY ? logTicks(y, 5) : y.ticks(5);
    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    gridY(g, y, plotW, yTicks);
    gridX(g, x, plotH, xTicks);
    var plot = markLayer(svg, g, m, plotW, plotH);
    if (m.guides) {
      (m.guides.x || []).forEach(function (v) {
        plot.append('line').attr('x1', x(v)).attr('x2', x(v)).attr('y1', 0)
          .attr('y2', plotH)
          .attr('stroke', INK_2)
          .attr('stroke-width', 1.5)
          .attr('stroke-dasharray', '6,4');
      });
      (m.guides.y || []).forEach(function (v) {
        if (v > y.domain()[1]) return;
        plot.append('line').attr('x1', 0).attr('x2', plotW).attr('y1', y(v))
          .attr('y2', y(v))
          .attr('stroke', INK_2)
          .attr('stroke-width', 1.5)
          .attr('stroke-dasharray', '6,4');
      });
    }
    var r = marks.pointSize || (pts.length > 5000 ? 1.8 : pts.length > 800 ? 2.5 : pts.length > 150 ? 3.2 : 4);
    var dense = pts.length > 150;
    plot.append('g').selectAll('circle').data(pts).enter()
      .append('circle')
      .attr('cx', function (d) { return x(d.x); })
      .attr('cy', function (d) { return y(d.y); })
      .attr('r', r)
      .attr('fill', color)
      .attr('fill-opacity', marks.opacity !== undefined ? marks.opacity : (dense ? 0.65 : 0.9))
      .attr('stroke', dense ? 'none' : SURFACE)
      .attr('stroke-width', dense ? 0 : 1.5);

    drawRefLines(ctx, plot, x, y, plotW, plotH);
    drawPointLabels(ctx, plot, x, y, plotW, plotH, r);
    var ax = g.append('g').attr('transform', 'translate(0,' + plotH + ')')
      .call(d3.axisBottom(x).tickValues(xTicks).tickFormat(fx).tickSizeOuter(0));
    styleAxis(ax);
    var ay = g.append('g').call(d3.axisLeft(y).tickValues(yTicks).tickFormat(fy).tickSize(0)
      .tickPadding(6));
    styleAxis(ay, true);
    axisTitle(svg, axisText(m, 'x', m.logX), left + plotW / 2, top + plotH + xDrop());
    axisTitle(svg, axisText(m, 'y', m.logY), 2 + TEXT.label, top + plotH / 2, true);

    // Hover: the nearest point within reach, found with a quadtree so a
    // 20,000-point chart stays responsive.
    var xd = x.domain();
    var yd = y.domain();
    var tree = d3.quadtree().x(function (d) { return x(d.x); }).y(function (d) { return y(d.y); })
      .addAll(isLimited(m) ? pts.filter(function (d) { return d.x >= xd[0] && d.x <= xd[1] && d.y >= yd[0] && d.y <= yd[1]; }) : pts);
    var ring = g.append('circle').attr('r', r + 3).attr('fill', 'none').attr('stroke', INK)
      .attr('stroke-width', 1.5)
      .style('display', 'none');
    g.append('rect').attr('width', plotW).attr('height', plotH).attr('fill', 'transparent')
      .on('mousemove', function () {
        var pos = d3.mouse(this);
        var d = tree.find(pos[0], pos[1], 24);
        if (!d) { ring.style('display', 'none'); ctx.tip.hide(); return; }
        ring.style('display', null).attr('cx', x(d.x)).attr('cy', y(d.y));
        var rows = [[m.xLabel, fx(d.x)], [m.yLabel, fy(d.y)]];
        if (m.colorKind === 'number') rows.push([m.colorLabel, fmt(d.c)]);
        else if (m.colorKind === 'category') rows.push([m.colorLabel || 'Group', d.c, color(d)]);
        ctx.tip.show(d3.event, d.label, rows);
      })
      .on('mouseleave', function () { ring.style('display', 'none'); ctx.tip.hide(); });
    return legend.finish(top + plotH + xDrop() + 12);
  }

  function drawLines(ctx) {
    var m = ctx.model;
    var svg = ctx.svg;
    var series = m.series.filter(function (s) { return s.n; });
    var fx = formatter(m, 'x');
    var fy = formatter(m, 'y');
    var left = leftFor([d3.max(series, function (s) { return d3.max(s.points, function (p) { return p[1]; }); })], fy) + 6;
    var right = 30;
    var top = ctx.top;
    var legend = placeLegend(ctx, m.series.length > 1 ? m.series.map(function (s, i) { return { name: s.name, color: colorFor(s.name, i, m), line: true }; }) : [], left, top);
    top += legend.top + 6;
    right += legend.right;
    var plotW = Math.max(60, ctx.width - left - right);
    var plotH = ctx.height;
    var xs = [];
    var ys = [];
    series.forEach(function (s) { s.points.forEach(function (p) { if (p[1] !== null) { xs.push(p[0]); ys.push(p[1]); } }); });
    var xe = d3.extent(xs);
    var ye = d3.extent(ys);
    if (xe[0] === xe[1]) xe = [xe[0] - 1, xe[1] + 1];
    if (ye[0] === ye[1]) ye = m.logY ? [ye[0] / 2, ye[1] * 2] : [ye[0] - 1, ye[1] + 1];
    if (!m.logY && ye[0] > 0) ye[0] = 0;
    var x = limit(d3.scaleLinear().domain(xe).range([0, plotW]), m, 'x');
    var y = limit((m.logY ? d3.scaleLog() : d3.scaleLinear()).domain(ye).range([plotH, 0]).nice(), m, 'y');
    var yTicks = m.logY ? logTicks(y, 5) : y.ticks(5);
    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    gridY(g, y, plotW, yTicks);
    var plot = markLayer(svg, g, m, plotW, plotH);
    var line = d3.line().x(function (p) { return x(p[0]); }).y(function (p) { return y(p[1]); });
    m.series.forEach(function (s, i) {
      s.segments.forEach(function (seg) {
        if (seg.length === 1) { // a value with gaps on both sides has no line to be part of
          plot.append('circle').attr('cx', x(seg[0][0])).attr('cy', y(seg[0][1])).attr('r', 2)
            .attr('fill', colorFor(s.name, i, m));
          return;
        }
        plot.append('path').attr('d', line(seg)).attr('fill', 'none')
          .attr('stroke', colorFor(s.name, i, m))
          .attr('stroke-width', (m.marks || {}).lineWidth || 2)
          .attr('stroke-linejoin', 'round')
          .attr('stroke-linecap', 'round');
      });
    });
    drawRefLines(ctx, plot, x, y, plotW, plotH);
    var ax = g.append('g').attr('transform', 'translate(0,' + plotH + ')')
      .call(d3.axisBottom(x).ticks(Math.max(3, Math.floor(plotW / 90))).tickFormat(fx).tickSizeOuter(0));
    styleAxis(ax);
    var ay = g.append('g').call(d3.axisLeft(y).tickValues(yTicks).tickFormat(fy).tickSize(0)
      .tickPadding(6));
    styleAxis(ay, true);
    axisTitle(svg, axisText(m, 'x'), left + plotW / 2, top + plotH + xDrop());
    axisTitle(svg, axisText(m, 'y', m.logY), 2 + TEXT.label, top + plotH / 2, true);

    var cross = g.append('line').attr('y1', 0).attr('y2', plotH).attr('stroke', INK_2)
      .style('display', 'none');
    var dots = m.series.map(function (s, i) {
      return g.append('circle').attr('r', 4).attr('fill', colorFor(s.name, i, m)).attr('stroke', SURFACE)
        .attr('stroke-width', 2)
        .style('display', 'none');
    });
    var bisect = d3.bisector(function (p) { return p[0]; }).left;
    g.append('rect').attr('width', plotW).attr('height', plotH).attr('fill', 'transparent')
      .on('mousemove', function () {
        var xv = x.invert(d3.mouse(this)[0]);
        // every series has the same rows, so one index is one row of the file
        var shared = m.series[0].points;
        var k = bisect(shared, xv);
        var before = Math.max(0, k - 1);
        var after = Math.min(shared.length - 1, k);
        var row = Math.abs(shared[before][0] - xv) <= Math.abs(shared[after][0] - xv) ? before : after;
        var at = shared[row][0];
        var rows = m.series.map(function (s, i) {
          var v = s.points[row][1];
          if (v === null) dots[i].style('display', 'none');
          else dots[i].style('display', null).attr('cx', x(at)).attr('cy', y(v));
          return [s.name, v === null ? 'no value' : fy(v), colorFor(s.name, i, m)];
        });
        cross.style('display', null).attr('x1', x(at)).attr('x2', x(at));
        ctx.tip.show(d3.event, m.xLabel + ' ' + fx(at), rows);
      })
      .on('mouseleave', function () {
        cross.style('display', 'none');
        dots.forEach(function (d) { d.style('display', 'none'); });
        ctx.tip.hide();
      });
    return legend.finish(top + plotH + xDrop() + 12);
  }

  // blue - gray - red: two hues with a neutral middle, for values around zero
  var MISSING = '#fafafa';

  function drawHeat(ctx) {
    var m = ctx.model;
    var seqColors = sequentialColors(m);
    var svg = ctx.svg;
    var rows = m.rows;
    var cols = m.cols;
    var shownRow = nameMax(m, 34);
    var shownCol = nameMax(m, 22);
    var longestRow = d3.max(rows, function (r) { return Math.min(shownRow, String(r).length); }) || 4;
    var longestCol = d3.max(cols, function (c) { return Math.min(shownCol, String(c).length); }) || 1;
    var left = Math.min(Math.max(60, longestRow * TEXT.charW + 16), ctx.width * 0.4);
    var right = 20;
    var plotW = Math.max(60, ctx.width - left - right);
    var cw = Math.min(46, plotW / cols.length);
    plotW = cw * cols.length;
    var slanted = longestCol * TEXT.charW > cw - 4;
    if (slanted) {
      // slanted names lean to the right, so the last ones need room past the grid
      right = Math.min(ctx.width * 0.35, Math.max(20, longestCol * TEXT.charW * 0.71 - cw / 2 + 8));
      plotW = Math.max(60, ctx.width - left - right);
      cw = Math.min(46, plotW / cols.length);
      plotW = cw * cols.length;
    }
    var ch = rows.length > 100 ? 5 : rows.length > 60 ? 8 : rows.length > 30 ? 12 : 18;
    if (ctx.fit) ch = Math.min(40, Math.max(2, ctx.height / rows.length)); // a set figure height shares itself among the rows
    var plotH = ch * rows.length;
    var colSpace = slanted ? Math.min(130 * TEXT.k, longestCol * TEXT.charW * 0.75 + 14) : 9 + TEXT.tick;
    // slanted names need about a line's height each; when columns are narrower, only every few are named
    var nameEvery = slanted ? Math.max(1, Math.ceil(TEXT.tick * 1.15 / cw)) : 1;
    if (nameEvery > 1) ctx.notes.push('There is room for every ' + (nameEvery === 2 ? 'second' : nameEvery + 'th') + ' column name only. Hover over a cell for its column.');
    var top = ctx.top;

    // color scale and its legend
    var color;
    var lo = m.min;
    var hi = m.max;
    if (m.diverging) {
      var reach = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
      lo = -reach;
      hi = reach;
      color = d3.scaleLinear().domain([-reach, -reach / 2, 0, reach / 2, reach]).range(divergingColors(m)).clamp(true);
    } else {
      if (lo === hi) hi = lo + 1;
      color = d3.scaleLinear().domain(d3.range(seqColors.length).map(function (i) {
        return lo + (hi - lo) * i / (seqColors.length - 1);
      })).range(seqColors).clamp(true);
    }
    var lg = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    var steps = 40;
    var barW = 160;
    var loText = fmt(lo);
    lg.append('text').text(loText).attr('x', 0).attr('y', 10)
      .attr('fill', INK_2).attr('font-size', TEXT.tick).attr('font-family', FONT);
    var bx = loText.length * TEXT.charW + 6;
    for (var k = 0; k < steps; k++) {
      lg.append('rect').attr('x', bx + k * barW / steps).attr('y', 1).attr('width', barW / steps + 0.5).attr('height', 10)
        .attr('fill', color(lo + (hi - lo) * k / (steps - 1)));
    }
    lg.append('text').text(fmt(hi) + '   ' + clip(m.legendLabel, 60)).attr('x', bx + barW + 6).attr('y', 10)
      .attr('fill', INK_2).attr('font-size', TEXT.tick).attr('font-family', FONT);
    top += 13 + TEXT.tick + colSpace;

    // column names above the grid
    cols.forEach(function (c, ci) {
      if (ci % nameEvery) return;
      var t = svg.append('text').text(clip(c, shownCol))
        .attr('fill', INK).attr('font-size', TEXT.tick).attr('font-family', FONT);
      var cx = left + ci * cw + cw / 2;
      if (slanted) t.attr('text-anchor', 'start').attr('transform', 'translate(' + (cx - 2) + ',' + (top - 6) + ') rotate(-45)');
      else t.attr('text-anchor', 'middle').attr('x', cx).attr('y', top - 6);
      t.append('title').text(String(c));
    });

    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    var gap = (cw >= 8 && ch >= 8) ? 1 : 0; // surface gap between cells when they are large enough to spare it
    rows.forEach(function (r, ri) {
      if (ch >= TEXT.tick) {
        svg.append('text').text(clipMiddle(r, shownRow))
          .attr('x', left - 8).attr('y', top + ri * ch + ch / 2 + 4).attr('text-anchor', 'end')
          .attr('fill', INK).attr('font-size', TEXT.tick).attr('font-family', FONT)
          .append('title').text(String(r));
      }
      m.cells[ri].forEach(function (v, ci) {
        g.append('rect').attr('x', ci * cw).attr('y', ri * ch)
          .attr('width', Math.max(0.5, cw - gap)).attr('height', Math.max(0.5, ch - gap))
          .attr('fill', v === null ? MISSING : color(v));
      });
    });
    if (ch < TEXT.tick) {
      axisTitle(svg, rows.length.toLocaleString() + ' rows (hover for names)', 2 + TEXT.label, top + plotH / 2, true);
    }
    var mark = g.append('rect').attr('fill', 'none').attr('stroke', INK).attr('stroke-width', 1.5).style('display', 'none');
    g.append('rect').attr('width', plotW).attr('height', plotH).attr('fill', 'transparent')
      .on('mousemove', function () {
        var pos = d3.mouse(this);
        var ci = Math.min(cols.length - 1, Math.max(0, Math.floor(pos[0] / cw)));
        var ri = Math.min(rows.length - 1, Math.max(0, Math.floor(pos[1] / ch)));
        mark.style('display', null).attr('x', ci * cw).attr('y', ri * ch).attr('width', cw - gap).attr('height', ch - gap);
        var raw = m.raw[ri][ci];
        var lines = [[m.xLabel || 'Column', cols[ci]], [m.valueLabel || 'Value', raw === null ? 'no value' : fmt(raw)]];
        if (m.scale !== 'value' && raw !== null) lines.push([m.scale === 'log' ? 'log10(value + 1)' : 'vs row average', fmt(m.cells[ri][ci])]);
        ctx.tip.show(d3.event, rows[ri], lines);
      })
      .on('mouseleave', function () { mark.style('display', 'none'); ctx.tip.hide(); });
    var xTitle = axisText(m, 'x');
    axisTitle(svg, xTitle, left + plotW / 2, top + plotH + 18);
    return top + plotH + (xTitle ? 28 : 10);
  }

  var DRAW = {
    bars: drawBars, hist: drawHist, box: drawBox, points: drawPoints, lines: drawLines, heat: drawHeat
  };

  /**
   * Draw a model from Recipes.shape() into a DOM node (emptied first).
   * @param {Element} node
   * @param {object} model
   * @param {{height?: number, title?: string, onLeaveOut?: function, sized?: boolean}} options  height of the plot area;
   *   sized: use the figure size in the settings
   * @returns {{svg: SVGElement|null}}
   */
  function render(node, model, options) {
    options = options || {};
    while (node.firstChild) node.removeChild(node.firstChild);
    var wrapper = domConstruct.create('div', { 'class': 'viz-chart' }, node);
    if (model.error) {
      model.error.forEach(function (msg) {
        domConstruct.create('div', { 'class': 'viz-message viz-error' }, wrapper).textContent = msg;
      });
      return { svg: null };
    }
    if (model.empty) {
      domConstruct.create('div', { 'class': 'viz-message' }, wrapper).textContent = (model.filtered && !model.rowCount)
        ? 'No rows pass the filters.' : 'These columns have no values to draw.';
      (model.notes || []).forEach(function (note) {
        domConstruct.create('div', { 'class': 'viz-note' }, wrapper).textContent = note;
      });
      return { svg: null };
    }
    // A figure size from the settings is used by the editor (options.sized); elsewhere the chart fits its place.
    var size = (options.sized && model.size && model.size.width) ? model.size : null;
    var toPx = function (v) { return size.unit === 'mm' ? v * 96 / 25.4 : v; };
    var width = size ? Math.round(toPx(size.width)) : Math.max(320, Math.floor(options.width || node.clientWidth || 640));
    var target = (size && size.height) ? Math.round(toPx(size.height)) : 0;
    var words = model.text || {};
    var title = options.title || model.title;
    var notes;
    TEXT = theme(model);

    var build = function (plotHeight, fit) {
      while (wrapper.firstChild) wrapper.removeChild(wrapper.firstChild);
      var svg = d3.select(wrapper).append('svg')
        .attr('xmlns', 'http://www.w3.org/2000/svg')
        .attr('width', width)
        .attr('class', 'viz-svg')
        .attr('role', 'img')
        .attr('font-family', FONT);
      svg.append('rect').attr('class', 'viz-bg').attr('width', width).attr('fill', SURFACE);
      var top = 10;
      if (title) {
        svg.append('text').text(clip(title, Math.floor((width - 20) / (TEXT.charW * 1.25))))
          .attr('x', 10).attr('y', 9 + TEXT.title)
          .attr('fill', INK)
          .attr('font-size', TEXT.title)
          .attr('font-weight', 600)
          .attr('font-family', FONT);
        svg.attr('aria-label', title);
        top = 25 + TEXT.title;
      }
      if (words.subtitle) {
        svg.append('text').text(clip(words.subtitle, Math.floor((width - 20) / TEXT.charW)))
          .attr('x', 10).attr('y', top + 4)
          .attr('fill', INK_2)
          .attr('font-size', TEXT.label)
          .attr('font-family', FONT);
        top += 10 + TEXT.label;
      }
      var ctx = {
        svg: svg,
        tip: Tooltip(wrapper),
        width: width,
        top: top,
        height: plotHeight,
        fit: fit, // the plot must be exactly this high, whatever the chart would choose
        model: model,
        notes: [], // notes the drawing adds, such as labels that did not fit
        // options.onLeaveOut(column, value): a click on a bar or box asks to leave that value out
        pick: (options.onLeaveOut && model.pickColumn) ? function (name) { options.onLeaveOut(model.pickColumn, name); } : null
      };
      var height = Math.ceil(DRAW[model.kind](ctx));
      notes = (model.notes || []).concat(ctx.notes);
      // The caption, and the notes when they are asked to be part of the picture, go under the plot.
      var perLine = Math.max(20, Math.floor((width - 20) / TEXT.charW));
      var captionLines = words.caption ? wrap(words.caption, perLine) : [];
      if (words.notes) notes.forEach(function (note) { captionLines = captionLines.concat(wrap(note, perLine)); });
      captionLines = captionLines.slice(0, 14);
      captionLines.forEach(function (line, i) {
        svg.append('text').text(line)
          .attr('x', 10).attr('y', height + 14 + i * (TEXT.tick + 5))
          .attr('fill', INK_2)
          .attr('font-size', TEXT.tick)
          .attr('font-family', FONT);
      });
      if (captionLines.length) height += 12 + captionLines.length * (TEXT.tick + 5);
      svg.attr('height', height).attr('viewBox', '0 0 ' + width + ' ' + height);
      svg.select('.viz-bg').attr('height', height);
      return { svg: svg, height: height };
    };

    var first = options.height || 340;
    var built = build(first, !!target);
    // With a figure height set, the first drawing tells how much is not plot; the second fits the plot to the rest.
    if (target && built.height !== target) built = build(Math.max(60, first + target - built.height), true);
    if (size && size.unit === 'mm') built.svg.attr('data-unit', 'mm');
    TEXT = BASE_TEXT;
    if (!words.notes) {
      notes.forEach(function (note) {
        domConstruct.create('div', { 'class': 'viz-note' }, wrapper).textContent = note;
      });
    }
    return { svg: built.svg.node() };
  }

  // ------------------------------------------------------------ export

  function svgString(svgNode) {
    var clone = svgNode.cloneNode(true);
    clone.removeAttribute('class');
    Array.prototype.forEach.call(clone.querySelectorAll('[cursor]'), function (n) { n.removeAttribute('cursor'); });
    if (clone.getAttribute('data-unit') === 'mm') {
      // a figure sized in millimetres says so, and programs that place it keep that size
      ['width', 'height'].forEach(function (side) {
        clone.setAttribute(side, (clone.getAttribute(side) * 25.4 / 96).toFixed(2) + 'mm');
      });
    }
    clone.removeAttribute('data-unit');
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
  }

  function saveBlob(blob, fileName) {
    var url = URL.createObjectURL(blob);
    var a = domConstruct.create('a', { href: url, download: fileName, style: 'display:none' }, document.body);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); domConstruct.destroy(a); }, 1000);
  }

  function downloadSVG(svgNode, name) {
    saveBlob(new Blob([svgString(svgNode)], { type: 'image/svg+xml' }), Recipes.safeName(name) + '.svg');
  }

  /** dpi: dots per inch of the picture, with the chart taken to be at 96 per inch on screen. Twice the screen size when not given. */
  function downloadPNG(svgNode, name, dpi) {
    var w = +svgNode.getAttribute('width');
    var h = +svgNode.getAttribute('height');
    var scale = Math.min(dpi ? dpi / 96 : 2, 8000 / w, 8000 / h);
    var img = new Image();
    var url = URL.createObjectURL(new Blob([svgString(svgNode)], { type: 'image/svg+xml' }));
    img.onload = function () {
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      var c = canvas.getContext('2d');
      c.scale(scale, scale);
      c.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      canvas.toBlob(function (blob) { if (blob) saveBlob(blob, Recipes.safeName(name) + '.png'); }, 'image/png');
    };
    img.src = url;
  }

  // ------------------------------------------------------------ save to workspace

  function plotsFolder() {
    return (window.App && window.App.user && window.App.user.id) ? '/' + window.App.user.id + '/home/plots' : '';
  }

  /**
   * Write the chart file (and, when asked, an SVG picture) to a folder.
   * @returns {Deferred} resolves to {chartPath, svgPath}
   */
  function saveChart(args) {
    var folder = String(args.folder || '').replace(/\/+$/, '');
    var name = Recipes.safeName(args.name);
    var chartPath = folder + '/' + name + Recipes.CHART_FILE_SUFFIX;
    var svgPath = args.svg ? folder + '/' + name + '.svg' : null;
    var content = JSON.stringify(Recipes.toChartFile(args.spec, args.sourcePath), null, 2);
    return Deferred.when(WS.objectsExist([folder]), function (found) {
      var there = found[folder] && found[folder].exists;
      return there ? true : WS.createFolder(folder);
    }).then(function () {
      return WS.saveFile(chartPath, content, 'json');
    }).then(function () {
      return svgPath ? WS.saveFile(svgPath, svgString(args.svg), 'svg') : null;
    }).then(function () {
      return { chartPath: chartPath, svgPath: svgPath };
    });
  }

  /**
   * The Save box: a name, the folder (the user's plots folder unless changed)
   * and a tick box for a picture. Nothing is written until Save is clicked.
   * @param {{spec: object, sourcePath: string, svg: SVGElement, title?: string, onSaved?: function}} args
   */
  function openSaveDialog(args) {
    if (!plotsFolder()) {
      new Dialog({ title: 'Save chart', content: 'Sign in to save a chart to your workspace.' }).show();
      return;
    }
    var body = domConstruct.create('div', { 'class': 'viz-save' });
    function field(labelText) {
      var row = domConstruct.create('label', { 'class': 'viz-save-row' }, body);
      domConstruct.create('span', { 'class': 'viz-save-label' }, row).textContent = labelText;
      return row;
    }
    var nameInput = domConstruct.create('input', { type: 'text', maxlength: 80 }, field('Name'));
    nameInput.value = Recipes.safeName(args.title || Recipes.defaultTitle(args.spec, args.sourcePath));
    var folderInput = domConstruct.create('input', { type: 'text' }, field('Folder'));
    folderInput.value = plotsFolder();
    var picRow = domConstruct.create('label', { 'class': 'viz-save-check' }, body);
    var picInput = domConstruct.create('input', { type: 'checkbox' }, picRow);
    domConstruct.create('span', {}, picRow).textContent = ' Also save a picture (SVG)';
    var hint = domConstruct.create('div', { 'class': 'viz-save-hint' }, body);
    hint.textContent = 'The chart file remembers the source file and these settings, so it reopens in the editor.';
    var status = domConstruct.create('div', { 'class': 'viz-save-status' }, body);
    var buttons = domConstruct.create('div', { 'class': 'viz-save-buttons' }, body);
    var cancel = domConstruct.create('button', { type: 'button', 'class': 'viz-button' }, buttons);
    cancel.textContent = 'Cancel';
    var save = domConstruct.create('button', { type: 'button', 'class': 'viz-button viz-button-primary' }, buttons);
    save.textContent = 'Save';

    var dialog = new Dialog({ title: 'Save chart to workspace', content: body });
    var confirmedReplace = null;
    cancel.onclick = function () { dialog.hide(); };
    dialog.on('hide', function () { setTimeout(function () { dialog.destroyRecursive(); }, 0); });
    save.onclick = function () {
      var folder = folderInput.value.trim().replace(/\/+$/, '');
      var name = Recipes.safeName(nameInput.value);
      status.className = 'viz-save-status';
      if (!/^\/[^\/]+\/[^\/]+/.test(folder)) {
        status.textContent = 'The folder must be a workspace path such as ' + plotsFolder() + '.';
        return;
      }
      var chartPath = folder + '/' + name + Recipes.CHART_FILE_SUFFIX;
      save.disabled = true;
      status.textContent = 'Saving…';
      Deferred.when(confirmedReplace === chartPath ? {} : WS.objectsExist([chartPath]), function (found) {
        if (found[chartPath] && found[chartPath].exists) {
          confirmedReplace = chartPath;
          save.disabled = false;
          save.textContent = 'Replace';
          status.textContent = 'A chart named "' + name + '" is already in that folder. Click Replace to overwrite it, or change the name.';
          return null;
        }
        return saveChart({
          folder: folder,
          name: name,
          spec: args.spec,
          sourcePath: args.sourcePath,
          svg: picInput.checked ? args.svg : null
        }).then(function (saved) {
          dialog.hide();
          if (args.onSaved) args.onSaved(saved);
        });
      }).then(null, function (err) {
        save.disabled = false;
        status.className = 'viz-save-status viz-error';
        status.textContent = 'Could not save: ' + Recipes.errorText(err, 'unknown error');
      });
    };
    nameInput.oninput = folderInput.oninput = function () {
      confirmedReplace = null;
      save.textContent = 'Save';
    };
    dialog.show();
  }

  return {
    load: load,
    render: render,
    svgString: svgString,
    downloadSVG: downloadSVG,
    downloadPNG: downloadPNG,
    saveChart: saveChart,
    openSaveDialog: openSaveDialog,
    plotsFolder: plotsFolder,
    palette: SERIES.map(function (color, i) { return { name: COLOR_NAMES[i], color: color }; }),
    colorFor: colorFor,
    mainColor: mainColor,
    colorWarnings: colorWarnings,
    fmt: fmt
  };
});
