/**
 * Visualize: the chart editor page, /view/Visualize/<workspace file path>.
 *
 * Opens a table file (tsv, csv, tab-separated text) or a saved chart
 * (<name>.chart.json) and draws one of the prepared charts from
 * widget/viz/Recipes.js. The form on the left picks the chart type, the
 * columns and a few options; the address keeps the current settings
 * (#spec=...), so the page can be shared or bookmarked as it is.
 *
 * Settings from the address are untrusted: they only choose among the
 * prepared charts, and every column is checked against the file.
 *
 * Nothing is saved unless Save is clicked.
 */
define([
  'dojo/_base/declare', 'dojo/_base/lang', 'dojo/dom-construct', 'dojo/topic',
  'dijit/layout/ContentPane', './Base', '../../WorkspaceManager', '../viz/Recipes', '../viz/ChartView'
], function (
  declare, lang, domConstruct, Topic,
  ContentPane, ViewerBase, WS, Recipes, ChartView
) {

  function el(tag, attrs, parent, text) {
    var node = domConstruct.create(tag, attrs || {}, parent);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  return declare([ViewerBase], {
    baseClass: 'VisualizeViewer',
    gutters: false,
    path: null,          // the table file being drawn
    chartFile: null,     // the saved chart it was opened from, if any
    table: null,
    spec: null,

    startup: function () {
      if (this._started) {
        return;
      }
      this.header = new ContentPane({ region: 'top', 'class': 'viz-header' });
      this.form = new ContentPane({
        region: 'left', splitter: true, 'class': 'viz-form', style: 'width: 290px;'
      });
      this.chart = new ContentPane({ region: 'center', 'class': 'viz-stage' });
      this.addChild(this.header);
      this.addChild(this.form);
      this.addChild(this.chart);
      this.inherited(arguments);
    },

    resize: function () {
      this.inherited(arguments);
      if (!this.table) return;
      var width = this.chart.domNode.clientWidth;
      if (width === this._drawnWidth) return;
      clearTimeout(this._resizeTimer);
      this._resizeTimer = setTimeout(lang.hitch(this, 'draw'), 120);
    },

    onSetState: function (attr, oldVal, state) {
      if (!state || !this._started) {
        return;
      }
      var parts = (state.pathname || '').split('/');
      var path;
      try {
        path = '/' + parts.slice(3).map(decodeURIComponent).join('/');
      } catch (e) {
        path = '';
      }
      var specValue = (state.hashParams && state.hashParams.spec) || '';
      if (path === this._statePath && specValue === this._stateSpec) {
        return;
      }
      this._statePath = path;
      this._stateSpec = specValue;
      window.document.title = 'Chart | BV-BRC';
      if (path.length < 2) {
        this.showMessage('Open a table file from your workspace and choose Visualize to draw a chart.');
        return;
      }
      var fromLink = Recipes.decodeSpec(specValue);
      if (Recipes.isChartFile(path)) {
        this.openChartFile(path);
      } else {
        this.chartFile = null;
        this.openTable(path, fromLink);
      }
    },

    showMessage: function (text, isError) {
      this.table = null;
      this.header.set('content', '');
      this.form.set('content', '');
      this.chart.set('content', '');
      el('div', { 'class': 'viz-message' + (isError ? ' viz-error' : '') }, this.chart.containerNode, text);
    },

    openChartFile: function (path) {
      var self = this;
      this.showMessage('Opening the saved chart…');
      WS.getObject(path).then(function (res) {
        var saved = Recipes.fromChartFile(res && res.data);
        if (!saved) {
          self.showMessage('This file is not a saved chart.', true);
          return;
        }
        self.chartFile = path;
        self.openTable(saved.source, saved.spec);
      }, function () {
        self.showMessage('The saved chart could not be opened.', true);
      });
    },

    openTable: function (path, spec) {
      var self = this;
      var request = this._request = {};
      this._edited = false;
      this.showMessage('Reading the file…');
      ChartView.load(path).then(function (loaded) {
        if (self._request !== request) return; // a newer file was opened meanwhile
        self.path = path;
        self.table = loaded.table;
        var chosen = null;
        var problems = [];
        if (spec) {
          var checked = Recipes.validateSpec(spec, loaded.table);
          if (checked.spec) chosen = checked.spec;
          problems = checked.errors;
        }
        self.spec = chosen || Recipes.suggest(loaded.table);
        if (!self.spec) {
          self.showMessage('This file has no columns a chart can use.', true);
          return;
        }
        self.table = loaded.table; // showMessage cleared it
        self.buildHeader();
        self.buildForm();
        self.draw(problems);
      }, function (err) {
        if (self._request !== request) return;
        var source = self.chartFile ? ' The chart was saved from ' + path + '.' : '';
        self.showMessage(((err && err.message) || 'The file could not be read.') + source, true);
      });
    },

    // ---------------------------------------------------------------- header

    buildHeader: function () {
      var self = this;
      this.header.set('content', '');
      var bar = el('div', { 'class': 'viz-bar' }, this.header.containerNode);
      var names = el('div', { 'class': 'viz-bar-names' }, bar);
      var fileName = this.path.split('/').pop();
      el('span', { 'class': 'viz-bar-label' }, names, 'Chart of ');
      var link = el('a', { href: '/workspace' + Recipes.encodePath(this.path), 'class': 'viz-bar-file' }, names, fileName);
      link.title = this.path;
      link.onclick = function (evt) {
        if (evt.ctrlKey || evt.metaKey || evt.shiftKey || evt.button !== 0) return;
        evt.preventDefault();
        Topic.publish('/navigate', { href: link.getAttribute('href') });
      };
      el('span', { 'class': 'viz-bar-meta' }, names, this.table.rowCount.toLocaleString() + ' rows, ' + this.table.columns.length + ' columns'
        + (this.table.hasHeader ? '' : ' (no header row: columns are numbered)'));
      if (this.chartFile) {
        el('span', { 'class': 'viz-bar-meta' }, names, 'Saved chart: ' + this.chartFile.split('/').pop());
      }
      var buttons = el('div', { 'class': 'viz-bar-buttons' }, bar);
      this.savedNote = el('span', { 'class': 'viz-saved-note' }, buttons);
      function button(label, title, handler, primary) {
        var b = el('button', { type: 'button', 'class': 'viz-button' + (primary ? ' viz-button-primary' : ''), title: title }, buttons, label);
        b.onclick = handler;
        return b;
      }
      button('SVG', 'Download the chart as an SVG picture', function () {
        if (self._svg) ChartView.downloadSVG(self._svg, self.currentTitle());
      });
      button('PNG', 'Download the chart as a PNG picture', function () {
        if (self._svg) ChartView.downloadPNG(self._svg, self.currentTitle());
      });
      button('Save to workspace', 'Save this chart to your workspace', function () {
        if (!self._svg) return;
        ChartView.openSaveDialog({
          spec: self.spec,
          sourcePath: self.path,
          svg: self._svg,
          title: self.currentTitle(),
          onSaved: function (saved) {
            while (self.savedNote.firstChild) self.savedNote.removeChild(self.savedNote.firstChild);
            el('span', {}, self.savedNote, 'Saved to ');
            var folder = saved.chartPath.split('/').slice(0, -1).join('/');
            var a = el('a', { href: '/workspace' + Recipes.encodePath(folder) }, self.savedNote, folder.split('/').pop());
            a.onclick = function (evt) {
              evt.preventDefault();
              Topic.publish('/navigate', { href: a.getAttribute('href') });
            };
          }
        });
      }, true);
      this.layout();
    },

    currentTitle: function () {
      return (this.spec && this.spec.title) || Recipes.defaultTitle(this.spec, this.path);
    },

    // ---------------------------------------------------------------- form

    buildForm: function () {
      var self = this;
      var table = this.table;
      var spec = this.spec;
      var recipe = Recipes.recipe(spec.recipe);
      this.form.set('content', '');
      var root = el('div', { 'class': 'viz-form-body' }, this.form.containerNode);

      function row(labelText) {
        var r = el('label', { 'class': 'viz-field' }, root);
        el('span', { 'class': 'viz-field-label' }, r, labelText);
        return r;
      }
      function changed() {
        self._edited = true;
        self.draw();
      }

      var typeSelect = el('select', {}, row('Chart type'));
      Recipes.RECIPES.forEach(function (r) {
        var o = el('option', { value: r.id }, typeSelect, r.label);
        if (r.id === recipe.id) o.selected = true;
      });
      typeSelect.onchange = function () {
        var title = self.spec.title;
        self.spec = Recipes.starter(typeSelect.value, table);
        if (title) self.spec.title = title;
        self._edited = true;
        self.buildForm();
        self.draw();
      };
      el('div', { 'class': 'viz-hint' }, root, recipe.description);

      el('div', { 'class': 'viz-section' }, root, 'Columns');
      recipe.fields.forEach(function (f) {
        var fits = table.columns.filter(function (c) { return f.kind !== 'number' || c.type === 'number'; });
        if (f.multiple) {
          var box = el('div', { 'class': 'viz-field' }, root);
          el('span', { 'class': 'viz-field-label' }, box, f.label);
          var list = el('div', { 'class': 'viz-checks' }, box);
          var current = spec.cols[f.key] || [];
          if (!fits.length) el('div', { 'class': 'viz-hint' }, list, 'No numeric columns in this file.');
          fits.forEach(function (c) {
            var line = el('label', { 'class': 'viz-check' }, list);
            var input = el('input', { type: 'checkbox' }, line);
            input.checked = current.indexOf(c.name) >= 0;
            el('span', {}, line, ' ' + c.name);
            input.onchange = function () {
              var now = (self.spec.cols[f.key] || []).filter(function (n) { return n !== c.name; });
              if (input.checked) {
                if (now.length >= (f.max || 8)) { input.checked = false; return; }
                // keep the file's column order
                now.push(c.name);
                now = fits.map(function (x) { return x.name; }).filter(function (n) { return now.indexOf(n) >= 0; });
              }
              if (now.length) self.spec.cols[f.key] = now; else delete self.spec.cols[f.key];
              changed();
            };
          });
          return;
        }
        var select = el('select', {}, row(f.label));
        if (!f.required) el('option', { value: '' }, select, '(none)');
        else if (!spec.cols[f.key]) el('option', { value: '' }, select, 'Choose a column');
        fits.forEach(function (c) {
          var o = el('option', { value: c.name }, select, c.name + (f.kind === 'any' && c.type === 'number' ? '  (numbers)' : ''));
          if (spec.cols[f.key] === c.name) o.selected = true;
        });
        select.onchange = function () {
          if (select.value) self.spec.cols[f.key] = select.value; else delete self.spec.cols[f.key];
          changed();
        };
      });

      el('div', { 'class': 'viz-section' }, root, 'Options');
      recipe.options.forEach(function (o) {
        if (o.type === 'boolean') {
          var line = el('label', { 'class': 'viz-check viz-option-check' }, root);
          var check = el('input', { type: 'checkbox' }, line);
          check.checked = !!spec.opts[o.key];
          el('span', {}, line, ' ' + o.label);
          check.onchange = function () { self.spec.opts[o.key] = check.checked; changed(); };
        } else if (o.type === 'choice') {
          var select = el('select', {}, row(o.label));
          o.choices.forEach(function (choice) {
            var opt = el('option', { value: choice }, select, choice);
            if (spec.opts[o.key] === choice) opt.selected = true;
          });
          select.onchange = function () { self.spec.opts[o.key] = select.value; changed(); };
        } else {
          var input = el('input', {
            type: 'number', min: o.min, max: o.max, step: 'any'
          }, row(o.label));
          input.value = spec.opts[o.key];
          input.onchange = function () {
            var v = Number(input.value);
            if (input.value === '' || isNaN(v)) { input.value = self.spec.opts[o.key]; return; }
            v = Math.min(o.max, Math.max(o.min, v));
            input.value = v;
            self.spec.opts[o.key] = v;
            changed();
          };
        }
      });

      var title = el('input', { type: 'text', maxlength: 200, placeholder: Recipes.defaultTitle(spec, this.path) }, row('Title'));
      title.value = spec.title || '';
      title.onchange = function () {
        var t = title.value.trim();
        if (t) self.spec.title = t; else delete self.spec.title;
        changed();
      };
    },

    // ---------------------------------------------------------------- chart

    draw: function (problems) {
      if (!this.table || !this.spec) return;
      var node = this.chart.containerNode;
      var model = Recipes.shape(this.spec, this.table);
      this._drawnWidth = this.chart.domNode.clientWidth;
      var available = this.chart.domNode.clientHeight || 520;
      var drawn = ChartView.render(node, model, {
        width: Math.max(320, this._drawnWidth - 24),
        height: Math.max(260, Math.min(560, available - 170)),
        title: this.currentTitle()
      });
      this._svg = drawn.svg;
      if (problems && problems.length) {
        var box = el('div', { 'class': 'viz-message viz-error' }, null, 'The link asked for something this file does not have, so those settings were left out: ' + problems.join(' '));
        node.insertBefore(box, node.firstChild);
      }
      this.updateAddress();
    },

    /**
     * Keep the address in step with the form, without a page navigation.
     * A saved chart keeps its own address until its settings are changed.
     */
    updateAddress: function () {
      if (!this.path || !window.history || !window.history.replaceState) return;
      if (this.chartFile && !this._edited) return;
      var checked = Recipes.validateSpec(this.spec, this.table);
      if (!checked.spec) return;
      this._statePath = this.path;
      this._stateSpec = Recipes.encodeSpec(checked.spec);
      window.history.replaceState(window.history.state, '', Recipes.buildLink(this.path, checked.spec));
    }
  });
});
