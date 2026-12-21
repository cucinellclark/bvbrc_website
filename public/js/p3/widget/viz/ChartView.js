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
  var CHAR_W = 6.4; // average width of an 11-12px character; SVG text cannot be measured before it is drawn

  function fmt(v) {
    if (v === null || v === undefined || isNaN(v)) return '';
    var a = Math.abs(v);
    if (a !== 0 && (a >= 1e6 || a < 1e-3)) return d3.format('.3~s')(v).replace('µ', 'e-6').replace(/(\d)m$/, '$1e-3');
    if (a >= 1000) return d3.format(',.4~r')(v);
    return d3.format('.4~g')(v);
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

  function colorFor(name, index) {
    return name === 'Other' ? OTHER : SERIES[index % SERIES.length];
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
    g.selectAll('.tick text').attr('fill', INK_2).attr('font-size', 11).attr('font-family', FONT);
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
      .attr('fill', INK_2).attr('font-size', 12)
      .attr('font-family', FONT)
      .attr('text-anchor', 'middle');
    if (rotate) t.attr('transform', 'translate(' + x + ',' + y + ') rotate(-90)');
    else t.attr('x', x).attr('y', y);
  }

  /** Left margin wide enough for the y tick labels and the axis title. */
  function leftFor(ticks) {
    var longest = d3.max(ticks, function (t) { return fmt(t).length; }) || 1;
    return Math.max(52, 34 + longest * CHAR_W);
  }

  function logTicks(scale, count) {
    var ticks = scale.ticks(count).filter(function (t) {
      var p = Math.log(t) / Math.LN10;
      return Math.abs(p - Math.round(p)) < 1e-9;
    });
    return ticks.length >= 2 ? ticks : scale.ticks(count);
  }

  /** Legend rows laid out left to right, wrapping. Returns the height used. */
  function drawLegend(svg, items, x, y, width, label) {
    if (!items.length) return 0;
    var g = svg.append('g').attr('transform', 'translate(' + x + ',' + y + ')');
    var cx = 0;
    var cy = 0;
    if (label) {
      g.append('text').text(clip(label, 30) + ':').attr('x', 0).attr('y', 10)
        .attr('fill', INK_2)
        .attr('font-size', 11)
        .attr('font-family', FONT);
      cx = Math.min(30, label.length + 1) * CHAR_W + 8;
    }
    items.forEach(function (item) {
      var text = clip(item.name, 28);
      var w = 16 + text.length * CHAR_W + 14;
      if (cx > 0 && cx + w > width) { cx = 0; cy += 18; }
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
      e.append('text').text(text).attr('x', 16).attr('y', 10)
        .attr('fill', INK_2)
        .attr('font-size', 11)
        .attr('font-family', FONT);
      e.append('title').text(item.name);
      cx += w;
    });
    return cy + 22;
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
    var longest = d3.max(cats, function (c) { return Math.min(34, String(c).length); }) || 4;
    var left = Math.min(Math.max(60, longest * CHAR_W + 16), ctx.width * 0.45);
    var right = 56;
    var top = ctx.top;
    if (m.series.length > 1) {
      top += drawLegend(svg, m.series.map(function (s, i) { return { name: s.name, color: colorFor(s.name, i) }; }), left, top, ctx.width - left - 8);
    }
    var row = cats.length > 40 ? 16 : cats.length > 20 ? 22 : 28;
    var plotH = cats.length * row;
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
    var y = d3.scaleBand().domain(d3.range(cats.length)).range([0, plotH]).paddingInner(0.25)
      .paddingOuter(0.15);
    var thick = Math.min(24, y.bandwidth());
    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    gridX(g, x, plotH, x.ticks(5));

    cats.forEach(function (cat, i) {
      var yy = y(i) + (y.bandwidth() - thick) / 2;
      svg.append('text').text(clipMiddle(cat, 34))
        .attr('x', left - 8).attr('y', top + yy + thick / 2 + 4)
        .attr('text-anchor', 'end')
        .attr('fill', INK)
        .attr('font-size', 11)
        .attr('font-family', FONT)
        .append('title')
        .text(String(cat));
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
          node = g.append('path').attr('d', v > 0 ? barPath(x0, yy, Math.max(0.5, w - gap), thick, 4, true)
            : barPath(x0 + gap, yy, Math.max(0.5, w - gap), thick, 4, false));
        } else {
          node = g.append('rect').attr('x', v > 0 ? x0 : x0 + gap).attr('y', yy)
            .attr('width', Math.max(0.5, w - gap))
            .attr('height', thick);
        }
        node.attr('fill', colorFor(s.name, k))
          .on('mousemove', function () {
            ctx.tip.show(d3.event, cat, m.series.length > 1
              ? m.series.map(function (ss, kk) { return [ss.name, fmt(ss.values[i]) + (m.normalized ? '%' : ''), colorFor(ss.name, kk)]; })
              : [[s.name, fmt(v)]]);
          })
          .on('mouseleave', ctx.tip.hide);
      });
      if (m.series.length === 1 && cats.length <= 40) {
        var v1 = m.series[0].values[i];
        g.append('text').text(fmt(v1))
          .attr('x', v1 >= 0 ? x(v1) + 5 : x(v1) - 5).attr('y', yy + thick / 2 + 4)
          .attr('text-anchor', v1 >= 0 ? 'start' : 'end')
          .attr('fill', INK_2)
          .attr('font-size', 11)
          .attr('font-family', FONT);
      }
    });
    if (lo < 0) { g.append('line').attr('x1', x(0)).attr('x2', x(0)).attr('y1', 0)
      .attr('y2', plotH)
      .attr('stroke', AXIS); }
    var ax = g.append('g').attr('transform', 'translate(0,' + plotH + ')')
      .call(d3.axisBottom(x).ticks(5).tickFormat(function (d) { return fmt(d) + (m.normalized ? '%' : ''); }).tickSizeOuter(0));
    styleAxis(ax);
    axisTitle(svg, m.xLabel, left + plotW / 2, top + plotH + 36);
    return top + plotH + (m.xLabel ? 48 : 30);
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
    var x = d3.scaleLinear().domain([bins[0].x0, bins[bins.length - 1].x1]).range([0, plotW]);
    var maxCount = d3.max(bins, function (b) { return b.count; }) || 1;
    var y = m.logY ? d3.scaleLog().domain([0.8, maxCount]).range([plotH, 0]).nice()
      : d3.scaleLinear().domain([0, maxCount]).range([plotH, 0]).nice(5);
    var yTicks = m.logY ? logTicks(y, 5) : y.ticks(5);
    left = leftFor(yTicks);
    plotW = Math.max(60, ctx.width - left - right);
    x.range([0, plotW]);
    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    gridY(g, y, plotW, yTicks);
    bins.forEach(function (b) {
      if (!b.count) return;
      var x0 = x(b.x0);
      var w = Math.max(1, x(b.x1) - x0 - (bins.length <= 80 ? 2 : 0.5));
      var yy = y(b.count);
      var h = plotH - yy;
      var r = Math.min(4, w / 2, h);
      g.append('path')
        .attr('d', 'M' + x0 + ',' + plotH + 'v' + (-(h - r)) + 'a' + r + ',' + r + ' 0 0 1 ' + r + ',' + (-r)
          + 'h' + (w - 2 * r) + 'a' + r + ',' + r + ' 0 0 1 ' + r + ',' + r + 'v' + (h - r) + 'z')
        .attr('fill', SERIES[0])
        .on('mousemove', function () {
          ctx.tip.show(d3.event, fmt(b.x0) + ' to ' + fmt(b.x1), [['Rows', d3.format(',')(b.count)]]);
        })
        .on('mouseleave', ctx.tip.hide);
    });
    var ax = g.append('g').attr('transform', 'translate(0,' + plotH + ')')
      .call(d3.axisBottom(x).ticks(Math.max(3, Math.floor(plotW / 80))).tickFormat(fmt).tickSizeOuter(0));
    styleAxis(ax);
    var ay = g.append('g').call(d3.axisLeft(y).tickValues(yTicks).tickFormat(fmt).tickSize(0)
      .tickPadding(6));
    styleAxis(ay, true);
    axisTitle(svg, m.xLabel, left + plotW / 2, top + plotH + 36);
    axisTitle(svg, m.yLabel + (m.logY ? ' (log)' : ''), 14, top + plotH / 2, true);
    return top + plotH + 48;
  }

  function drawBox(ctx) {
    var m = ctx.model;
    var svg = ctx.svg;
    var groups = m.groups;
    var left = leftFor([d3.min(groups, function (d) { return d.min; }), d3.max(groups, function (d) { return d.max; })]) + 6;
    var right = 16;
    var top = ctx.top + 6;
    var plotW = Math.max(60, ctx.width - left - right);
    var plotH = ctx.height;
    var slot = plotW / groups.length;
    var longest = d3.max(groups, function (d) { return Math.min(24, String(d.name).length); }) || 1;
    var slanted = longest * CHAR_W > slot - 6;
    var bottom = slanted ? Math.min(120, longest * CHAR_W * 0.6 + 26) : 26;
    var lo = d3.min(groups, function (d) { return d.min; });
    var hi = d3.max(groups, function (d) { return d.max; });
    if (lo === hi) { lo -= 1; hi += 1; }
    var y = d3.scaleLinear().domain([lo, hi]).range([plotH, 0]).nice(5);
    var x = d3.scaleBand().domain(d3.range(groups.length)).range([0, plotW]).padding(0.3);
    var bw = Math.min(44, x.bandwidth());
    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    gridY(g, y, plotW, y.ticks(5));
    groups.forEach(function (d, i) {
      var cx = x(i) + x.bandwidth() / 2;
      var b = g.append('g');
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
        .attr('fill', SERIES[0])
        .attr('fill-opacity', 0.25)
        .attr('stroke', SERIES[0])
        .attr('stroke-width', 1.5);
      b.append('line').attr('x1', cx - bw / 2).attr('x2', cx + bw / 2).attr('y1', y(d.median))
        .attr('y2', y(d.median))
        .attr('stroke', SERIES[0])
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
            ['Rows', d3.format(',')(d.n)], ['Highest', fmt(d.max)], ['Upper quartile', fmt(d.q3)], ['Median', fmt(d.median)],
            ['Lower quartile', fmt(d.q1)], ['Lowest', fmt(d.min)], ['Outliers', d3.format(',')(d.outlierCount)]
          ]);
        })
        .on('mouseleave', ctx.tip.hide);
      var label = svg.append('text').text(clip(d.name, 24))
        .attr('fill', INK).attr('font-size', 11)
        .attr('font-family', FONT);
      if (slanted) {
        label.attr('text-anchor', 'end').attr('transform', 'translate(' + (left + cx + 4) + ',' + (top + plotH + 14) + ') rotate(-35)');
      } else {
        label.attr('text-anchor', 'middle').attr('x', left + cx).attr('y', top + plotH + 16);
      }
      label.append('title').text(String(d.name));
    });
    g.append('line').attr('x1', 0).attr('x2', plotW).attr('y1', plotH + 0.5)
      .attr('y2', plotH + 0.5)
      .attr('stroke', AXIS);
    var ay = g.append('g').call(d3.axisLeft(y).ticks(5).tickFormat(fmt).tickSize(0)
      .tickPadding(6));
    styleAxis(ay, true);
    axisTitle(svg, m.yLabel, 14, top + plotH / 2, true);
    axisTitle(svg, m.xLabel, left + plotW / 2, top + plotH + bottom + 12);
    return top + plotH + bottom + (m.xLabel ? 22 : 6);
  }

  function drawPoints(ctx) {
    var m = ctx.model;
    var svg = ctx.svg;
    var pts = m.points;
    var yExtent = d3.extent(pts, function (d) { return d.y; });
    var left = leftFor(yExtent) + 6;
    var right = 30;
    var top = ctx.top;
    var plotW = Math.max(60, ctx.width - left - right);
    var plotH = ctx.height;
    var color;
    if (m.colorKind === 'category') {
      var index = {};
      m.groups.forEach(function (gname, i) { index[gname] = i; });
      color = function (d) { return m.palette ? m.palette[d.c] : colorFor(d.c, index[d.c]); };
      top += drawLegend(svg, m.groups.map(function (gname, i) {
        return { name: gname + (m.counts ? ' (' + d3.format(',')(m.counts[gname]) + ')' : ''), color: m.palette ? m.palette[gname] : colorFor(gname, i) };
      }), left, top, ctx.width - left - 8, m.colorLabel);
    } else if (m.colorKind === 'number') {
      var ext = d3.extent(pts, function (d) { return d.c; });
      if (ext[0] === undefined || ext[0] === ext[1]) ext = [0, 1];
      var seq = d3.scaleLinear().domain(d3.range(SEQUENTIAL.length).map(function (i) {
        return ext[0] + (ext[1] - ext[0]) * i / (SEQUENTIAL.length - 1);
      })).range(SEQUENTIAL);
      color = function (d) { return d.c === null ? OTHER : seq(d.c); };
      var lg = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
      lg.append('text').text(clip(m.colorLabel, 30) + ':  ' + fmt(ext[0])).attr('x', 0).attr('y', 10)
        .attr('fill', INK_2)
        .attr('font-size', 11)
        .attr('font-family', FONT);
      var lx = (Math.min(30, m.colorLabel.length) + 3 + fmt(ext[0]).length) * CHAR_W + 6;
      SEQUENTIAL.forEach(function (c, i) {
        lg.append('rect').attr('x', lx + i * 18).attr('y', 1).attr('width', 18)
          .attr('height', 10)
          .attr('fill', c);
      });
      lg.append('text').text(fmt(ext[1])).attr('x', lx + SEQUENTIAL.length * 18 + 6).attr('y', 10)
        .attr('fill', INK_2)
        .attr('font-size', 11)
        .attr('font-family', FONT);
      top += 22;
    } else {
      color = function () { return SERIES[0]; };
    }
    top += 6;

    function scaleFor(log, accessor, range) {
      var ext = d3.extent(pts, accessor);
      if (ext[0] === ext[1]) ext = log ? [ext[0] / 2, ext[1] * 2] : [ext[0] - 1, ext[1] + 1];
      return (log ? d3.scaleLog() : d3.scaleLinear()).domain(ext).range(range).nice();
    }
    var x = scaleFor(m.logX, function (d) { return d.x; }, [0, plotW]);
    var y = scaleFor(m.logY, function (d) { return d.y; }, [plotH, 0]);
    var xTicks = m.logX ? logTicks(x, 6) : x.ticks(Math.max(3, Math.floor(plotW / 90)));
    var yTicks = m.logY ? logTicks(y, 5) : y.ticks(5);
    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    gridY(g, y, plotW, yTicks);
    gridX(g, x, plotH, xTicks);
    if (m.guides) {
      (m.guides.x || []).forEach(function (v) {
        g.append('line').attr('x1', x(v)).attr('x2', x(v)).attr('y1', 0)
          .attr('y2', plotH)
          .attr('stroke', INK_2)
          .attr('stroke-width', 1.5)
          .attr('stroke-dasharray', '6,4');
      });
      (m.guides.y || []).forEach(function (v) {
        if (v > y.domain()[1]) return;
        g.append('line').attr('x1', 0).attr('x2', plotW).attr('y1', y(v))
          .attr('y2', y(v))
          .attr('stroke', INK_2)
          .attr('stroke-width', 1.5)
          .attr('stroke-dasharray', '6,4');
      });
    }
    var r = pts.length > 5000 ? 1.8 : pts.length > 800 ? 2.5 : pts.length > 150 ? 3.2 : 4;
    var dense = pts.length > 150;
    g.append('g').selectAll('circle').data(pts).enter()
      .append('circle')
      .attr('cx', function (d) { return x(d.x); })
      .attr('cy', function (d) { return y(d.y); })
      .attr('r', r)
      .attr('fill', color)
      .attr('fill-opacity', dense ? 0.65 : 0.9)
      .attr('stroke', dense ? 'none' : SURFACE)
      .attr('stroke-width', dense ? 0 : 1.5);

    var ax = g.append('g').attr('transform', 'translate(0,' + plotH + ')')
      .call(d3.axisBottom(x).tickValues(xTicks).tickFormat(fmt).tickSizeOuter(0));
    styleAxis(ax);
    var ay = g.append('g').call(d3.axisLeft(y).tickValues(yTicks).tickFormat(fmt).tickSize(0)
      .tickPadding(6));
    styleAxis(ay, true);
    axisTitle(svg, m.xLabel + (m.logX ? ' (log)' : ''), left + plotW / 2, top + plotH + 36);
    axisTitle(svg, m.yLabel + (m.logY ? ' (log)' : ''), 14, top + plotH / 2, true);

    // Hover: the nearest point within reach, found with a quadtree so a
    // 20,000-point chart stays responsive.
    var tree = d3.quadtree().x(function (d) { return x(d.x); }).y(function (d) { return y(d.y); }).addAll(pts);
    var ring = g.append('circle').attr('r', r + 3).attr('fill', 'none').attr('stroke', INK)
      .attr('stroke-width', 1.5)
      .style('display', 'none');
    g.append('rect').attr('width', plotW).attr('height', plotH).attr('fill', 'transparent')
      .on('mousemove', function () {
        var pos = d3.mouse(this);
        var d = tree.find(pos[0], pos[1], 24);
        if (!d) { ring.style('display', 'none'); ctx.tip.hide(); return; }
        ring.style('display', null).attr('cx', x(d.x)).attr('cy', y(d.y));
        var rows = [[m.xLabel, fmt(d.x)], [m.yLabel, fmt(d.y)]];
        if (m.colorKind === 'number') rows.push([m.colorLabel, fmt(d.c)]);
        else if (m.colorKind === 'category') rows.push([m.colorLabel || 'Group', d.c, color(d)]);
        ctx.tip.show(d3.event, d.label, rows);
      })
      .on('mouseleave', function () { ring.style('display', 'none'); ctx.tip.hide(); });
    return top + plotH + 48;
  }

  function drawLines(ctx) {
    var m = ctx.model;
    var svg = ctx.svg;
    var series = m.series.filter(function (s) { return s.points.length; });
    var left = leftFor([d3.max(series, function (s) { return d3.max(s.points, function (p) { return p[1]; }); })]) + 6;
    var right = 30;
    var top = ctx.top;
    if (m.series.length > 1) {
      top += drawLegend(svg, m.series.map(function (s, i) { return { name: s.name, color: colorFor(s.name, i), line: true }; }), left, top, ctx.width - left - 8);
    }
    top += 6;
    var plotW = Math.max(60, ctx.width - left - right);
    var plotH = ctx.height;
    var xs = [];
    var ys = [];
    series.forEach(function (s) { s.points.forEach(function (p) { xs.push(p[0]); ys.push(p[1]); }); });
    var xe = d3.extent(xs);
    var ye = d3.extent(ys);
    if (xe[0] === xe[1]) xe = [xe[0] - 1, xe[1] + 1];
    if (ye[0] === ye[1]) ye = m.logY ? [ye[0] / 2, ye[1] * 2] : [ye[0] - 1, ye[1] + 1];
    if (!m.logY && ye[0] > 0) ye[0] = 0;
    var x = d3.scaleLinear().domain(xe).range([0, plotW]);
    var y = (m.logY ? d3.scaleLog() : d3.scaleLinear()).domain(ye).range([plotH, 0]).nice();
    var yTicks = m.logY ? logTicks(y, 5) : y.ticks(5);
    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    gridY(g, y, plotW, yTicks);
    var line = d3.line().x(function (p) { return x(p[0]); }).y(function (p) { return y(p[1]); });
    m.series.forEach(function (s, i) {
      if (!s.points.length) return;
      g.append('path').attr('d', line(s.points)).attr('fill', 'none')
        .attr('stroke', colorFor(s.name, i))
        .attr('stroke-width', 2)
        .attr('stroke-linejoin', 'round')
        .attr('stroke-linecap', 'round');
    });
    var ax = g.append('g').attr('transform', 'translate(0,' + plotH + ')')
      .call(d3.axisBottom(x).ticks(Math.max(3, Math.floor(plotW / 90))).tickFormat(fmt).tickSizeOuter(0));
    styleAxis(ax);
    var ay = g.append('g').call(d3.axisLeft(y).tickValues(yTicks).tickFormat(fmt).tickSize(0)
      .tickPadding(6));
    styleAxis(ay, true);
    axisTitle(svg, m.xLabel, left + plotW / 2, top + plotH + 36);
    axisTitle(svg, m.yLabel + (m.logY ? ' (log)' : ''), 14, top + plotH / 2, true);

    var cross = g.append('line').attr('y1', 0).attr('y2', plotH).attr('stroke', INK_2)
      .style('display', 'none');
    var dots = m.series.map(function (s, i) {
      return g.append('circle').attr('r', 4).attr('fill', colorFor(s.name, i)).attr('stroke', SURFACE)
        .attr('stroke-width', 2)
        .style('display', 'none');
    });
    var bisect = d3.bisector(function (p) { return p[0]; }).left;
    g.append('rect').attr('width', plotW).attr('height', plotH).attr('fill', 'transparent')
      .on('mousemove', function () {
        var xv = x.invert(d3.mouse(this)[0]);
        var rows = [];
        var at = null;
        m.series.forEach(function (s, i) {
          if (!s.points.length) { dots[i].style('display', 'none'); return; }
          var k = bisect(s.points, xv);
          var a = s.points[Math.max(0, k - 1)];
          var b = s.points[Math.min(s.points.length - 1, k)];
          var p = Math.abs(a[0] - xv) <= Math.abs(b[0] - xv) ? a : b;
          if (at === null || Math.abs(p[0] - xv) < Math.abs(at - xv)) at = p[0];
          dots[i].style('display', null).attr('cx', x(p[0])).attr('cy', y(p[1]));
          rows.push([s.name, fmt(p[1]), colorFor(s.name, i)]);
        });
        if (at === null) return;
        cross.style('display', null).attr('x1', x(at)).attr('x2', x(at));
        ctx.tip.show(d3.event, m.xLabel + ' ' + fmt(at), rows);
      })
      .on('mouseleave', function () {
        cross.style('display', 'none');
        dots.forEach(function (d) { d.style('display', 'none'); });
        ctx.tip.hide();
      });
    return top + plotH + 48;
  }

  // blue - gray - red: two hues with a neutral middle, for values around zero
  var DIVERGING = ['#1b64be', '#84b9f3', '#efefef', '#f2a3a3', '#c9302f'];
  var MISSING = '#fafafa';

  function drawHeat(ctx) {
    var m = ctx.model;
    var svg = ctx.svg;
    var rows = m.rows;
    var cols = m.cols;
    var longestRow = d3.max(rows, function (r) { return Math.min(34, String(r).length); }) || 4;
    var longestCol = d3.max(cols, function (c) { return Math.min(22, String(c).length); }) || 1;
    var left = Math.min(Math.max(60, longestRow * CHAR_W + 16), ctx.width * 0.4);
    var right = 20;
    var plotW = Math.max(60, ctx.width - left - right);
    var cw = Math.min(46, plotW / cols.length);
    plotW = cw * cols.length;
    var ch = rows.length > 100 ? 5 : rows.length > 60 ? 8 : rows.length > 30 ? 12 : 18;
    var plotH = ch * rows.length;
    var slanted = longestCol * CHAR_W > cw - 4;
    var colSpace = slanted ? Math.min(130, longestCol * CHAR_W * 0.75 + 14) : 20;
    var top = ctx.top;

    // color scale and its legend
    var color;
    var lo = m.min;
    var hi = m.max;
    if (m.diverging) {
      var reach = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
      lo = -reach;
      hi = reach;
      color = d3.scaleLinear().domain([-reach, -reach / 2, 0, reach / 2, reach]).range(DIVERGING).clamp(true);
    } else {
      if (lo === hi) hi = lo + 1;
      color = d3.scaleLinear().domain(d3.range(SEQUENTIAL.length).map(function (i) {
        return lo + (hi - lo) * i / (SEQUENTIAL.length - 1);
      })).range(SEQUENTIAL).clamp(true);
    }
    var lg = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    var steps = 40;
    var barW = 160;
    var loText = fmt(lo);
    lg.append('text').text(loText).attr('x', 0).attr('y', 10)
      .attr('fill', INK_2).attr('font-size', 11).attr('font-family', FONT);
    var bx = loText.length * CHAR_W + 6;
    for (var k = 0; k < steps; k++) {
      lg.append('rect').attr('x', bx + k * barW / steps).attr('y', 1).attr('width', barW / steps + 0.5).attr('height', 10)
        .attr('fill', color(lo + (hi - lo) * k / (steps - 1)));
    }
    lg.append('text').text(fmt(hi) + '   ' + clip(m.legendLabel, 60)).attr('x', bx + barW + 6).attr('y', 10)
      .attr('fill', INK_2).attr('font-size', 11).attr('font-family', FONT);
    top += 24 + colSpace;

    // column names above the grid
    cols.forEach(function (c, ci) {
      var t = svg.append('text').text(clip(c, 22))
        .attr('fill', INK).attr('font-size', 11).attr('font-family', FONT);
      var cx = left + ci * cw + cw / 2;
      if (slanted) t.attr('text-anchor', 'start').attr('transform', 'translate(' + (cx - 2) + ',' + (top - 6) + ') rotate(-45)');
      else t.attr('text-anchor', 'middle').attr('x', cx).attr('y', top - 6);
      t.append('title').text(String(c));
    });

    var g = svg.append('g').attr('transform', 'translate(' + left + ',' + top + ')');
    var gap = (cw >= 8 && ch >= 8) ? 1 : 0; // surface gap between cells when they are large enough to spare it
    rows.forEach(function (r, ri) {
      if (ch >= 11) {
        svg.append('text').text(clipMiddle(r, 34))
          .attr('x', left - 8).attr('y', top + ri * ch + ch / 2 + 4).attr('text-anchor', 'end')
          .attr('fill', INK).attr('font-size', 11).attr('font-family', FONT)
          .append('title').text(String(r));
      }
      m.cells[ri].forEach(function (v, ci) {
        g.append('rect').attr('x', ci * cw).attr('y', ri * ch)
          .attr('width', Math.max(0.5, cw - gap)).attr('height', Math.max(0.5, ch - gap))
          .attr('fill', v === null ? MISSING : color(v));
      });
    });
    if (ch < 11) {
      axisTitle(svg, rows.length.toLocaleString() + ' rows (hover for names)', 14, top + plotH / 2, true);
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
    axisTitle(svg, m.xLabel, left + plotW / 2, top + plotH + 18);
    return top + plotH + (m.xLabel ? 28 : 10);
  }

  var DRAW = {
    bars: drawBars, hist: drawHist, box: drawBox, points: drawPoints, lines: drawLines, heat: drawHeat
  };

  /**
   * Draw a model from Recipes.shape() into a DOM node (emptied first).
   * @param {Element} node
   * @param {object} model
   * @param {{height?: number, title?: string}} options  height of the plot area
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
      domConstruct.create('div', { 'class': 'viz-message' }, wrapper).textContent =        'These columns have no values to draw.';
      (model.notes || []).forEach(function (note) {
        domConstruct.create('div', { 'class': 'viz-note' }, wrapper).textContent = note;
      });
      return { svg: null };
    }
    var width = Math.max(320, Math.floor(options.width || node.clientWidth || 640));
    var svg = d3.select(wrapper).append('svg')
      .attr('xmlns', 'http://www.w3.org/2000/svg')
      .attr('width', width)
      .attr('class', 'viz-svg')
      .attr('role', 'img')
      .attr('font-family', FONT);
    svg.append('rect').attr('class', 'viz-bg').attr('width', width).attr('fill', SURFACE);
    var title = options.title || model.title;
    var top = 10;
    if (title) {
      svg.append('text').text(clip(title, Math.floor(width / 8)))
        .attr('x', 10).attr('y', 24)
        .attr('fill', INK)
        .attr('font-size', 15)
        .attr('font-weight', 600)
        .attr('font-family', FONT);
      svg.attr('aria-label', title);
      top = 40;
    }
    var tip = Tooltip(wrapper);
    var height = DRAW[model.kind]({
      svg: svg, tip: tip, width: width, top: top, height: options.height || 340, model: model
    });
    height = Math.ceil(height);
    svg.attr('height', height).attr('viewBox', '0 0 ' + width + ' ' + height);
    svg.select('.viz-bg').attr('height', height);
    (model.notes || []).forEach(function (note) {
      domConstruct.create('div', { 'class': 'viz-note' }, wrapper).textContent = note;
    });
    return { svg: svg.node() };
  }

  // ------------------------------------------------------------ export

  function svgString(svgNode) {
    var clone = svgNode.cloneNode(true);
    clone.removeAttribute('class');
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

  function downloadPNG(svgNode, name) {
    var w = +svgNode.getAttribute('width');
    var h = +svgNode.getAttribute('height');
    var img = new Image();
    var url = URL.createObjectURL(new Blob([svgString(svgNode)], { type: 'image/svg+xml' }));
    img.onload = function () {
      var canvas = document.createElement('canvas');
      canvas.width = w * 2;
      canvas.height = h * 2;
      var c = canvas.getContext('2d');
      c.scale(2, 2);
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
    fmt: fmt
  };
});
